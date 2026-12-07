import checkInternetAccess, {
  createProbeCredential,
  isLatestProbeCredential,
} from '../src/utils/checkInternetAccess';
import makeHttpRequest from '../src/utils/makeHttpRequest';
import {
  DEFAULT_HTTP_METHOD,
  DEFAULT_PING_SERVER_URL,
  DEFAULT_TIMEOUT,
  DEFAULT_CUSTOM_HEADERS,
  INTERNET_ACCESS_REASON,
  INTERNET_ACCESS_STATUS,
} from '../src/utils/constants';

jest.mock('../src/utils/makeHttpRequest');

const mockMakeHttpRequest = makeHttpRequest as jest.Mock;

describe('checkInternetAccess', () => {
  beforeEach(() => {
    mockMakeHttpRequest.mockResolvedValue({ status: 200 });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses defaults parameters if no args are passed', async () => {
    await checkInternetAccess();
    expect(makeHttpRequest).toHaveBeenCalledWith({
      timeout: DEFAULT_TIMEOUT,
      url: DEFAULT_PING_SERVER_URL,
      method: DEFAULT_HTTP_METHOD,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
  });

  it('resolves to online if there is Internet access', async () => {
    const timeout = 2000;
    const url = 'foo.com';
    const result = await checkInternetAccess({
      url,
      timeout,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(makeHttpRequest).toHaveBeenCalledWith({
      url,
      timeout,
      method: DEFAULT_HTTP_METHOD,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result).toMatchObject({
      status: INTERNET_ACCESS_STATUS.ONLINE,
      isConnected: true,
      isCaptivePortal: false,
      reason: INTERNET_ACCESS_REASON.REACHABLE,
    });
    expect(typeof result.credential).toBe('string');
  });

  it('resolves to offline if the ping request fails', async () => {
    mockMakeHttpRequest.mockRejectedValue(false);
    const timeout = 2000;
    const url = 'foo123321.com';
    const method = 'FAIL';
    const customHeaders = DEFAULT_CUSTOM_HEADERS;
    const result = await checkInternetAccess({
      timeout,
      url,
      method,
      customHeaders,
    } as any);
    expect(makeHttpRequest).toHaveBeenCalledWith({
      timeout,
      url,
      method,
      customHeaders,
    });
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
    expect(result.isConnected).toBe(false);
  });

  it('returns unknown when the request never reached a server', async () => {
    mockMakeHttpRequest.mockRejectedValue({
      status: 0,
      reason: 'network-error',
    });
    const result = await checkInternetAccess({
      url: 'unreachable.com',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.UNKNOWN);
    expect(result.isConnected).toBeNull();
    expect(result.reason).toBe(INTERNET_ACCESS_REASON.NETWORK_ERROR);
  });

  it('treats HTTP errors as offline', async () => {
    mockMakeHttpRequest.mockRejectedValue({
      status: 500,
      reason: 'http-error',
    });
    const result = await checkInternetAccess({
      url: 'foo.com',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
    expect(result.isConnected).toBe(false);
    expect(result.reason).toBe(INTERNET_ACCESS_REASON.HTTP_ERROR);
    expect(result.httpStatus).toBe(500);
  });

  it('does not report captive portals as online', async () => {
    mockMakeHttpRequest.mockResolvedValue({ status: 302 });
    const result = await checkInternetAccess({
      url: 'hotel-wifi.local',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
    expect(result.isConnected).toBe(false);
    expect(result.isCaptivePortal).toBe(true);
    expect(result.reason).toBe(INTERNET_ACCESS_REASON.CAPTIVE_PORTAL);
  });

  it('recognises 511 network authentication responses', async () => {
    mockMakeHttpRequest.mockResolvedValue({ status: 511 });
    const result = await checkInternetAccess({
      url: 'hotel-wifi.local',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result.isCaptivePortal).toBe(true);
    expect(result.isConnected).toBe(false);
  });

  it('recognises a login page when XHR lands on a different URL', async () => {
    mockMakeHttpRequest.mockResolvedValue({
      status: 200,
      responseURL: 'https://hotel.example.com/login',
    });
    const result = await checkInternetAccess({
      url: 'https://www.google.com/',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
    });
    expect(result.isCaptivePortal).toBe(true);
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
  });

  it('bounds the whole probe and treats a stalled request as offline', async () => {
    jest.useFakeTimers();
    const abort = jest.fn();
    const pendingRequest = new Promise(() => undefined) as any;
    pendingRequest.abort = abort;
    mockMakeHttpRequest.mockReturnValue(pendingRequest);

    const resultPromise = checkInternetAccess({
      url: 'very-slow.com',
      timeout: 2000,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
      credential: 'custom-credential',
    });

    jest.advanceTimersByTime(2000);
    const result = await resultPromise;

    expect(abort).toHaveBeenCalled();
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
    expect(result.isConnected).toBe(false);
    expect(result.reason).toBe(INTERNET_ACCESS_REASON.TIMEOUT);
    expect(result.timedOut).toBe(true);
    expect(result.credential).toBe('custom-credential');
  });

  it('returns a distinct credential for every probe', async () => {
    const first = createProbeCredential();
    const second = createProbeCredential();
    expect(first).not.toBe(second);
    expect(isLatestProbeCredential(second)).toBe(true);
  });

  it('resolves to online after including custom headers as well', async () => {
    const timeout = 2000;
    const url = 'foo.com';
    const customHeadersToAdd = {
      'any-cool-header-key': 'something-cool',
    };
    const result = await checkInternetAccess({
      url,
      timeout,
      customHeaders: customHeadersToAdd,
    });
    expect(makeHttpRequest).toHaveBeenCalledWith({
      url,
      timeout,
      method: DEFAULT_HTTP_METHOD,
      customHeaders: customHeadersToAdd,
    });
    expect(result.status).toBe(INTERNET_ACCESS_STATUS.ONLINE);
  });
});
