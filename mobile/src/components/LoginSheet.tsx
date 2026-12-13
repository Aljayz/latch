import { Fingerprint, KeyRound, LogIn, ShieldCheck, X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import { describeError, fetchStatus, LatchError, loginWithPassword } from '../api/hostClient';
import { hasDeviceLock, requireDeviceUnlock } from '../security/deviceAuth';
import { clearPhoneKey, loadPhoneKey, savePhoneKey } from '../storage/phoneKey';
import type { HostConfig, LoginState } from '../types';
import { ActionButton } from './ActionButton';

type Step = 'choice' | 'password' | 'setup';

type Props = {
  config: HostConfig;
  visible: boolean;
  login: LoginState | null;
  onClose: () => void;
  onLoggedIn: () => void;
};

/**
 * Log in to the laptop from the phone.
 *
 * Password: the host types it into the real login screen and saves it on the
 * laptop. Phone unlock: the app keeps the password here, encrypted, and asks
 * for a fingerprint, face or phone PIN before it sends it. No third-party
 * passkey is involved.
 */
export function LoginSheet({ config, visible, login, onClose, onLoggedIn }: Props) {
  const [step, setStep] = useState<Step>('choice');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'password' | 'unlock' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** True when this phone holds the laptop password. */
  const [saved, setSaved] = useState(false);
  /** True when this phone has a screen lock to ask for. */
  const [phoneReady, setPhoneReady] = useState(false);
  /** The password that just worked, kept only while the sheet is open. */
  const workingPassword = useRef<string | null>(null);

  // Look at the stored password and the screen lock each time the sheet opens.
  useEffect(() => {
    if (!visible) {
      return;
    }
    let active = true;
    Promise.all([loadPhoneKey(), hasDeviceLock()])
      .then(([key, lock]) => {
        if (!active) {
          return;
        }
        setSaved(key !== null);
        setPhoneReady(lock);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [visible]);

  const reset = useCallback(() => {
    setStep('choice');
    setPassword('');
    setBusy(null);
    setError(null);
    workingPassword.current = null;
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [onClose, reset]);

  const finish = useCallback(() => {
    reset();
    onLoggedIn();
  }, [onLoggedIn, reset]);

  /**
   * The request failed, but the laptop may have logged in anyway: the answer
   * can get lost while the session starts. Ask the host, and close the sheet
   * when it says a session is up.
   */
  const recover = useCallback(
    async (err: unknown): Promise<boolean> => {
      const lost =
        err instanceof LatchError &&
        (err.code === 'login-unavailable' || err.code === 'timeout' || err.code === 'network');
      if (!lost) {
        return false;
      }
      try {
        const status = await fetchStatus(config);
        if (status.login?.greeter !== false) {
          return false;
        }
      } catch {
        return false;
      }
      reset();
      onLoggedIn();
      Alert.alert('Logged in', 'The laptop is at your desktop.');
      return true;
    },
    [config, onLoggedIn, reset],
  );

  const doPassword = useCallback(async () => {
    if (!password.trim()) {
      setError('Type the laptop password first.');
      return;
    }
    setBusy('password');
    setError(null);
    try {
      await loginWithPassword(config, password);
      workingPassword.current = password;
      setPassword('');
      // Offer to keep the password on this phone, so next time needs no typing.
      if (!saved && phoneReady) {
        setStep('setup');
        return;
      }
      finish();
    } catch (err) {
      if (await recover(err)) {
        return;
      }
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }, [config, finish, password, phoneReady, recover, saved]);

  /** Fingerprint, face or phone PIN, then the saved password. */
  const doUnlock = useCallback(async () => {
    setBusy('unlock');
    setError(null);
    try {
      const key = await loadPhoneKey();
      if (!key) {
        setSaved(false);
        setStep('password');
        setError('No saved login on this phone. Type the password once.');
        return;
      }
      const check = await requireDeviceUnlock(`Log in to ${config.label}`);
      if (!check.ok) {
        if (!check.cancelled) {
          setError(check.message);
        }
        return;
      }
      await loginWithPassword(config, key);
      finish();
    } catch (err) {
      if (await recover(err)) {
        return;
      }
      const text = describeError(err);
      if (text.includes('was wrong') || text.includes('out of date')) {
        // The laptop password changed. The stored copy is no help now.
        await clearPhoneKey().catch(() => undefined);
        setSaved(false);
        setStep('password');
      }
      setError(text);
    } finally {
      setBusy(null);
    }
  }, [config, finish, recover]);

  const doSave = useCallback(async () => {
    const savedPassword = workingPassword.current;
    if (!savedPassword) {
      setStep('password');
      setError('Type the password again to save it.');
      return;
    }
    setBusy('save');
    setError(null);
    try {
      const check = await requireDeviceUnlock('Save the Latch login');
      if (!check.ok) {
        if (!check.cancelled) {
          setError(check.message);
        }
        return;
      }
      await savePhoneKey(savedPassword);
      setSaved(true);
      Alert.alert('Saved', 'Next time, use phone unlock instead of the password.');
      finish();
    } catch {
      setError('This phone could not save the password. Try again.');
    } finally {
      setBusy(null);
    }
  }, [finish]);

  const canUnlock = saved && phoneReady;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <View className="flex-1 justify-end bg-black/60">
        <View className="max-h-[85%] rounded-t-3xl border-t border-ink-700 bg-ink-950 px-5 pb-8 pt-5">
          <View className="flex-row items-center justify-between">
            <Text className="text-lg font-semibold text-fog-100">
              {step === 'setup' ? 'Save this login?' : 'Log in to the laptop'}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close}>
              <X size={20} color="#8A94A6" />
            </Pressable>
          </View>

          <ScrollView className="mt-4" keyboardShouldPersistTaps="handled">
            {error ? (
              <Text className="mb-3 rounded-xl border border-[#5A2A2E] bg-ink-900 p-3 text-xs text-rose-400">
                {error}
              </Text>
            ) : null}

            {step === 'choice' ? (
              <View>
                <View className="flex-row">
                  <View className="flex-1">
                    <ActionButton
                      label="Phone unlock"
                      disabled={!canUnlock || busy !== null}
                      loading={busy === 'unlock'}
                      onPress={doUnlock}
                      icon={<Fingerprint size={18} color="#0A0C10" />}
                    />
                  </View>
                  <View className="ml-3 flex-1">
                    <ActionButton
                      label="Use password"
                      variant="ghost"
                      disabled={busy !== null}
                      onPress={() => {
                        setError(null);
                        setStep('password');
                      }}
                      icon={<LogIn size={18} color="#F2F5F9" />}
                    />
                  </View>
                </View>

                {!saved ? (
                  <Text className="mt-3 text-xs text-fog-500">
                    Log in with the password once. You can then use your fingerprint, face or
                    phone PIN.
                  </Text>
                ) : !phoneReady ? (
                  <Text className="mt-3 text-xs text-amber-400">
                    Set a screen lock on this phone to use phone unlock.
                  </Text>
                ) : null}

                {login && !login.greeter ? (
                  <Text className="mt-3 text-xs text-fog-500">
                    The laptop is not at its login screen right now.
                  </Text>
                ) : null}

              </View>
            ) : null}

            {step === 'password' ? (
              <View>
                <Text className="text-xs text-fog-400">
                  Type the Linux password for {config.label}. Latch types it on the laptop.
                </Text>
                <TextInput
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Linux password"
                  placeholderTextColor="#5C6675"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  className="mt-4 rounded-2xl border border-ink-700 bg-ink-900 px-4 py-3 text-base text-fog-100"
                  onSubmitEditing={doPassword}
                />
                <View className="mt-4 flex-row">
                  <View className="flex-1">
                    <ActionButton
                      label="Log in"
                      onPress={doPassword}
                      loading={busy === 'password'}
                      disabled={busy !== null}
                      icon={<ShieldCheck size={18} color="#0A0C10" />}
                    />
                  </View>
                  <View className="ml-3 flex-1">
                    <ActionButton label="Back" variant="ghost" onPress={() => setStep('choice')} />
                  </View>
                </View>
              </View>
            ) : null}

            {step === 'setup' ? (
              <View>
                <Text className="text-xs text-fog-400">
                  Save this password on the phone, encrypted. Next time the phone asks for your
                  fingerprint, face or PIN, then logs the laptop in.
                </Text>
                <View className="mt-4 flex-row">
                  <View className="flex-1">
                    <ActionButton
                      label="Save"
                      onPress={doSave}
                      loading={busy === 'save'}
                      disabled={busy !== null}
                      icon={<KeyRound size={18} color="#0A0C10" />}
                    />
                  </View>
                  <View className="ml-3 flex-1">
                    <ActionButton
                      label="Not now"
                      variant="ghost"
                      onPress={finish}
                      disabled={busy !== null}
                    />
                  </View>
                </View>
              </View>
            ) : null}

            {busy && step === 'choice' ? (
              <ActivityIndicator className="mt-5" color="#59E0B0" />
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
