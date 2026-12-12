export type HostConfig = {
  baseUrl: string;
  token: string;
  label: string;
};

export type Battery = {
  present: boolean;
  battery: string | null;
  capacity: number | null;
  status: string | null;
  watts: number | null;
};

export type ScreenState = {
  sessionType: string;
  supported: boolean;
  /** null or missing when the host cannot tell, e.g. before login. */
  active?: boolean | null;
  unknown?: boolean;
  source?: 'logind' | 'screensaver' | 'none' | 'wayland' | string;
  raw?: string;
  secondsActive?: number | null;
  error?: string;
  code?: string;
};

export type HostStatus = {
  battery: Battery;
  screen: ScreenState;
  timestamp: string;
};

export type Health = {
  ok: boolean;
  service: string;
  version: string;
  sessionType: string;
  lockSupported: boolean;
  unlockEnabled?: boolean;
  powerEnabled?: boolean;
  warning?: string;
};
