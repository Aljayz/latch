import { Zap } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text } from 'react-native';

import { applyTuning, describeError, fetchTuning } from '../api/hostClient';
import type { HostConfig, TuningStatus } from '../types';
import { modeLabel } from '../tuning/format';

const CHIP_POLL_MS = 15_000;

/**
 * One quick mode chip on the home screen. A tap moves to the next mode and
 * waits for the host to read the new state back, so the label is never a guess.
 */
export function ModeChip({ config }: { config: HostConfig }) {
  const [status, setStatus] = useState<TuningStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const read = () => {
      fetchTuning(config)
        .then((next) => {
          if (active) {
            setStatus(next);
          }
        })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, CHIP_POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [config]);

  const cycle = useCallback(async () => {
    if (!status?.available || busy) {
      return;
    }
    const names = status.modes.map((mode) => mode.name.toLowerCase());
    if (names.length === 0) {
      return;
    }
    const current = names.indexOf((status.profile ?? '').toLowerCase());
    const next = names[(current + 1) % names.length];
    setBusy(true);
    try {
      setStatus(await applyTuning(config, 'mode', next));
    } catch (error) {
      Alert.alert('Could not change the mode', describeError(error));
    } finally {
      setBusy(false);
    }
  }, [busy, config, status]);

  if (!status?.available) {
    return null;
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Performance mode: ${modeLabel(status.profile)}. Tap to change.`}
      onPress={cycle}
      disabled={busy}
      className={`ml-2 flex-row items-center rounded-full border border-ink-700 bg-ink-900 px-3 py-1.5 ${
        busy ? 'opacity-60' : ''
      }`}
    >
      {busy ? (
        <ActivityIndicator size="small" color="#59E0B0" />
      ) : (
        <Zap size={12} color="#59E0B0" />
      )}
      <Text className="ml-1.5 text-xs text-fog-300">{modeLabel(status.profile)}</Text>
    </Pressable>
  );
}
