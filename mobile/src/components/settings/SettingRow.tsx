import { ChevronRight } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, View } from 'react-native';

import { colors } from '../../theme/colors';

type Props = {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  /** Short current value on the right, such as "Connected" or "1.5.6". */
  value?: string;
  /** A node on the right, such as a status dot. It replaces `value`. */
  accessory?: ReactNode;
  onPress?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
};

/**
 * One row: icon badge, title and an optional helper line, then the current
 * value and a chevron. Without `onPress` the row is plain information.
 */
export function SettingRow({
  icon,
  title,
  subtitle,
  value,
  accessory,
  onPress,
  destructive = false,
  disabled = false,
  busy = false,
  accessibilityLabel,
}: Props) {
  const inactive = disabled || busy;

  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : 'text'}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={!onPress || inactive}
      onPress={onPress}
      android_ripple={onPress ? { color: colors.ink700 } : undefined}
      style={({ pressed }) =>
        pressed && Platform.OS === 'ios' ? { backgroundColor: colors.ink800 } : undefined
      }
      className="min-h-[52px] flex-row items-center px-4 py-3"
    >
      {icon ? (
        <View className="mr-3 h-8 w-8 items-center justify-center rounded-lg bg-ink-800">
          {icon}
        </View>
      ) : null}
      <View className="flex-1 pr-3">
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className={`text-[15px] font-medium ${destructive ? 'text-rose-400' : 'text-fog-100'}`}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={2}
            ellipsizeMode="tail"
            className="mt-0.5 text-[13px] leading-4 text-fog-400"
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {busy ? <ActivityIndicator color={colors.mint400} size="small" /> : accessory}
      {!busy && value ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className="ml-2 max-w-[45%] text-[13px] text-fog-500"
        >
          {value}
        </Text>
      ) : null}
      {onPress && !busy ? (
        <View className="ml-1">
          <ChevronRight size={18} color={colors.fog500} />
        </View>
      ) : null}
    </Pressable>
  );
}
