import { StyleSheet, View } from 'react-native';

import { colors } from '../../theme/colors';

type Props = {
  /** Start the line at the text column: 16px card padding + 32px badge + 12px gap. */
  inset?: number;
};

/** A hairline between two rows of a section. */
export function SettingDivider({ inset = 60 }: Props) {
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        marginLeft: inset,
        backgroundColor: colors.ink700,
      }}
    />
  );
}
