import makeHttpRequest, { HttpRequestPromise } from './makeHttpRequest';
import {
  DEFAULT_HTTP_METHOD,
  DEFAULT_PING_SERVER_URL,
  DEFAULT_TIMEOUT,
  DEFAULT_CUSTOM_HEADERS,
  INTERNET_ACCESS_STATUS,
  INTERNET_ACCESS_REASON,
} from './constants';
import {
  HTTPMethod,
  AddUndefined,
  HTTPHeaders,
  InternetAccessResult,
} from '../types';
import {
  createProbeCredential,
  getLatestProbeCredential,
  invalidateProbeCredential,
  isLatestProbeCredential,
  setLatestProbeCredential,
} from './probeCredential';

export {
  createProbeCredential,
  getLatestProbeCredential,
  invalidateProbeCredential,
  isLatestProbeCredential,
};
export {
  InternetAccessStatus,
  ProbeStatus,
  ConnectivityStatus,
} from './constants';

type Arguments = {
  url: string;
  timeout: number;
  method?: HTTPMethod;
  customHeaders: HTTPHeaders;
  credential?: string;
};

type HttpResponse = {
  status: number;
  responseURL?: string;
  contentType?: string;
};

type RequestFailure = {
  status?: number;
  reason?: string;
  timedOut?: boolean;
};

const DEFAULT_ARGUMENTS: Arguments = {
  timeout: DEFAULT_TIMEOUT,
  url: DEFAULT_PING_SERVER_URL,
  method: DEFAULT_HTTP_METHOD,
  customHeaders: DEFAULT_CUSTOM_HEADERS,
};

function statusToBoolean(status: InternetAccessResult['status']) {
  if (status === INTERNET_ACCESS_STATUS.ONLINE) {
    return true;
  }
  if (status === INTERNET_ACCESS_STATUS.OFFLINE) {
    return false;
  }
  return null;
}

function createResult(
  status: InternetAccessResult['status'],
  credential: string,
  reason: InternetAccessResult['reason'],
  options: {
    httpStatus?: number;
    timedOut?: boolean;
    isCaptivePortal?: boolean;
  } = {},
): InternetAccessResult {
  const result: InternetAccessResult = {
    status,
    credential,
    isConnected: statusToBoolean(status),
    isCaptivePortal: options.isCaptivePortal === true,
    reason,
    timedOut: options.timedOut === true,
  };
  if (typeof options.httpStatus === 'number') {
    result.httpStatus = options.httpStatus;
  }
  return result;
}

function stripTrailingSlash(url: string) {
  return url.replace(/\/+$/, '');
}

export function isCaptivePortalResponse(
  response: HttpResponse,
  requestedUrl: string,
): boolean {
  const { status, responseURL } = response;

  // 511 is the explicit "network authentication required" response used by
  // captive portals. Hotel and airport portals commonly redirect (3xx) or ask
  // for credentials (401/407) before granting internet access.
  if (status === 511 || status === 401 || status === 407) {
    return true;
  }
  if (status >= 300 && status < 400) {
    return true;
  }

  // XHR follows redirects. A final URL that is different from the requested
  // one means something intercepted the request, typically a login page.
  if (
    typeof responseURL === 'string' &&
    responseURL.length > 0 &&
    stripTrailingSlash(responseURL) !== stripTrailingSlash(requestedUrl)
  ) {
    return true;
  }

  return false;
}

function resultFromHttpResponse(
  response: HttpResponse,
  credential: string,
  url: string,
): InternetAccessResult {
  const rawResponse = (response as unknown) as boolean | HttpResponse;
  if (rawResponse === true) {
    return createResult(
      INTERNET_ACCESS_STATUS.ONLINE,
      credential,
      INTERNET_ACCESS_REASON.REACHABLE,
    );
  }
  if (rawResponse === false) {
    return createResult(
      INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      INTERNET_ACCESS_REASON.HTTP_ERROR,
    );
  }

  if (isCaptivePortalResponse(response, url)) {
    return createResult(
      INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      INTERNET_ACCESS_REASON.CAPTIVE_PORTAL,
      {
        httpStatus: response.status,
        isCaptivePortal: true,
      },
    );
  }

  if (response.status >= 200 && response.status < 300) {
    return createResult(
      INTERNET_ACCESS_STATUS.ONLINE,
      credential,
      INTERNET_ACCESS_REASON.REACHABLE,
      { httpStatus: response.status },
    );
  }

  return createResult(
    INTERNET_ACCESS_STATUS.OFFLINE,
    credential,
    INTERNET_ACCESS_REASON.HTTP_ERROR,
    { httpStatus: response.status },
  );
}

function resultFromRequestFailure(
  failure: RequestFailure | null | undefined,
  credential: string,
  url: string,
): InternetAccessResult {
  if (((failure as unknown) as boolean) === false) {
    return createResult(
      INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      INTERNET_ACCESS_REASON.HTTP_ERROR,
    );
  }

  const requestFailure = failure || {};
  const { status } = requestFailure;

  if (requestFailure.timedOut === true || requestFailure.reason === 'timeout') {
    return createResult(
      INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      INTERNET_ACCESS_REASON.TIMEOUT,
      { timedOut: true, httpStatus: status },
    );
  }

  if (
    requestFailure.reason === 'network-error' ||
    requestFailure.reason === 'aborted'
  ) {
    return createResult(
      INTERNET_ACCESS_STATUS.UNKNOWN,
      credential,
      INTERNET_ACCESS_REASON.NETWORK_ERROR,
    );
  }

  if (typeof status === 'number') {
    return resultFromHttpResponse({ status }, credential, url);
  }

  return createResult(
    INTERNET_ACCESS_STATUS.UNKNOWN,
    credential,
    INTERNET_ACCESS_REASON.INVALID_RESPONSE,
  );
}

export default function checkInternetAccess(
  args?: AddUndefined<Arguments>,
): Promise<InternetAccessResult> {
  const {
    timeout = DEFAULT_TIMEOUT,
    url = DEFAULT_PING_SERVER_URL,
    method = DEFAULT_HTTP_METHOD,
    customHeaders = DEFAULT_CUSTOM_HEADERS,
    credential = createProbeCredential(),
  } = args || DEFAULT_ARGUMENTS;

  setLatestProbeCredential(credential);

  return new Promise<InternetAccessResult>(resolve => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: HttpRequestPromise;

    const finish = (result: InternetAccessResult) => {
      if (!settled) {
        settled = true;
        if (timer) {
          clearTimeout(timer);
        }
        resolve(result);
      }
    };

    const timedOutResult = createResult(
      INTERNET_ACCESS_STATUS.OFFLINE,
      credential,
      INTERNET_ACCESS_REASON.TIMEOUT,
      { timedOut: true },
    );

    try {
      request = makeHttpRequest({
        method,
        url,
        timeout,
        customHeaders,
      });
    } catch (error) {
      finish(
        createResult(
          INTERNET_ACCESS_STATUS.UNKNOWN,
          credential,
          INTERNET_ACCESS_REASON.NETWORK_ERROR,
        ),
      );
      return;
    }

    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => {
        if (!settled) {
          if (request && typeof request.abort === 'function') {
            request.abort();
          }
          finish(timedOutResult);
        }
      }, timeout);
    }

    request.then(
      response => finish(resultFromHttpResponse(response, credential, url)),
      failure => finish(resultFromRequestFailure(failure, credential, url)),
    );
  });
}
