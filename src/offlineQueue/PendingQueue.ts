import isEqual from 'lodash/isEqual';
import wait from '../utils/wait';
import { EnqueuedAction } from '../types';
import { QuotaLedger } from './quota';
import { MemoryQueueStorage } from './storage';
import {
  migrateStoredSnapshot,
  resolveSigningKey,
  resolveStation,
  serializeEntry,
} from './migration';
import {
  EnqueueOptions,
  EnqueueResult,
  FlushOptions,
  FlushSummary,
  HydrationResult,
  PendingQueueOptions,
  PersistedQueueSnapshot,
  QueueEntry,
  QueueStorage,
  QuarantinedItem,
  PENDING_QUEUE_FORMAT,
  PENDING_QUEUE_STORAGE_KEY,
  PENDING_QUEUE_VERSION,
  QUARANTINE_STORAGE_KEY,
} from './types';

function readQuotaSnapshot(
  raw: string | null,
): PersistedQueueSnapshot['quota'] | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedQueueSnapshot>;
    return parsed.quota;
  } catch {
    return undefined;
  }
}

/**
 * Durable, ordered, idempotent pending-action queue.
 *
 * Guarantees for the delivery sign-off scenario:
 *  - every enqueued sign-off is persisted immediately and replayed FIFO once
 *    connectivity recovers (nothing is dropped when the network returns);
 *  - the same sign-off (same idempotency key / equal action already pending)
 *    is stored once, even when two surfaces dispatch it concurrently;
 *  - state survives the app being killed: rebuilding the queue over the same
 *    storage hydrates the pending sequence (and migrates the legacy id list);
 *  - rows that fail parsing/validation are moved to quarantine and never
 *    block the rows behind them;
 *  - each distinct sign-off consumes quota at most once and the flush stops
 *    when the budget is exhausted, leaving the remainder persisted.
 */
export class PendingQueue {
  private readonly storage: QueueStorage;

  private readonly storageKey: string;

  private readonly quarantineKey: string;

  private readonly nowFn: () => number;

  private readonly idGenerator: (seq: number) => string;

  private readonly legacyActionMapper?: PendingQueueOptions['legacyActionMapper'];

  private readonly configuredBudget: number;

  private entriesList: QueueEntry[] = [];

  private quarantinedList: QuarantinedItem[] = [];

  private ledger: QuotaLedger;

  private seqCounter = 0;

  private hydrated = false;

  private hydrationResult: HydrationResult | null = null;

  private persistError: string | null = null;

  private activeFlush: Promise<FlushSummary> | null = null;

  private needsRerun = false;

  constructor(options: PendingQueueOptions = {}) {
    this.storage = options.storage ?? new MemoryQueueStorage();
    this.storageKey = options.storageKey ?? PENDING_QUEUE_STORAGE_KEY;
    this.quarantineKey = options.quarantineKey ?? QUARANTINE_STORAGE_KEY;
    this.nowFn = options.now ?? (() => Date.now());
    this.idGenerator = options.idGenerator ?? ((seq: number) => `q-${seq}`);
    this.legacyActionMapper = options.legacyActionMapper;
    this.configuredBudget =
      typeof options.quotaBudget === 'number'
        ? options.quotaBudget
        : Number.POSITIVE_INFINITY;
    this.ledger = new QuotaLedger(this.configuredBudget);

    if (options.autoHydrate !== false) {
      this.hydrate();
    }
  }

  /** Load and migrate the persisted queue. Idempotent. */
  hydrate(): HydrationResult {
    if (this.hydrated && this.hydrationResult) {
      return this.hydrationResult;
    }

    const raw = this.storage.getItem(this.storageKey);
    const result = migrateStoredSnapshot(raw, {
      now: this.nowFn,
      legacyActionMapper: this.legacyActionMapper,
    });

    this.entriesList = result.entries;
    this.seqCounter = result.entries.reduce(
      (maxSeq, entry) => Math.max(maxSeq, entry.seq),
      0,
    );

    const quotaSnapshot = readQuotaSnapshot(raw);
    this.ledger = QuotaLedger.fromSnapshot(
      quotaSnapshot,
      this.configuredBudget,
    );

    this.quarantinedList = [
      ...this.readStoredQuarantine(),
      ...result.quarantined,
    ];

    this.hydrated = true;
    this.hydrationResult = result;
    // Rewrite the main blob as the cleaned v2 envelope and persist the
    // quarantined rows under their own key, so bad rows stay moved aside.
    this.persist();
    return result;
  }

  private ensureHydrated(): void {
    if (!this.hydrated) {
      this.hydrate();
    }
  }

  private readStoredQuarantine(): QuarantinedItem[] {
    const raw = this.storage.getItem(this.quarantineKey);
    if (!raw) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? (parsed.filter(
            (item): item is QuarantinedItem =>
              typeof item === 'object' && item !== null && 'reason' in item,
          ) as QuarantinedItem[])
        : [];
    } catch {
      return [];
    }
  }

  /**
   * Enqueue a sign-off. Duplicate sign-offs (same idempotency key or deeply
   * equal action already pending) are ignored and reported as duplicated.
   */
  enqueue(action: EnqueuedAction, options: EnqueueOptions = {}): EnqueueResult {
    this.ensureHydrated();

    const key = resolveSigningKey(action, options.dedupeKey);
    const sameKey = this.entriesList.find(entry => entry.key === key);
    if (sameKey) {
      return { entry: sameKey, duplicated: true };
    }
    if (typeof action === 'object' && action !== null) {
      const sameContent = this.entriesList.find(entry =>
        isEqual(entry.action, action),
      );
      if (sameContent) {
        return { entry: sameContent, duplicated: true };
      }
    }

    this.seqCounter += 1;
    const seq = this.seqCounter;
    const station = resolveStation(action, {
      stationId: options.stationId,
      stationName: options.stationName,
    });
    const entry: QueueEntry = {
      id: this.idGenerator(seq),
      key,
      seq,
      action,
      stationId: station.stationId,
      stationName: station.stationName,
      createdAt: this.nowFn(),
      quotaReserved: false,
    };

    this.entriesList.push(entry);
    this.persist();
    return { entry, duplicated: false };
  }

  /** Ordered pending entries (FIFO). */
  getEntries(): QueueEntry[] {
    return this.entriesList.slice();
  }

  /** Ordered raw actions ready to be replayed. */
  getPendingActions(): EnqueuedAction[] {
    return this.entriesList.map(entry => entry.action);
  }

  get size(): number {
    return this.entriesList.length;
  }

  getQuarantine(): QuarantinedItem[] {
    return this.quarantinedList.slice();
  }

  getQuotaState(): {
    budget: number;
    used: number;
    remaining: number;
    reservedKeys: string[];
  } {
    return {
      budget: this.ledger.budget,
      used: this.ledger.used,
      remaining: this.ledger.remaining,
      reservedKeys: this.ledger.keys(),
    };
  }

  setBudget(budget: number): void {
    this.ledger.setBudget(budget);
    this.persist();
  }

  clearQuarantine(): void {
    this.quarantinedList = [];
    this.storage.removeItem(this.quarantineKey);
    this.persist();
  }

  /** Drop every pending row, quarantine and quota usage (test helper). */
  reset(): void {
    this.entriesList = [];
    this.quarantinedList = [];
    this.seqCounter = 0;
    this.ledger = new QuotaLedger(this.configuredBudget);
    this.needsRerun = false;
    this.persist();
    this.storage.removeItem(this.quarantineKey);
  }

  getLastPersistError(): string | null {
    return this.persistError;
  }

  toSnapshot(): PersistedQueueSnapshot {
    const entries = this.entriesList
      .map(serializeEntry)
      .filter(
        (entry): entry is NonNullable<ReturnType<typeof serializeEntry>> =>
          entry !== null,
      );
    return {
      format: PENDING_QUEUE_FORMAT,
      version: PENDING_QUEUE_VERSION,
      updatedAt: this.nowFn(),
      seq: this.seqCounter,
      entries,
      quota: this.ledger.toSnapshot(),
    };
  }

  private persist(): void {
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.toSnapshot()));
      this.storage.setItem(
        this.quarantineKey,
        JSON.stringify(this.quarantinedList),
      );
      this.persistError = null;
    } catch (error) {
      this.persistError =
        error instanceof Error ? error.message : String(error);
    }
  }

  private moveToQuarantine(
    entry: QueueEntry,
    reason: string,
    raw?: unknown,
  ): void {
    const index = this.entriesList.findIndex(
      candidate => candidate.id === entry.id,
    );
    if (index >= 0) {
      this.entriesList.splice(index, 1);
    }
    this.quarantinedList.push({
      id: `quarantine-${this.quarantinedList.length + 1}-${this.nowFn()}`,
      reason,
      raw: raw ?? entry.action,
      at: this.nowFn(),
      seq: entry.seq,
    });
    this.persist();
  }

  /**
   * Release pending actions in FIFO order.
   *
   * A single flush loop is allowed at a time: a recovery event arriving while
   * a flush is running schedules one catch-up pass instead of starting a
   * parallel loop that could replay the same sign-offs twice.
   */
  flush(options: FlushOptions): Promise<FlushSummary> {
    if (this.activeFlush) {
      this.needsRerun = true;
      return this.activeFlush;
    }
    const promise = this.runFlush(options).then(
      summary => {
        this.activeFlush = null;
        return summary;
      },
      (error: unknown) => {
        this.activeFlush = null;
        throw error;
      },
    );
    this.activeFlush = promise;
    return promise;
  }

  private async runFlush(options: FlushOptions): Promise<FlushSummary> {
    const delay = options.delay ?? 0;
    const waitFn = options.waitFn ?? wait;
    let dispatched = 0;
    let quarantined = 0;
    let stopReason: FlushSummary['stoppedReason'] = 'drained';

    do {
      this.needsRerun = false;

      // Always consume the live head: rows removed by earlier passes (or by
      // external dismissal) shift the array, and rows enqueued while flushing
      // are reached without skipping anything.
      while (this.entriesList.length > 0) {
        const entry = this.entriesList[0];

        if (options.canContinue && !options.canContinue()) {
          stopReason = 'not-ready';
          break;
        }

        if (
          typeof entry.action !== 'object' &&
          typeof entry.action !== 'function'
        ) {
          this.moveToQuarantine(entry, 'unsupported-action');
          quarantined += 1;
        } else if (!this.ledger.reserve(entry.key)) {
          // Quota is reserved per unique signing key, so retries and
          // catch-up passes never charge the same sign-off twice.
          stopReason = 'budget-exhausted';
          break;
        } else {
          entry.quotaReserved = true;
          let dispatchFailed = false;
          try {
            options.dispatch(entry.action);
          } catch (error) {
            dispatchFailed = true;
            this.moveToQuarantine(
              entry,
              'dispatch-failed',
              error instanceof Error ? error.message : String(error),
            );
            quarantined += 1;
          }

          if (!dispatchFailed) {
            this.entriesList.shift();
            dispatched += 1;
            this.persist();

            if (delay > 0) {
              // eslint-disable-next-line no-await-in-loop
              await waitFn(delay);
            }
          }
        }
      }
    } while (this.needsRerun);

    return {
      dispatched,
      remaining: this.entriesList.length,
      quarantined,
      stoppedReason: this.entriesList.length === 0 ? 'drained' : stopReason,
    };
  }
}

let sharedQueue: PendingQueue | null = null;

/**
 * Process-wide shared queue so every screen / middleware instance in the app
 * talks to the same pending sequence (two surfaces, one queue).
 */
export function getSharedPendingQueue(
  options?: PendingQueueOptions,
): PendingQueue {
  if (!sharedQueue) {
    sharedQueue = new PendingQueue(options);
  }
  return sharedQueue;
}

/** Forget the shared singleton (tests / app teardown). */
export function resetSharedPendingQueue(): void {
  if (sharedQueue) {
    sharedQueue.reset();
  }
  sharedQueue = null;
}
