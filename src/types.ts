import { AnyAction } from 'redux';

export interface Thunk {
  (...args: any[]): any;
  meta?: MetaProps;
  interceptInOffline?: boolean;
}
export type EnqueuedAction = FluxAction | Thunk;

export interface MetaProps {
  retry?: boolean;
  dismiss?: string[];
  [x: string]: any;
}

export interface FluxAction<T = any> extends AnyAction {
  type: string;
  payload: T;
  meta?: MetaProps;
}

export interface NetworkState extends ConnectionState {
  isQueuePaused: boolean;
  actionQueue: EnqueuedAction[];
}

export type ConnectionState = {
  isConnected: boolean | null;
};

export type InternetAccessStatus = 'online' | 'offline' | 'unknown';

export type InternetAccessReason =
  | 'reachable'
  | 'http-error'
  | 'network-error'
  | 'timeout'
  | 'captive-portal'
  | 'invalid-response';

export type InternetAccessResult = {
  status: InternetAccessStatus;
  credential: string;
  isConnected: boolean | null;
  isCaptivePortal: boolean;
  reason: InternetAccessReason;
  timedOut: boolean;
  httpStatus?: number;
};

export type ConnectivityState = ConnectionState & {
  status: InternetAccessStatus;
  credential: string | null;
  isCaptivePortal: boolean;
};

export type HTTPMethod = 'HEAD' | 'OPTIONS';

export type AddUndefined<T> = { [P in keyof T]: T[P] | undefined };

export type ConnectivityArgs = {
  pingTimeout: number;
  pingServerUrl: string;
  shouldPing: boolean;
  pingInterval: number;
  pingOnlyIfOffline: boolean;
  pingInBackground: boolean;
  httpMethod: HTTPMethod;
  customHeaders?: HTTPHeaders;
};

export type SemaphoreColor = 'RED' | 'GREEN';

export type HTTPHeaders = {
  [key: string]: string;
};
