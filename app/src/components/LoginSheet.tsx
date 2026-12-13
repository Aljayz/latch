import { KeyRound, LogIn, ShieldCheck, X } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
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

import {
  describeError,
  fetchPasskeyOptions,
  fetchPasskeyRegistration,
  loginWithPasskey,
  loginWithPassword,
  registerPasskey,
  removePasskeys,
} from '../api/hostClient';
import type { PasskeyAnswer } from '../api/hostClient';
import { createPasskey, getPasskey, passkeysSupported } from '../passkey/ceremony';
import { RP_ID } from '../passkey/config';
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
 * Password: the host types it into the real login screen and saves it, so the
 * passkey works next time. Passkey: the phone asks for a fingerprint or face.
 */
export function LoginSheet({ config, visible, login, onClose, onLoggedIn }: Props) {
  const [step, setStep] = useState<Step>('choice');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState<'password' | 'passkey' | 'setup' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** The password that just worked, kept only while the sheet is open. */
  const workingPassword = useRef<string | null>(null);

  const reset = useCallback(() => {
    setStep('choice');
    setPassword('');
    setBusy(null);
    setError(null);
    setNote(null);
    workingPassword.current = null;
  }, []);

  const close = useCallback(() => {
    reset();
    onClose();
  }, [onClose, reset]);

  const finish = useCallback(
    (savedPassword: boolean) => {
      reset();
      onLoggedIn();
      if (savedPassword) {
        Alert.alert('Logged in', 'Password saved. Your passkey works again.');
      }
    },
    [onLoggedIn, reset],
  );

  const doPassword = useCallback(async () => {
    if (!password.trim()) {
      setError('Type the laptop password first.');
      return;
    }
    setBusy('password');
    setError(null);
    try {
      const result = await loginWithPassword(config, password);
      workingPassword.current = password;
      setPassword('');
      if (result.offerPasskey && passkeysSupported()) {
        setStep('setup');
        return;
      }
      finish(result.savedPassword);
    } catch (err) {
      const text = describeError(err);
      setError(text);
      if (text.includes('out of date')) {
        setNote('The saved password was cleared.');
      }
    } finally {
      setBusy(null);
    }
  }, [config, finish, password]);

  const doPasskey = useCallback(async () => {
    if (!passkeysSupported()) {
      setError('This phone cannot hold a passkey.');
      return;
    }
    setBusy('passkey');
    setError(null);
    try {
      const options = await fetchPasskeyOptions(config);
      const challenge = String(options.challenge ?? '');
      if (!challenge) {
        throw new Error('The laptop sent no challenge.');
      }
      const answer = (await getPasskey({
        challenge,
        rpId: String(options.rpId ?? RP_ID),
        allowCredentials: options.allowCredentials as
          | { type: 'public-key'; id: string }[]
          | undefined,
        userVerification: 'required',
      })) as PasskeyAnswer;
      const result = await loginWithPasskey(config, challenge, answer);
      finish(result.savedPassword);
    } catch (err) {
      const text = describeError(err);
      setError(text);
      if (text.includes('Type your password once') || text.includes('out of date')) {
        setStep('password');
      }
    } finally {
      setBusy(null);
    }
  }, [config, finish]);

  const doSetup = useCallback(async () => {
    const saved = workingPassword.current;
    if (!saved) {
      setStep('password');
      setError('Type the password again to set up a passkey.');
      return;
    }
    setBusy('setup');
    setError(null);
    try {
      const options = await fetchPasskeyRegistration(config, saved);
      const challenge = String(options.challenge ?? '');
      if (!challenge) {
        throw new Error('The laptop sent no challenge.');
      }
      const answer = (await createPasskey(options as never)) as PasskeyAnswer;
      await registerPasskey(config, challenge, answer);
      Alert.alert('Passkey saved', 'Next time, log in with your passkey.');
      reset();
      onLoggedIn();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(null);
    }
  }, [config, onLoggedIn, reset]);

  const doRemove = useCallback(() => {
    Alert.alert('Remove this passkey?', 'The laptop forgets every passkey on it.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setBusy('remove');
          setError(null);
          try {
            const result = await removePasskeys(config);
            setNote(`Removed ${result.removed}.`);
          } catch (err) {
            setError(describeError(err));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  }, [config]);

  const canUsePasskey = (login?.passkeys ?? 0) > 0;
  const hasPassword = login?.hasPassword ?? false;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <View className="flex-1 justify-end bg-black/60">
        <View className="max-h-[85%] rounded-t-3xl border-t border-ink-700 bg-ink-950 px-5 pb-8 pt-5">
          <View className="flex-row items-center justify-between">
            <Text className="text-lg font-semibold text-fog-100">
              {step === 'setup' ? 'Set up a passkey?' : 'Log in to the laptop'}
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
            {note ? (
              <Text className="mb-3 text-xs text-fog-400">{note}</Text>
            ) : null}

            {step === 'choice' ? (
              <View>
                <Text className="text-xs text-fog-400">
                  Choose how to log in. The laptop is at its login screen.
                </Text>
                <View className="mt-4 flex-row">
                  <View className="flex-1">
                    <ActionButton
                      label="Use password"
                      onPress={() => {
                        setError(null);
                        setStep('password');
                      }}
                      icon={<LogIn size={18} color="#0A0C10" />}
                    />
                  </View>
                  <View className="ml-3 flex-1">
                    <ActionButton
                      label="Use passkey"
                      variant="ghost"
                      disabled={!canUsePasskey || !hasPassword || busy !== null}
                      loading={busy === 'passkey'}
                      onPress={doPasskey}
                      icon={<KeyRound size={18} color="#F2F5F9" />}
                    />
                  </View>
                </View>
                {!canUsePasskey ? (
                  <Text className="mt-3 text-xs text-fog-500">
                    No passkey on this laptop yet. Set one up after you log in.
                  </Text>
                ) : !hasPassword ? (
                  <Text className="mt-3 text-xs text-amber-400">
                    Type your password once to use the passkey.
                  </Text>
                ) : null}
                {!passkeysSupported() ? (
                  <Text className="mt-3 text-xs text-amber-400">
                    This phone cannot hold a passkey. Use the password instead.
                  </Text>
                ) : null}
                {canUsePasskey ? (
                  <Pressable
                    accessibilityRole="button"
                    className="mt-5 self-start"
                    onPress={doRemove}
                    disabled={busy !== null}
                  >
                    <Text className="text-xs text-fog-500">
                      {busy === 'remove' ? 'Removing…' : "Remove this laptop's passkey"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {step === 'password' ? (
              <View>
                <Text className="text-xs text-fog-400">
                  Type the Linux password for {config.label}. Latch saves it on the laptop, so
                  the passkey works next time.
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
                  Latch can log this laptop in with your passkey. The phone asks for a
                  fingerprint or face each time.
                </Text>
                <View className="mt-4 flex-row">
                  <View className="flex-1">
                    <ActionButton
                      label="Set up"
                      onPress={doSetup}
                      loading={busy === 'setup'}
                      disabled={busy !== null}
                      icon={<KeyRound size={18} color="#0A0C10" />}
                    />
                  </View>
                  <View className="ml-3 flex-1">
                    <ActionButton
                      label="Not now"
                      variant="ghost"
                      onPress={() => finish(true)}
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
