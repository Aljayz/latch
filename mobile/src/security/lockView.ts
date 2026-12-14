/**
 * The rules behind the app lock, kept pure so the tests can call them.
 *
 * Keep the session for a short trip to another app. A longer trip locks the
 * app. A system prompt can also flip AppState, but it returns in far less than
 * a minute.
 */
export const BACKGROUND_LOCK_MS = 60_000;

/**
 * The saved choice wins. A phone with no choice keeps the lock it had before
 * the setting existed: the one that came with a saved laptop password.
 */
export function resolveLockOn(pref: boolean | null, hasSavedLogin: boolean): boolean {
  return pref ?? hasSavedLogin;
}

/** True only when the app is ready, the lock is on, and the app is not open. */
export function shouldGate(lockOn: boolean, unlocked: boolean, ready: boolean): boolean {
  return ready && lockOn && !unlocked;
}

/** True when a trip to another app was long enough to lock the app again. */
export function lockAfterBackground(awayMs: number): boolean {
  return awayMs >= BACKGROUND_LOCK_MS;
}
