import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, Text } from 'react-native';

import { colors } from '../theme/colors';

const TRACK_W = 68;
const TRACK_H = 36;
const BORDER = 2.5;
const THUMB = 26;
/** The room left beside the thumb for the ON or OFF word. */
const WORD_W = TRACK_W - 2 * BORDER - THUMB;
/** The gap between the thumb and the inside of the track edge. */
const EDGE_GAP = (TRACK_H - 2 * BORDER - THUMB) / 2;

const ON_X = 0;
const OFF_X = WORD_W;

type Props = {
  /** True when the node is on. */
  value: boolean;
  onPress: () => void;
  /** A start or a stop runs, so the switch dims and takes no tap. */
  busy?: boolean;
  disabled?: boolean;
  /** The word beside the thumb: ON or OFF. */
  label?: string;
  /** What a screen reader says about the state. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** False when a row around this switch is the one screen readers read. */
  accessible?: boolean;
};

/**
 * A tailnet on/off switch: a rounded track with the word ON or OFF inside and a
 * white thumb that slides to the other side.
 *
 * Green track with the thumb on the right means on. A white outline with the
 * thumb on the left means off. The shape tells the state before the word does.
 */
export function TailnetSwitch({
  value,
  onPress,
  busy = false,
  disabled = false,
  label = 'Tailnet',
  accessibilityLabel,
  accessibilityHint,
  accessible = true,
}: Props) {
  const pos = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => {
    Animated.timing(pos, {
      toValue: value ? 1 : 0,
      duration: 160,
      easing: Easing.out(Easing.quad),
      // The track colours change too, so this runs on the JS driver.
      useNativeDriver: false,
    }).start();
  }, [pos, value]);

  const trackColor = pos.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(242,245,249,0)', colors.mint400],
  });
  const edgeColor = pos.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(242,245,249,0.92)', colors.mint400],
  });
  const thumbX = pos.interpolate({ inputRange: [0, 1], outputRange: [ON_X, OFF_X] });
  const onWordOpacity = pos.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const offWordOpacity = pos.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  const inactive = disabled || busy;

  return (
    <Pressable
      accessible={accessible}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityValue={{ text: value ? 'On' : 'Off' }}
      accessibilityState={{ checked: value, disabled: inactive, busy }}
      onPress={onPress}
      disabled={inactive}
      hitSlop={10}
      // The track stays 36 tall; the padding gives the tap a 52 tall target.
      style={{ paddingVertical: 8, opacity: busy ? 0.55 : 1 }}
    >
      <Animated.View
        style={{
          width: TRACK_W,
          height: TRACK_H,
          borderRadius: TRACK_H / 2,
          borderWidth: BORDER,
          backgroundColor: trackColor,
          borderColor: edgeColor,
          justifyContent: 'center',
        }}
      >
        <Animated.Text
          allowFontScaling={false}
          style={{
            position: 'absolute',
            left: 0,
            width: WORD_W,
            textAlign: 'center',
            opacity: onWordOpacity,
            color: colors.ink950,
            fontSize: 12,
            fontWeight: '700',
            letterSpacing: 0.3,
          }}
        >
          ON
        </Animated.Text>
        <Animated.Text
          allowFontScaling={false}
          style={{
            position: 'absolute',
            left: THUMB,
            width: WORD_W,
            textAlign: 'center',
            opacity: offWordOpacity,
            color: colors.fog100,
            fontSize: 12,
            fontWeight: '700',
            letterSpacing: 0.3,
          }}
        >
          OFF
        </Animated.Text>
        <Animated.View
          style={{
            position: 'absolute',
            top: EDGE_GAP,
            left: 0,
            width: THUMB,
            height: THUMB,
            borderRadius: THUMB / 2,
            backgroundColor: '#FFFFFF',
            transform: [{ translateX: thumbX }],
          }}
        />
      </Animated.View>
    </Pressable>
  );
}
