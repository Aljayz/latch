import type { TailnetStatus } from '../network/tailnetNode';
import { nodeView } from '../network/tailnetView';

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
    expect(view.action).toBe('stop');
  });

  it('reads a connected node as signed in, even before the flag is saved', () => {
    const view = nodeView(status({ state: 'connected', on: true }));
    expect(view.signedIn).toBe(true);
    expect(view.showSignOut).toBe(true);
    expect(view.label).toBe('Connected');
  });
});
