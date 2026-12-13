import type { TailnetStatus } from './tailnetNode';

export type NodeView = {
  /** True when a saved Tailscale sign-in can start the node again. */
  signedIn: boolean;
  /** The card offers Sign in. */
  showSignIn: boolean;
  /** The card offers Sign out. */
  showSignOut: boolean;
  /** The node runs now, because the person left it on. */
  on: boolean;
  /** The state line under "Embedded tailnet". */
  label: string;
  /** The one node action the card offers, if any. */
  action: 'start' | 'stop' | null;
  /** Tailscale made a fresh sign-in link that the person must open. */
  showAuthLink: boolean;
};

/**
 * True when the person turned the node off and kept the sign-in.
 *
 * A saved sign-in plus a disconnected node means "off on purpose", so the app
 * shows the turn-on card and makes no host call. A node that is starting also
 * reports `disconnected`, so `on` must be false as well.
 */
export function isNodeOff(status: TailnetStatus): boolean {
  return status.signedIn && !status.on && status.state === 'disconnected';
}

/**
 * What the tailnet card shows, from the node state alone. It is a pure
 * function, so the tests cover every case without a phone.
 *
 * The node says "needs-auth" for a moment at every start, so the card tells
 * "Starting" from "Needs sign-in" with the saved sign-in flag and the sign-in
 * link. That stops the wrong message: a node that only needs a second is not a
 * node that needs a second login.
 */
export function nodeView(status: TailnetStatus): NodeView {
  const connected = status.state === 'connected';
  const showAuthLink = status.state === 'needs-auth' && Boolean(status.authURL);
  // A node with a sign-in link waits for a person, so the saved sign-in no
  // longer counts. A connected node is signed in, even before the flag is
  // written.
  const signedIn = connected || (status.signedIn && !showAuthLink);
  const on = status.on;

  let label: string;
  if (!on) {
    label = 'Off';
  } else if (connected) {
    label = 'Connected';
  } else if (signedIn && !showAuthLink) {
    label = 'Starting';
  } else {
    label = 'Needs sign-in';
  }

  return {
    signedIn,
    showSignIn: !signedIn,
    showSignOut: signedIn,
    on,
    label,
    action: signedIn ? (on ? 'stop' : 'start') : null,
    showAuthLink,
  };
}
