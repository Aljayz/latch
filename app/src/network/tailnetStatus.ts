import NetInfo, { NetInfoStateType, useNetInfo } from '@react-native-community/netinfo';
import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchHealth, LatchError } from '../api/hostClient';
import type { HostConfig } from '../types';

export type TailnetState = 'checking' | 'online' | 'offline' | 'unreachable';

/**
 * NetInfo reports "wifi" on some Android builds even while a VPN is running,
 * so the VPN flag is only a hint. The /health probe decides reachability.
 */
export function useTailnetStatus(config: HostConfig | null) {
  const net = useNetInfo();
  const [state, setState] = useState<TailnetState>('checking');
  const [detail, setDetail] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const probe = useCallback(async () => {
    if (!config) {
      setState('unreachable');
      setDetail('No host paired yet.');
      return;
    }
    if (net.isConnected === false) {
      setState('offline');
      setDetail('This phone has no network.');
      return;
    }

    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setState('checking');

    try {
      await fetchHealth(config, 4000);
      if (!controller.signal.aborted) {
        setState('online');
        setDetail(null);
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }
      setState('unreachable');
      setDetail(
        error instanceof LatchError ? error.message : 'The host did not answer.',
      );
    }
  }, [config, net.isConnected]);

  useEffect(() => {
    probe();
    return () => inFlight.current?.abort();
  }, [probe]);

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener(() => {
      probe();
    });
    return () => unsubscribe();
  }, [probe]);

  return {
    state,
    detail,
    probe,
    vpnHint: net.type === NetInfoStateType.vpn,
    connected: net.isConnected !== false,
  };
}
