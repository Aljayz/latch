import { requireOptionalNativeModule } from 'expo-modules-core';

import type { SendOptions, TailnetStatus } from './LatchTailnet.types';

export type { SendOptions, TailnetAction, TailnetState, TailnetStatus } from './LatchTailnet.types';

/** The native surface. Strings and numbers only, like the Go boundary. */
type NativeTailnet = {
  start(stateDir: string, hostname: string): Promise<void>;
  getAuthURL(): string;
  getStatus(): string;
  sendCommand(
    targetHost: string,
    port: number,
    action: string,
    token: string,
    timestamp: number,
    nonce: string,
  ): Promise<string>;
  stop(): Promise<void>;
};

const MODULE_NAME = 'LatchTailnet';

let cached: NativeTailnet | null | undefined;

/**
 * The module is missing in Expo Go and in Jest, so every call checks first and
 * the UI can say what to do instead of crashing.
 */
function native(): NativeTailnet | null {
  if (cached === undefined) {
    cached = requireOptionalNativeModule<NativeTailnet>(MODULE_NAME) ?? null;
  }
  return cached;
}

export function isTailnetAvailable(): boolean {
  return native() !== null;
}

function required(): NativeTailnet {
  const module = native();
  if (!module) {
    throw new Error('The embedded tailnet runs only in the Android build of Latch.');
  }
  return module;
}

const EMPTY: TailnetStatus = {
  state: 'disconnected',
  selfIP: '',
  hostname: '',
  authURL: '',
  detail: '',
};

/** Start the node. The same stateDir keeps the same node identity. */
export async function startNode(stateDir: string, hostname: string): Promise<void> {
  await required().start(stateDir, hostname);
}

/** Stop the node. The identity stays on disk for the next start. */
export async function stopNode(): Promise<void> {
  const module = native();
  if (!module) {
    return;
  }
  await module.stop();
}

/** Read the node state. A broken reply reads as disconnected. */
export function readStatus(): TailnetStatus {
  const module = native();
  if (!module) {
    return EMPTY;
  }
  try {
    const parsed = JSON.parse(module.getStatus()) as Partial<TailnetStatus>;
    return {
      state:
        parsed.state === 'connected' || parsed.state === 'needs-auth' ? parsed.state : 'disconnected',
      selfIP: parsed.selfIP ?? '',
      hostname: parsed.hostname ?? '',
      authURL: parsed.authURL ?? '',
      detail: parsed.detail ?? '',
    };
  } catch {
    return EMPTY;
  }
}

/** The sign-in link, or '' before Tailscale makes one. */
export function readAuthURL(): string {
  return native()?.getAuthURL() ?? '';
}

/**
 * A value the laptop has never seen. It only has to be unique, not secret, so
 * Math.random is enough and the app needs no extra module.
 */
export function makeNonce(): string {
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += Math.floor(Math.random() * 256)
      .toString(16)
      .padStart(2, '0');
  }
  return out;
}

/**
 * Send one allowlisted action over the tailnet and return the laptop's reply.
 * The timestamp is the phone clock in seconds; the laptop refuses a request
 * that is more than 30 seconds off.
 */
export async function sendCommand(options: SendOptions): Promise<string> {
  return required().sendCommand(
    options.targetHost,
    options.port,
    options.action,
    options.token,
    Math.floor(Date.now() / 1000),
    makeNonce(),
  );
}
