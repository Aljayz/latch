import { Text, View } from 'react-native';

import type { TailnetState } from '../network/tailnetStatus';

const COPY: Record<TailnetState, { label: string; dot: string }> = {
  checking: { label: 'Checking tailnet', dot: 'bg-amber-400' },
  online: { label: 'Reachable over Tailscale', dot: 'bg-mint-400' },
  offline: { label: 'Phone offline', dot: 'bg-rose-400' },
  unreachable: { label: 'Host not reachable', dot: 'bg-rose-400' },
};

export function ConnectionPill({ state }: { state: TailnetState }) {
  const { label, dot } = COPY[state];
  return (
    <View className="flex-row items-center self-start rounded-full border border-ink-700 bg-ink-900 px-3 py-1.5">
      <View className={`mr-2 h-2 w-2 rounded-full ${dot}`} />
      <Text className="text-xs text-fog-300">{label}</Text>
    </View>
  );
}
