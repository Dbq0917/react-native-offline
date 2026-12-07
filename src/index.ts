import * as offlineActionTypes from './redux/actionTypes';
import * as offlineActionCreators from './redux/actionCreators';
import _reducer from './redux/createReducer';
import checkInternetAccess, {
  ConnectivityStatus,
  createProbeCredential,
  getLatestProbeCredential,
  InternetAccessStatus,
  invalidateProbeCredential,
  isCaptivePortalResponse,
  isLatestProbeCredential,
  ProbeStatus,
} from './utils/checkInternetAccess';
import {
  INTERNET_ACCESS_STATUS,
  INTERNET_ACCESS_REASON,
} from './utils/constants';

export { default as NetworkProvider } from './components/NetworkProvider';
export { default as ReduxNetworkProvider } from './components/ReduxNetworkProvider';
export { default as NetworkConsumer } from './components/NetworkConsumer';
export { default as useIsConnected } from './hooks/useIsConnected';

export { default as createNetworkMiddleware } from './redux/createNetworkMiddleware';

export { default as networkSaga } from './redux/sagas';
export { default as checkInternetConnection } from './utils/checkInternetConnection';
export { probeInternetConnection } from './utils/checkInternetConnection';
export {
  checkInternetAccess,
  ConnectivityStatus,
  createProbeCredential,
  getLatestProbeCredential,
  InternetAccessStatus,
  invalidateProbeCredential,
  isCaptivePortalResponse,
  isLatestProbeCredential,
  ProbeStatus,
  INTERNET_ACCESS_STATUS,
  INTERNET_ACCESS_REASON,
};

export const createReducer = _reducer;
export const reducer = _reducer();

export { offlineActionCreators, offlineActionTypes };
