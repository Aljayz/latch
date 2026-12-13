import { Text, View } from 'react-native';

type Props = {
  label: string;
  value: string;
  hint?: string | null;
};

export function StatCell({ label, value, hint }: Props) {
  return (
    <View className="flex-1">
      <Text className="text-[11px] uppercase tracking-[2px] text-fog-500">{label}</Text>
      <Text className="mt-1.5 text-base font-semibold text-fog-100">{value}</Text>
      {hint ? <Text className="mt-0.5 text-xs text-fog-400">{hint}</Text> : null}
    </View>
  );
}
