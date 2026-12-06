import {
  AnyAction,
  applyMiddleware,
  combineReducers,
  createStore,
  Middleware,
  Store,
} from 'redux';
import createNetworkMiddleware from '../src/redux/createNetworkMiddleware';
import createReducer from '../src/redux/createReducer';
import * as actionCreators from '../src/redux/actionCreators';
import wait from '../src/utils/wait';
import { NetworkState } from '../src/types';
import {
  PendingQueue,
  MemoryQueueStorage,
  PENDING_QUEUE_STORAGE_KEY,
} from '../src/offlineQueue';

type RootState = { network: NetworkState };

const signAction = (
  orderId: string,
  extra: Record<string, unknown> = {},
): AnyAction => ({
  type: 'SIGN_ORDER_REQUEST',
  payload: { orderId, ...extra },
  meta: { retry: true },
});

const orderIdsOf = (actions: AnyAction[]): string[] =>
  actions
    .filter(action => action.type === 'SIGN_ORDER_REQUEST')
    .map(action => (action.payload as { orderId: string }).orderId);

type Harness = {
  store: Store<RootState, AnyAction>;
  recorded: AnyAction[];
  queue: PendingQueue;
};

function createHarness(queue: PendingQueue): Harness {
  const recorded: AnyAction[] = [];
  const recorder: Middleware<{}, RootState> = () => next => action => {
    recorded.push(action as AnyAction);
    return next(action);
  };
  const networkMiddleware = createNetworkMiddleware({
    offlineQueue: queue,
    queueReleaseThrottle: 0,
    regexActionType: /SIGN_ORDER_REQUEST|FETCH.*REQUEST/,
  });
  const rootReducer = combineReducers<RootState>({
    network: createReducer(),
  });
  const store = createStore(
    rootReducer,
    applyMiddleware(networkMiddleware, recorder),
  );
  return { store, recorded, queue };
}

const goOffline = async (store: Store<RootState, AnyAction>) => {
  store.dispatch(actionCreators.connectionChange(false));
  await wait(0);
};

const goOnlineAndFlush = async (store: Store<RootState, AnyAction>) => {
  store.dispatch(actionCreators.connectionChange(true));
  await wait(30);
};

describe('createNetworkMiddleware with the durable PendingQueue', () => {
  it('queues 23 sign-offs offline, survives an app kill, and replays all in order', async () => {
    const storage = new MemoryQueueStorage();
    const queueBeforeKill = new PendingQueue({ storage, quotaBudget: 100 });
    const firstRun = createHarness(queueBeforeKill);

    await goOffline(firstRun.store);
    const orders = Array.from(
      { length: 23 },
      (_, index) => `DEL-${String(index + 1).padStart(2, '0')}`,
    );
    orders.forEach(orderId => firstRun.store.dispatch(signAction(orderId)));

    expect(queueBeforeKill.size).toBe(23);
    const persisted = JSON.parse(
      storage.getItem(PENDING_QUEUE_STORAGE_KEY) as string,
    ) as { entries: unknown[] };
    expect(persisted.entries).toHaveLength(23);

    // The system kills the App: the next launch builds a fresh queue and
    // store from the same durable storage.
    const queueAfterRelaunch = new PendingQueue({ storage, quotaBudget: 100 });
    const secondRun = createHarness(queueAfterRelaunch);

    await goOffline(secondRun.store);
    await goOnlineAndFlush(secondRun.store);

    expect(orderIdsOf(secondRun.recorded)).toEqual(orders);
    expect(orderIdsOf(secondRun.recorded)).toHaveLength(23);
    expect(queueAfterRelaunch.size).toBe(0);
    expect(secondRun.store.getState().network.actionQueue).toEqual([]);
  });

  it('collapses the same sign-off dispatched from two surfaces into one send', async () => {
    const queue = new PendingQueue({ storage: new MemoryQueueStorage() });
    const harness = createHarness(queue);

    await goOffline(harness.store);
    const signOff = signAction('SAME-ORDER-001');
    harness.store.dispatch(signOff);
    // Second open screen dispatches the identical signing for the same order.
    harness.store.dispatch({ ...signOff });

    expect(queue.size).toBe(1);

    await goOnlineAndFlush(harness.store);

    expect(orderIdsOf(harness.recorded)).toEqual(['SAME-ORDER-001']);
    expect(queue.size).toBe(0);
    expect(harness.store.getState().network.actionQueue).toEqual([]);
  });

  it('shares one queue across two middleware instances/screens and sends once', async () => {
    const sharedQueue = new PendingQueue({ storage: new MemoryQueueStorage() });
    const screenA = createHarness(sharedQueue);
    const screenB = createHarness(sharedQueue);

    await goOffline(screenA.store);
    await goOffline(screenB.store);

    const signOff = signAction('SHARED-SIGN-9');
    screenA.store.dispatch(signOff);
    screenB.store.dispatch({ ...signOff });

    expect(sharedQueue.size).toBe(1);

    await goOnlineAndFlush(screenA.store);

    expect(orderIdsOf(screenA.recorded)).toEqual(['SHARED-SIGN-9']);
    expect(orderIdsOf(screenB.recorded)).toEqual([]);
    expect(sharedQueue.size).toBe(0);
  });

  it('stops at the quota budget and resumes in order after the budget is refilled', async () => {
    const storage = new MemoryQueueStorage();
    const queue = new PendingQueue({ storage, quotaBudget: 5 });
    const harness = createHarness(queue);

    await goOffline(harness.store);
    for (let index = 1; index <= 23; index += 1) {
      harness.store.dispatch(signAction(`QUOTA-${index}`));
    }

    await goOnlineAndFlush(harness.store);

    expect(orderIdsOf(harness.recorded)).toEqual([
      'QUOTA-1',
      'QUOTA-2',
      'QUOTA-3',
      'QUOTA-4',
      'QUOTA-5',
    ]);
    expect(queue.size).toBe(18);
    expect(queue.getQuotaState().remaining).toBe(0);
    expect(harness.store.getState().network.actionQueue).toHaveLength(18);

    // Budget is replenished and the network flaps again, triggering another
    // release pass through the same middleware.
    queue.setBudget(23);
    await goOffline(harness.store);
    await goOnlineAndFlush(harness.store);

    expect(orderIdsOf(harness.recorded)).toEqual(
      Array.from({ length: 23 }, (_, index) => `QUOTA-${index + 1}`),
    );
    expect(queue.size).toBe(0);
    expect(queue.getQuotaState().used).toBe(23);
    expect(harness.store.getState().network.actionQueue).toEqual([]);
  });

  it('replays migrated legacy action ids through the middleware on recovery', async () => {
    const legacyIds = ['LEGACY-1', 'LEGACY-2', 'LEGACY-3'];
    const storage = new MemoryQueueStorage({
      [PENDING_QUEUE_STORAGE_KEY]: JSON.stringify(legacyIds),
    });
    const queue = new PendingQueue({ storage });
    const harness = createHarness(queue);

    await goOffline(harness.store);
    await goOnlineAndFlush(harness.store);

    const replayedTypes = harness.recorded
      .filter(action => legacyIds.includes(action.type))
      .map(action => action.type);
    expect(replayedTypes).toEqual(legacyIds);
    expect(queue.size).toBe(0);
    expect(queue.getEntries()).toHaveLength(0);
  });
});
