/**
 * The sign-in sheet state of this session.
 *
 * It lives in its own module, so both the sign-in flow and the node controls
 * can reset it. A stop or a sign-out then leaves no stale "a sheet is open"
 * flag behind, and the next sign-in starts like the first one after a cold
 * launch.
 */

/** True while a sign-in sheet is over the app in this session. */
let sheetOpen = false;

export function isLoginSheetOpen(): boolean {
  return sheetOpen;
}

export function setLoginSheetOpen(open: boolean): void {
  sheetOpen = open;
}

/** Forget the sheet. Used when the node stops or the sign-out runs. */
export function resetLoginSheet(): void {
  sheetOpen = false;
}
