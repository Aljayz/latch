import type { ReactNode } from 'react';
import { Platform, Pressable, Switch, Text, View } from 'react-native';

import { colors } from '../../theme/colors';

type Props = {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
};

/** A row with a native switch. A tap anywhere on the row flips it too. */
export function SettingToggleRow({
  icon,
  title,
  subtitle,
  value,
  onValueChange,
  disabled = false,
  busy = false,
}: Props) {
  const inactive = disabled || busy;
  const flip = () => onValueChange(!value);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={title}
      accessibilityState={{ checked: value, disabled: inactive, busy }}
      disabled={inactive}
      onPress={flip}
      android_ripple={inactive ? undefined : { color: colors.ink700 }}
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
          className="text-[15px] font-medium text-fog-100"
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
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={inactive}
        trackColor={{ false: colors.ink700, true: colors.mint400 }}
        thumbColor={value ? colors.ink950 : colors.fog300}
        ios_backgroundColor={colors.ink700}
      />
    </Pressable>
  );
}
