import * as SecureStore from 'expo-secure-store';

import type { HostConfig } from '../types';

const CONFIG_KEY = 'latch.host-config.v1';

// Encrypted at rest in Android SharedPreferences, key material in the Keystore.
const WRITE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/**
 * Trim, drop trailing slashes, and require https. A value with no scheme gets
 * `https://`, because the tailnet always serves https. Throws on a bad value.
 */
export function normalizeBaseUrl(input: string): string {
  let trimmed = input.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Enter your host URL.');
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  if (!trimmed.toLowerCase().startsWith('https://')) {
    throw new Error('The host URL must use https://');
  }
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) {
      throw new Error('missing host');
    }
  } catch {
    throw new Error('That is not a valid URL.');
  }
  return trimmed;
}

export function normalizeConfig(config: HostConfig): HostConfig {
  const token = config.token.trim();
  if (!token) {
    throw new Error('Enter the host token.');
  }
  return {
    baseUrl: normalizeBaseUrl(config.baseUrl),
    token,
    label: config.label.trim() || 'Mint host',
  };
}

export async function saveHostConfig(config: HostConfig): Promise<HostConfig> {
  const next = normalizeConfig(config);
  await SecureStore.setItemAsync(CONFIG_KEY, JSON.stringify(next), WRITE_OPTIONS);
  return next;
}

export async function loadHostConfig(): Promise<HostConfig | null> {
  const raw = await SecureStore.getItemAsync(CONFIG_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as HostConfig;
    if (!parsed?.baseUrl || !parsed?.token) {
      return null;
    }
    return { ...parsed, label: parsed.label || 'Mint host' };
  } catch {
    return null;
  }
}

export async function clearHostConfig(): Promise<void> {
  await SecureStore.deleteItemAsync(CONFIG_KEY);
}
