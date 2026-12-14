import type { TailnetStatus } from '../network/tailnetNode';
import { nodePhase, pillLabel, runToggle, toggleAction } from '../network/tailnetToggle';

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

const off = status({ signedIn: true });
const connecting = status({ signedIn: true, on: true, state: 'disconnected' });
const connected = status({ signedIn: true, on: true, state: 'connected' });

describe('nodePhase', () => {
  it('reads a stopped node with a saved sign-in as off', () => {
    expect(nodePhase(off, null)).toBe('off');
  });

  it('reads the tap as starting at once, before the node answers', () => {
    // The node still says disconnected, but the person just tapped.
    expect(nodePhase(off, 'start')).toBe('starting');
  });

  it('keeps starting until the node says connected', () => {
    expect(nodePhase(connecting, 'start')).toBe('starting');
    expect(nodePhase(status({ signedIn: true, on: true, state: 'needs-auth' }), 'start')).toBe(
      'starting',
    );
    expect(nodePhase(connected, 'start')).toBe('connected');
  });

  it('reads the tap as stopping at once, then off after the node stops', () => {
    expect(nodePhase(connected, 'stop')).toBe('stopping');
    expect(nodePhase(off, 'stop')).toBe('off');
  });

  it('reads a node that runs on its own as starting', () => {
    expect(nodePhase(connecting, null)).toBe('starting');
  });

  it('reads a node with a fresh sign-in link as needing sign-in', () => {
    expect(
      nodePhase(status({ signedIn: true, on: true, state: 'needs-auth', authURL: 'https://s' }), null),
    ).toBe('needs-sign-in');
  });
});

describe('pillLabel', () => {
  it('names the state the person sees', () => {
    expect(pillLabel(nodePhase(off, null))).toBe('Off');
    expect(pillLabel(nodePhase(off, 'start'))).toBe('Starting…');
    expect(pillLabel(nodePhase(connected, 'stop'))).toBe('Turning off…');
  });

  it('stays Starting until the node connects', () => {
    expect(pillLabel(nodePhase(off, 'start'))).toBe('Starting…');
    expect(pillLabel(nodePhase(connecting, 'start'))).toBe('Starting…');
    expect(pillLabel(nodePhase(connected, 'start'))).toBe('Connected');
  });
});

describe('toggle', () => {
  it('turns a connected node off', async () => {
    const start = jest.fn(async () => undefined);
    const stop = jest.fn(async () => undefined);
    await expect(runToggle('connected', { start, stop })).resolves.toBe('stop');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('turns a node that is off on', async () => {
    const start = jest.fn(async () => undefined);
    const stop = jest.fn(async () => undefined);
    await expect(runToggle('off', { start, stop })).resolves.toBe('start');
    expect(start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });

  it('does nothing while starting, so two taps cannot overlap', async () => {
    const start = jest.fn(async () => undefined);
    const stop = jest.fn(async () => undefined);
    await expect(runToggle('starting', { start, stop })).resolves.toBeNull();
    await expect(runToggle('stopping', { start, stop })).resolves.toBeNull();
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('maps the phase to the one call it makes', () => {
    expect(toggleAction('connected')).toBe('stop');
    expect(toggleAction('off')).toBe('start');
    expect(toggleAction('starting')).toBeNull();
    expect(toggleAction('needs-sign-in')).toBeNull();
  });
});
