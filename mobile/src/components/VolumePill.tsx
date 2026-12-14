import { Volume1, Volume2, VolumeX } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';

import { colors } from '../theme/colors';

type Props = {
  level: number;
  muted: boolean;
  disabled?: boolean;
  /** One level to send to the laptop. Already throttled by this bar. */
  onVolume: (level: number) => void;
  /** A tap on the speaker: mute, or unmute at the volume it had. */
  onToggleMute: () => void;
  /** True while a finger is on the bar, so polls can stand still. */
  onDraggingChange?: (dragging: boolean) => void;
};

/** The pill is tall and round, like the one in Control Center. */
const HEIGHT = 52;
const RADIUS = 16;
/** A touch that moves less than this is a tap, not a drag. */
const TAP_SLOP = 5;
/** The speaker has its own tap zone, so a tap there never sets the volume. */
const SPEAKER_ZONE = 44;
/** One tick per 5%, so a fast drag does not buzz without end. */
const TICK_STEP = 5;
/** At most one host call in this window while the finger moves. */
const SEND_MS = 120;
/** The fill glides to a tapped level instead of jumping. */
const SEEK_MS = 130;
/** Keep the dragged value on screen until the laptop agrees. */
const SETTLE_MS = 1500;

const LIGHT_TICK_MS = 9;
const BOUNDARY_TICK_MS = 24;

const PADDING = 4;

function clamp(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function iconFor(value: number, muted: boolean) {
  if (muted || value === 0) {
    return VolumeX;
  }
  return value < 50 ? Volume1 : Volume2;
}

/**
 * A volume bar that moves with the finger, not with the tap.
 *
 * A drag starts from the level at touch-down, so a touch never spikes the
 * audio. A tap anywhere else sets that spot at once, and a tap on the speaker
 * mutes. The icons and the number are drawn twice: once in light ink for the
 * empty track, and once in dark ink under a clip that ends where the fill ends,
 * so each one always sits on its own colour.
 */
export function VolumePill({
  level,
  muted,
  disabled = false,
  onVolume,
  onToggleMute,
  onDraggingChange,
}: Props) {
  const [width, setWidth] = useState(0);
  const [draft, setDraft] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;
  // The fill edge and the clip share this one value, so they never drift.
  const fill = useRef(new Animated.Value(clamp(level))).current;

  const live = useRef({ level, muted, disabled, onVolume, onToggleMute, onDraggingChange });
  live.current = { level, muted, disabled, onVolume, onToggleMute, onDraggingChange };

  const widthRef = useRef(0);
  const startLevel = useRef(0);
  const startX = useRef(0);
  const moved = useRef(false);
  const draftRef = useRef<number | null>(null);
  const lastSent = useRef(0);
  const lastSentAt = useRef(0);
  const lastTickStep = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shownLevel = clamp(Math.round(draft ?? level));

  // The laptop agreed, or the screen moved on: follow the real level again.
  useEffect(() => {
    if (draftRef.current !== null && Math.abs(level - draftRef.current) <= 1) {
      draftRef.current = null;
      setDraft(null);
    }
  }, [level]);

  // Not while a finger is down: the drag owns the fill then.
  useEffect(() => {
    if (dragging) {
      return;
    }
    Animated.timing(fill, {
      toValue: muted ? 0 : clamp(draft ?? level),
      duration: SEEK_MS,
      useNativeDriver: false,
    }).start();
  }, [draft, dragging, fill, level, muted]);

  useEffect(() => {
    return () => {
      if (settleTimer.current) {
        clearTimeout(settleTimer.current);
      }
    };
  }, []);

  const tick = useCallback((next: number) => {
    const step = Math.round(next / TICK_STEP);
    if (step === lastTickStep.current) {
      return;
    }
    lastTickStep.current = step;
    try {
      Vibration.vibrate(next === 0 || next === 100 ? BOUNDARY_TICK_MS : LIGHT_TICK_MS);
    } catch {
      // A phone with no motor stays still.
    }
  }, []);

  const send = useCallback((next: number, force: boolean) => {
    const now = Date.now();
    if (!force && now - lastSentAt.current < SEND_MS) {
      return;
    }
    if (next === lastSent.current) {
      return;
    }
    lastSent.current = next;
    lastSentAt.current = now;
    live.current.onVolume(next);
  }, []);

  const hold = useCallback(() => {
    if (settleTimer.current) {
      clearTimeout(settleTimer.current);
    }
    settleTimer.current = setTimeout(() => {
      draftRef.current = null;
      setDraft(null);
    }, SETTLE_MS);
  }, []);

  const pan = useRef(
    PanResponder.create({
      // Every touch is ours, so one gesture handles the speaker, a tap and a
      // drag. The speaker is picked by where the touch lands, not by a child.
      onStartShouldSetPanResponder: () => !live.current.disabled,
      onStartShouldSetPanResponderCapture: () => false,
      onPanResponderGrant: (event) => {
        startX.current = event.nativeEvent.locationX;
        startLevel.current = live.current.level;
        moved.current = false;
        draftRef.current = null;
        lastSent.current = live.current.level;
        lastSentAt.current = 0;
        lastTickStep.current = Math.round(live.current.level / TICK_STEP);
      },
      onPanResponderMove: (_, gesture) => {
        if (!moved.current && Math.abs(gesture.dx) < TAP_SLOP) {
          return;
        }
        if (!moved.current) {
          // The drag takes over from here, from the level at touch-down.
          moved.current = true;
          setDragging(true);
          live.current.onDraggingChange?.(true);
          Animated.spring(scale, { toValue: 1.02, useNativeDriver: true, speed: 40 }).start();
        }
        const span = widthRef.current || 1;
        const next = clamp(Math.round(startLevel.current + (gesture.dx / span) * 100));
        if (next === draftRef.current) {
          return;
        }
        draftRef.current = next;
        setDraft(next);
        // Follow the finger at once, and tell the laptop at a slower rate.
        fill.setValue(live.current.muted ? 0 : next);
        tick(next);
        send(next, false);
      },
      onPanResponderRelease: (_, gesture) => {
        const span = widthRef.current || 1;
        if (moved.current) {
          if (draftRef.current !== null) {
            send(draftRef.current, true);
            hold();
          }
          setDragging(false);
          live.current.onDraggingChange?.(false);
          Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 40 }).start();
          return;
        }
        if (Math.abs(gesture.dx) >= TAP_SLOP) {
          return;
        }
        // A touch that did not move is a tap.
        if (startX.current <= SPEAKER_ZONE) {
          live.current.onToggleMute();
          return;
        }
        const next = clamp(Math.round((startX.current / span) * 100));
        draftRef.current = next;
        setDraft(next);
        lastTickStep.current = -1;
        tick(next);
        Animated.timing(fill, {
          toValue: live.current.muted ? 0 : next,
          duration: SEEK_MS,
          useNativeDriver: false,
        }).start();
        send(next, true);
        hold();
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderTerminate: () => {
        if (moved.current) {
          if (draftRef.current !== null) {
            send(draftRef.current, true);
          }
          setDragging(false);
          live.current.onDraggingChange?.(false);
          Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 40 }).start();
        }
        moved.current = false;
      },
    }),
  ).current;

  const Icon = iconFor(shownLevel, muted);
  const fillWidth = fill.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
    extrapolate: 'clamp',
  });
  const label = `${shownLevel}%`;
  const step = useCallback(
    (delta: number) => {
      const next = clamp(shownLevel + delta);
      draftRef.current = next;
      setDraft(next);
      Animated.timing(fill, {
        toValue: live.current.muted ? 0 : next,
        duration: SEEK_MS,
        useNativeDriver: false,
      }).start();
      live.current.onVolume(next);
      hold();
    },
    [fill, hold, shownLevel],
  );

  return (
    <Animated.View
      onLayout={(event) => {
        widthRef.current = event.nativeEvent.layout.width;
        setWidth(event.nativeEvent.layout.width);
      }}
      style={{ height: HEIGHT, borderRadius: RADIUS, transform: [{ scale }] }}
      className={`overflow-hidden border border-ink-700 bg-ink-800 ${
        disabled ? 'opacity-50' : ''
      }`}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Volume"
      accessibilityHint="Tap the bar to set the volume, or the speaker to mute"
      accessibilityValue={{ min: 0, max: 100, now: shownLevel, text: label }}
      accessibilityActions={[
        { name: 'increment', label: 'Raise the volume' },
        { name: 'decrement', label: 'Lower the volume' },
      ]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment') {
          step(5);
        } else if (event.nativeEvent.actionName === 'decrement') {
          step(-5);
        } else if (event.nativeEvent.actionName === 'activate') {
          live.current.onToggleMute();
        }
      }}
      {...pan.panHandlers}
    >
      {/* The fill. The clip below ends exactly where this ends. */}
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          bottom: 0,
          width: fillWidth,
          backgroundColor: colors.mint400,
        }}
      />

      {width > 0 ? (
        <>
          {/* Layer one: ink for the empty track. */}
          <View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { flexDirection: 'row', alignItems: 'center' }]}
          >
            <View style={{ width: SPEAKER_ZONE, height: HEIGHT, alignItems: 'center', justifyContent: 'center' }}>
              <Icon size={22} color={colors.fog300} />
            </View>
            <View style={{ flex: 1 }} />
            <Text
              style={{ marginRight: PADDING + 12 }}
              className="font-mono text-base text-fog-100"
            >
              {label}
            </Text>
          </View>

          {/* Layer two: dark ink, cut off at the fill edge. */}
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: fillWidth,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                width,
                height: HEIGHT,
                flexDirection: 'row',
                alignItems: 'center',
              }}
            >
              <View style={{ width: SPEAKER_ZONE, height: HEIGHT, alignItems: 'center', justifyContent: 'center' }}>
                <Icon size={22} color={colors.ink950} />
              </View>
              <View style={{ flex: 1 }} />
              <Text
                style={{ marginRight: PADDING + 12 }}
                className="font-mono text-base text-ink-950"
              >
                {label}
              </Text>
            </View>
          </Animated.View>
        </>
      ) : null}
    </Animated.View>
  );
}
