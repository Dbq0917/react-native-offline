import NetInfo from '@react-native-community/netinfo';
import { mocked } from 'ts-jest/utils';
import checkInternetConnection, {
  probeInternetConnection,
} from '../src/utils/checkInternetConnection';
import checkInternetAccess from '../src/utils/checkInternetAccess';
import {
  DEFAULT_PING_SERVER_URL,
  DEFAULT_TIMEOUT,
  DEFAULT_HTTP_METHOD,
  DEFAULT_CUSTOM_HEADERS,
  INTERNET_ACCESS_STATUS,
} from '../src/utils/constants';
import { InternetAccessResult } from '../src/types';

jest.mock('../src/utils/checkInternetAccess');

const onlineResult: InternetAccessResult = {
  status: INTERNET_ACCESS_STATUS.ONLINE,
  credential: 'test-credential',
  isConnected: true,
  isCaptivePortal: false,
  reason: 'reachable',
  timedOut: false,
};

mocked(checkInternetAccess).mockResolvedValue(onlineResult);

const fetch = NetInfo.fetch as jest.Mock;

describe('checkInternetConnection', () => {
  afterEach(() => {
    mocked(checkInternetAccess).mockClear();
    fetch.mockClear();
  });
  describe('shouldPing = true', () => {
    it(`calls checkInternetAccess and resolves the promise with its returned value`, async () => {
      const isConnected = await checkInternetConnection('foo.com', 3000, true);
      expect(checkInternetAccess).toHaveBeenCalledWith({
        method: DEFAULT_HTTP_METHOD,
        timeout: 3000,
        url: 'foo.com',
        customHeaders: DEFAULT_CUSTOM_HEADERS,
        credential: expect.any(String),
      });
      expect(isConnected).toBe(true);
    });

    it('returns the detailed result with the probe credential', async () => {
      mocked(checkInternetAccess).mockImplementation((args: any) =>
        Promise.resolve({
          ...onlineResult,
          credential: args.credential,
        }),
      );
      const result = await probeInternetConnection('foo.com', 3000, true);
      expect(result.status).toBe(INTERNET_ACCESS_STATUS.ONLINE);
      expect(result.credential).toEqual(expect.any(String));
    });
  });

  describe('shouldPing = false', () => {
    it(`does NOT call checkInternetAccess and directly resolves the promise with a boolean`, async () => {
      fetch.mockImplementationOnce(() =>
        Promise.resolve({ isConnected: false }),
      );
      const isConnected = await checkInternetConnection('foo.com', 3000, false);
      expect(checkInternetAccess).not.toHaveBeenCalled();
      expect(isConnected).toBe(false);
    });

    it('treats a stalled NetInfo lookup as offline', async () => {
      jest.useFakeTimers();
      fetch.mockImplementationOnce(() => new Promise(() => undefined));
      const resultPromise = probeInternetConnection('foo.com', 2000, false);
      jest.advanceTimersByTime(2000);
      const result = await resultPromise;
      expect(result.status).toBe(INTERNET_ACCESS_STATUS.OFFLINE);
      expect(result.isConnected).toBe(false);
      expect(result.timedOut).toBe(true);
      jest.useRealTimers();
    });
  });

  it('default parameters', async () => {
    const isConnected = await checkInternetConnection();
    expect(checkInternetAccess).toHaveBeenCalledWith({
      method: DEFAULT_HTTP_METHOD,
      timeout: DEFAULT_TIMEOUT,
      url: DEFAULT_PING_SERVER_URL,
      customHeaders: DEFAULT_CUSTOM_HEADERS,
      credential: expect.any(String),
    });
    expect(isConnected).toBe(true);
  });
});
