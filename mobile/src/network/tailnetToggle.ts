import type { TailnetStatus } from './tailnetNode';
import { needsSignIn } from './tailnetNode';
import { isNodeOff } from './tailnetView';

/** The node action the person just asked for, or null. */
export type NodePending = 'start' | 'stop' | null;

/**
 * What the dashboard shows for the node right now.
 *
 * `starting` and `stopping` come from the tap, not from the node, so the
 * screen answers at once instead of waiting for the next status poll.
 */
export type NodePhase =
  | 'connected'
  | 'starting'
  | 'stopping'
  | 'off'
  | 'needs-sign-in'
  | 'unknown';

/**
 * The node phase from the node state and the tap that is still running.
 *
 * A start stays `starting` until the node says `connected`, so the button
 * never snaps back to "Turn tailnet on" in the middle of a connection. A stop
 * stays `stopping` until the node reads as off.
 */
export function nodePhase(status: TailnetStatus, pending: NodePending): NodePhase {
  const connected = status.state === 'connected';
  if (pending === 'start') {
    return connected ? 'connected' : 'starting';
  }
  if (pending === 'stop') {
    return connected || status.state === 'needs-auth' ? 'stopping' : 'off';
  }
  if (connected) {
    return 'connected';
  }
  if (isNodeOff(status)) {
    return 'off';
  }
  if (needsSignIn(status)) {
    return 'needs-sign-in';
  }
  if (status.on) {
    return 'starting';
  }
  return 'unknown';
}

/** The short text on the header pill. */
export function pillLabel(phase: NodePhase): string {
  switch (phase) {
    case 'connected':
      return 'Connected';
    case 'starting':
      return 'Starting…';
    case 'stopping':
      return 'Turning off…';
    case 'off':
      return 'Off';
    case 'needs-sign-in':
      return 'Needs sign-in';
    default:
      return 'Checking…';
  }
}

/** The dot colour on the header pill, as a Tailwind class. */
export function pillDot(phase: NodePhase): string {
  switch (phase) {
    case 'connected':
      return 'bg-mint-400';
    case 'starting':
    case 'stopping':
    case 'unknown':
      return 'bg-amber-400';
    case 'needs-sign-in':
      return 'bg-rose-400';
    default:
      return 'bg-fog-500';
  }
}

/** The call the toggle makes for the node as it is now. */
export function toggleAction(phase: NodePhase): 'start' | 'stop' | null {
  if (phase === 'connected') {
    return 'stop';
  }
  if (phase === 'off') {
    return 'start';
  }
  // Starting, stopping, or waiting for a sign-in: the toggle does nothing, so
  // two quick taps cannot overlap.
  return null;
}

export type NodeDeps = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
};

/**
 * Run the node action that the phase asks for, and say which one ran.
 *
 * The screen passes its own start and stop here, so the test can check the
 * call without a phone.
 */
export async function runToggle(phase: NodePhase, deps: NodeDeps): Promise<'start' | 'stop' | null> {
  const action = toggleAction(phase);
  if (action === null) {
    return null;
  }
  await (action === 'start' ? deps.start() : deps.stop());
  return action;
}
