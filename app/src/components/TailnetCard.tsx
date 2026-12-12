import { Shuffle, ShieldCheck, ShieldOff } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, Text, View } from 'react-native';

import {
  isTailnetAvailable,
  readAuthURL,
  signOutNode,
  startNode,
  stopNode,
  useNodeStatus,
} from '../network/tailnetNode';
import { nodeView } from '../network/tailnetView';
import { ActionButton } from './ActionButton';
import { Card } from './Card';

const DOT: Record<string, string> = {
  Connected: 'bg-mint-400',
  Starting: 'bg-amber-400',
  'Needs sign-in': 'bg-amber-400',
  Off: 'bg-fog-500',
};

/** Wait for the sign-in link, which arrives a moment after a start. */
async function waitForAuthURL(): Promise<string> {
  for (let i = 0; i < 20; i += 1) {
    const url = readAuthURL();
    if (url) {
      return url;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return '';
}

/**
 * The embedded Tailscale node. It runs in the app, so the phone needs no
 * Tailscale app and no VPN. Once the person signs in, the node stays signed in:
 * a stop and a start keep the same identity, and a foreground service keeps the
 * node on after the app window closes. Sign out is the only way to forget it.
 */
export function TailnetCard() {
  const supported = isTailnetAvailable();
  const [status, refresh] = useNodeStatus();
  const view = nodeView(status);
  const [busy, setBusy] = useState<'signin' | 'start' | 'stop' | 'signout' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (status.authURL) {
      setNotice('Open the Tailscale sign-in page, then come back here.');
    }
  }, [status.authURL]);

  const run = async (
    kind: 'signin' | 'start' | 'stop' | 'signout',
    action: () => Promise<void>,
    message: string | null,
  ) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await action();
      refresh();
      if (message) {
        setNotice(message);
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The node did not answer.');
    } finally {
      setBusy(null);
    }
  };

  /** Sign in once. The node then stays signed in until Sign out. */
  const signIn = () =>
    run(
      'signin',
      async () => {
        await startNode();
        const url = readAuthURL() || (await waitForAuthURL());
        if (url) {
          await Linking.openURL(url).catch(() => {
            throw new Error('No browser on this phone could open the link.');
          });
        } else {
          throw new Error('Tailscale did not send a sign-in link. Try Sign in again.');
        }
      },
      null,
    );

  const turnOn = () =>
    run('start', startNode, 'The node is on. It stays on after you close Latch.');

  const turnOff = () =>
    run(
      'stop',
      stopNode,
      'The node is off. Your sign-in is kept, so the next start needs no login.',
    );

  const signOut = () => {
    Alert.alert(
      'Sign out of the tailnet?',
      'The node turns off and this phone forgets the sign-in. You must sign in again to use the host.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: () =>
            run('signout', signOutNode, 'Signed out. Sign in again to reach your host.'),
        },
      ],
    );
  };

  const openLink = () => {
    if (!status.authURL) {
      setNotice('The sign-in link is not ready yet. Wait a moment.');
      return;
    }
    Linking.openURL(status.authURL).catch(() =>
      setError('No browser on this phone could open the link.'),
    );
  };

  return (
    <Card className="mt-6">
      <View className="flex-row items-center justify-between">
        <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Embedded tailnet</Text>
        <View className="flex-row items-center">
          <View className={`h-2 w-2 rounded-full ${DOT[view.label] ?? 'bg-fog-500'}`} />
          <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-400">
            {view.label}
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
            Tailscale runs inside Latch, so this phone needs no Tailscale app. Sign in once. After
            that you can turn the node on or off without signing in again.
          </Text>

          {status.state === 'connected' ? (
            <Text className="mt-3 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              {status.hostname || 'latch-phone'} · {status.selfIP || 'no address'}
            </Text>
          ) : null}

          {view.showAuthLink ? (
            <Pressable accessibilityRole="button" onPress={openLink} className="mt-3">
              <Text className="text-sm text-mint-400">Open the Tailscale sign-in page</Text>
            </Pressable>
          ) : null}

          <View className="mt-4">
            {view.showSignIn ? (
              <ActionButton
                label="Sign in to Tailscale"
                onPress={signIn}
                loading={busy === 'signin'}
              />
            ) : view.action === 'stop' ? (
              <ActionButton
                label="Turn the node off"
                variant="ghost"
                onPress={turnOff}
                loading={busy === 'stop'}
              />
            ) : (
              <ActionButton
                label="Turn the node on"
                onPress={turnOn}
                loading={busy === 'start'}
              />
            )}
          </View>

          {view.showSignOut ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy !== null}
              onPress={signOut}
              className="mt-4 flex-row items-center"
            >
              <ShieldCheck size={14} color="#F26D6D" />
              <Text className="ml-2 text-sm text-rose-400">Sign out of the tailnet</Text>
            </Pressable>
          ) : (
            <View className="mt-4 flex-row items-start">
              <Shuffle size={14} color="#8A94A6" />
              <Text className="ml-2 flex-1 text-[11px] leading-4 text-fog-500">
                Sign in makes a new node for this phone. The old node stays in your tailnet list
                until you remove it there.
              </Text>
            </View>
          )}

          <View className="mt-4 flex-row items-start">
            <ShieldOff size={14} color="#8A94A6" />
            <Text className="ml-2 flex-1 text-[11px] leading-4 text-fog-500">
              The node keeps this phone's identity in app storage and stays on after you close
              Latch. Only Sign out or Turn the node off stops it.
            </Text>
          </View>
        </>
      )}

      {error ? <Text className="mt-3 text-sm text-rose-400">{error}</Text> : null}
      {notice ? <Text className="mt-3 text-sm text-fog-300">{notice}</Text> : null}
    </Card>
  );
}
