import * as LocalAuthentication from 'expo-local-authentication';

import { requireDeviceUnlock } from '../security/deviceAuth';

jest.mock('expo-local-authentication', () => ({
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
  cancelAuthenticate: jest.fn(() => Promise.resolve()),
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2, IRIS: 3 },
}));

const auth = LocalAuthentication as jest.Mocked<typeof LocalAuthentication>;

beforeEach(() => {
  jest.clearAllMocks();
  auth.getEnrolledLevelAsync.mockResolvedValue(
    LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK as never,
  );
});

test('a prompt that never answers is released after the timeout', async () => {
  jest.useFakeTimers();
  auth.authenticateAsync.mockReturnValue(new Promise(() => undefined) as never);

  const pending = requireDeviceUnlock('Unlock Latch');
  await jest.advanceTimersByTimeAsync(60_000);
  const result = await pending;

  expect(result).toMatchObject({ ok: false });
  expect((result as { message: string }).message).toContain('took too long');
  expect(auth.cancelAuthenticate).toHaveBeenCalled();
  jest.useRealTimers();
});

test('a failed fingerprint reads as a failed result, not a hang', async () => {
  auth.authenticateAsync.mockResolvedValue({ success: false, error: 'lockout' } as never);

  const result = await requireDeviceUnlock('Unlock Latch');

  expect(result).toMatchObject({ ok: false });
  expect((result as { message: string }).message).toContain('phone PIN');
});

test('a cancel stays quiet', async () => {
  auth.authenticateAsync.mockResolvedValue({ success: false, error: 'user_cancel' } as never);

  await expect(requireDeviceUnlock('Unlock Latch')).resolves.toMatchObject({
    ok: false,
    cancelled: true,
  });
});

test('a native throw becomes a failed result', async () => {
  auth.authenticateAsync.mockRejectedValue(new Error('no activity'));

  await expect(requireDeviceUnlock('Unlock Latch')).resolves.toMatchObject({ ok: false });
});

test('a good fingerprint opens the gate', async () => {
  auth.authenticateAsync.mockResolvedValue({ success: true } as never);

  await expect(requireDeviceUnlock('Unlock Latch')).resolves.toEqual({ ok: true });
});

test('no phone screen lock asks for one', async () => {
  auth.getEnrolledLevelAsync.mockResolvedValue(LocalAuthentication.SecurityLevel.NONE as never);

  await expect(requireDeviceUnlock('Unlock Latch')).resolves.toMatchObject({ ok: false });
  expect(auth.authenticateAsync).not.toHaveBeenCalled();
});
