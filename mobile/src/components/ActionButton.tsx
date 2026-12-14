import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, Text } from 'react-native';

type Variant = 'primary' | 'ghost' | 'quiet' | 'danger';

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
  // A choice the person can take, but not the one the card is asking for.
  quiet: 'bg-transparent border-ink-800',
  danger: 'bg-ink-900 border-[#5A2A2E]',
};

const LABEL: Record<Variant, string> = {
  primary: 'text-base font-semibold text-ink-950',
  ghost: 'text-base font-semibold text-fog-100',
  quiet: 'text-[15px] font-medium text-fog-300',
  danger: 'text-base font-semibold text-[#F97066]',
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
        <ActivityIndicator
          color={variant === 'primary' ? '#0A0C10' : variant === 'danger' ? '#F97066' : '#F2F5F9'}
        />
      ) : (
        <>
          {icon}
          <Text className={`${LABEL[variant]} ${icon ? 'ml-2' : ''}`}>{label}</Text>
        </>
      )}
    </Pressable>
  );
}
