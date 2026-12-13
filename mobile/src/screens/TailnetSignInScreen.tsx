import { ArrowRight, Link2, ShieldCheck } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';

import { describeError } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import {
  isTailnetAvailable,
  startNode,
  useNodeStatus,
} from '../network/tailnetNode';
import { signInWithSheet, useCloseLoginSheetOnConnect } from '../network/tailnetLogin';
import { nodeView } from '../network/tailnetView';

const DOT: Record<string, string> = {
  Connected: 'bg-mint-400',
  Starting: 'bg-amber-400',
  'Needs sign-in': 'bg-amber-400',
  Off: 'bg-fog-500',
};

/**
 * The first screen of the setup, and the screen the app shows whenever the
 * embedded tailnet is not connected. One job: get the node signed in and on.
 *
 * The node keeps its identity in the app files folder, so an app update does
 * not need a new sign-in. The screen only shows the sign-in button, and turns
 * the node on when the person asks for it.
 */
export function TailnetSignInScreen() {
  const supported = isTailnetAvailable();
  const [status] = useNodeStatus(1500);
  const view = nodeView(status);
  const [busy, setBusy] = useState<'on' | 'signin' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** A link that Tailscale made after the sheet closed, shown, not reopened. */
  const [freshLink, setFreshLink] = useState('');
  const connected = status.state === 'connected';

  // The sign-in page runs in a browser sheet over Latch. Tailscale sends no
  // redirect back, so close the sheet when the node reports the sign-in.
  useCloseLoginSheetOnConnect(connected);

  // This screen turns nothing on by itself. A node that the person stopped
  // stays stopped, and a sign-in that is already saved is reused on the next
  // start, so no new login is asked for.


  const turnOn = useCallback(async () => {
    setBusy('on');
    setError(null);
    try {
      await startNode();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }, []);

  // Sign in, then wait for the node itself to report the finished sign-in. The
  // browser sheet never sends anything back, so only the node can confirm it.
  const signIn = useCallback(async () => {
    setBusy('signin');
    setError(null);
    setFreshLink('');
    try {
      const outcome = await signInWithSheet();
      if (!outcome.connected) {
        setFreshLink(outcome.freshURL);
        setError('Tailscale did not confirm the sign-in. Tap Sign in to Tailscale again.');
      }
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }, []);

  return (
    <ScrollView
      className="flex-1 bg-ink-950"
      contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 24, paddingBottom: 40 }}
    >
      <View className="flex-row items-center">
        <View className="h-9 w-9 items-center justify-center rounded-xl border border-ink-700 bg-ink-900">
          <ShieldCheck size={18} color="#59E0B0" />
        </View>
        <Text className="ml-3 text-[11px] uppercase tracking-[4px] text-fog-300">Latch</Text>
      </View>

      <Text className="mt-8 text-3xl font-semibold leading-9 text-fog-100">
        Join your private network
      </Text>
      <Text className="mt-3 text-sm leading-6 text-fog-300">
        Latch runs Tailscale inside the app. Sign in here once. After that the node stays signed
        in, and an app update needs no new sign-in.
      </Text>

      <View className="mt-8 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3">
        <View className={`h-2 w-2 rounded-full ${DOT[view.label] ?? 'bg-fog-500'}`} />
        <Text className="ml-3 flex-1 text-sm text-fog-100">{view.label}</Text>
        {connected ? <Text className="font-mono text-[11px] text-fog-500">{status.selfIP}</Text> : null}
      </View>

      {status.detail && !connected ? (
        <Text className="mt-2 font-mono text-[11px] text-fog-400">{status.detail}</Text>
      ) : null}

      <View className="mt-8">
        {!supported ? (
          <View className="rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <Text className="text-sm leading-5 text-fog-300">
              This build has no embedded tailnet. Install the Android release of Latch.
            </Text>
          </View>
        ) : connected ? (
          <View className="flex-row items-center rounded-2xl border border-mint-400/40 bg-ink-900 p-4">
            <View className="h-9 w-9 items-center justify-center rounded-full bg-mint-400/15">
              <ArrowRight size={18} color="#59E0B0" />
            </View>
            <View className="ml-3 flex-1">
              <Text className="text-sm font-semibold text-fog-100">Connected</Text>
              <Text className="mt-0.5 text-xs text-fog-400">Taking you in…</Text>
            </View>
          </View>
        ) : view.showAuthLink ? (
          <ActionButton
            label="Open the sign-in page"
            onPress={() => void signIn()}
            loading={busy === 'signin'}
            icon={<Link2 size={18} color="#0A0C10" />}
          />
        ) : status.signedIn ? (
          <ActionButton
            label="Turn the tailnet on"
            onPress={() => void turnOn()}
            loading={busy === 'on'}
          />
        ) : (
          <ActionButton
            label="Sign in to Tailscale"
            onPress={() => void signIn()}
            loading={busy === 'signin'}
          />
        )}
      </View>

      {busy && !connected ? (
        <View className="mt-6 flex-row items-center">
          <ActivityIndicator color="#59E0B0" size="small" />
          <Text className="ml-3 text-sm text-fog-300">
            {busy === 'signin' ? 'Waiting for Tailscale…' : 'Starting the node…'}
          </Text>
        </View>
      ) : null}

      {error ? <Text className="mt-4 text-sm leading-5 text-rose-400">{error}</Text> : null}

      {freshLink ? (
        <View className="mt-3 rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Text className="text-xs leading-5 text-fog-400">
            Tailscale made a new sign-in link. It is shown here so no second page opens.
          </Text>
          <Text selectable className="mt-2 font-mono text-[11px] text-fog-200">
            {freshLink}
          </Text>
        </View>
      ) : null}

      {supported && !connected ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => void (view.signedIn && view.action === 'start' ? turnOn() : signIn())}
          className="mt-6 self-start py-2"
        >
          <Text className="text-sm text-fog-300">Something not right? Try again</Text>
        </Pressable>
      ) : null}

      <Text className="mt-10 text-xs leading-5 text-fog-400">
        Use one Tailscale account for the phone and the laptop. Keep the Tailscale app off: only
        the node inside Latch should run on this phone.
      </Text>
    </ScrollView>
  );
}
