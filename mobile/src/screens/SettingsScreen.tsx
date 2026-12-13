import { Ionicons } from '@expo/vector-icons';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Server,
  ShieldCheck,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import { describeError, fetchStatus } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { Card } from '../components/Card';
import { TailnetCard } from '../components/TailnetCard';
import {
  isTailnetAvailable,
  listPeers,
  useNodeStatus,
  type TailnetPeer,
} from '../network/tailnetNode';
import { clearHostConfig, saveHostConfig } from '../storage/credentials';
import { clearPhoneKey, loadPhoneKey } from '../storage/phoneKey';
import type { HostConfig } from '../types';
import { APP_VERSION, IS_BETA } from '../update/channel';

const FIELD =
  'mt-2 rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3.5 text-sm text-fog-100';

const PEER_POLL_MS = 5000;

/** The field shows only the host. The https:// part is fixed in front of it. */
function stripScheme(value: string): string {
  return value.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
}

/** The host to dial for a tailnet machine: the MagicDNS name, else the name. */
function peerHost(peer: TailnetPeer): string {
  return peer.dnsName || peer.hostname;
}

/**
 * The machines in the tailnet, read again on a timer while the node is
 * connected. The node is the only way to name them, so it must be on first.
 */
function usePeers(enabled: boolean): TailnetPeer[] {
  const [peers, setPeers] = useState<TailnetPeer[]>([]);

  useEffect(() => {
    if (!enabled) {
      setPeers([]);
      return;
    }
    let active = true;
    const read = () => {
      if (!active) {
        return;
      }
      const next = listPeers();
      setPeers((prev) =>
        prev.length === next.length &&
        prev.every((item, index) => item.hostname === next[index]?.hostname && item.online === next[index]?.online)
          ? prev
          : next,
      );
    };
    read();
    const timer = setInterval(read, PEER_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled]);

  return peers;
}

type Props = {
  initial: HostConfig | null;
  onSaved: (config: HostConfig) => void;
  onCancel?: () => void;
  onUnpaired?: () => void;
  onCheckForUpdates?: () => void;
  checkingForUpdates?: boolean;
  updateNote?: string | null;
};

export function SettingsScreen({
  initial,
  onSaved,
  onCancel,
  onUnpaired,
  onCheckForUpdates,
  checkingForUpdates = false,
  updateNote,
}: Props) {
  const [host, setHost] = useState(stripScheme(initial?.baseUrl ?? ''));
  const [token, setToken] = useState(initial?.token ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [labelTouched, setLabelTouched] = useState(Boolean(initial?.label));
  const [advanced, setAdvanced] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** True when this phone holds the laptop password for phone unlock. */
  const [hasSavedLogin, setHasSavedLogin] = useState(false);
  const [removingLogin, setRemovingLogin] = useState(false);

  useEffect(() => {
    let active = true;
    loadPhoneKey()
      .then((key) => {
        if (active) {
          setHasSavedLogin(key !== null);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const supported = isTailnetAvailable();
  const [node] = useNodeStatus();
  const nodeConnected = supported && node.state === 'connected';
  const peers = usePeers(nodeConnected);

  const choose = (peer: TailnetPeer) => {
    setHost(peerHost(peer));
    // The tailnet name is the label until the person changes it themselves.
    if (!labelTouched) {
      setLabel(peer.hostname);
    }
    setError(null);
    setNotice(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveHostConfig({ baseUrl: `https://${host}`, token, label });
      onSaved(next);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveHostConfig({ baseUrl: `https://${host}`, token, label });
      const status = await fetchStatus(next);
      const capacity = status.battery.capacity;
      setNotice(
        capacity != null ? `Connected. Battery at ${capacity}%.` : 'Connected to the host.',
      );
    } catch (err) {
      setError(describeError(err));
    } finally {
      setTesting(false);
    }
  };

  const unpair = () => {
    Alert.alert('Unpair this host?', 'The saved URL and token are erased from this device.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unpair',
        style: 'destructive',
        onPress: async () => {
          await clearHostConfig();
          setHost('');
          setToken('');
          setLabel('');
          setLabelTouched(false);
          setNotice(null);
          setError(null);
          onUnpaired?.();
        },
      },
    ]);
  };

  /** Forget the laptop password that Phone unlock uses. It lives on this phone only. */
  const removeSavedLogin = () => {
    Alert.alert(
      'Remove the saved login?',
      'Latch forgets the laptop password on this phone. You can log in with the password again and save it later.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setRemovingLogin(true);
            setError(null);
            setNotice(null);
            try {
              await clearPhoneKey();
              setHasSavedLogin(false);
              setNotice('Saved login removed from this phone.');
            } catch {
              setError('This phone could not remove the saved login.');
            } finally {
              setRemovingLogin(false);
            }
          },
        },
      ],
    );
  };

  const selected = stripScheme(host);

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-ink-950"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 48 }}
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row items-center">
          {onCancel ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to dashboard"
              onPress={onCancel}
              className="mr-3 rounded-2xl border border-ink-700 bg-ink-900 p-2.5"
            >
              <ArrowLeft size={18} color="#C3CBD8" />
            </Pressable>
          ) : null}
          <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
        </View>

        <Text className="mt-3 text-3xl font-semibold text-fog-100">
          {initial ? 'Host settings' : 'Pair your Mint host'}
        </Text>
        <Text className="mt-2 text-sm leading-5 text-fog-400">
          Latch reaches the host only through Tailscale on HTTPS. The token is kept in the
          Android Keystore.
        </Text>

        <Card className="mt-6">
          <View className="flex-row items-center">
            <ShieldCheck size={14} color="#8A94A6" />
            <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">
              Tailscale on this phone
            </Text>
          </View>
          <Text className="mt-2 text-sm leading-5 text-fog-300">
            Latch runs Tailscale inside the app. You do not need the Tailscale app and you do
            not turn on the VPN. Sign in once at the bottom of this screen; after that the node
            stays signed in and stays on when you close Latch.
          </Text>
          <Text className="mt-2 text-xs text-fog-500">
            Keep the Tailscale app off. Only one Tailscale node should run for this phone.
          </Text>
        </Card>

        <Card className="mt-4">
          <View className="flex-row items-center justify-between">
            <View className="flex-row items-center">
              <Server size={14} color="#8A94A6" />
              <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">Host</Text>
            </View>
            {nodeConnected ? (
              <Text className="text-[11px] text-fog-500">
                {peers.length} {peers.length === 1 ? 'machine' : 'machines'}
              </Text>
            ) : null}
          </View>

          {!supported ? (
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              This build has no embedded tailnet. Type the host under Advanced.
            </Text>
          ) : !nodeConnected ? (
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              Start the embedded node at the bottom of this screen. Latch then lists the
              machines in your tailnet here, so you only pick one.
            </Text>
          ) : peers.length === 0 ? (
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              No other machine in your tailnet yet. Turn Tailscale on for the Mint laptop, then
              check again.
            </Text>
          ) : (
            peers.map((peer) => {
              const isSelected = selected === peerHost(peer);
              return (
                <Pressable
                  key={peer.hostname}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  onPress={() => choose(peer)}
                  className={`mt-2 flex-row items-center justify-between rounded-2xl border px-4 py-3 ${
                    isSelected ? 'border-mint-400 bg-ink-800' : 'border-ink-700 bg-ink-900'
                  }`}
                >
                  <View className="flex-1 pr-3">
                    <Text className="text-sm text-fog-100">{peer.hostname}</Text>
                    <Text className="mt-0.5 font-mono text-[11px] text-fog-500">
                      {peer.online ? peer.ip || 'online' : `${peer.ip || 'no address'} · offline`}
                    </Text>
                  </View>
                  {isSelected ? <Check size={16} color="#59E0B0" /> : null}
                </Pressable>
              );
            })
          )}

          {selected ? (
            <Text className="mt-3 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              https://{selected}
            </Text>
          ) : null}

          <View className="mt-5 flex-row items-center">
            <KeyRound size={14} color="#8A94A6" />
            <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">
              Bearer token
            </Text>
          </View>
          <View className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 pr-2">
            <TextInput
              value={token}
              onChangeText={setToken}
              placeholder="token from ~/.config/host-control/env"
              placeholderTextColor="#626C7D"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry={!showToken}
              className="flex-1 px-4 py-3.5 font-mono text-sm text-fog-100"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={showToken ? 'Hide token' : 'Show token'}
              onPress={() => setShowToken((value) => !value)}
              className="p-2"
            >
              {showToken ? (
                <EyeOff size={18} color="#8A94A6" />
              ) : (
                <Eye size={18} color="#8A94A6" />
              )}
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: advanced }}
            onPress={() => setAdvanced((value) => !value)}
            className="mt-4 flex-row items-center"
          >
            {advanced ? (
              <ChevronUp size={16} color="#8A94A6" />
            ) : (
              <ChevronDown size={16} color="#8A94A6" />
            )}
            <Text className="ml-2 text-sm text-fog-300">Advanced</Text>
          </Pressable>

          {advanced ? (
            <View>
              <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">
                Label (optional)
              </Text>
              <TextInput
                value={label}
                onChangeText={(value) => {
                  setLabel(value);
                  setLabelTouched(true);
                }}
                placeholder="Mint host"
                placeholderTextColor="#626C7D"
                className={FIELD}
              />
              <Text className="mt-1.5 text-xs text-fog-500">
                The name Latch shows. It starts as the tailnet name of the machine.
              </Text>

              <Text className="mt-5 text-[11px] uppercase tracking-[2px] text-fog-500">
                Host URL
              </Text>
              <View className="mt-2 flex-row items-center rounded-2xl border border-ink-700 bg-ink-900 pl-4">
                <Text className="py-3.5 font-mono text-sm text-fog-500">https://</Text>
                <TextInput
                  value={host}
                  onChangeText={(value) => setHost(stripScheme(value))}
                  placeholder="mint.tailnet.ts.net"
                  placeholderTextColor="#626C7D"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  inputMode="url"
                  className="flex-1 py-3.5 font-mono text-sm text-fog-100"
                />
              </View>
              <Text className="mt-1.5 text-xs text-fog-500">
                Type the host name only. The https:// part is already there.
              </Text>
            </View>
          ) : null}
        </Card>

        {error ? (
          <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <Ionicons name="warning-outline" size={18} color="#F26D6D" />
            <Text className="ml-3 flex-1 text-sm text-fog-300">{error}</Text>
          </View>
        ) : null}

        {notice ? (
          <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
            <Ionicons name="checkmark-circle-outline" size={18} color="#59E0B0" />
            <Text className="ml-3 flex-1 text-sm text-fog-300">{notice}</Text>
          </View>
        ) : null}

        <View className="mt-6">
          <ActionButton label="Save and connect" onPress={save} loading={busy} />
        </View>
        <View className="mt-3">
          <ActionButton
            label={testing ? 'Testing…' : 'Test connection'}
            onPress={test}
            variant="ghost"
            loading={testing}
          />
        </View>

        {initial ? (
          <Pressable
            accessibilityRole="button"
            onPress={unpair}
            className="mt-5 items-center py-2"
          >
            <Text className="text-sm text-rose-400">Unpair this host</Text>
          </Pressable>
        ) : null}

        {hasSavedLogin ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Remove the saved login"
            disabled={removingLogin}
            onPress={removeSavedLogin}
            className="mt-1 items-center py-2"
          >
            <Text className="text-sm text-rose-400">
              {removingLogin ? 'Removing…' : 'Remove the saved login'}
            </Text>
          </Pressable>
        ) : null}

        <TailnetCard />

        <Card className="mt-8">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">
            On the Mint laptop
          </Text>
          <View className="mt-3">
            <Text className="text-sm leading-5 text-fog-300">
              1. Install Tailscale on the laptop and sign in to your tailnet:
            </Text>
            <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              https://tailscale.com/download/linux
            </Text>
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              2. Start the daemon on 127.0.0.1:8765 and keep HTTPS Serve running.
              Serve needs root, so use sudo once:
            </Text>
            <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              {'sudo tailscale serve --bg --https=443 \\\n  http://127.0.0.1:8765'}
            </Text>
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              3. Copy the token from the host env file:
            </Text>
            <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              ~/.config/host-control/env
            </Text>
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              4. Sign in once in the tailnet card below, then save.
            </Text>
          </View>
        </Card>

        <Card className="mt-6">
          <View className="flex-row items-center justify-between">
            <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">App version</Text>
            {IS_BETA ? (
              <View className="rounded-full border border-amber-400 px-2.5 py-0.5">
                <Text className="text-[10px] uppercase tracking-[2px] text-amber-400">Beta</Text>
              </View>
            ) : null}
          </View>
          <Text className="mt-3 font-mono text-sm text-fog-100">Latch {APP_VERSION}</Text>
          <Text className="mt-2 text-sm leading-5 text-fog-400">
            {IS_BETA
              ? 'Beta build. It does not listen for official releases. Install a new APK by hand.'
              : 'Stable build. Latch looks for a newer official release once a day, after midnight.'}
          </Text>
          {!IS_BETA && onCheckForUpdates ? (
            <Pressable
              accessibilityRole="button"
              disabled={checkingForUpdates}
              onPress={onCheckForUpdates}
              className="mt-4 flex-row items-center"
            >
              {checkingForUpdates ? (
                <ActivityIndicator color="#59E0B0" size="small" />
              ) : (
                <Text className="text-sm text-mint-400">Check for updates</Text>
              )}
            </Pressable>
          ) : null}
          {updateNote ? (
            <Text className="mt-3 text-sm text-fog-400">{updateNote}</Text>
          ) : null}
        </Card>

        {busy || testing ? (
          <View className="mt-6 items-center">
            <ActivityIndicator color="#59E0B0" />
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
