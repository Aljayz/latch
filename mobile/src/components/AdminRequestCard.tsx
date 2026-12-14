import { ShieldAlert } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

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
  /** The answer this phone is sending right now, if any. */
  busy: AdminDecision | null;
  onDecide: (decision: AdminDecision) => void;
};

/**
 * One sudo command that waits for this phone.
 *
 * The command is what sudo itself will run, read from the laptop. It is shown
 * as it arrived, wrapped and cut, so nothing here can make it look safer.
 * Allow once is the primary button; the five-minute window sits to its left.
 */
export function AdminRequestCard({ request, busy, onDecide }: Props) {
  const [left, setLeft] = useState(request.secondsLeft);

  // A new poll brings a fresh countdown for the same request.
  useEffect(() => {
    setLeft(request.secondsLeft);
  }, [request.id, request.secondsLeft]);

  useEffect(() => {
    const timer = setInterval(() => {
      setLeft((value) => (value > 0 ? value - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const lines = commandLines(request.argv);
  const canAllow = allowEnabled(request, busy !== null);
  const idle = busy === null;

  return (
    <View className="mt-4 rounded-2xl border border-amber-400/30 bg-ink-900 p-5">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center">
          <ShieldAlert size={16} color="#F2C14E" />
          <Text className="ml-2 text-[11px] uppercase tracking-[2px] text-amber-400">
            Admin request
          </Text>
        </View>
        <Text accessibilityLiveRegion="polite" className="text-[11px] text-fog-500">
          {countdownLabel(left)}
        </Text>
      </View>

      <View className="mt-3">
        {lines.map((line, index) => (
          <Text
            key={`${request.id}-${index}`}
            className="font-mono text-[13px] leading-5 text-fog-100"
          >
            {line}
          </Text>
        ))}
      </View>
      <Text className="mt-2 font-mono text-[11px] text-fog-500">
        {folderLabel(request.cwd) || 'no folder'}
      </Text>

      {request.store ? null : (
        <Text className="mt-3 rounded-xl border border-ink-700 bg-ink-800 p-3 text-xs text-amber-400">
          No admin password on the laptop. Add it first, then run the command again.
        </Text>
      )}

      <View className="mt-4 flex-row">
        <View className="flex-1">
          <ActionButton
            label="Allow 5 minutes"
            onPress={() => onDecide('allow-window')}
            loading={busy === 'allow-window'}
            disabled={!canAllow}
            variant="ghost"
          />
        </View>
        <View className="ml-3 flex-1">
          <ActionButton
            label="Allow once"
            onPress={() => onDecide('allow-once')}
            loading={busy === 'allow-once'}
            disabled={!canAllow}
          />
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Deny the admin request"
        accessibilityHint="Sudo does not run the command"
        accessibilityState={{ disabled: busy !== null, busy: busy === 'deny' }}
        disabled={busy !== null}
        onPress={() => onDecide('deny')}
        className="mt-2 min-h-[48px] items-center justify-center rounded-xl px-4"
      >
        <Text
          className={`text-[15px] font-semibold ${
            busy === 'deny' ? 'text-fog-400' : idle ? 'text-rose-400' : 'text-fog-500'
          }`}
        >
          {busy === 'deny' ? 'Denying…' : 'Deny'}
        </Text>
      </Pressable>
    </View>
  );
}
