import { ArrowLeft, Eye, EyeOff, KeyRound } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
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
import { normalizeConfig, saveHostConfig } from '../storage/credentials';
import type { HostConfig } from '../types';

type Props = {
  /** The machine from the picker, or '' when the person types the address. */
  host: string;
  /** The saved setup, when this machine is already paired. Its token is filled in. */
  initial?: HostConfig | null;
  onBack: () => void;
  onSaved: (config: HostConfig) => void;
};

const FIELD =
  'mt-2 rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3.5 text-sm text-fog-100';

/** The host shows without the scheme. The https:// part is fixed. */
function stripScheme(value: string): string {
  return value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '');
}

/**
 * Step 3: the bearer token. Latch checks the token with one request before it
 * saves anything, so a wrong token never replaces a working setup.
 */
/** True when the saved setup points at this same machine. */
function sameHost(initial: HostConfig | null | undefined, host: string): boolean {
  if (!initial) {
    return false;
  }
  return stripScheme(initial.baseUrl).toLowerCase() === stripScheme(host).toLowerCase();
}

export function TokenScreen({ host, initial, onBack, onSaved }: Props) {
  const known = sameHost(initial, host);
  const [hostName, setHostName] = useState(stripScheme(host));
  const [token, setToken] = useState(known ? (initial?.token ?? '') : '');
  const [label, setLabel] = useState(known ? (initial?.label ?? '') : '');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const candidate = normalizeConfig({
        baseUrl: `https://${stripScheme(hostName)}`,
        token,
        label,
      });
      await fetchStatus(candidate);
      const saved = await saveHostConfig(candidate);
      onSaved(saved);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }, [hostName, label, onSaved, token]);

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-ink-950"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 24, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to the machine list"
          onPress={onBack}
          className="mb-6 h-10 w-10 items-center justify-center rounded-2xl border border-ink-700 bg-ink-900"
        >
          <ArrowLeft size={18} color="#C3CBD8" />
        </Pressable>

        <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Step 3 of 3</Text>
        <Text className="mt-3 text-3xl font-semibold text-fog-100">Enter the token</Text>
        <Text className="mt-2 text-sm leading-5 text-fog-400">
          The host token is the password Latch uses for its requests. Copy it from the laptop.
        </Text>

        <View className="mt-6 rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Host</Text>
          <View className="mt-2 flex-row items-center">
            <Text className="font-mono text-sm text-fog-500">https://</Text>
            <TextInput
              value={hostName}
              onChangeText={(value) => setHostName(stripScheme(value))}
              placeholder="mint-laptop.tail1234.ts.net"
              placeholderTextColor="#626C7D"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              inputMode="url"
              className="flex-1 py-1 font-mono text-sm text-fog-100"
            />
          </View>
        </View>

        <Text className="mt-6 text-[11px] uppercase tracking-[2px] text-fog-500">Token</Text>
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
            {showToken ? <EyeOff size={18} color="#8A94A6" /> : <Eye size={18} color="#8A94A6" />}
          </Pressable>
        </View>

        <Text className="mt-6 text-[11px] uppercase tracking-[2px] text-fog-500">
          Name (optional)
        </Text>
        <TextInput
          value={label}
          onChangeText={setLabel}
          placeholder="Mint laptop"
          placeholderTextColor="#626C7D"
          className={FIELD}
        />

        {error ? <Text className="mt-4 text-sm leading-5 text-rose-400">{error}</Text> : null}

        <View className="mt-7">
          <ActionButton
            label="Connect"
            onPress={() => void connect()}
            loading={busy}
            icon={<KeyRound size={18} color="#0A0C10" />}
          />
        </View>

        {busy ? (
          <View className="mt-5 flex-row items-center">
            <ActivityIndicator color="#59E0B0" size="small" />
            <Text className="ml-3 text-sm text-fog-400">Checking the token…</Text>
          </View>
        ) : null}

        <View className="mt-10 rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">On the laptop</Text>
          <Text className="mt-2 text-sm leading-5 text-fog-300">
            The token is in this file. Copy the line that starts with LATCH_TOKEN:
          </Text>
          <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
            ~/.config/host-control/env
          </Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
