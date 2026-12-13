import type { ReactNode } from 'react';
import { Children, Fragment } from 'react';
import { Text, View } from 'react-native';

import { SettingDivider } from './SettingDivider';

type Props = {
  /** The small muted label above the card. */
  title: string;
  children: ReactNode;
  /** One short line under the card, for a hint that is not a row. */
  footer?: ReactNode;
  className?: string;
};

/**
 * A titled card of setting rows. The card is inset, rounded and hairline
 * bordered. Rows are separated by a divider that starts at the text column.
 */
export function SettingSection({ title, children, footer, className = '' }: Props) {
  const rows = Children.toArray(children).filter(Boolean);

  return (
    <View className={`mt-6 ${className}`}>
      <Text
        accessibilityRole="header"
        className="mb-2 px-1 text-[12px] font-semibold uppercase tracking-[1px] text-fog-400"
      >
        {title}
      </Text>
      <View className="overflow-hidden rounded-2xl border border-ink-700 bg-ink-900">
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 ? <SettingDivider /> : null}
            {row}
          </Fragment>
        ))}
      </View>
      {footer ? <View className="mt-2 px-1">{footer}</View> : null}
    </View>
  );
}
