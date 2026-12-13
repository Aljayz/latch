import { Pressable, Text, View } from 'react-native';

export type ChipOption = {
  value: string;
  label: string;
};

type Props = {
  options: ChipOption[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
};

/** A wrapping row of choices, for a list too long for one line. */
export function Chips({ options, value, onChange, disabled = false }: Props) {
  return (
    <View className="mt-3 flex-row flex-wrap">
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
            className={`mb-2 mr-2 rounded-full border px-3 py-2 ${
              selected ? 'border-mint-400 bg-mint-400' : 'border-ink-700 bg-ink-800'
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
