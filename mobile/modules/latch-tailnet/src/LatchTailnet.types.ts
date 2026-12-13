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
  /** True when a saved sign-in exists. A start then needs no new login. */
  signedIn: boolean;
  /** True when the person left the node on. */
  on: boolean;
};

/** One other machine in the tailnet, as the host picker shows it. */
export type TailnetPeer = {
  /** The tailnet host name, e.g. mint-laptop. */
  hostname: string;
  /** The full MagicDNS name, e.g. mint-laptop.tail1234.ts.net, or ''. */
  dnsName: string;
  /** The tailnet address, e.g. 100.64.0.2, or ''. */
  ip: string;
  /** The operating system the node reported, e.g. linux. */
  os: string;
  online: boolean;
};

export type SendOptions = {
  targetHost: string;
  port: number;
  action: TailnetAction;
  token: string;
};

/** One host call. The node carries it, because the app's own fetch cannot. */
export type HttpRequestOptions = {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
};

/** The host reply: its status code and its body text. */
export type TailnetReply = {
  status: number;
  body: string;
};
