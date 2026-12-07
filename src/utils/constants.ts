import {
  SemaphoreColor,
  ConnectivityArgs,
  InternetAccessStatus as InternetAccessStatusType,
  InternetAccessReason,
} from '../types';

export const CACHE_HEADER_VALUE = 'no-cache, no-store, must-revalidate';
export const DEFAULT_TIMEOUT = 10000;
export const DEFAULT_PING_SERVER_URL = 'https://www.google.com/';
export const DEFAULT_HTTP_METHOD = 'HEAD';
export const DEFAULT_CUSTOM_HEADERS = {};
export const INTERNET_ACCESS_STATUS: {
  [key: string]: InternetAccessStatusType;
} = {
  ONLINE: 'online',
  OFFLINE: 'offline',
  UNKNOWN: 'unknown',
  CONNECTED: 'online',
  DISCONNECTED: 'offline',
  INDETERMINATE: 'unknown',
  INCONCLUSIVE: 'unknown',
  REACHABLE: 'online',
  UNREACHABLE: 'offline',
  online: 'online',
  offline: 'offline',
  unknown: 'unknown',
};
export const INTERNET_ACCESS_REASON: {
  [key: string]: InternetAccessReason;
} = {
  REACHABLE: 'reachable',
  HTTP_ERROR: 'http-error',
  NETWORK_ERROR: 'network-error',
  TIMEOUT: 'timeout',
  CAPTIVE_PORTAL: 'captive-portal',
  INVALID_RESPONSE: 'invalid-response',
  reachable: 'reachable',
  'http-error': 'http-error',
  'network-error': 'network-error',
  timeout: 'timeout',
  'captive-portal': 'captive-portal',
  'invalid-response': 'invalid-response',
};
export const InternetAccessStatus = INTERNET_ACCESS_STATUS;
export const ProbeStatus = INTERNET_ACCESS_STATUS;
export const ConnectivityStatus = INTERNET_ACCESS_STATUS;
export const SEMAPHORE_COLOR: Record<SemaphoreColor, SemaphoreColor> = {
  RED: 'RED',
  GREEN: 'GREEN',
};

export const DEFAULT_ARGS: ConnectivityArgs = {
  pingTimeout: DEFAULT_TIMEOUT,
  pingServerUrl: DEFAULT_PING_SERVER_URL,
  shouldPing: true,
  pingInterval: 0,
  pingOnlyIfOffline: false,
  pingInBackground: false,
  httpMethod: DEFAULT_HTTP_METHOD,
  customHeaders: DEFAULT_CUSTOM_HEADERS,
};
