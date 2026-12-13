import { CloudOff } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';

import { describeError } from '../api/hostClient';
import { startNode } from '../network/tailnetNode';
import { ActionButton } from './ActionButton';

type Props = {
  /** The host the person expects to reach, so the text can name it. */
  hostLabel?: string;
};

/**
 * Says that the embedded tailnet is off, and turns it back on with one tap.
 *
 * A stopped node keeps its sign-in, so the start reuses it and no Tailscale
 * page opens. The screens show this card instead of host calls that would only
 * fail with a network error.
 */
export function NodeOffCard({ hostLabel }: Props) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const turnOn = useCallback(async () => {
    setStarting(true);
    setError(null);
    try {
      await startNode();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setStarting(false);
    }
  }, []);

  return (
    <View className="mt-4 rounded-2xl border border-ink-700 bg-ink-900 p-5">
      <View className="flex-row items-center">
        <CloudOff size={18} color="#F2C14E" />
        <Text className="ml-3 text-base font-semibold text-fog-100">Tailnet is off</Text>
      </View>
      <Text className="mt-2 text-sm leading-5 text-fog-400">
        {hostLabel
          ? `Latch cannot reach ${hostLabel} while the private network is off. Your Tailscale sign-in is kept, so no new login is needed.`
          : 'Latch cannot list your machines while the private network is off. Your Tailscale sign-in is kept, so no new login is needed.'}
      </Text>
      <View className="mt-4">
        <ActionButton label="Turn tailnet on" onPress={() => void turnOn()} loading={starting} />
      </View>
      {error ? <Text className="mt-3 text-xs leading-5 text-rose-400">{error}</Text> : null}
    </View>
  );
}
