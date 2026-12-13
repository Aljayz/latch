import { Passkey } from 'react-native-passkey';
import type { PasskeyCreateRequest, PasskeyGetRequest } from 'react-native-passkey';

export type PasskeyAnswer = {
  id: string;
  rawId?: string;
  type?: string;
  response: Record<string, string | undefined>;
};

/** True when this phone can hold a passkey at all. */
export function passkeysSupported(): boolean {
  return Passkey.isSupported();
}

/** Create a passkey. The sheet asks for the phone's fingerprint or face. */
export async function createPasskey(request: PasskeyCreateRequest): Promise<PasskeyAnswer> {
  return (await Passkey.create(request)) as unknown as PasskeyAnswer;
}

/** Use a stored passkey. The sheet asks for the phone's fingerprint or face. */
export async function getPasskey(request: PasskeyGetRequest): Promise<PasskeyAnswer> {
  return (await Passkey.get(request)) as unknown as PasskeyAnswer;
}

/** Close a sheet that is open, if any. */
export function cancelPasskey(): void {
  Passkey.cancel();
}
