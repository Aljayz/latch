import { useEffect } from 'react';
import * as WebBrowser from 'expo-web-browser';

import {
  dismissLoginSheet,
  readAuthURL,
  readStatus,
  signInToTailnet,
  waitForConnection,
} from './tailnetNode';

/** How long the node gets to confirm a sign-in after the sheet closes. */
const CONNECT_WAIT_MS = 25_000;

/** How often the open sheet asks whether the node connected. */
const WATCH_MS = 1_000;

/** True while a sign-in sheet is over the app in this session. */
let sheetOpen = false;

/** A sign-in that finished, or a newer link to show when it did not. */
export type SignInOutcome = {
  /** True when the node reached "connected". */
  connected: boolean;
  /** A link that Tailscale made after the sheet closed. '' when there is none. */
  freshURL: string;
};

/** True while the app has a sign-in sheet open. */
export function isLoginSheetOpen(): boolean {
  return sheetOpen;
}

/**
 * Open the Tailscale sign-in page in an in-app browser sheet: a Chrome Custom
 * Tab on Android, an in-app Safari sheet on iOS.
 *
 * Tailscale sends no redirect back to Latch. The page approves the node key
 * that the node made, and the node then reports "connected" on its own. This
 * promise resolves when the sheet closes, or as soon as the node connects.
 */
export async function openTailnetLogin(url: string): Promise<void> {
  if (!url) {
    throw new Error('The sign-in link is not ready yet. Wait a moment.');
  }
  sheetOpen = true;

  // The node reports the sign-in on its own connection. Bring Latch back then,
  // so the person lands in the app without closing the page by hand.
  let landed: () => void = () => undefined;
  const connected = new Promise<void>((resolve) => {
    landed = resolve;
  });
  let tried = false;
  const timer = setInterval(() => {
    if (tried || readStatus().state !== 'connected') {
      return;
    }
    tried = true;
    closeTailnetLogin();
    landed();
  }, WATCH_MS);

  try {
    await Promise.race([
      WebBrowser.openAuthSessionAsync(url).catch(() => undefined),
      connected,
    ]);
  } finally {
    clearInterval(timer);
    sheetOpen = false;
  }
}

/**
 * Close the sign-in sheet.
 *
 * Android shows the page over the app and cannot close it from JavaScript, so
 * the native side brings Latch back to the front. iOS closes its own sheet.
 */
export function closeTailnetLogin(): void {
  if (!sheetOpen) {
    return;
  }
  try {
    dismissLoginSheet();
  } catch {
    // The module is missing, like in Expo Go.
  }
  try {
    WebBrowser.dismissAuthSession();
  } catch {
    // No sheet is open, or Android cannot close it this way.
  }
}

/** Close the sign-in sheet as soon as the node connects. */
export function useCloseLoginSheetOnConnect(connected: boolean): void {
  useEffect(() => {
    if (connected) {
      closeTailnetLogin();
    }
  }, [connected]);
}

/**
 * Sign in, then wait for the node to confirm it.
 *
 * The browser never hands a token to the app. The node listens to Tailscale on
 * its own connection, so "connected" is the only proof that the sign-in worked.
 * The sheet opens once. If the node still asks for a login after that, Tailscale
 * made a new link, and the caller shows it instead of opening it again.
 */
export async function signInWithSheet(): Promise<SignInOutcome> {
  const url = await signInToTailnet();
  if (!url) {
    return { connected: readStatus().state === 'connected', freshURL: '' };
  }
  await openTailnetLogin(url);
  if (await waitForConnection(CONNECT_WAIT_MS)) {
    return { connected: true, freshURL: '' };
  }
  const newest = readStatus().authURL || readAuthURL();
  return {
    connected: false,
    freshURL: newest && newest !== url ? newest : '',
  };
}
