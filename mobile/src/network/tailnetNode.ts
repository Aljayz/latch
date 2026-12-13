import { useCallback, useEffect, useState } from 'react';

import * as Tailnet from '../../modules/latch-tailnet/src/LatchTailnet';
import { resetLoginSheet } from './tailnetSheet';
import type {
  HttpRequestOptions,
  TailnetAction,
  TailnetPeer,
  TailnetReply,
  TailnetStatus,
} from '../../modules/latch-tailnet/src/LatchTailnet';

export type { TailnetAction, TailnetPeer, TailnetStatus };

/** The name this phone shows in the tailnet. */
export const NODE_HOSTNAME = 'latch-phone';

export const isTailnetAvailable = Tailnet.isTailnetAvailable;

/** The app-private folder that holds the node identity, or ''. */
export function nodeStateDir(): string {
  return Tailnet.nodeStateDir();
}

export const readStatus = Tailnet.readStatus;

export const readAuthURL = Tailnet.readAuthURL;

export const readSignedIn = Tailnet.readSignedIn;

export const dismissLoginSheet = Tailnet.dismissLoginSheet;

/**
 * Start the node. The node stays on after the app closes, and it keeps the
 * same identity, so a stop and a start need no new sign-in.
 *
 * An auth key joins the node with no sign-in page. Leave it out for the normal
 * sign-in.
 */
export async function startNode(authKey = ''): Promise<void> {
  await Tailnet.startNode(NODE_HOSTNAME, authKey);
}

/**
 * Wait for the sign-in link, which arrives a moment after a sign-in request.
 * The link comes from the node state first, then from its log line.
 */
export async function waitForAuthURL(): Promise<string> {
  for (let i = 0; i < 20; i += 1) {
    const url = readStatus().authURL || readAuthURL();
    if (url) {
      return url;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return '';
}

/**
 * Turn the node on and return the fresh Tailscale sign-in link. A node that is
 * already connected needs no link, so the caller gets ''.
 *
 * A start opens no sign-in page: a node with a saved sign-in reconnects by
 * itself, so the app waits for that before it asks Tailscale for a link. After
 * a sign-out there is nothing to wait for, so the request goes at once and the
 * new node makes its own link.
 */
export async function signInToTailnet(): Promise<string> {
  await startNode();
  if (readSignedIn() && (await waitForConnection(8_000))) {
    return '';
  }
  await Tailnet.startLogin();
  return readStatus().authURL || readAuthURL() || (await waitForAuthURL());
}

/**
 * True when the node needs a fresh sign-in: Tailscale made a link that is still
 * waiting for a person. "needs-auth" alone is not enough, because a node that
 * is only starting reports it too.
 */
export function needsSignIn(status: TailnetStatus): boolean {
  return status.state === 'needs-auth' && Boolean(status.authURL);
}

/**
 * Wait until the node is connected, or the time runs out. Tailscale approves
 * the node on its own connection, so this is the only proof of a sign-in.
 */
export async function waitForConnection(ms: number): Promise<boolean> {
  const limit = Date.now() + ms;
  while (Date.now() < limit) {
    if (readStatus().state === 'connected') {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

/** Stop the node and keep the sign-in for the next start. */
export async function stopNode(): Promise<void> {
  resetLoginSheet();
  await Tailnet.stopNode();
}

/** Stop the node and erase the sign-in. The next start asks for a login. */
export async function signOutNode(): Promise<void> {
  resetLoginSheet();
  await Tailnet.signOut();
}

/**
 * Sign in with a Tailscale auth key instead of the sign-in page.
 *
 * No sheet opens: the node uses the key to join the tailnet on its own. A node
 * that is already up keeps its old sign-in, so it is stopped first. The node
 * is only signed in when it reports "connected", as with the page sign-in.
 */
export async function signInWithAuthKey(authKey: string): Promise<boolean> {
  const key = authKey.trim();
  if (!key) {
    throw new Error('Type the Tailscale auth key first.');
  }
  await stopNode();
  await startNode(key);
  return waitForConnection(45_000);
}

/** The other machines in the tailnet, for the host picker. */
export function listPeers(): TailnetPeer[] {
  if (!Tailnet.isTailnetAvailable()) {
    return [];
  }
  return Tailnet.listPeers();
}

/** Send one host request through the node and return the status and body. */
export function requestOverTailnet(options: HttpRequestOptions): Promise<TailnetReply> {
  return Tailnet.httpRequest(options);
}

function sameStatus(a: TailnetStatus, b: TailnetStatus): boolean {
  return (
    a.state === b.state &&
    a.selfIP === b.selfIP &&
    a.hostname === b.hostname &&
    a.authURL === b.authURL &&
    a.detail === b.detail &&
    a.signedIn === b.signedIn &&
    a.on === b.on
  );
}

/**
 * The node state, read again on a timer. The phone shows it, so the timer only
 * costs one small native call. The second value reads it right away.
 */
export function useNodeStatus(pollMs = 2500): [TailnetStatus, () => void] {
  const [status, setStatus] = useState<TailnetStatus>(() => Tailnet.readStatus());

  const refresh = useCallback(() => {
    const next = Tailnet.readStatus();
    setStatus((prev) => (sameStatus(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, pollMs);
    return () => clearInterval(timer);
  }, [pollMs, refresh]);

  return [status, refresh];
}
