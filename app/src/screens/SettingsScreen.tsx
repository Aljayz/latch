import { Ionicons } from '@expo/vector-icons';
import { ArrowLeft, Eye, EyeOff, KeyRound, Server } from 'lucide-react-native';
import { useState } from 'react';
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
import { clearHostConfig, saveHostConfig } from '../storage/credentials';
import type { HostConfig } from '../types';
import { APP_VERSION, IS_BETA } from '../update/channel';

const FIELD =
  'mt-2 rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3.5 text-sm text-fog-100';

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
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [token, setToken] = useState(initial?.token ?? '');
  const [label, setLabel] = useState(initial?.label ?? '');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await saveHostConfig({ baseUrl, token, label });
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
      const next = await saveHostConfig({ baseUrl, token, label });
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
          setBaseUrl('');
          setToken('');
          setLabel('');
          setNotice(null);
          setError(null);
          onUnpaired?.();
        },
      },
    ]);
  };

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
          Latch reaches the host only through Tailscale Serve on HTTPS. The token is kept in the
          Android Keystore.
        </Text>

        <Card className="mt-6">
          <View className="flex-row items-center">
            <Server size={14} color="#8A94A6" />
            <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">Host URL</Text>
          </View>
          <TextInput
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://mint.tailnet.ts.net"
            placeholderTextColor="#626C7D"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            inputMode="url"
            className={`${FIELD} font-mono`}
          />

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

          <Text className="mt-5 text-[11px] uppercase tracking-[2px] text-fog-500">
            Label (optional)
          </Text>
          <TextInput
            value={label}
            onChangeText={setLabel}
            placeholder="Mint host"
            placeholderTextColor="#626C7D"
            className={FIELD}
          />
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

        <Card className="mt-8">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">
            On the Mint laptop
          </Text>
          <View className="mt-3">
            <Text className="text-sm leading-5 text-fog-300">
              1. Start the daemon on 127.0.0.1:8765 and keep HTTPS Serve running:
            </Text>
            <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              {'tailscale serve --bg --https=443 \\\n  http://127.0.0.1:8765'}
            </Text>
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              2. Copy the token from the host env file:
            </Text>
            <Text className="mt-2 rounded-xl bg-ink-800 p-3 font-mono text-[11px] leading-4 text-fog-300">
              ~/.config/host-control/env
            </Text>
            <Text className="mt-3 text-sm leading-5 text-fog-300">
              3. Turn Tailscale on for this phone, then save.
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
