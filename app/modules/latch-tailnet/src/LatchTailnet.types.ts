/**
 * The five calls the phone can make. Anything else stays inside this folder.
 */
export type TailnetState = 'disconnected' | 'needs-auth' | 'connected';

export type TailnetAction = 'lock' | 'sleep' | 'reboot' | 'shutdown';

export type TailnetStatus = {
  state: TailnetState;
  /** The tailnet address of this phone, or '' when it is not connected. */
  selfIP: string;
  hostname: string;
  /** The Tailscale sign-in link, or '' when there is none. */
  authURL: string;
  /** The raw Tailscale state, for messages. */
  detail: string;
};

export type SendOptions = {
  targetHost: string;
  port: number;
  action: TailnetAction;
  token: string;
};
