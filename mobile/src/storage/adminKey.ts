import * as SecureStore from 'expo-secure-store';

/**
 * The sudo password, kept on this phone so an allow can hand it to the laptop.
 * The laptop keeps no copy, and the phone sends it only after an allow.
 */
const KEY = 'latch.admin-key.v1';

const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** Save the password exactly as typed: sudo checks every character. */
export async function saveAdminKey(password: string): Promise<void> {
  if (!password) {
    throw new Error('The password is empty.');
  }
  await SecureStore.setItemAsync(KEY, password, WRITE_OPTIONS);
}

export async function loadAdminKey(): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(KEY);
  return raw ? raw : null;
}

export async function clearAdminKey(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}
