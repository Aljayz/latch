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

export type LoginState = {
  supported: boolean;
  greeter: boolean;
  attemptsLeft: number;
};

export type HostStatus = {
  battery: Battery;
  screen: ScreenState;
  /** The login card's state. Missing on an older host. */
  login?: LoginState;
  timestamp: string;
};

export type TuningMode = {
  id: number | null;
  name: string;
  builtin: boolean;
};

export type BoreasCapability = {
  supported: boolean;
  installed: boolean;
  available: boolean;
  reason: string | null;
};

export type TuningStatus = {
  available: boolean;
  supported: boolean;
  installed: boolean;
  reason: string | null;
  profile: string | null;
  modes: TuningMode[];
  ac: boolean;
  auto: { onAc: string | null; onBattery: string | null };
  battery: {
    capacity: number | null;
    status: string | null;
    limit: number | null;
    powerW: number | null;
  };
  fans: { cpu: number | null; gpu: number | null };
  temps: { cpu: number | null; gpu: number | null };
  keyboard: { brightness: number | null; max: number };
  aura: {
    device: boolean;
    mode: string | null;
    color: number[] | null;
    speed: string | null;
    oneColor: boolean;
    modes: string[];
  };
  /** The action the ROG key runs, e.g. "open" or "next_mode". */
  rogKey: string | null;
  /** The action the fan key runs, e.g. "next_mode" or "none". */
  fanKey: string | null;
  keysListening: boolean;
  cpuTemp: { min: number | null; max: number | null; target: number | null; state: string | null };
  gpu: string | null;
  fanCurves: string[];
  tempPeak: number | null;
  notice: string;
  capabilities: {
    modes: boolean;
    keyboardBacklight: boolean;
    chargeLimit: boolean;
    cpuTempTarget: boolean;
    gpuMode: boolean;
    fanCurves: boolean;
    aura: boolean;
    auraSpeed: boolean;
    keyActions: boolean;
  };
};

export type TuningAction =
  | 'mode'
  | 'keyboard'
  | 'charge'
  | 'cpuTemp'
  | 'gpu'
  | 'auraEffect'
  | 'auraSpeed'
  | 'rogKey'
  | 'fanKey';

export type MediaCapability = {
  supported: boolean;
  installed: boolean;
  available: boolean;
  reason: string | null;
};

export type MediaPlayback = {
  available: boolean;
  reason: string | null;
  player: string | null;
  status: string | null;
  artist: string | null;
  title: string | null;
  album: string | null;
  /** Seconds into the track, when the player reports it. */
  position?: number | null;
  /** The length of the track in seconds, when the player reports it. */
  length?: number | null;
  /** A web URL for the cover art, or "local" when the laptop holds the file. */
  art?: string | null;
};

export type MediaVolume = {
  available: boolean;
  reason: string | null;
  level: number | null;
  muted: boolean | null;
};

export type MediaStatus = MediaCapability & {
  capabilities: { playback: boolean; volume: boolean };
  playback: MediaPlayback;
  volume: MediaVolume;
};

export type MediaAction =
  | 'playpause'
  | 'play'
  | 'pause'
  | 'next'
  | 'previous'
  | 'stop'
  | 'volume'
  | 'mute';

export type ScheduledPower = {
  id: string;
  action: 'reboot' | 'shutdown';
  force: boolean;
  at: string;
  inSeconds: number;
};

export type ScheduleStatus = {
  supported: boolean;
  items: ScheduledPower[];
};

export type AdminRequest = {
  id: string;
  user: string;
  /** The command sudo will run, as `/proc` gave it. */
  argv: string[];
  cwd: string;
  state: string;
  secondsLeft: number;
  createdAt: string;
};

export type ApprovalsReply = {
  pending: AdminRequest[];
  window: { secondsLeft: number } | null;
};

export type Health = {
  ok: boolean;
  service: string;
  version: string;
  sessionType: string;
  lockSupported: boolean;
  unlockEnabled?: boolean;
  powerEnabled?: boolean;
  loginSupported?: boolean;
  /** The laptop allows sudo requests from this phone. */
  adminEnabled?: boolean;
  boreas?: BoreasCapability | null;
  media?: MediaCapability | null;
  warning?: string;
};
