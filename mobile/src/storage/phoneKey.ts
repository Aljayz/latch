import * as SecureStore from 'expo-secure-store';

/**
 * The laptop password, kept on this phone so a fingerprint, face or PIN can
 * log in later. It lives in Android SharedPreferences, encrypted with a key
 * that stays in the Android Keystore.
 */
const KEY = 'latch.phone-key.v1';

const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function savePhoneKey(password: string): Promise<void> {
  const value = password.trim();
  if (!value) {
    throw new Error('The password is empty.');
  }
  await SecureStore.setItemAsync(KEY, value, WRITE_OPTIONS);
}

export async function loadPhoneKey(): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  const value = raw?.trim();
  return value ? value : null;
}

export async function clearPhoneKey(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}
