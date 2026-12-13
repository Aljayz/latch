import { requireOptionalNativeModule } from 'expo-modules-core';

import type {
  HttpRequestOptions,
  SendOptions,
  TailnetPeer,
  TailnetReply,
  TailnetStatus,
} from './LatchTailnet.types';

export type {
  HttpRequestOptions,
  SendOptions,
  TailnetAction,
  TailnetPeer,
  TailnetReply,
  TailnetState,
  TailnetStatus,
} from './LatchTailnet.types';

/** The native surface. Strings and numbers only, like the Go boundary. */
type NativeTailnet = {
  start(hostname: string, authKey: string): Promise<void>;
  stateDir(): string;
  getAuthURL(): string;
  getStatus(): string;
  startLogin(): Promise<void>;
  dismissLoginSheet(): boolean;
  listPeers(): string;
  isSignedIn(): boolean;
  isNodeOn(): boolean;
  signOut(): Promise<void>;
  sendCommand(
    targetHost: string,
    port: number,
    action: string,
    token: string,
    timestamp: number,
    nonce: string,
  ): Promise<string>;
  request(
    method: string,
    url: string,
    headersJson: string,
    body: string,
    timeoutMs: number,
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
  signedIn: false,
  on: false,
};

/**
 * Start the node. The app files folder holds the node identity, so a start
 * after a stop reuses the same sign-in and asks for no new login.
 *
 * authKey joins the node with no sign-in page. Pass '' for the normal sign-in;
 * the native side uses a key only while the folder holds no identity.
 */
export async function startNode(hostname: string, authKey = ''): Promise<void> {
  await required().start(hostname, authKey);
}

/** The folder that holds the node identity. */
export function nodeStateDir(): string {
  return native()?.stateDir() ?? '';
}

/** Stop the node. The identity stays on disk for the next start. */
export async function stopNode(): Promise<void> {
  const module = native();
  if (!module) {
    return;
  }
  await module.stop();
}

/** Stop the node and erase its identity. The next start needs a sign-in. */
export async function signOut(): Promise<void> {
  const module = native();
  if (!module) {
    return;
  }
  await module.signOut();
}

/** True when the saved identity can start the node with no new sign-in. */
export function readSignedIn(): boolean {
  return native()?.isSignedIn() ?? false;
}

/** True when the person left the node on. */
export function readNodeOn(): boolean {
  return native()?.isNodeOn() ?? false;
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
      signedIn: module.isSignedIn(),
      on: module.isNodeOn(),
    };
  } catch {
    return EMPTY;
  }
}

/**
 * The other machines in the tailnet, so the person picks a host instead of
 * typing it. An empty list means the node is off or the list is not ready.
 */
export function listPeers(): TailnetPeer[] {
  const module = native();
  if (!module) {
    return [];
  }
  try {
    const parsed = JSON.parse(module.listPeers()) as Partial<TailnetPeer>[];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is Partial<TailnetPeer> => Boolean(item && item.hostname))
      .map((item) => ({
        hostname: String(item.hostname),
        dnsName: item.dnsName ?? '',
        ip: item.ip ?? '',
        os: item.os ?? '',
        online: Boolean(item.online),
      }));
  } catch {
    return [];
  }
}

/** The sign-in link, or '' before Tailscale makes one. */
export function readAuthURL(): string {
  return native()?.getAuthURL() ?? '';
}

/**
 * Bring Latch back to the front, so the sign-in sheet closes. True when a
 * sheet was open. Android needs this: the sheet runs over the app and the
 * browser module cannot close it from JavaScript.
 */
export function dismissLoginSheet(): boolean {
  return native()?.dismissLoginSheet() ?? false;
}

/**
 * Ask Tailscale for the sign-in link again. A login that is already open keeps
 * its link, and Tailscale sends the same one back.
 */
export async function startLogin(): Promise<void> {
  const module = native();
  if (!module) {
    return;
  }
  await module.startLogin();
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
 * Send one HTTPS request to the laptop through the node and return its reply.
 * The app's own fetch cannot do this: the node is not in the Android system.
 */
export async function httpRequest(options: HttpRequestOptions): Promise<TailnetReply> {
  const raw = await required().request(
    options.method,
    options.url,
    JSON.stringify(options.headers),
    options.body ?? '',
    options.timeoutMs,
  );
  try {
    const parsed = JSON.parse(raw) as Partial<TailnetReply>;
    return {
      status: typeof parsed.status === 'number' ? parsed.status : 0,
      body: typeof parsed.body === 'string' ? parsed.body : '',
    };
  } catch {
    throw new Error('The node sent a reply the app cannot read.');
  }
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
