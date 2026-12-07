import NetInfo from '@react-native-community/netinfo';
import checkInternetAccess from './checkInternetAccess';
import { createProbeCredential } from './probeCredential';
import {
  DEFAULT_PING_SERVER_URL,
  DEFAULT_TIMEOUT,
  DEFAULT_HTTP_METHOD,
  DEFAULT_CUSTOM_HEADERS,
  INTERNET_ACCESS_STATUS,
  INTERNET_ACCESS_REASON,
} from './constants';
import { HTTPMethod, HTTPHeaders, InternetAccessResult } from '../types';
import withTimeout from './withTimeout';

function resultFromNetInfo(
  isConnected: boolean | null,
  credential: string,
  timedOut = false,
): InternetAccessResult {
  if (timedOut) {
    return {
      status: INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      isConnected: false,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.TIMEOUT,
      timedOut: true,
    };
  }

  if (isConnected === true) {
    return {
      status: INTERNET_ACCESS_STATUS.ONLINE,
      credential,
      isConnected: true,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.REACHABLE,
      timedOut: false,
    };
  }

  if (isConnected === false) {
    return {
      status: INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      isConnected: false,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.NETWORK_ERROR,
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

/**
 * Detailed version of checkInternetConnection. It returns the tri-state probe
 * result, including the credential that identifies this particular attempt.
 */
export async function probeInternetConnection(
  url: string = DEFAULT_PING_SERVER_URL,
  timeout: number = DEFAULT_TIMEOUT,
  shouldPing = true,
  method: HTTPMethod = DEFAULT_HTTP_METHOD,
  customHeaders: HTTPHeaders = DEFAULT_CUSTOM_HEADERS,
  credential: string = createProbeCredential(),
): Promise<InternetAccessResult> {
  if (shouldPing) {
    return checkInternetAccess({
      timeout,
      url,
      method,
      customHeaders,
      credential,
    });
  }

  try {
    const netInfoOutcome = await withTimeout(NetInfo.fetch(), timeout);

    if (netInfoOutcome.timedOut) {
      return resultFromNetInfo(false, credential, true);
    }

    return resultFromNetInfo(netInfoOutcome.value.isConnected, credential);
  } catch (error) {
    return {
      status: INTERNET_ACCESS_STATUS.UNKNOWN,
      credential,
      isConnected: null,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.NETWORK_ERROR,
      timedOut: false,
    };
  }
}

/**
 * Utility that allows to query for internet connectivity on demand.
 * The return value keeps the historical boolean/null shape. Use
 * probeInternetConnection when the probe credential and the distinction between
 * unknown and offline matter.
 */
export default async function checkInternetConnection(
  url: string = DEFAULT_PING_SERVER_URL,
  timeout: number = DEFAULT_TIMEOUT,
  shouldPing = true,
  method: HTTPMethod = DEFAULT_HTTP_METHOD,
  customHeaders: HTTPHeaders = DEFAULT_CUSTOM_HEADERS,
): Promise<boolean | null> {
  const result = await probeInternetConnection(
    url,
    timeout,
    shouldPing,
    method,
    customHeaders,
  );
  return result.isConnected;
}
