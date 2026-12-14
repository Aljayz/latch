import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Pressable, Text, View } from 'react-native';

import { ActionButton } from './ActionButton';
import type { AdminDecision } from '../network/adminApprovals';
import {
  allowEnabled,
  commandLines,
  countdownLabel,
  folderLabel,
} from '../network/adminApprovalView';
import type { AdminRequest } from '../types';

type Props = {
  request: AdminRequest;
  /** True when this phone holds the sudo password an allow needs. */
  hasPassword: boolean;
  /** The answer this phone is sending right now, if any. */
  busy: AdminDecision | null;
  onDecide: (decision: AdminDecision) => void;
  /** Opens Settings, where the sudo password is kept. */
  onOpenSettings?: () => void;
};

/** The bar turns red for the last seconds, when a tap is now or never. */
const URGENT_SECONDS = 15;
/** One rise and fade when a request arrives. Nothing else moves. */
const ENTER_MS = 180;

/**
 * One sudo command that waits for this phone.
 *
 * The command is what sudo itself will run, read from the laptop. It is shown
 * as it arrived, wrapped and cut, so nothing here can make it look safer.
 *
 * The request has a 60-second clock, so the card is built around it: a bar on
 * the top edge drains with the seconds, and it is the only thing here that
 * changes colour. Allow once is the primary action, the five-minute window is
 * the quieter one under it, and Deny sits apart, below a rule.
 */
export function AdminRequestCard({
  request,
  hasPassword,
  busy,
  onDecide,
  onOpenSettings,
}: Props) {
  const [left, setLeft] = useState(request.secondsLeft);
  const total = useRef(Math.max(request.secondsLeft, 1));
  const enter = useRef(new Animated.Value(0)).current;

  // A new request starts its own clock and its own bar.
  useEffect(() => {
    total.current = Math.max(request.secondsLeft, 1);
    setLeft(request.secondsLeft);
  }, [request.id, request.secondsLeft]);

  useEffect(() => {
    const timer = setInterval(() => {
      setLeft((value) => (value > 0 ? value - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((reduced) => {
        if (!cancelled && !reduced) {
          Animated.timing(enter, {
            toValue: 1,
            duration: ENTER_MS,
            useNativeDriver: true,
          }).start();
        }
      })
      .catch(() => enter.setValue(1));
    return () => {
      cancelled = true;
    };
  }, [enter]);

  const lines = commandLines(request.argv);
  const expired = left <= 0;
  const canAllow = allowEnabled(request, busy !== null) && !expired;
  const idle = busy === null;
  const urgent = left <= URGENT_SECONDS;
  const filled = Math.max(0, Math.min(1, left / total.current));
  // Cut from the left: the last folder tells the person more than the root.
  const folder = folderLabel(request.cwd, 34);

  return (
    <Animated.View
      style={{
        opacity: enter,
        transform: [
          {
            translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }),
          },
        ],
      }}
      className="mt-4 overflow-hidden rounded-2xl border border-ink-700 bg-ink-900"
    >
      {/* The clock, as a bar. It keeps the card's structure honest: this
          request is going away, whether or not the phone answers. */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="h-[3px] w-full bg-ink-800"
      >
        <View
          className={`h-full ${urgent ? 'bg-rose-400' : 'bg-amber-400'}`}
          style={{ width: `${filled * 100}%` }}
        />
      </View>

      <View className="px-5 pb-4 pt-4">
        <View className="flex-row items-baseline justify-between">
          <Text accessibilityRole="header" className="text-[17px] font-semibold text-fog-100">
            Approve sudo
          </Text>
          <Text
            accessibilityLiveRegion="polite"
            style={{ fontVariant: ['tabular-nums'] }}
            className={`text-[13px] ${urgent ? 'text-rose-400' : 'text-fog-400'}`}
          >
            {countdownLabel(left)}
          </Text>
        </View>

        <View className="mt-3 rounded-xl border border-ink-800 bg-ink-950 px-3.5 py-3">
          {lines.map((line, index) => (
            <Text
              key={`${request.id}-${index}`}
              className="font-mono text-[13px] leading-[19px] text-fog-100"
            >
              {line}
            </Text>
          ))}
          <Text numberOfLines={1} className="mt-1.5 font-mono text-[11px] text-fog-500">
            {folder || 'no folder'}
          </Text>
        </View>

        {hasPassword ? null : (
          <Text className="mt-3 text-[13px] leading-[19px] text-amber-400">
            This phone has no sudo password. Add it in Settings to allow.
          </Text>
        )}

        {hasPassword ? (
          <View className="mt-4">
            <ActionButton
              label="Allow once"
              onPress={() => onDecide('allow-once')}
              loading={busy === 'allow-once'}
              disabled={!canAllow}
            />
            <View className="mt-2">
              <ActionButton
                label="Allow for 5 minutes"
                onPress={() => onDecide('allow-window')}
                loading={busy === 'allow-window'}
                disabled={!canAllow}
                variant="quiet"
              />
            </View>
          </View>
        ) : (
          <View className="mt-4">
            <ActionButton
              label="Add sudo password"
              onPress={() => onOpenSettings?.()}
              disabled={busy !== null}
            />
          </View>
        )}

        <View className="mt-4 border-t border-ink-800 pt-1">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Deny the admin request"
            accessibilityHint="Sudo does not run the command"
            accessibilityState={{ disabled: busy !== null, busy: busy === 'deny' }}
            disabled={busy !== null}
            onPress={() => onDecide('deny')}
            className="min-h-[48px] items-center justify-center"
          >
            <Text
              className={`text-[15px] font-medium ${
                busy === 'deny' ? 'text-fog-400' : idle ? 'text-rose-400' : 'text-fog-500'
              }`}
            >
              {busy === 'deny' ? 'Denying…' : 'Deny'}
            </Text>
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}
