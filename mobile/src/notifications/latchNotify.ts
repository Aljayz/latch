import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

/**
 * The Android notification shade, through the small native module.
 *
 * A build without it, such as Expo Go, gets no-ops: every other thing the app
 * does keeps working.
 */
type LatchNotifyNative = {
  ensureChannels: () => void;
  permission: () => Promise<'granted' | 'denied'>;
  ask: () => Promise<'granted' | 'ask'>;
  showRequest: (id: string, title: string, text: string, detail: string) => void;
  clearRequest: (id: string) => void;
  clearRequests: () => void;
  showMedia: (
    title: string,
    text: string,
    playing: boolean,
    position: number,
    length: number,
    art: string,
  ) => void;
  hideMedia: () => void;
};

const native: LatchNotifyNative | null =
  Platform.OS === 'android' ? (NativeModules.LatchNotify as LatchNotifyNative) ?? null : null;

export const notificationsAvailable = native !== null;

// The global emitter: the native side sends to RCTDeviceEventEmitter, and it
// needs no listener method on the module.
const emitter = native ? DeviceEventEmitter : null;

export type RequestAction = {
  id: string;
  /** "allow" or "deny", as the button in the shade sent it. */
  decision: string;
};

export type MediaAction = {
  action: string;
};

function guard(what: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    // The module is gone, or the phone hides its notifications. Nothing to do
    // for the person, but the log says which call failed.
    console.warn(`Latch notifications: ${what} failed`, error);
  }
}

/** Make the two channels. A channel that exists stays as it is. */
export function ensureChannels(): void {
  guard('channels', () => native?.ensureChannels());
}

/** True when Android lets this app post notifications. */
export async function requestAllowed(): Promise<boolean> {
  if (!native) {
    return false;
  }
  try {
    return (await native.permission()) === 'granted';
  } catch {
    return false;
  }
}

/** The Android 13 permission dialog. It shows above the app, once. */
export async function askForPermission(): Promise<void> {
  if (!native) {
    return;
  }
  try {
    await native.ask();
  } catch {
    // A refused permission only means no notifications.
  }
}

export function showRequest(
  id: string,
  title: string,
  text: string,
  detail: string,
): void {
  guard('request', () => native?.showRequest(id, title, text, detail));
}

export function clearRequest(id: string): void {
  guard('clear request', () => native?.clearRequest(id));
}

/** Take every Latch notification out of the shade. */
export function clearRequests(): void {
  guard('clear requests', () => native?.clearRequests());
}

/**
 * `position` and `length` are whole seconds, or -1 when the player has none.
 * `art` is a data URI or a web URL, and empty when the track has no picture.
 */
export function showMedia(
  title: string,
  text: string,
  playing: boolean,
  position: number,
  length: number,
  art: string,
): void {
  guard('media', () => native?.showMedia(title, text, playing, position, length, art));
}

export function hideMedia(): void {
  guard('hide media', () => native?.hideMedia());
}

/** A press on Allow or Deny in the shade. Returns null without the module. */
export function onRequestAction(handler: (action: RequestAction) => void) {
  if (!emitter) {
    return { remove: () => undefined };
  }
  return emitter.addListener('LatchRequestAction', handler);
}

/** A press on Previous, Play/Pause or Next in the shade. */
export function onMediaAction(handler: (action: MediaAction) => void) {
  if (!emitter) {
    return { remove: () => undefined };
  }
  return emitter.addListener('LatchMediaAction', handler);
}
