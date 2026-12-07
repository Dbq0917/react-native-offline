import * as React from 'react';
import { AppState, Platform } from 'react-native';
import NetInfo, { NetInfoState } from '@react-native-community/netinfo';
import * as connectivityInterval from '../utils/checkConnectivityInterval';
import checkInternetAccess from '../utils/checkInternetAccess';
import {
  createProbeCredential,
  invalidateProbeCredential,
  isLatestProbeCredential,
} from '../utils/probeCredential';
import withTimeout from '../utils/withTimeout';
import normalizeInternetAccessResult from '../utils/normalizeInternetAccessResult';
import {
  ConnectivityArgs,
  ConnectivityState,
  InternetAccessResult,
} from '../types';
import { DEFAULT_ARGS, INTERNET_ACCESS_STATUS } from '../utils/constants';

export type RequiredProps = {
  children: (state: ConnectivityState) => React.ReactNode;
} & DefaultProps;

export type DefaultProps = ConnectivityArgs & {
  onConnectivityChange: (
    isConnected: boolean | null,
    result?: InternetAccessResult,
  ) => void;
};

function validateProps(props: RequiredProps) {
  if (typeof props.onConnectivityChange !== 'function') {
    throw new Error(
      'you should pass a function as onConnectivityChange parameter',
    );
  }
  if (typeof props.pingTimeout !== 'number') {
    throw new Error('you should pass a number as pingTimeout parameter');
  }
  if (typeof props.pingServerUrl !== 'string') {
    throw new Error('you should pass a string as pingServerUrl parameter');
  }
  if (typeof props.shouldPing !== 'boolean') {
    throw new Error('you should pass a boolean as shouldPing parameter');
  }
  if (typeof props.pingInterval !== 'number') {
    throw new Error('you should pass a number as pingInterval parameter');
  }
  if (typeof props.pingOnlyIfOffline !== 'boolean') {
    throw new Error('you should pass a boolean as pingOnlyIfOffline parameter');
  }
  if (typeof props.pingInBackground !== 'boolean') {
    throw new Error('you should pass a string as pingServerUrl parameter');
  }
  if (!['HEAD', 'OPTIONS'].includes(props.httpMethod)) {
    throw new Error('httpMethod parameter should be either HEAD or OPTIONS');
  }
}

class NetworkConnectivity extends React.PureComponent<
  RequiredProps,
  ConnectivityState
> {
  static defaultProps = {
    ...DEFAULT_ARGS,
    onConnectivityChange: () => undefined,
  };

  private unsubscribe: () => void = () => undefined;

  private lastProbeResult: InternetAccessResult | null = null;

  constructor(props: RequiredProps) {
    super(props);
    validateProps(props);
    this.state = {
      isConnected: null,
      status: INTERNET_ACCESS_STATUS.UNKNOWN,
      credential: null,
      isCaptivePortal: false,
    };
  }

  async componentDidMount() {
    const { pingInterval } = this.props;
    const handler = this.getConnectionChangeHandler();

    this.unsubscribe = NetInfo.addEventListener(handler);
    // On Android the listener does not fire on startup
    if (Platform.OS === 'android') {
      const netInfoOutcome = await withTimeout(
        NetInfo.fetch(),
        this.props.pingTimeout,
      );
      if (netInfoOutcome.timedOut) {
        invalidateProbeCredential();
        this.handleConnectivityChange(({
          isConnected: false,
        } as unknown) as NetInfoState);
      } else {
        handler(netInfoOutcome.value);
      }
    }
    if (pingInterval > 0) {
      connectivityInterval.setup(this.intervalHandler, pingInterval);
    }
  }

  componentDidUpdate(prevProps: RequiredProps, prevState: ConnectivityState) {
    const { pingServerUrl, onConnectivityChange } = this.props;
    const { isConnected } = this.state;
    if (prevProps.pingServerUrl !== pingServerUrl) {
      this.checkInternet();
    }
    if (prevState.isConnected !== isConnected) {
      onConnectivityChange(isConnected, this.lastProbeResult || undefined);
    }
  }

  componentWillUnmount() {
    this.unsubscribe();
    connectivityInterval.clear();
    invalidateProbeCredential();
  }

  getConnectionChangeHandler() {
    const { shouldPing } = this.props;
    return shouldPing
      ? this.handleNetInfoChange
      : this.handleConnectivityChange;
  }

  handleNetInfoChange = (connectionState: NetInfoState) => {
    if (!connectionState.isConnected) {
      invalidateProbeCredential();
      this.handleConnectivityChange(connectionState);
    } else {
      this.checkInternet();
    }
  };

  checkInternet = async () => {
    const {
      pingInBackground,
      pingTimeout,
      pingServerUrl,
      httpMethod,
      customHeaders,
    } = this.props;
    if (pingInBackground === false && AppState.currentState !== 'active') {
      return; // <-- Return early as we don't care about connectivity if app is not in foreground.
    }
    const credential = createProbeCredential();
    const [rawProbeResult, netInfoOutcome] = await Promise.all([
      checkInternetAccess({
        url: pingServerUrl,
        timeout: pingTimeout,
        method: httpMethod,
        customHeaders,
        credential,
      }),
      withTimeout(NetInfo.fetch(), pingTimeout).catch(() => ({
        timedOut: true as true,
      })),
    ]);

    const probeResult = normalizeInternetAccessResult(
      rawProbeResult,
      credential,
    );

    if (!isLatestProbeCredential(probeResult.credential)) {
      return;
    }

    const netInfoState = netInfoOutcome.timedOut
      ? ({ isConnected: probeResult.isConnected } as NetInfoState)
      : {
          ...netInfoOutcome.value,
          isConnected: probeResult.isConnected,
        };

    this.handleConnectivityChange(
      {
        ...netInfoState,
        isConnected: probeResult.isConnected,
      } as NetInfoState,
      probeResult,
    );
  };

  intervalHandler = () => {
    const { isConnected } = this.state;
    const { pingOnlyIfOffline } = this.props;
    if (isConnected && pingOnlyIfOffline === true) {
      return;
    }
    this.checkInternet();
  };

  handleConnectivityChange = (
    { isConnected }: NetInfoState,
    probeResult?: InternetAccessResult,
  ) => {
    if (probeResult && !isLatestProbeCredential(probeResult.credential)) {
      return;
    }

    this.lastProbeResult = probeResult || null;

    let status = INTERNET_ACCESS_STATUS.UNKNOWN;
    if (probeResult) {
      const { status: probeStatus } = probeResult;
      status = probeStatus;
    } else if (isConnected === true) {
      status = INTERNET_ACCESS_STATUS.ONLINE;
    } else if (isConnected === false) {
      status = INTERNET_ACCESS_STATUS.OFFLINE;
    }

    this.setState({
      isConnected,
      status,
      credential: probeResult ? probeResult.credential : null,
      isCaptivePortal: probeResult ? probeResult.isCaptivePortal : false,
    });
  };

  render() {
    const { children } = this.props;
    return children(this.state);
  }
}

export default NetworkConnectivity;
