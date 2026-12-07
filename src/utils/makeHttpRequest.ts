import {
  DEFAULT_HTTP_METHOD,
  DEFAULT_PING_SERVER_URL,
  DEFAULT_TIMEOUT,
  CACHE_HEADER_VALUE,
  DEFAULT_CUSTOM_HEADERS,
} from './constants';
import { HTTPHeaders } from '../types';

type Options = {
  method?: 'HEAD' | 'OPTIONS';
  url: string;
  timeout?: number;
  testMethod?:
    | 'onload/2xx'
    | 'onload/3xx'
    | 'onload/4xx'
    | 'onload/5xx'
    | 'onerror'
    | 'ontimeout';
  customHeaders?: HTTPHeaders;
};

type ResolvedValue = {
  status: number;
  responseURL?: string;
  contentType?: string;
};

export type HttpRequestFailureReason =
  | 'http-error'
  | 'network-error'
  | 'timeout'
  | 'aborted';

type RejectedValue = {
  status: number;
  reason: HttpRequestFailureReason;
  timedOut: boolean;
};

export interface HttpRequestPromise extends Promise<ResolvedValue> {
  abort?: () => void;
}

export const headers = {
  'Cache-Control': CACHE_HEADER_VALUE,
  Pragma: 'no-cache' as 'no-cache',
  Expires: '0',
};

/**
 * Utility that promisifies XMLHttpRequest in order to have a nice API that supports cancellation.
 * @param method
 * @param url
 * @param timeout -> Timeout for rejecting the promise and aborting the API request
 * @param testMethod: for testing purposes
 * @param customHeaders: headers received from user configuration.
 * @returns {Promise}
 */

const DEFAULT_OPTIONS: Options = {
  method: DEFAULT_HTTP_METHOD,
  url: DEFAULT_PING_SERVER_URL,
  timeout: DEFAULT_TIMEOUT,
  customHeaders: DEFAULT_CUSTOM_HEADERS,
};
export default function makeHttpRequest(args?: Options) {
  const {
    method = DEFAULT_HTTP_METHOD,
    url = DEFAULT_PING_SERVER_URL,
    timeout = DEFAULT_TIMEOUT,
    customHeaders = DEFAULT_CUSTOM_HEADERS,
    testMethod,
  } = args || DEFAULT_OPTIONS;
  // @ts-ignore
  const xhr: XMLHttpRequest = new XMLHttpRequest(testMethod);
  const request = new Promise<ResolvedValue>(
    (resolve: (value: ResolvedValue) => void, reject: (value: any) => void) => {
      xhr.open(method, url);
      xhr.timeout = timeout;
      let settled = false;
      const fail = (error: RejectedValue) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };
      const succeed = (value: ResolvedValue) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      xhr.onload = function onLoad() {
        // 3xx is a valid response for us, since the server was reachable
        if (this.status >= 200 && this.status < 400) {
          const response: ResolvedValue = {
            status: this.status,
          };
          if (typeof this.responseURL === 'string' && this.responseURL) {
            response.responseURL = this.responseURL;
          }
          if (typeof this.getResponseHeader === 'function') {
            const contentType = this.getResponseHeader('content-type');
            if (contentType) {
              response.contentType = contentType;
            }
          }
          succeed(response);
        } else {
          fail({
            status: this.status,
            reason: 'http-error',
            timedOut: false,
          });
        }
      };
      xhr.onerror = function onError() {
        fail({
          status: this.status,
          reason: 'network-error',
          timedOut: false,
        });
      };
      xhr.ontimeout = function onTimeOut() {
        fail({
          status: this.status,
          reason: 'timeout',
          timedOut: true,
        });
      };

      const combinedHeaders = { ...headers, ...customHeaders };
      Object.keys(combinedHeaders).forEach(key => {
        const k = key as keyof typeof headers;
        xhr.setRequestHeader(k, combinedHeaders[k]);
      });
      xhr.send(null);
    },
  );

  const httpRequest = request as HttpRequestPromise;
  httpRequest.abort = () => {
    if (typeof xhr.abort === 'function') {
      xhr.abort();
    }
  };
  return httpRequest;
}
