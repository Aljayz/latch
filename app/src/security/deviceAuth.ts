import * as LocalAuthentication from 'expo-local-authentication';

export type DeviceAuthResult =
  | { ok: true }
  | { ok: false; message: string; cancelled?: boolean };

/**
 * True when the phone has a screen lock: PIN, pattern, password, fingerprint
 * or face data.
 */
export async function hasDeviceLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

/**
 * Ask the phone to confirm the user. The Android prompt accepts fingerprints,
 * face unlock, and then falls back to the device PIN, pattern or password.
 * This is a local check in the app; the host token stays in the Keystore.
 */
export async function requireDeviceUnlock(reason: string): Promise<DeviceAuthResult> {
  if (!(await hasDeviceLock())) {
    return {
      ok: false,
      message: 'Set a screen lock on this phone first (PIN, pattern, password or fingerprint).',
    };
  }

  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: reason,
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
    biometricsSecurityLevel: 'weak',
  });

  if (result.success) {
    return { ok: true };
  }
  if (result.error === 'user_cancel' || result.error === 'system_cancel') {
    return { ok: false, message: 'Cancelled.', cancelled: true };
  }
  if (result.error === 'lockout') {
    return { ok: false, message: 'Too many tries. Wait a moment and try again.' };
  }
  return { ok: false, message: 'This phone could not confirm it is you. Try again.' };
}
