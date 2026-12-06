import find from 'lodash/find';
import get from 'lodash/get';
import { Middleware, MiddlewareAPI, Dispatch, AnyAction } from 'redux';
import {
  fetchOfflineMode,
  removeActionFromQueue,
  dismissActionsFromQueue,
} from './actionCreators';
import * as networkActionTypes from './actionTypes';
import wait from '../utils/wait';
import { NetworkState, EnqueuedAction } from '../types';
import { SEMAPHORE_COLOR } from '../utils/constants';
import getSimilarActionInQueue from '../utils/getSimilarActionInQueue';
import { PendingQueue } from '../offlineQueue';

type GetState = MiddlewareAPI<Dispatch, State>['getState'];
type State = {
  network: NetworkState;
};
type ActionType = Array<string> | string;
type Arguments = {
  regexActionType: RegExp;
  actionTypes: ActionType;
  queueReleaseThrottle: number;
  shouldDequeueSelector: (state: State) => boolean;
  /**
   * Optional durable shared pending queue. When provided, offline sign-offs
   * are enqueued there (persisted, deduplicated, migrated, quota-gated) and
   * recovery flushes are driven by it instead of the in-memory Redux queue.
   */
  offlineQueue?: PendingQueue;
};

const DEFAULT_ARGUMENTS: Arguments = {
  actionTypes: [],
  regexActionType: /FETCH.*REQUEST/,
  queueReleaseThrottle: 50,
  shouldDequeueSelector: () => true,
};

// because I don't know how many middlewares would be added, thunk, oberservable etc
type StoreDispatch = (...args: any[]) => any;

type FlushState = {
  isFlushing: boolean;
  needsRerun: boolean;
};

function validateParams(regexActionType: RegExp, actionTypes: ActionType) {
  if ({}.toString.call(regexActionType) !== '[object RegExp]')
    throw new Error('You should pass a regex as regexActionType param');

  if ({}.toString.call(actionTypes) !== '[object Array]')
    throw new Error('You should pass an array as actionTypes param');
}

function findActionToBeDismissed(
  action: AnyAction,
  actionQueue: EnqueuedAction[],
) {
  return find(actionQueue, a => {
    const actionsToDismiss = get(a, 'meta.dismiss', []);
    return actionsToDismiss.includes(action.type);
  });
}

function isObjectAndShouldBeIntercepted(
  action: EnqueuedAction,
  regexActionType: RegExp,
  actionTypes: ActionType,
) {
  if (typeof action === 'object' && 'type' in action) {
    return (
      regexActionType.test(action.type) || actionTypes.includes(action.type)
    );
  }
  return false;
}

function isThunkAndShouldBeIntercepted(action: EnqueuedAction) {
  return typeof action === 'function' && action.interceptInOffline === true;
}

function checkIfActionShouldBeIntercepted(
  action: EnqueuedAction,
  regexActionType: RegExp,
  actionTypes: ActionType,
): boolean {
  return (
    isObjectAndShouldBeIntercepted(action, regexActionType, actionTypes) ||
    isThunkAndShouldBeIntercepted(action)
  );
}

function didComeBackOnline(
  action: EnqueuedAction,
  wasConnected: boolean | null,
) {
  if ('type' in action && 'payload' in action) {
    return (
      action.type === networkActionTypes.CONNECTION_CHANGE &&
      !wasConnected &&
      action.payload === true
    );
  }
  return false;
}

function didQueueResume(action: EnqueuedAction, isQueuePaused: boolean) {
  if ('type' in action && 'payload' in action) {
    return (
      action.type === networkActionTypes.CHANGE_QUEUE_SEMAPHORE &&
      isQueuePaused &&
      action.payload === SEMAPHORE_COLOR.GREEN
    );
  }
  return false;
}

export const createReleaseQueue = (
  getState: GetState,
  next: StoreDispatch,
  delay: number,
  shouldDequeueSelector: Arguments['shouldDequeueSelector'],
  externalFlushState?: FlushState,
) => async (queue: EnqueuedAction[]) => {
  // One release loop per middleware instance. A recovery event that lands
  // while a flush is running only schedules a catch-up pass instead of
  // starting a second loop that would replay the same actions twice.
  const flushState: FlushState = externalFlushState || {
    isFlushing: false,
    needsRerun: false,
  };
  if (flushState.isFlushing) {
    flushState.needsRerun = true;
    return;
  }
  flushState.isFlushing = true;

  try {
    do {
      flushState.needsRerun = false;
      // Always work against the live queue so actions enqueued while offline
      // or while a flush is running are reached on the catch-up pass.
      const { network } = getState();
      const liveQueue = network.actionQueue || queue;
      for (let index = 0; index < liveQueue.length; index += 1) {
        const action = liveQueue[index];
        const state = getState();
        const {
          isConnected,
          isQueuePaused,
          actionQueue: currentQueue,
        } = state.network;
        if (!(isConnected && !isQueuePaused && shouldDequeueSelector(state))) {
          break;
        }
        // Re-check the live queue right before dispatching: if another loop
        // or a dismissal already took this action, skip it instead of
        // replaying a duplicate request.
        if (!getSimilarActionInQueue(action, currentQueue || liveQueue)) {
          // eslint-disable-next-line no-continue
          continue;
        }
        next(removeActionFromQueue(action));
        next(action);
        // eslint-disable-next-line no-await-in-loop
        await wait(delay);
      }
      // Actions queued while offline (or while this flush was running) are
      // picked up by the catch-up pass, so nothing is ever dropped.
    } while (flushState.needsRerun);
  } finally {
    flushState.isFlushing = false;
  }
};

function createNetworkMiddleware({
  regexActionType = DEFAULT_ARGUMENTS.regexActionType,
  actionTypes = DEFAULT_ARGUMENTS.actionTypes,
  queueReleaseThrottle = DEFAULT_ARGUMENTS.queueReleaseThrottle,
  shouldDequeueSelector = DEFAULT_ARGUMENTS.shouldDequeueSelector,
  offlineQueue,
}: Partial<Arguments> = {}): Middleware<{}, State, Dispatch> {
  return ({ getState }: MiddlewareAPI<Dispatch, State>) => (
    next: StoreDispatch,
  ) => {
    // Shared across every dispatch of this middleware instance so two
    // recovery events cannot start two parallel release loops.
    const flushState: FlushState = { isFlushing: false, needsRerun: false };
    return (action: EnqueuedAction) => {
      const { isConnected, actionQueue, isQueuePaused } = getState().network;
      const releaseQueue = createReleaseQueue(
        getState,
        next,
        queueReleaseThrottle,
        shouldDequeueSelector,
        flushState,
      );
      validateParams(regexActionType, actionTypes);

      const shouldInterceptAction = checkIfActionShouldBeIntercepted(
        action,
        regexActionType,
        actionTypes,
      );

      if (shouldInterceptAction && isConnected !== true) {
        // Offline, preventing the original action from being dispatched.
        // Dispatching an internal action instead.
        // The durable queue deduplicates, attributes the station (default HQ),
        // persists the row and applies the quota, so the sign-off survives a
        // process kill and is replayed in order on recovery.
        if (offlineQueue) {
          offlineQueue.enqueue(action);
        }
        return next(fetchOfflineMode(action));
      }

      const isBackOnline = didComeBackOnline(action, isConnected);
      const hasQueueBeenResumed = didQueueResume(action, isQueuePaused);

      const shouldDequeue =
        (isBackOnline || (isConnected && hasQueueBeenResumed)) &&
        shouldDequeueSelector(getState());

      if (shouldDequeue) {
        // Dispatching queued actions in order of arrival (if we have any)
        next(action);
        if (offlineQueue) {
          return offlineQueue.flush({
            delay: queueReleaseThrottle,
            canContinue: () => {
              const networkState = getState().network;
              return (
                networkState.isConnected === true &&
                !networkState.isQueuePaused &&
                shouldDequeueSelector(getState())
              );
            },
            dispatch: queuedAction => {
              // Keep the legacy Redux actionQueue in sync for actions that were
              // also enqueued through FETCH_OFFLINE_MODE (meta.retry).
              next(removeActionFromQueue(queuedAction));
              next(queuedAction);
            },
          });
        }
        return releaseQueue(actionQueue);
      }

      // Checking if we have a dismissal case
      // narrow down type from thunk to only pass in actions with type -> AnyAction
      if ('type' in action) {
        const isAnyActionToBeDismissed = findActionToBeDismissed(
          action,
          actionQueue,
        );
        if (isAnyActionToBeDismissed && !isConnected) {
          next(dismissActionsFromQueue(action.type));
        }
      }

      // Proxy the original action to the next middleware on the chain or final dispatch
      return next(action);
    };
  };
}

export default createNetworkMiddleware;
