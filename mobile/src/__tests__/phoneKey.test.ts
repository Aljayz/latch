import * as SecureStore from 'expo-secure-store';

import { clearPhoneKey, loadPhoneKey, savePhoneKey } from '../storage/phoneKey';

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

test('saves the password with device-only keystore access', async () => {
  await savePhoneKey(' hunter2 ');

  expect(setItemAsync).toHaveBeenCalledWith('latch.phone-key.v1', 'hunter2', {
    keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  });
});

test('refuses an empty password', async () => {
  await expect(savePhoneKey('   ')).rejects.toThrow();
  expect(setItemAsync).not.toHaveBeenCalled();
});

test('loads null when nothing is stored', async () => {
  await expect(loadPhoneKey()).resolves.toBeNull();
});

test('loads a stored password', async () => {
  getItemAsync.mockResolvedValueOnce(' hunter2 ');
  await expect(loadPhoneKey()).resolves.toBe('hunter2');
});

test('clears the stored password', async () => {
  await clearPhoneKey();
  expect(deleteItemAsync).toHaveBeenCalledWith('latch.phone-key.v1');
});
