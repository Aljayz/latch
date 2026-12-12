import { useCallback, useEffect, useState } from 'react';

import * as Tailnet from '../../modules/latch-tailnet/src/LatchTailnet';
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

/**
 * Start the node. The node stays on after the app closes, and it keeps the
 * same identity, so a stop and a start need no new sign-in.
 */
export async function startNode(): Promise<void> {
  await Tailnet.startNode(NODE_HOSTNAME);
}

/** Stop the node and keep the sign-in for the next start. */
export async function stopNode(): Promise<void> {
  await Tailnet.stopNode();
}

/** Stop the node and erase the sign-in. The next start asks for a login. */
export async function signOutNode(): Promise<void> {
  await Tailnet.signOut();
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
