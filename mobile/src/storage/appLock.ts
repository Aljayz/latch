import * as SecureStore from 'expo-secure-store';

/**
 * The app lock choice, kept on this phone. It is one word, not a secret: the
 * unlock itself is the Android screen lock. A phone with no saved choice
 * answers `null`, so the app can fall back to the lock it had before this
 * setting existed.
 */
const KEY = 'latch.app-lock.v1';

const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** `true`, `false`, or `null` when this phone never chose. */
export async function loadAppLock(): Promise<boolean | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (raw === 'on') {
      return true;
    }
    if (raw === 'off') {
      return false;
    }
    return null;
  } catch {
    // A broken read is not a choice. The caller decides what to keep.
    return null;
  }
}

export async function saveAppLock(on: boolean): Promise<void> {
  await SecureStore.setItemAsync(KEY, on ? 'on' : 'off', WRITE_OPTIONS);
}
