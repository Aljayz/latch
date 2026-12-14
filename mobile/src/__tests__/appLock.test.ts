import * as SecureStore from 'expo-secure-store';

import {
  BACKGROUND_LOCK_MS,
  lockAfterBackground,
  resolveLockOn,
  shouldGate,
} from '../security/lockView';
import { loadAppLock, saveAppLock } from '../storage/appLock';

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const setItemAsync = SecureStore.setItemAsync as jest.Mock;
const getItemAsync = SecureStore.getItemAsync as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  getItemAsync.mockResolvedValue(null);
});

test('a phone that never chose has no saved lock', async () => {
  await expect(loadAppLock()).resolves.toBeNull();
});

test('saves the choice and reads it back', async () => {
  await saveAppLock(true);
  expect(setItemAsync).toHaveBeenCalledWith('latch.app-lock.v1', 'on', {
    keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  });

  getItemAsync.mockResolvedValueOnce('on');
  await expect(loadAppLock()).resolves.toBe(true);

  await saveAppLock(false);
  expect(setItemAsync).toHaveBeenLastCalledWith('latch.app-lock.v1', 'off', {
    keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  });

  getItemAsync.mockResolvedValueOnce('off');
  await expect(loadAppLock()).resolves.toBe(false);
});

test('a read error reads as no choice, not as a lock', async () => {
  getItemAsync.mockRejectedValueOnce(new Error('keystore gone'));

  await expect(loadAppLock()).resolves.toBeNull();
});

test('the saved choice wins over the saved login', () => {
  expect(resolveLockOn(true, false)).toBe(true);
  expect(resolveLockOn(false, true)).toBe(false);
  expect(resolveLockOn(true, true)).toBe(true);
});

test('no choice keeps the lock a saved login brought', () => {
  expect(resolveLockOn(null, true)).toBe(true);
  expect(resolveLockOn(null, false)).toBe(false);
});

test('the gate needs a ready, locked, not-open app', () => {
  expect(shouldGate(true, false, true)).toBe(true);
  expect(shouldGate(true, true, true)).toBe(false);
  expect(shouldGate(false, false, true)).toBe(false);
  expect(shouldGate(true, false, false)).toBe(false);
});

test('a short trip out does not lock, a long one does', () => {
  expect(lockAfterBackground(59_000)).toBe(false);
  expect(lockAfterBackground(BACKGROUND_LOCK_MS)).toBe(true);
  expect(lockAfterBackground(61_000)).toBe(true);
});
