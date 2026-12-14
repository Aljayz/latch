import { CloudOff, Loader } from 'lucide-react-native';
import { ActivityIndicator, Text, View } from 'react-native';

import { ActionButton } from './ActionButton';

export type NodeCardMode = 'off' | 'starting' | 'stopping';

type Props = {
  /** The host the person expects to reach, so the text can name it. */
  hostLabel?: string;
  mode: NodeCardMode;
  /** A start or a stop that failed, in plain words. */
  error?: string | null;
  onTurnOn: () => void;
};

/**
 * Says what the embedded tailnet is doing while it is not connected.
 *
 * A stopped node keeps its sign-in, so the start reuses it and no Tailscale
 * page opens. The card answers the tap at once: it turns into a connecting
 * card before the node reports anything, so the person never wonders if the
 * tap worked. It is a plain view of the state the dashboard holds.
 */
export function NodeOffCard({ hostLabel, mode, error, onTurnOn }: Props) {
  const title =
    mode === 'starting'
      ? 'Connecting to tailnet…'
      : mode === 'stopping'
        ? 'Turning off…'
        : 'Tailnet is off';

  const hint =
    mode === 'starting'
      ? 'Restoring your saved session and reaching your peers. This takes a few seconds.'
      : mode === 'stopping'
        ? 'The node is closing. Your Tailscale sign-in is kept.'
        : hostLabel
          ? `Latch cannot reach ${hostLabel} while the private network is off. Your Tailscale sign-in is kept, so no new login is needed.`
          : 'Latch cannot list your machines while the private network is off. Your Tailscale sign-in is kept, so no new login is needed.';

  return (
    <View className="mt-4 rounded-2xl border border-ink-700 bg-ink-900 p-5">
      <View className="flex-row items-center">
        {mode === 'off' ? (
          <CloudOff size={18} color="#F2C14E" />
        ) : mode === 'starting' ? (
          <Loader size={18} color="#F2C14E" />
        ) : (
          <CloudOff size={18} color="#8A94A6" />
        )}
        <Text
          accessibilityLiveRegion="polite"
          className="ml-3 text-base font-semibold text-fog-100"
        >
          {title}
        </Text>
      </View>
      <Text className="mt-2 text-sm leading-5 text-fog-400">{hint}</Text>

      {mode === 'off' ? (
        <View className="mt-4">
          <ActionButton label="Turn tailnet on" onPress={onTurnOn} />
        </View>
      ) : (
        <View
          accessibilityRole="progressbar"
          accessibilityLabel={mode === 'starting' ? 'Starting' : 'Turning off'}
          className="mt-4 min-h-[56px] flex-row items-center justify-center rounded-2xl border border-ink-700 bg-ink-800 px-5 py-4"
        >
          <ActivityIndicator color="#8A94A6" />
          <Text className="ml-2 text-base font-semibold text-fog-300">
            {mode === 'starting' ? 'Starting…' : 'Turning off…'}
          </Text>
        </View>
      )}

      {error ? <Text className="mt-3 text-xs leading-5 text-rose-400">{error}</Text> : null}
    </View>
  );
}
