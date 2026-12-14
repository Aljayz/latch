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
import type { AdminRequest } from '../types';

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

function request(overrides: Partial<AdminRequest> = {}): AdminRequest {
  return {
    id: 'abc',
    user: 'aljayz',
    argv: ['sudo', 'apt', 'upgrade'],
    cwd: '/home/aljayz/project',
    store: true,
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

test('an allow needs a stored password and no answer in flight', () => {
  expect(allowEnabled(request(), false)).toBe(true);
  expect(allowEnabled(request({ store: false }), false)).toBe(false);
  expect(allowEnabled(request(), true)).toBe(false);
  expect(allowEnabled(null, false)).toBe(false);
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
