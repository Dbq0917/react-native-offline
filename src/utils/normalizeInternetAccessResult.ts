import { InternetAccessResult } from '../types';
import { INTERNET_ACCESS_REASON, INTERNET_ACCESS_STATUS } from './constants';

function statusToBoolean(status: string): boolean | null {
  if (status === INTERNET_ACCESS_STATUS.ONLINE) {
    return true;
  }
  if (status === INTERNET_ACCESS_STATUS.OFFLINE) {
    return false;
  }
  return null;
}

/**
 * Keeps older integrations that mocked/returned a plain boolean working while
 * the public probe result is a structured object.
 */
export default function normalizeInternetAccessResult(
  value: any,
  credential: string,
): InternetAccessResult {
  if (value && typeof value === 'object' && typeof value.status === 'string') {
    const isConnected =
      typeof value.isConnected === 'boolean' || value.isConnected === null
        ? value.isConnected
        : statusToBoolean(value.status);

    return {
      status: value.status,
      credential: value.credential || credential,
      isConnected,
      isCaptivePortal: value.isCaptivePortal === true,
      reason: value.reason || INTERNET_ACCESS_REASON.INVALID_RESPONSE,
      timedOut: value.timedOut === true,
      httpStatus: value.httpStatus,
    };
  }

  if (value === true) {
    return {
      status: INTERNET_ACCESS_STATUS.ONLINE,
      credential,
      isConnected: true,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.REACHABLE,
      timedOut: false,
    };
  }

  if (value === false) {
    return {
      status: INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      isConnected: false,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.HTTP_ERROR,
      timedOut: false,
    };
  }

  return {
    status: INTERNET_ACCESS_STATUS.UNKNOWN,
    credential,
    isConnected: null,
    isCaptivePortal: false,
    reason: INTERNET_ACCESS_REASON.INVALID_RESPONSE,
    timedOut: false,
  };
}
