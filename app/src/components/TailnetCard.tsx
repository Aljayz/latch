import { Lock, Moon, Power, RotateCcw, ShieldOff } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Pressable, Text, View } from 'react-native';

import type { HostConfig } from '../types';
import {
  isTailnetAvailable,
  readAuthURL,
  readStatus,
  sendAction,
  startNode,
  stopNode,
  type TailnetAction,
  type TailnetStatus,
} from '../network/tailnetNode';
import { ActionButton } from './ActionButton';
import { Card } from './Card';

const POLL_MS = 2500;

const POWER_ACTIONS: { action: TailnetAction; label: string; question: string }[] = [
  { action: 'sleep', label: 'Sleep', question: 'Put the laptop to sleep?' },
  { action: 'reboot', label: 'Reboot', question: 'Reboot the laptop now?' },
  { action: 'shutdown', label: 'Shut down', question: 'Shut the laptop down now?' },
];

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

type Props = {
  config: HostConfig | null;
};

/**
 * The embedded Tailscale node. It runs in the app, so the phone needs no
 * Tailscale app. Start it, sign in with the link, then use the four actions.
 */
export function TailnetCard({ config }: Props) {
  const supported = isTailnetAvailable();
  const [status, setStatus] = useState<TailnetStatus>(() => readStatus());
  const [authURL, setAuthURL] = useState(() => readAuthURL());
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState<'start' | 'stop' | TailnetAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(() => {
    const next = readStatus();
    setStatus(next);
    setAuthURL(next.authURL || readAuthURL());
    if (next.state !== 'disconnected') {
      setRunning(true);
    }
  }, []);

  // Ask the node for its state only while it runs, so the screen stays quiet.
  useEffect(() => {
    if (!running) {
      return;
    }
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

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
      setStatus(readStatus());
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

  const send = (action: TailnetAction) => {
    if (!config) {
      return;
    }
    const run = async () => {
      setBusy(action);
      setError(null);
      setNotice(null);
      try {
        await sendAction(config, action);
        setNotice(`The laptop accepted "${action}".`);
      } catch (problem) {
        setError(problem instanceof Error ? problem.message : 'The laptop did not answer.');
      } finally {
        setBusy(null);
      }
    };

    const power = POWER_ACTIONS.find((entry) => entry.action === action);
    if (!power) {
      void run();
      return;
    }
    Alert.alert(power.question, 'You will not be able to undo this from the phone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: power.label, style: 'destructive', onPress: () => void run() },
    ]);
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

          {status.state === 'connected' && config ? (
            <View className="mt-5">
              <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">
                Actions over the tailnet
              </Text>
              <View className="mt-3">
                <ActionButton
                  label="Lock"
                  icon={<Lock size={18} color="#0A0C10" />}
                  onPress={() => send('lock')}
                  loading={busy === 'lock'}
                />
              </View>
              <View className="mt-2 flex-row" style={{ gap: 8 }}>
                {POWER_ACTIONS.map((entry) => (
                  <View key={entry.action} className="flex-1">
                    <ActionButton
                      label={entry.label}
                      variant="ghost"
                      onPress={() => send(entry.action)}
                      loading={busy === entry.action}
                      icon={
                        entry.action === 'sleep' ? (
                          <Moon size={16} color="#F2F5F9" />
                        ) : entry.action === 'reboot' ? (
                          <RotateCcw size={16} color="#F2F5F9" />
                        ) : (
                          <Power size={16} color="#F2F5F9" />
                        )
                      }
                    />
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {status.state === 'connected' && !config ? (
            <Text className="mt-4 text-sm leading-5 text-fog-400">
              Save a host first. The node needs its address and token.
            </Text>
          ) : null}

          <View className="mt-4 flex-row items-start">
            <ShieldOff size={14} color="#8A94A6" />
            <Text className="ml-2 flex-1 text-[11px] leading-4 text-fog-500">
              Lock, sleep, reboot and shutdown only. Latch never sends a shell command, and it
              cannot unlock the laptop lock screen.
            </Text>
          </View>
        </>
      )}

      {error ? <Text className="mt-3 text-sm text-rose-400">{error}</Text> : null}
      {notice ? <Text className="mt-3 text-sm text-fog-300">{notice}</Text> : null}
    </Card>
  );
}
