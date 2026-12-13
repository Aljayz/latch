import * as LocalAuthentication from 'expo-local-authentication';
import { Fingerprint, KeyRound, ScanFace } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, Text, View } from 'react-native';

import { ActionButton } from './ActionButton';
import { requireDeviceUnlock } from '../security/deviceAuth';

type Props = {
  onUnlocked: () => void;
};

type Kind = 'fingerprint' | 'face' | 'passcode';

/** Let the screen draw before the system sheet opens, so it does not fail mid fade-in. */
const AUTO_START_DELAY_MS = 350;

const GREEN = '#59E0B0';

/** Full-screen gate shown on start and when the app comes back from the background. */
export function LockGate({ onUnlocked }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>('fingerprint');

  const inFlight = useRef(false);
  const promptOpen = useRef(false);
  /** True only while this gate is not on screen. */
  const away = useRef(false);
  const onUnlockedRef = useRef(onUnlocked);
  onUnlockedRef.current = onUnlocked;

  const pulse = useRef(new Animated.Value(0)).current;

  // The sensor is armed as soon as the sheet is up, so the user only has to touch it.
  const unlock = useCallback(async () => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    promptOpen.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await requireDeviceUnlock('Unlock Latch');
      promptOpen.current = false;
      if (away.current) {
        return;
      }
      if (result.ok) {
        onUnlockedRef.current();
        return;
      }
      // A cancel keeps the gate quiet. It does not say the user did something wrong.
      if (!result.cancelled) {
        setError(result.message);
      }
    } catch {
      // Never leave the button spinning on an unexpected failure.
      if (!away.current) {
        setError('This phone could not open its unlock prompt. Try again.');
      }
    } finally {
      promptOpen.current = false;
      inFlight.current = false;
      if (!away.current) {
        setBusy(false);
      }
    }
  }, []);

  /**
   * One effect arms one prompt per gate mount. A development effect re-run clears
   * the timer and arms a new one, so a prompt still opens exactly once. The re-run
   * must not cancel a sheet: on the first pass no sheet exists yet, and a cancel
   * there could close a sheet that is already open on a real phone.
   */
  useEffect(() => {
    away.current = false;
    const timer = setTimeout(() => {
      void unlock();
    }, AUTO_START_DELAY_MS);
    return () => {
      away.current = true;
      clearTimeout(timer);
      if (promptOpen.current) {
        LocalAuthentication.cancelAuthenticate().catch(() => undefined);
      }
    };
  }, [unlock]);

  // Pick the icon that matches this phone: fingerprint, face or PIN only.
  useEffect(() => {
    let active = true;
    LocalAuthentication.supportedAuthenticationTypesAsync()
      .then((types) => {
        if (!active) {
          return;
        }
        const has = (type: LocalAuthentication.AuthenticationType) => types.includes(type);
        if (has(LocalAuthentication.AuthenticationType.FINGERPRINT)) {
          setKind('fingerprint');
        } else if (
          has(LocalAuthentication.AuthenticationType.FACIAL_RECOGNITION) ||
          has(LocalAuthentication.AuthenticationType.IRIS)
        ) {
          setKind('face');
        } else {
          setKind('passcode');
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  // A soft ring breathes out from the target while the sheet waits for a touch.
  useEffect(() => {
    if (!busy) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 900,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 900,
          easing: Easing.in(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [busy, pulse]);

  const Icon = kind === 'face' ? ScanFace : kind === 'passcode' ? KeyRound : Fingerprint;
  const hint = kind === 'passcode' ? 'Use your phone PIN or pattern' : 'Touch your phone sensor';

  return (
    <View className="flex-1 items-center justify-center bg-ink-950 px-8">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unlock Latch"
        accessibilityHint={hint}
        onPress={unlock}
        disabled={busy}
        className="h-40 w-40 items-center justify-center"
      >
        <Animated.View
          pointerEvents="none"
          style={{
            position: 'absolute',
            width: 160,
            height: 160,
            borderRadius: 80,
            borderWidth: 1,
            borderColor: 'rgba(89,224,176,0.45)',
            opacity: pulse,
            transform: [
              {
                scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }),
              },
            ],
          }}
        />
        <View className="h-28 w-28 items-center justify-center rounded-full border border-ink-700 bg-ink-900">
          <Icon size={38} color={GREEN} />
        </View>
      </Pressable>

      <Text className="mt-8 text-[11px] uppercase tracking-[4px] text-fog-500">Latch</Text>
      <Text className="mt-2 text-2xl font-semibold text-fog-100">Locked</Text>

      {error ? <Text className="mt-3 text-center text-sm text-rose-400">{error}</Text> : null}

      <View className="mt-10 w-full">
        <ActionButton
          label={error ? 'Try again' : 'Unlock with this phone'}
          onPress={unlock}
          loading={busy}
          icon={<Fingerprint size={18} color="#0A0C10" />}
        />
        <Text className="mt-3 text-center text-xs text-fog-500">
          The prompt also takes your phone PIN, pattern or password.
        </Text>
      </View>
    </View>
  );
}
