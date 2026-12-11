import { Ionicons } from '@expo/vector-icons';
import { BatteryCharging, Lock, LockOpen, Plug, RefreshCw, Settings } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';

import { describeError, fetchStatus, lockHost, unlockHost } from '../api/hostClient';
import { ActionButton } from '../components/ActionButton';
import { BatteryGauge } from '../components/BatteryGauge';
import { Card } from '../components/Card';
import { ConnectionPill } from '../components/ConnectionPill';
import { StatCell } from '../components/StatCell';
import { useTailnetStatus } from '../network/tailnetStatus';
import { requireDeviceUnlock } from '../security/deviceAuth';
import type { HostConfig, HostStatus } from '../types';

const REFRESH_MS = 30_000;

function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function formatTime(date: Date | null): string {
  if (!date) {
    return 'never';
  }
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

type Props = {
  config: HostConfig;
  onOpenSettings: () => void;
};

export function DashboardScreen({ config, onOpenSettings }: Props) {
  const tailnet = useTailnetStatus(config);
  const [status, setStatus] = useState<HostStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [locking, setLocking] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const next = await fetchStatus(config);
      setStatus(next);
      setError(null);
      setUpdatedAt(new Date());
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRefreshing(false);
    }
  }, [config]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const doLock = useCallback(async () => {
    setLocking(true);
    try {
      await lockHost(config);
      await refresh();
      Alert.alert('Screen locked', 'The Mint desktop is locked.');
    } catch (err) {
      Alert.alert('Could not lock', describeError(err));
    } finally {
      setLocking(false);
    }
  }, [config, refresh]);

  const doUnlock = useCallback(async () => {
    setUnlocking(true);
    try {
      const check = await requireDeviceUnlock('Confirm to unlock the laptop');
      if (!check.ok) {
        if (check.message !== 'Cancelled.') {
          Alert.alert('Not unlocked', check.message);
        }
        return;
      }
      const result = await unlockHost(config);
      await refresh();
      Alert.alert(
        result.unlocked ? 'Screen unlocked' : 'Screen was already unlocked',
        result.unlocked
          ? `${config.label} is unlocked now.`
          : `${config.label} was not locked.`,
      );
    } catch (err) {
      Alert.alert('Could not unlock', describeError(err));
    } finally {
      setUnlocking(false);
    }
  }, [config, refresh]);

  const askUnlock = useCallback(() => {
    Alert.alert(
      'Unlock the host screen?',
      `This opens ${config.label} without the Linux password. Your phone asks for its own screen lock first.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unlock', style: 'destructive', onPress: doUnlock },
      ],
    );
  }, [config.label, doUnlock]);

  const askLock = useCallback(() => {
    Alert.alert('Lock the host screen?', `This locks ${config.label} right now.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Lock', style: 'destructive', onPress: doLock },
    ]);
  }, [config.label, doLock]);

  const battery = status?.battery;
  const screen = status?.screen;
  const present = battery?.present ?? false;
  const charging = battery?.status === 'Charging';
  const locked = screen?.active === true;
  const wayland = screen?.supported === false;
  const draw = battery?.watts != null ? `${battery.watts.toFixed(1)} W` : '—';

  const screenTitle = wayland ? 'Lock unavailable' : locked ? 'Screen locked' : 'Screen unlocked';
  const screenHint = wayland
    ? 'Wayland session'
    : locked && screen?.secondsActive
      ? `Idle for ${formatDuration(screen.secondsActive)}`
      : `${screen?.sessionType === 'x11' ? 'X11' : (screen?.sessionType ?? '')} Cinnamon desktop`;

  return (
    <ScrollView
      className="flex-1 bg-ink-950"
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40 }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor="#59E0B0" />
      }
    >
      <View className="flex-row items-start justify-between">
        <View>
          <Text className="text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
          <Text className="mt-1 text-2xl font-semibold text-fog-100">{config.label}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open settings"
          onPress={onOpenSettings}
          className="rounded-2xl border border-ink-700 bg-ink-900 p-3"
        >
          <Settings size={20} color="#C3CBD8" />
        </Pressable>
      </View>

      <View className="mt-4">
        <ConnectionPill state={tailnet.state} />
      </View>

      {error ? (
        <View className="mt-4 flex-row items-start rounded-2xl border border-ink-700 bg-ink-900 p-4">
          <Ionicons name="warning-outline" size={18} color="#F2C14E" />
          <Text className="ml-3 flex-1 text-sm text-fog-300">{error}</Text>
        </View>
      ) : null}

      <Card className="mt-5 items-center">
        <View className="w-full flex-row items-center justify-between">
          <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">Battery</Text>
          <View className="flex-row items-center rounded-full border border-ink-700 px-2.5 py-1">
            {charging ? (
              <BatteryCharging size={12} color="#59E0B0" />
            ) : (
              <Plug size={12} color="#8A94A6" />
            )}
            <Text className="ml-1.5 text-[11px] text-fog-300">
              {battery?.status ?? 'unknown'}
            </Text>
          </View>
        </View>

        <View className="py-4">
          <BatteryGauge capacity={battery?.capacity ?? null} status={battery?.status ?? null} present={present} />
        </View>

        <View className="w-full flex-row border-t border-ink-700 pt-4">
          <StatCell
            label="Node"
            value={battery?.battery ?? 'AC'}
            hint={battery?.present ? 'kernel sysfs' : 'no battery node'}
          />
          <StatCell label="Draw" value={draw} hint={charging ? 'charging' : 'live'} />
          <StatCell label="Session" value={(screen?.sessionType ?? '—').toUpperCase()} hint="logind" />
        </View>
      </Card>

      <Card className="mt-4">
        <View className="flex-row items-center justify-between">
          <View className="flex-1 flex-row items-center">
            <View className="h-10 w-10 items-center justify-center rounded-2xl bg-ink-800">
              <Lock size={18} color={wayland ? '#F2C14E' : '#59E0B0'} />
            </View>
            <View className="ml-3 flex-1">
              <Text className="text-base font-semibold text-fog-100">{screenTitle}</Text>
              <Text className="mt-0.5 text-xs text-fog-400">{screenHint}</Text>
            </View>
          </View>
          <Ionicons
            name={locked ? 'lock-closed' : 'lock-open-outline'}
            size={18}
            color={locked ? '#59E0B0' : '#8A94A6'}
          />
        </View>
        {wayland ? (
          <Text className="mt-3 rounded-xl border border-ink-700 bg-ink-800 p-3 text-xs text-amber-400">
            Cinnamon screen lock needs an X11 session. Switch the login session to X11 to use it.
          </Text>
        ) : null}
      </Card>

      <View className="mt-6">
        {locked ? (
          <ActionButton
            label="Unlock screen"
            onPress={askUnlock}
            loading={unlocking}
            disabled={wayland}
            variant="ghost"
            icon={<LockOpen size={18} color="#F2F5F9" />}
          />
        ) : (
          <ActionButton
            label="Lock screen"
            onPress={askLock}
            loading={locking}
            disabled={wayland}
            icon={<Lock size={18} color="#0A0C10" />}
          />
        )}
      </View>

      <View className="mt-4 flex-row items-center justify-between">
        <Text className="text-xs text-fog-500">Updated {formatTime(updatedAt)}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh status"
          onPress={refresh}
          disabled={refreshing}
          className="flex-row items-center px-2 py-1"
        >
          <RefreshCw size={14} color="#8A94A6" />
          <Text className="ml-1.5 text-xs text-fog-400">Refresh</Text>
        </Pressable>
      </View>

      {tailnet.detail ? (
        <Text className="mt-2 text-xs text-fog-500">{tailnet.detail}</Text>
      ) : null}
    </ScrollView>
  );
}
