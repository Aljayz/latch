import { ShieldOff } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';

import {
  isTailnetAvailable,
  readAuthURL,
  startNode,
  stopNode,
  useNodeStatus,
  type TailnetStatus,
} from '../network/tailnetNode';
import { ActionButton } from './ActionButton';
import { Card } from './Card';

const DOT: Record<TailnetStatus['state'], string> = {
  connected: 'bg-mint-400',
  'needs-auth': 'bg-amber-400',
  disconnected: 'bg-fog-500',
};

const LABEL: Record<TailnetStatus['state'], string> = {
  connected: 'Connected',
  'needs-auth': 'Needs sign-in',
  disconnected: 'Off',
};

/**
 * The embedded Tailscale node. It runs in the app, so the phone needs no
 * Tailscale app. Start it once, sign in with the link, and the node stays.
 * The node keeps this phone's identity in the app files folder, so an app
 * update does not add a second node to the tailnet.
 */
export function TailnetCard() {
  const supported = isTailnetAvailable();
  const [status, refresh] = useNodeStatus();
  const [authURL, setAuthURL] = useState(() => readAuthURL());
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<'start' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The sign-in link arrives a moment after the start, so keep the newest one.
  useEffect(() => {
    if (status.authURL) {
      setAuthURL(status.authURL);
    }
    if (status.state !== 'disconnected') {
      setRunning(true);
    }
  }, [status]);

  const start = async () => {
    setBusy('start');
    setError(null);
    setNotice(null);
    try {
      await startNode();
      setRunning(true);
      refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The tailnet node did not start.');
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    setBusy('stop');
    setError(null);
    setNotice(null);
    try {
      await stopNode();
      setRunning(false);
      refresh();
      setNotice('The node is off. Its sign-in is kept for the next start.');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The node did not stop.');
    } finally {
      setBusy(null);
    }
  };

  const signIn = () => {
    if (!authURL) {
      setNotice('The sign-in link is not ready yet. Check again in a moment.');
      return;
    }
    Linking.openURL(authURL).catch(() => setError('No browser on this phone could open the link.'));
  };

  return (
    <Card className="mt-6">
      <View className="flex-row items-center justify-between">
        <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Embedded tailnet</Text>
        <View className="flex-row items-center">
          <View className={`h-2 w-2 rounded-full ${DOT[status.state]}`} />
          <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-400">
            {LABEL[status.state]}
          </Text>
        </View>
      </View>

      {!supported ? (
        <Text className="mt-3 text-sm leading-5 text-fog-300">
          This build has no embedded tailnet module. Use the Android build of Latch.
        </Text>
      ) : (
        <>
          <Text className="mt-3 text-sm leading-5 text-fog-300">
            Tailscale runs inside Latch, so this phone needs no Tailscale app. Sign in once, and the
            node stays.
          </Text>

          {status.state === 'connected' ? (
            <Text className="mt-3 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              {status.hostname || 'latch-phone'} · {status.selfIP || 'no address'}
            </Text>
          ) : null}

          {status.state === 'needs-auth' ? (
            <Pressable accessibilityRole="button" onPress={signIn} className="mt-3">
              <Text className="text-sm text-mint-400">Open the Tailscale sign-in page</Text>
            </Pressable>
          ) : null}

          <View className="mt-4">
            {running ? (
              <ActionButton
                label="Stop the node"
                variant="ghost"
                onPress={stop}
                loading={busy === 'stop'}
              />
            ) : (
              <ActionButton
                label="Start the embedded node"
                onPress={start}
                loading={busy === 'start'}
              />
            )}
          </View>

          <View className="mt-4 flex-row items-start">
            <ShieldOff size={14} color="#8A94A6" />
            <Text className="ml-2 flex-1 text-[11px] leading-4 text-fog-500">
              The node keeps this phone's identity in app storage, so an update does not ask you to
              sign in again or add a second node.
            </Text>
          </View>
        </>
      )}

      {error ? <Text className="mt-3 text-sm text-rose-400">{error}</Text> : null}
      {notice ? <Text className="mt-3 text-sm text-fog-300">{notice}</Text> : null}
    </Card>
  );
}
