import * as SecureStore from 'expo-secure-store';

import {
  allowEnabled,
  commandLines,
  commandText,
  countdownLabel,
  folderLabel,
  windowLabel,
} from '../network/adminApprovalView';
import { loadAdminAlerts, saveAdminAlerts } from '../storage/adminAlerts';
import { clearAdminKey, loadAdminKey, saveAdminKey } from '../storage/adminKey';
import type { AdminRequest } from '../types';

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
  getItemAsync.mockResolvedValue(null);
});

function request(overrides: Partial<AdminRequest> = {}): AdminRequest {
  return {
    id: 'abc',
    user: 'aljayz',
    argv: ['sudo', 'apt', 'upgrade'],
    cwd: '/home/aljayz/project',
    state: 'pending',
    secondsLeft: 57,
    createdAt: '2026-12-14T10:00:00+00:00',
    ...overrides,
  };
}

test('the command joins with single spaces', () => {
  expect(commandText(['sudo', '  apt ', 'upgrade'])).toBe('sudo apt upgrade');
});

test('a short command stays on one line', () => {
  expect(commandLines(['sudo', 'apt', 'upgrade'])).toEqual(['sudo apt upgrade']);
});

test('a long word starts its own line', () => {
  const lines = commandLines(['sudo', 'bash', '-c', `echo ${'a'.repeat(60)}`]);

  expect(lines).toEqual(['sudo bash -c echo', 'a'.repeat(60)]);
});

test('a long command is cut after six lines', () => {
  const argv = ['sudo', ...Array.from({ length: 30 }, () => 'abcdefgh')];

  const lines = commandLines(argv);

  expect(lines).toHaveLength(6);
  expect(lines[5].endsWith('…')).toBe(true);
});

test('the folder keeps its end when it is long', () => {
  expect(folderLabel('/home/aljayz/project')).toBe('/home/aljayz/project');

  const long = `/home/aljayz/${'a'.repeat(60)}/project`;
  const label = folderLabel(long, 20);
  expect(label.startsWith('…')).toBe(true);
  expect(label).toHaveLength(20);
  expect(label.endsWith('/project')).toBe(true);
});

test('the countdown says what is left', () => {
  expect(countdownLabel(57)).toBe('57 s left');
  expect(countdownLabel(0)).toBe('Expired');
  expect(countdownLabel(-3)).toBe('Expired');
});

test('an allow needs a live request and no answer in flight', () => {
  expect(allowEnabled(request(), false)).toBe(true);
  expect(allowEnabled(request(), true)).toBe(false);
  expect(allowEnabled(null, false)).toBe(false);
});

test('the sudo password is kept as typed', async () => {
  await saveAdminKey('hunter2 ');

  expect(setItemAsync).toHaveBeenCalledWith('latch.admin-key.v1', 'hunter2 ', {
    keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  });
});

test('an empty sudo password is not saved', async () => {
  await expect(saveAdminKey('')).rejects.toThrow('The password is empty.');

  expect(setItemAsync).not.toHaveBeenCalled();
});

test('a missing sudo password reads as null', async () => {
  await expect(loadAdminKey()).resolves.toBeNull();

  getItemAsync.mockResolvedValueOnce('hunter2');
  await expect(loadAdminKey()).resolves.toBe('hunter2');
});

test('the sudo password can be removed', async () => {
  await clearAdminKey();

  expect(deleteItemAsync).toHaveBeenCalledWith('latch.admin-key.v1');
});

test('the window reads in whole minutes', () => {
  expect(windowLabel(300)).toBe('Admin requests are allowed for 5 more minutes.');
  expect(windowLabel(20)).toBe('Admin requests are allowed for 1 more minute.');
});

test('admin cards are on until this phone says off', async () => {
  await expect(loadAdminAlerts()).resolves.toBe(true);

  getItemAsync.mockResolvedValueOnce('off');
  await expect(loadAdminAlerts()).resolves.toBe(false);

  getItemAsync.mockRejectedValueOnce(new Error('keystore gone'));
  await expect(loadAdminAlerts()).resolves.toBe(true);
});

test('the admin choice is saved as one word', async () => {
  await saveAdminAlerts(false);

  expect(setItemAsync).toHaveBeenCalledWith('latch.admin-alerts.v1', 'off', {
    keychainAccessible: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
  });
});
