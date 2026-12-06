import {
  PendingQueue,
  MemoryQueueStorage,
  AsyncQueueStorage,
  QuotaLedger,
  migrateStoredSnapshot,
  getSharedPendingQueue,
  resetSharedPendingQueue,
  DEFAULT_STATION_ID,
  DEFAULT_STATION_NAME,
  PENDING_QUEUE_STORAGE_KEY,
  QUARANTINE_STORAGE_KEY,
} from '../src/offlineQueue';
import { EnqueuedAction } from '../src/types';

const signAction = (
  orderId: string,
  extra: Record<string, unknown> = {},
): EnqueuedAction => ({
  type: 'SIGN_ORDER_REQUEST',
  payload: { orderId, ...extra },
  meta: { retry: true },
});

const orderIds = (actions: EnqueuedAction[]): string[] =>
  actions.map(
    action => (action as { payload: { orderId: string } }).payload.orderId,
  );

describe('PendingQueue: durable FIFO replay', () => {
  it('keeps all 23 sign-offs and replays them in arrival order exactly once', async () => {
    const storage = new MemoryQueueStorage();
    const queue = new PendingQueue({ storage });
    const actions = Array.from({ length: 23 }, (_, index) =>
      signAction(`ORD-${String(index + 1).padStart(2, '0')}`),
    );

    actions.forEach(action => {
      const result = queue.enqueue(action);
      expect(result.duplicated).toBe(false);
    });
    expect(queue.size).toBe(23);

    const persisted = JSON.parse(
      storage.getItem(PENDING_QUEUE_STORAGE_KEY) as string,
    ) as { entries: Array<{ key: string }> };
    expect(persisted.entries).toHaveLength(23);
    expect(persisted.entries.map(entry => entry.key)).toEqual(
      actions.map(
        action => `SIGN_ORDER_REQUEST::${(action as any).payload.orderId}`,
      ),
    );

    const dispatched: EnqueuedAction[] = [];
    const summary = await queue.flush({
      dispatch: action => dispatched.push(action),
      delay: 0,
    });

    expect(summary).toEqual({
      dispatched: 23,
      remaining: 0,
      quarantined: 0,
      stoppedReason: 'drained',
    });
    expect(orderIds(dispatched)).toEqual(
      Array.from(
        { length: 23 },
        (_, index) => `ORD-${String(index + 1).padStart(2, '0')}`,
      ),
    );
    expect(dispatched).toEqual(actions);
    expect(queue.size).toBe(0);
    expect(
      JSON.parse(storage.getItem(PENDING_QUEUE_STORAGE_KEY) as string).entries,
    ).toEqual([]);

    const secondPass = jest.fn();
    await queue.flush({ dispatch: secondPass, delay: 0 });
    expect(secondPass).not.toHaveBeenCalled();
  });

  it('stops when connectivity is lost mid-flight and resumes the remaining head', async () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    ['A', 'B', 'C', 'D', 'E'].forEach(id => queue.enqueue(signAction(id)));

    let online = true;
    const firstDispatch = jest.fn((action: EnqueuedAction) => {
      if ((action as any).payload.orderId === 'A') {
        online = false;
      }
    });

    const firstSummary = await queue.flush({
      dispatch: firstDispatch,
      delay: 0,
      canContinue: () => online,
    });
    expect(firstSummary.stoppedReason).toBe('not-ready');
    expect(firstSummary.dispatched).toBe(1);
    expect(queue.size).toBe(4);
    expect(orderIds(queue.getPendingActions())[0]).toBe('B');

    online = true;
    const secondDispatch = jest.fn();
    const secondSummary = await queue.flush({
      dispatch: secondDispatch,
      delay: 0,
    });
    expect(secondSummary.dispatched).toBe(4);
    expect(
      orderIds(
        secondDispatch.mock.calls.map(call => call[0] as EnqueuedAction),
      ),
    ).toEqual(['B', 'C', 'D', 'E']);
  });

  it('coalesces overlapping flush calls into one catch-up loop', async () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    queue.enqueue(signAction('X1'));
    queue.enqueue(signAction('X2'));

    const dispatch = jest.fn();
    const first = queue.flush({ dispatch, delay: 20 });
    // A recovery event arrives while the first loop is throttling.
    const second = queue.flush({ dispatch, delay: 20 });
    expect(second).toBe(first);
    await Promise.all([first, second]);

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(
      orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['X1', 'X2']);
  });
});

describe('PendingQueue: one shared queue and one sign-off counted once', () => {
  it('deduplicates the same sign-off dispatched from two surfaces', () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    const firstAction = signAction('DUP-1', { stationId: 'ST-01' });
    const secondSurfaceCopy = signAction('DUP-1', { stationId: 'ST-01' });

    const firstResult = queue.enqueue(firstAction);
    const secondResult = queue.enqueue(secondSurfaceCopy);

    expect(firstResult.duplicated).toBe(false);
    expect(secondResult.duplicated).toBe(true);
    expect(secondResult.entry).toBe(firstResult.entry);
    expect(queue.size).toBe(1);
    expect(queue.getEntries()[0].stationId).toBe('ST-01');
  });

  it('deduplicates by explicit idempotency key even when payloads differ', async () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    queue.enqueue(signAction('ORDER-A'), { dedupeKey: 'SAME-SIGN' });
    const duplicate = queue.enqueue(signAction('ORDER-B'), {
      dedupeKey: 'SAME-SIGN',
    });
    expect(duplicate.duplicated).toBe(true);
    expect(queue.size).toBe(1);

    const dispatch = jest.fn();
    await queue.flush({ dispatch, delay: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect((dispatch.mock.calls[0][0] as any).payload.orderId).toBe('ORDER-A');
  });

  it('exposes a process-wide shared singleton for every surface', () => {
    resetSharedPendingQueue();
    const first = getSharedPendingQueue();
    const second = getSharedPendingQueue();
    expect(first).toBe(second);

    first.enqueue(signAction('SHARED-1'));
    expect(second.size).toBe(1);

    resetSharedPendingQueue();
    expect(getSharedPendingQueue()).not.toBe(first);
  });
});

describe('PendingQueue: survival across app kill', () => {
  it('restores the full ordered sequence and station defaults from storage', () => {
    const storage = new MemoryQueueStorage();
    const beforeKill = new PendingQueue({ storage, quotaBudget: 100 });
    const orders = Array.from(
      { length: 23 },
      (_, index) => `KILL-${index + 1}`,
    );
    orders.forEach((id, index) => {
      beforeKill.enqueue(
        signAction(id, index < 20 ? { stationId: `ST-${index + 1}` } : {}),
      );
    });
    expect(storage.getItem(PENDING_QUEUE_STORAGE_KEY)).toContain('KILL-23');

    // The app process is killed: a brand new queue over the same storage
    // is what the relaunched app constructs.
    const afterRelaunch = new PendingQueue({ storage, quotaBudget: 100 });

    expect(afterRelaunch.size).toBe(23);
    expect(afterRelaunch.getEntries().map(entry => entry.seq)).toEqual(
      orders.map((_, index) => index + 1),
    );
    const entries = afterRelaunch.getEntries();
    expect(entries[0].stationId).toBe('ST-1');
    expect(entries[19].stationId).toBe('ST-20');
    expect(entries[20].stationId).toBe(DEFAULT_STATION_ID);
    expect(entries[20].stationName).toBe(DEFAULT_STATION_NAME);
    expect(entries[22].stationId).toBe(DEFAULT_STATION_ID);

    const dispatch = jest.fn();
    return afterRelaunch.flush({ dispatch, delay: 0 }).then(summary => {
      expect(summary.dispatched).toBe(23);
      expect(
        orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
      ).toEqual(orders);
    });
  });
});

describe('PendingQueue: legacy action-id notation', () => {
  it('reads a legacy JSON array of action ids and defaults missing stations to HQ', async () => {
    const storage = new MemoryQueueStorage({
      [PENDING_QUEUE_STORAGE_KEY]: JSON.stringify([
        'SIGN-1001',
        'SIGN-1002',
        'SIGN-1003',
      ]),
    });
    const queue = new PendingQueue({ storage });
    const hydration = migrateStoredSnapshot(
      JSON.stringify(['SIGN-1001', 'SIGN-1002', 'SIGN-1003']),
    );

    expect(hydration.legacyDetected).toBe(true);
    expect(hydration.migratedCount).toBe(3);
    expect(queue.size).toBe(3);
    const entries = queue.getEntries();
    expect(entries.map(entry => entry.migrated)).toEqual([true, true, true]);
    expect(entries.map(entry => entry.stationId)).toEqual([
      DEFAULT_STATION_ID,
      DEFAULT_STATION_ID,
      DEFAULT_STATION_ID,
    ]);
    expect(entries.map(entry => entry.stationName)).toEqual([
      DEFAULT_STATION_NAME,
      DEFAULT_STATION_NAME,
      DEFAULT_STATION_NAME,
    ]);
    expect(
      entries.map(entry => (entry.action as { type: string }).type),
    ).toEqual(['SIGN-1001', 'SIGN-1002', 'SIGN-1003']);

    const dispatch = jest.fn();
    await queue.flush({ dispatch, delay: 0 });
    expect(
      dispatch.mock.calls.map(call => (call[0] as { type: string }).type),
    ).toEqual(['SIGN-1001', 'SIGN-1002', 'SIGN-1003']);
  });

  it('reads delimiter-separated text and numeric id sequences', () => {
    const textResult = migrateStoredSnapshot(
      'SIGN_A,SIGN_B，SIGN_C\nSIGN_D、SIGN_E',
    );
    expect(textResult.legacyDetected).toBe(true);
    expect(textResult.entries.map(entry => entry.key)).toEqual([
      'legacy:SIGN_A',
      'legacy:SIGN_B',
      'legacy:SIGN_C',
      'legacy:SIGN_D',
      'legacy:SIGN_E',
    ]);

    const numericResult = migrateStoredSnapshot(JSON.stringify([101, 102]));
    expect(
      numericResult.entries.map(
        entry => (entry.action as { type: string }).type,
      ),
    ).toEqual(['101', '102']);
    expect(numericResult.entries[0].stationId).toBe(DEFAULT_STATION_ID);
  });

  it('supports a mapper that reconstructs full sign-off actions from legacy ids', async () => {
    const storage = new MemoryQueueStorage({
      [PENDING_QUEUE_STORAGE_KEY]: JSON.stringify(['ORDER-9', 'ORDER-10']),
    });
    const queue = new PendingQueue({
      storage,
      legacyActionMapper: id => signAction(id),
    });

    const dispatch = jest.fn();
    await queue.flush({ dispatch, delay: 0 });
    expect(
      orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['ORDER-9', 'ORDER-10']);
  });
});

describe('PendingQueue: corrupt rows are quarantined, never blocking', () => {
  it('moves one broken entry aside and still replays the valid rows in order', async () => {
    const envelope = {
      format: 'react-native-offline/pending-queue',
      version: 2,
      seq: 3,
      updatedAt: 1,
      quota: { budget: null, reservedKeys: [] },
      entries: [
        {
          id: 'good-1',
          key: 'SIGN_ORDER_REQUEST::O1',
          seq: 1,
          stationId: 'ST-1',
          createdAt: 1,
          quotaReserved: false,
          action: signAction('O1', { stationId: 'ST-1' }),
        },
        {
          id: 'bad-row',
          key: 'broken',
          seq: 2,
          stationId: 'HQ',
          createdAt: 2,
          quotaReserved: false,
          action: null,
        },
        {
          id: 'good-2',
          key: 'SIGN_ORDER_REQUEST::O2',
          seq: 3,
          stationId: 'ST-2',
          createdAt: 3,
          quotaReserved: false,
          action: signAction('O2', { stationId: 'ST-2' }),
        },
      ],
    };
    const storage = new MemoryQueueStorage({
      [PENDING_QUEUE_STORAGE_KEY]: JSON.stringify(envelope),
    });
    const queue = new PendingQueue({ storage });

    expect(queue.size).toBe(2);
    expect(orderIds(queue.getPendingActions())).toEqual(['O1', 'O2']);
    const quarantine = queue.getQuarantine();
    expect(quarantine).toHaveLength(1);
    expect(quarantine[0].reason).toBe('invalid-entry');
    expect((quarantine[0].raw as { id: string }).id).toBe('bad-row');
    expect(storage.getItem(QUARANTINE_STORAGE_KEY)).toContain('bad-row');

    const rewritten = JSON.parse(
      storage.getItem(PENDING_QUEUE_STORAGE_KEY) as string,
    ) as { entries: Array<{ id: string; action: unknown }> };
    expect(rewritten.entries.map(entry => entry.id)).toEqual([
      'good-1',
      'good-2',
    ]);
    expect(rewritten.entries.every(entry => entry.action !== null)).toBe(true);

    const dispatch = jest.fn();
    const summary = await queue.flush({ dispatch, delay: 0 });
    expect(summary.dispatched).toBe(2);
    expect(summary.quarantined).toBe(0);
    expect(
      orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['O1', 'O2']);
  });

  it('quarantines an entirely unreadable blob and starts with an empty queue', async () => {
    const storage = new MemoryQueueStorage({
      [PENDING_QUEUE_STORAGE_KEY]: '{this is not valid json',
    });
    const queue = new PendingQueue({ storage });

    expect(queue.size).toBe(0);
    expect(queue.getQuarantine()).toHaveLength(1);
    expect(queue.getQuarantine()[0].reason).toBe('unparseable-blob');

    const dispatch = jest.fn();
    const summary = await queue.flush({ dispatch, delay: 0 });
    expect(summary).toMatchObject({ dispatched: 0, remaining: 0 });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('isolates an action whose dispatch throws so successors still go out', async () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    queue.enqueue(signAction('BEFORE'));
    queue.enqueue({ type: 'SIGN_ORDER_REQUEST', payload: { orderId: 'BOOM' } });
    queue.enqueue(signAction('AFTER'));

    const dispatch = jest.fn((action: EnqueuedAction) => {
      if ((action as any).payload?.orderId === 'BOOM') {
        throw new Error('downstream exploded');
      }
    });

    const summary = await queue.flush({ dispatch, delay: 0 });
    expect(summary.dispatched).toBe(2);
    expect(summary.quarantined).toBe(1);
    expect(queue.size).toBe(0);
    expect(queue.getQuarantine()[0].reason).toBe('dispatch-failed');
    const sentIds = dispatch.mock.calls
      .map(call => call[0] as EnqueuedAction)
      .map(action => (action as any).payload?.orderId)
      .filter(id => id !== 'BOOM');
    expect(sentIds).toEqual(['BEFORE', 'AFTER']);
  });
});

describe('PendingQueue: quota budget', () => {
  it('charges each sign-off once and stops when the budget is exhausted', async () => {
    const storage = new MemoryQueueStorage();
    const queue = new PendingQueue({ storage, quotaBudget: 5 });
    for (let index = 1; index <= 23; index += 1) {
      queue.enqueue(signAction(`BUD-${index}`));
    }

    const firstDispatch = jest.fn();
    const first = await queue.flush({ dispatch: firstDispatch, delay: 0 });
    expect(first).toMatchObject({
      dispatched: 5,
      remaining: 18,
      stoppedReason: 'budget-exhausted',
    });
    expect(
      orderIds(firstDispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['BUD-1', 'BUD-2', 'BUD-3', 'BUD-4', 'BUD-5']);
    expect(queue.getQuotaState()).toMatchObject({
      budget: 5,
      used: 5,
      remaining: 0,
    });
    expect(orderIds(queue.getPendingActions())[0]).toBe('BUD-6');

    const blockedDispatch = jest.fn();
    await queue.flush({ dispatch: blockedDispatch, delay: 0 });
    expect(blockedDispatch).not.toHaveBeenCalled();

    queue.setBudget(23);
    const secondDispatch = jest.fn();
    const second = await queue.flush({ dispatch: secondDispatch, delay: 0 });
    expect(second).toMatchObject({
      dispatched: 18,
      remaining: 0,
      stoppedReason: 'drained',
    });
    expect(
      orderIds(
        secondDispatch.mock.calls.map(call => call[0] as EnqueuedAction),
      ),
    ).toEqual(Array.from({ length: 18 }, (_, index) => `BUD-${index + 6}`));
    expect(queue.getQuotaState().used).toBe(23);
    expect(queue.getQuotaState().remaining).toBe(0);
  });

  it('does not charge quota twice for a duplicated sign-off', async () => {
    const queue = new PendingQueue({
      storage: new MemoryQueueStorage(),
      quotaBudget: 1,
    });
    queue.enqueue(signAction('ONCE'));
    const duplicate = queue.enqueue(signAction('ONCE'));
    expect(duplicate.duplicated).toBe(true);

    const dispatch = jest.fn();
    await queue.flush({ dispatch, delay: 0 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(queue.getQuotaState().used).toBe(1);
  });

  it('restores consumed quota across a kill and keeps the budget gate', async () => {
    const storage = new MemoryQueueStorage();
    const firstRun = new PendingQueue({ storage, quotaBudget: 3 });
    ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'].forEach(id =>
      firstRun.enqueue(signAction(id)),
    );
    await firstRun.flush({ dispatch: jest.fn(), delay: 0 });
    expect(firstRun.getQuotaState().used).toBe(3);

    const relaunched = new PendingQueue({ storage, quotaBudget: 3 });
    expect(relaunched.getQuotaState().used).toBe(3);
    const blocked = jest.fn();
    const blockedSummary = await relaunched.flush({
      dispatch: blocked,
      delay: 0,
    });
    expect(blockedSummary.stoppedReason).toBe('budget-exhausted');
    expect(blocked).not.toHaveBeenCalled();

    relaunched.setBudget(5);
    const dispatch = jest.fn();
    const summary = await relaunched.flush({ dispatch, delay: 0 });
    expect(summary.dispatched).toBe(2);
    expect(
      orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['Q4', 'Q5']);
    expect(relaunched.getQuotaState().used).toBe(5);
  });

  it('models an unlimited ledger by default', () => {
    const ledger = new QuotaLedger();
    expect(ledger.remaining).toBe(Number.POSITIVE_INFINITY);
    expect(ledger.reserve('any-key')).toBe(true);
    expect(ledger.used).toBe(1);
  });
});

describe('AsyncQueueStorage (React Native AsyncStorage bridge)', () => {
  it('warms from async storage and survives a relaunch through the same backend', async () => {
    const backend = new Map<string, string>();
    const setItemCalls: Array<[string, string]> = [];
    const asyncStorage = {
      getItem: async (key: string): Promise<string | null> =>
        backend.has(key) ? (backend.get(key) as string) : null,
      setItem: async (key: string, value: string): Promise<void> => {
        backend.set(key, value);
        setItemCalls.push([key, value]);
      },
      removeItem: async (key: string): Promise<void> => {
        backend.delete(key);
      },
    };

    const storage = new AsyncQueueStorage(asyncStorage);
    await storage.warm([PENDING_QUEUE_STORAGE_KEY, QUARANTINE_STORAGE_KEY]);

    const queue = new PendingQueue({ storage, quotaBudget: 10 });
    queue.enqueue(signAction('ASYNC-1'));

    expect(
      setItemCalls.some(([key]) => key === PENDING_QUEUE_STORAGE_KEY),
    ).toBe(true);
    expect(backend.get(PENDING_QUEUE_STORAGE_KEY)).toContain('ASYNC-1');

    // App killed and relaunched: a fresh adapter warms from the same
    // AsyncStorage backend before the queue is constructed.
    const relaunchedStorage = new AsyncQueueStorage(asyncStorage);
    await relaunchedStorage.warm([
      PENDING_QUEUE_STORAGE_KEY,
      QUARANTINE_STORAGE_KEY,
    ]);
    const relaunched = new PendingQueue({
      storage: relaunchedStorage,
      quotaBudget: 10,
    });
    expect(relaunched.size).toBe(1);
    expect(relaunched.getEntries()[0].stationId).toBe(DEFAULT_STATION_ID);

    const dispatch = jest.fn();
    const summary = await relaunched.flush({ dispatch, delay: 0 });
    expect(summary.dispatched).toBe(1);
    expect(
      orderIds(dispatch.mock.calls.map(call => call[0] as EnqueuedAction)),
    ).toEqual(['ASYNC-1']);
  });
});
