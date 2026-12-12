import * as SecureStore from 'expo-secure-store';

import {
  clearHostConfig,
  loadHostConfig,
  normalizeBaseUrl,
  saveHostConfig,
} from '../storage/credentials';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const setItemAsync = SecureStore.setItemAsync as jest.Mock;
const getItemAsync = SecureStore.getItemAsync as jest.Mock;
const deleteItemAsync = SecureStore.deleteItemAsync as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('normalizeBaseUrl', () => {
  it('accepts https and drops trailing slashes', () => {
    expect(normalizeBaseUrl('  https://mint.tailnet.ts.net/  ')).toBe(
      'https://mint.tailnet.ts.net',
    );
  });

  it('adds https to a bare host name', () => {
    expect(normalizeBaseUrl('mint.tailnet.ts.net')).toBe('https://mint.tailnet.ts.net');
    expect(normalizeBaseUrl(' mint.tailnet.ts.net/ ')).toBe('https://mint.tailnet.ts.net');
  });

  it('rejects a plain http URL', () => {
    expect(() => normalizeBaseUrl('http://mint.tailnet.ts.net')).toThrow(/https/);
  });

  it('rejects an empty value', () => {
    expect(() => normalizeBaseUrl('   ')).toThrow();
  });
});

describe('saveHostConfig', () => {
  it('writes with device-only keystore access', async () => {
    const saved = await saveHostConfig({
      baseUrl: 'https://mint.tailnet.ts.net/',
      token: ' abc123 ',
      label: '',
    });

    expect(saved).toEqual({
      baseUrl: 'https://mint.tailnet.ts.net',
      token: 'abc123',
      label: 'Mint host',
    });
    expect(setItemAsync).toHaveBeenCalledWith(
      'latch.host-config.v1',
      JSON.stringify(saved),
      { keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY' },
    );
  });

  it('refuses to save an http url', async () => {
    await expect(
      saveHostConfig({ baseUrl: 'http://host:8765', token: 'abc', label: '' }),
    ).rejects.toThrow(/https/);
    expect(setItemAsync).not.toHaveBeenCalled();
  });

  it('requires a token', async () => {
    await expect(
      saveHostConfig({ baseUrl: 'https://host.ts.net', token: '  ', label: '' }),
    ).rejects.toThrow(/token/i);
  });
});

describe('loadHostConfig', () => {
  it('returns null when nothing is stored', async () => {
    await expect(loadHostConfig()).resolves.toBeNull();
  });

  it('returns null for broken json', async () => {
    getItemAsync.mockResolvedValueOnce('{oops');
    await expect(loadHostConfig()).resolves.toBeNull();
  });

  it('round-trips a saved config', async () => {
    getItemAsync.mockResolvedValueOnce(
      JSON.stringify({ baseUrl: 'https://host.ts.net', token: 'abc', label: '' }),
    );
    await expect(loadHostConfig()).resolves.toEqual({
      baseUrl: 'https://host.ts.net',
      token: 'abc',
      label: 'Mint host',
    });
  });
});

describe('clearHostConfig', () => {
  it('deletes the stored key', async () => {
    await clearHostConfig();
    expect(deleteItemAsync).toHaveBeenCalledWith('latch.host-config.v1');
  });
});
