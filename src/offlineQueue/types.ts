import { AnyAction } from 'redux';
import { EnqueuedAction } from '../types';

/**
 * Storage key of the v2 durable pending queue envelope.
 * The previous (v1) format only stored a flat sequence of action ids.
 */
export const PENDING_QUEUE_STORAGE_KEY =
  '@@react-native-offline/pending-queue/v2';

/** Storage key holding entries that could not be parsed or validated. */
export const QUARANTINE_STORAGE_KEY =
  '@@react-native-offline/pending-queue/quarantine';

export const PENDING_QUEUE_FORMAT = 'react-native-offline/pending-queue';
export const PENDING_QUEUE_VERSION = 2;

/**
 * Sign-offs without a station are attributed to the headquarters.
 * 没有站点的签收，默认算总部。
 */
export const DEFAULT_STATION_ID = 'HQ';
export const DEFAULT_STATION_NAME = '总部';

export type QueueStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export interface QueueEntry {
  /** Internal unique id of the queue row. */
  id: string;
  /**
   * Idempotency key of the sign-off. The same key is enqueued at most once
   * and consumes the quota at most once.
   */
  key: string;
  /** Monotonic arrival sequence; replay always follows this order. */
  seq: number;
  /** Original Redux action (or thunk) to replay. */
  action: EnqueuedAction;
  stationId: string;
  stationName?: string;
  createdAt: number;
  /** Whether the quota slot for this key has already been reserved. */
  quotaReserved: boolean;
  /** True when the row was reconstructed from a legacy action-id sequence. */
  migrated?: boolean;
}

export type QuarantineReason =
  | 'unparseable-blob'
  | 'invalid-entry'
  | 'unsupported-action'
  | 'dispatch-failed';

export interface QuarantinedItem {
  id: string;
  reason: QuarantineReason | string;
  /** The broken raw record that was moved aside. */
  raw: unknown;
  at: number;
  seq?: number;
}

export interface QuotaSnapshot {
  /** null means unlimited budget. */
  budget: number | null;
  reservedKeys: string[];
}

/** JSON-safe representation of a queue row persisted to storage. */
export interface SerializedQueueEntry {
  id: string;
  key: string;
  seq: number;
  stationId: string;
  stationName?: string;
  createdAt: number;
  quotaReserved: boolean;
  migrated?: boolean;
  action: AnyAction;
}

export interface PersistedQueueSnapshot {
  format: typeof PENDING_QUEUE_FORMAT;
  version: typeof PENDING_QUEUE_VERSION;
  updatedAt: number;
  seq: number;
  entries: SerializedQueueEntry[];
  quota: QuotaSnapshot;
}

export interface HydrationResult {
  entries: QueueEntry[];
  quarantined: QuarantinedItem[];
  migratedCount: number;
  legacyDetected: boolean;
}

export type FlushStopReason = 'drained' | 'not-ready' | 'budget-exhausted';

export interface FlushSummary {
  dispatched: number;
  remaining: number;
  quarantined: number;
  stoppedReason: FlushStopReason;
}

export interface PendingQueueOptions {
  /** Synchronous key/value storage. Defaults to an in-memory map. */
  storage?: QueueStorage;
  storageKey?: string;
  quarantineKey?: string;
  /** Adapter reconstructing a replayable action from a legacy action id. */
  legacyActionMapper?: (id: string, index: number) => EnqueuedAction;
  /**
   * Maximum number of distinct sign-offs that may be released.
   * Omitted (or Infinity) means no budget limit.
   */
  quotaBudget?: number;
  now?: () => number;
  idGenerator?: (seq: number) => string;
  /** Hydrate from storage in the constructor. Defaults to true. */
  autoHydrate?: boolean;
}

export interface EnqueueOptions {
  /** Explicit idempotency key; overrides automatic derivation. */
  dedupeKey?: string;
  stationId?: string;
  stationName?: string;
}

export interface EnqueueResult {
  entry: QueueEntry;
  duplicated: boolean;
}

export interface FlushOptions {
  /** Receives each pending action in FIFO order (the caller wraps remove/dispatch). */
  dispatch: (action: EnqueuedAction) => void;
  /** Throttle between two releases, in ms. Defaults to 0. */
  delay?: number;
  /**
   * Gate checked before every release. Return false to pause the flush
   * (offline again, queue semaphore red, custom selector...).
   */
  canContinue?: () => boolean;
  /** Injectable wait (tests use fake/zero delays). */
  waitFn?: (ms: number) => Promise<void>;
}
