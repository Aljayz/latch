import type { ReactNode } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';

import { colors } from '../../theme/colors';
import { TailnetSwitch } from '../TailnetSwitch';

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
      {/* The row around this switch carries the label, so the switch stays
          quiet for a screen reader. */}
      <TailnetSwitch
        value={value}
        onPress={flip}
        busy={busy}
        disabled={disabled}
        accessible={false}
      />
    </Pressable>
  );
}
