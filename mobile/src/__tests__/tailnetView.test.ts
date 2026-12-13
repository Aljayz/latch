import type { TailnetStatus } from '../network/tailnetNode';
import { isNodeOff, nodeView } from '../network/tailnetView';

function status(over: Partial<TailnetStatus> = {}): TailnetStatus {
  return {
    state: 'disconnected',
    selfIP: '',
    hostname: '',
    authURL: '',
    detail: '',
    signedIn: false,
    on: false,
    ...over,
  };
}

describe('nodeView', () => {
  it('offers Sign in when this phone has no sign-in yet', () => {
    const view = nodeView(status());
    expect(view.showSignIn).toBe(true);
    expect(view.showSignOut).toBe(false);
    expect(view.action).toBeNull();
    expect(view.label).toBe('Off');
  });

  it('offers Sign out and the on action after a sign-in', () => {
    const view = nodeView(status({ signedIn: true }));
    expect(view.showSignIn).toBe(false);
    expect(view.showSignOut).toBe(true);
    expect(view.action).toBe('start');
    expect(view.label).toBe('Off');
  });

  it('offers the off action while the node runs', () => {
    const view = nodeView(status({ signedIn: true, on: true, state: 'needs-auth' }));
    expect(view.action).toBe('stop');
    // A signed-in node reports needs-auth for a moment at every start.
    expect(view.label).toBe('Starting');
    expect(view.showAuthLink).toBe(false);
  });

  it('shows the sign-in link when Tailscale asks for a new login', () => {
    const view = nodeView(
      status({ signedIn: true, on: true, state: 'needs-auth', authURL: 'https://login.example' }),
    );
    expect(view.label).toBe('Needs sign-in');
    expect(view.showAuthLink).toBe(true);
    // A node that waits for a person is not signed in, so the card offers Sign
    // in and no Sign out.
    expect(view.signedIn).toBe(false);
    expect(view.showSignIn).toBe(true);
    expect(view.showSignOut).toBe(false);
    expect(view.action).toBeNull();
  });

  it('reads a node that the person turned off as off, with the sign-in kept', () => {
    // The node on the dashboard and the host picker is off on purpose.
    expect(isNodeOff(status({ signedIn: true }))).toBe(true);
  });

  it('does not read a node that is starting as off', () => {
    // A starting node reports disconnected too, but the person left it on, so
    // the screens must not offer the turn-on card again.
    expect(isNodeOff(status({ signedIn: true, on: true }))).toBe(false);
  });

  it('does not read a running node as off', () => {
    expect(isNodeOff(status({ signedIn: true, on: true, state: 'connected' }))).toBe(false);
    expect(isNodeOff(status({ signedIn: true, on: true, state: 'needs-auth' }))).toBe(false);
  });

  it('does not read a phone with no sign-in as off', () => {
    expect(isNodeOff(status())).toBe(false);
  });

  it('reads a connected node as signed in, even before the flag is saved', () => {
    const view = nodeView(status({ state: 'connected', on: true }));
    expect(view.signedIn).toBe(true);
    expect(view.showSignOut).toBe(true);
    expect(view.label).toBe('Connected');
  });
});
