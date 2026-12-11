/** The local date as YYYY-MM-DD. A new value means a new day since midnight. */
export function localDate(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/**
 * True when no check has run since the last midnight. The app cannot wake
 * itself at midnight, so the check runs when the app opens instead.
 */
export function isCheckDue(lastCheck: string | null, now: Date = new Date()): boolean {
  return lastCheck !== localDate(now);
}
