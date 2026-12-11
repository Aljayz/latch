import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text } from 'react-native';

type Variant = 'primary' | 'ghost';

type Props = {
  label: string;
  onPress: () => void;
  icon?: ReactNode;
  variant?: Variant;
  loading?: boolean;
  disabled?: boolean;
};

const CONTAINER: Record<Variant, string> = {
  primary: 'bg-mint-400 border-mint-400',
  ghost: 'bg-ink-900 border-ink-700',
};

const LABEL: Record<Variant, string> = {
  primary: 'text-ink-950',
  ghost: 'text-fog-100',
};

export function ActionButton({
  label,
  onPress,
  icon,
  variant = 'primary',
  loading = false,
  disabled = false,
}: Props) {
  const inactive = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={inactive}
      className={`flex-row items-center justify-center rounded-2xl border px-5 py-4 ${CONTAINER[variant]} ${
        inactive ? 'opacity-40' : ''
      }`}
    >
      {loading ? (
        <ActivityIndicator color={variant === 'primary' ? '#0A0C10' : '#F2F5F9'} />
      ) : (
        <>
          {icon}
          <Text className={`text-base font-semibold ${LABEL[variant]} ${icon ? 'ml-2' : ''}`}>
            {label}
          </Text>
        </>
      )}
    </Pressable>
  );
}
