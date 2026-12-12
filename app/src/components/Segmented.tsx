import { Pressable, Text, View } from 'react-native';

export type SegmentOption = {
  value: string;
  label: string;
};

type Props = {
  options: SegmentOption[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
};

/** A short row of choices. The open one is filled, so a glance shows the state. */
export function Segmented({ options, value, onChange, disabled = false }: Props) {
  return (
    <View className="mt-3 flex-row rounded-2xl bg-ink-800 p-1">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected, disabled }}
            accessibilityLabel={option.label}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            className={`mx-0.5 flex-1 items-center justify-center rounded-xl py-2.5 ${
              selected ? 'bg-mint-400' : ''
            } ${disabled ? 'opacity-50' : ''}`}
          >
            <Text
              className={`text-xs font-semibold ${selected ? 'text-ink-950' : 'text-fog-300'}`}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
