import { Ionicons } from '@expo/vector-icons';
import { CalendarClock, X } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';

import {
  cancelScheduledPower,
  describeError,
  fetchSchedule,
  schedulePower,
} from '../api/hostClient';
import { countdown, formatWhen, powerLabel } from '../power/format';
import { requireDeviceUnlock } from '../security/deviceAuth';
import type { HostConfig, ScheduledPower } from '../types';
import { ActionButton } from './ActionButton';
import { Card } from './Card';
import { Segmented } from './Segmented';

const POLL_MS = 30_000;
const PICKS = [15, 30, 60, 120];

type PowerAction = 'reboot' | 'shutdown';

type Props = {
  config: HostConfig;
};

/**
 * A reboot or power off at a later time. The timer lives on the host, so the
 * phone can close and the action still runs. A schedule is listed until it
 * passes or you cancel it.
 */
export function ScheduleCard({ config }: Props) {
  const [items, setItems] = useState<ScheduledPower[]>([]);
  const [action, setAction] = useState<PowerAction>('shutdown');
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await fetchSchedule(config);
      setItems(next.items);
    } catch {
      // The card keeps the last list; the dashboard shows the network error.
    }
  }, [config]);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const add = useCallback(async () => {
    setBusy(true);
    try {
      const check = await requireDeviceUnlock(
        action === 'reboot' ? 'Confirm the scheduled reboot' : 'Confirm the scheduled shutdown',
      );
      if (!check.ok) {
        if (check.message !== 'Cancelled.') {
          Alert.alert('Not scheduled', check.message);
        }
        return;
      }
      const item = await schedulePower(config, action, minutes);
      setItems((current) => [...current, item]);
      Alert.alert(
        'Scheduled',
        `${powerLabel(item.action)} ${formatWhen(item.at)}. You can cancel it here until then.`,
      );
    } catch (err) {
      Alert.alert('Could not schedule it', describeError(err));
    } finally {
      setBusy(false);
    }
  }, [action, config, minutes]);

  const remove = useCallback(
    async (id: string) => {
      try {
        await cancelScheduledPower(config, id);
        setItems((current) => current.filter((item) => item.id !== id));
      } catch (err) {
        Alert.alert('Could not cancel it', describeError(err));
        void load();
      }
    },
    [config, load],
  );

  return (
    <Card className="mt-4">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center">
          <CalendarClock size={14} color="#8A94A6" />
          <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-fog-500">
            Scheduled power
          </Text>
        </View>
        <Text className="text-xs text-fog-500">
          {items.length > 0 ? `${items.length} waiting` : 'Nothing waiting'}
        </Text>
      </View>

      {items.length > 0 ? (
        <View className="mt-4">
          {items.map((item) => (
            <View
              key={item.id}
              className="mb-2 flex-row items-center rounded-xl border border-ink-700 bg-ink-800 px-3 py-2.5"
            >
              <Ionicons
                name={item.action === 'reboot' ? 'sync-outline' : 'power-outline'}
                size={16}
                color="#F2C14E"
              />
              <View className="ml-3 flex-1">
                <Text className="text-sm text-fog-100">
                  {powerLabel(item.action)} {formatWhen(item.at)}
                </Text>
                <Text className="mt-0.5 text-xs text-fog-500">
                  in {countdown(item.inSeconds)}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Cancel the scheduled ${item.action}`}
                onPress={() => remove(item.id)}
                className="h-9 w-9 items-center justify-center rounded-xl border border-ink-700"
              >
                <X size={16} color="#C3CBD8" />
              </Pressable>
            </View>
          ))}
        </View>
      ) : (
        <Text className="mt-2 text-sm leading-5 text-fog-400">
          The laptop follows the clock on the host, so this works even when the phone is off.
        </Text>
      )}

      <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">Action</Text>
      <Segmented
        options={[
          { value: 'shutdown', label: 'Shut down' },
          { value: 'reboot', label: 'Reboot' },
        ]}
        value={action}
        onChange={(value) => setAction(value === 'reboot' ? 'reboot' : 'shutdown')}
        disabled={busy}
      />

      <Text className="mt-4 text-[11px] uppercase tracking-[2px] text-fog-500">In</Text>
      <Segmented
        options={PICKS.map((value) => ({
          value: String(value),
          label: value < 60 ? `${value} min` : `${value / 60} h`,
        }))}
        value={String(minutes)}
        onChange={(value) => setMinutes(Number(value))}
        disabled={busy}
      />

      <View className="mt-4">
        <ActionButton
          label={`Schedule ${action === 'reboot' ? 'reboot' : 'shutdown'}`}
          onPress={add}
          loading={busy}
          disabled={items.length >= 5}
          variant="ghost"
          icon={<CalendarClock size={18} color="#F2F5F9" />}
        />
      </View>
      <Text className="mt-3 text-xs leading-5 text-fog-500">
        Your phone asks for its screen lock before the schedule is saved. Cancel it here any time
        before it runs.
      </Text>
    </Card>
  );
}
