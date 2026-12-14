import * as SecureStore from 'expo-secure-store';

/**
 * Whether this phone shows admin requests from the laptop. It is on by
 * default: the laptop decides whether it may ask at all, and this only hides
 * the cards on a phone that does not want them.
 */
const KEY = 'latch.admin-alerts.v1';

const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function loadAdminAlerts(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(KEY)) !== 'off';
  } catch {
    return true;
  }
}

export async function saveAdminAlerts(on: boolean): Promise<void> {
  await SecureStore.setItemAsync(KEY, on ? 'on' : 'off', WRITE_OPTIONS);
}
