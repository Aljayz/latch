import * as LocalAuthentication from 'expo-local-authentication';

export type DeviceAuthResult =
  | { ok: true }
  | { ok: false; message: string; cancelled?: boolean };

/**
 * A prompt that never answers would keep the caller's button spinning forever.
 * Android can drop the result when the app is paused mid prompt, so give up on
 * our own after this long and let the user try again.
 */
const PROMPT_TIMEOUT_MS = 60_000;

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
 *
 * It always settles. A prompt that hangs, or a native error, comes back as a
 * failed result so the caller can stop its spinner and try again.
 */
export async function requireDeviceUnlock(reason: string): Promise<DeviceAuthResult> {
  if (!(await hasDeviceLock())) {
    return {
      ok: false,
      message: 'Set a screen lock on this phone first (PIN, pattern, password or fingerprint).',
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      // Close the sheet we gave up on, so the next press opens a fresh one.
      LocalAuthentication.cancelAuthenticate().catch(() => undefined);
      resolve(null);
    }, PROMPT_TIMEOUT_MS);
  });

  let result: LocalAuthentication.LocalAuthenticationResult | null;
  try {
    result = await Promise.race([
      LocalAuthentication.authenticateAsync({
        promptMessage: reason,
        cancelLabel: 'Cancel',
        disableDeviceFallback: false,
        biometricsSecurityLevel: 'weak',
      }),
      timedOut,
    ]);
  } catch {
    return {
      ok: false,
      message: 'This phone could not open its unlock prompt. Try again.',
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  if (!result) {
    return { ok: false, message: 'The unlock prompt took too long. Try again.' };
  }

  if (result.success) {
    return { ok: true };
  }
  if (result.error === 'user_cancel' || result.error === 'system_cancel') {
    return { ok: false, message: 'Cancelled.', cancelled: true };
  }
  if (result.error === 'lockout') {
    return { ok: false, message: 'Too many tries. Use your phone PIN on the prompt, or wait.' };
  }
  return {
    ok: false,
    message: 'This phone could not confirm it is you. Try again, or use your phone PIN.',
  };
}
