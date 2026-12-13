import * as WebBrowser from 'expo-web-browser';

/**
 * Open the Tailscale sign-in page in an in-app browser sheet: a Chrome Custom
 * Tab on Android, an in-app Safari sheet on iOS.
 *
 * Tailscale sends no redirect back to Latch. The page approves the node key
 * that the node made, so the node reports "connected" when the person is done
 * and `closeTailnetLogin()` closes the sheet. The person can also tap the
 * close button on the sheet.
 */
export async function openTailnetLogin(url: string): Promise<void> {
  if (!url) {
    throw new Error('The sign-in link is not ready yet. Wait a moment.');
  }
  // The call resolves only when the sheet closes, so do not wait for it.
  void WebBrowser.openAuthSessionAsync(url).catch(() => undefined);
}

/** Close the sheet after the node reports a finished sign-in. */
export function closeTailnetLogin(): void {
  try {
    WebBrowser.dismissAuthSession();
  } catch {
    // No sheet is open.
  }
}
