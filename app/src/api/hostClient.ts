import { isTailnetAvailable, readStatus, requestOverTailnet } from '../network/tailnetNode';
import type {
  Health,
  HostConfig,
  HostStatus,
  MediaAction,
  MediaStatus,
  ScheduleStatus,
  ScheduledPower,
  TuningAction,
  TuningStatus,
} from '../types';

export type LatchErrorCode =
  | 'unauthorized'
  | 'wayland'
  | 'screensaver'
  | 'tuning'
  | 'tuning-unavailable'
  | 'media'
  | 'media-unavailable'
  | 'schedule'
  | 'unlock-disabled'
  | 'power-disabled'
  | 'not-authorized'
  | 'bad-password'
  | 'stale-password'
  | 'no-greeter'
  | 'no-password'
  | 'passkey-failed'
  | 'passkey-unavailable'
  | 'login-disabled'
  | 'login-unavailable'
  | 'rate-limited'
  | 'timeout'
  | 'network'
  | 'invalid-config'
  | 'server';

export class LatchError extends Error {
  code: LatchErrorCode;
  status?: number;

  constructor(code: LatchErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'LatchError';
    this.code = code;
    this.status = status;
  }
}

const DEFAULT_TIMEOUT_MS = 6000;

type RequestOptions = {
  method?: 'GET' | 'POST';
  auth?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  body?: unknown;
};

async function request<T>(
  config: HostConfig,
  path: string,
  { method = 'GET', auth = true, timeoutMs = DEFAULT_TIMEOUT_MS, signal, body: jsonBody }: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(auth ? { Authorization: `Bearer ${config.token}` } : {}),
    ...(jsonBody === undefined ? {} : { 'Content-Type': 'application/json' }),
  };
  const payload = jsonBody === undefined ? undefined : JSON.stringify(jsonBody);

  let status: number;
  let text: string;

  if (isTailnetAvailable()) {
    // The node lives in the app, not in Android, so fetch() cannot reach the
    // host. Every call goes through the node instead.
    if (readStatus().state !== 'connected') {
      throw new LatchError(
        'network',
        'The embedded tailnet is not connected. Start it in this screen and wait for Connected.',
      );
    }
    try {
      const reply = await requestOverTailnet({
        method,
        url: `${config.baseUrl}${path}`,
        headers,
        body: payload,
        timeoutMs,
      });
      status = reply.status;
      text = reply.body;
    } catch (error) {
      const detail = (error as Error)?.message;
      throw new LatchError(
        'network',
        detail ? `The node could not reach the host: ${detail}` : 'The node could not reach the host.',
      );
    }
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (signal) {
      if (signal.aborted) {
        controller.abort();
      } else {
        signal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }
    try {
      const response = await fetch(`${config.baseUrl}${path}`, {
        method,
        headers,
        body: payload,
        signal: controller.signal,
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') {
        throw new LatchError('timeout', 'The host did not answer in time.');
      }
      throw new LatchError(
        'network',
        'Cannot reach the host. Is Tailscale connected to your tailnet?',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (status === 401 && body.code === 'bad-password') {
    const left = typeof body.attemptsLeft === 'number' ? body.attemptsLeft : null;
    throw new LatchError(
      'bad-password',
      left === null
        ? 'That password was wrong.'
        : `That password was wrong. ${left} ${left === 1 ? 'try' : 'tries'} left.`,
      401,
    );
  }
  if (status === 401 && body.code === 'passkey-failed') {
    throw new LatchError(
      'passkey-failed',
      String(body.error ?? 'That passkey did not work.'),
      401,
    );
  }
  if (status === 401) {
    throw new LatchError('unauthorized', 'The host rejected this token.', 401);
  }
  if (status === 409) {
    const known = ['stale-password', 'no-greeter', 'no-password', 'passkey-unavailable'] as const;
    const match = known.find((code) => code === body.code);
    throw new LatchError(
      match ?? 'server',
      String(body.error ?? 'The host refused the request.'),
      409,
    );
  }
  if (status === 504) {
    throw new LatchError('timeout', String(body.error ?? 'The host did not answer in time.'), 504);
  }
  if (status === 403) {
    if (body.code === 'login-disabled') {
      throw new LatchError(
        'login-disabled',
        String(body.error ?? 'Remote login is turned off on this host.'),
        403,
      );
    }
    const code = body.code === 'power-disabled' ? 'power-disabled' : body.code === 'not-authorized' ? 'not-authorized' : 'unlock-disabled';
    throw new LatchError(
      code,
      String(body.error ?? 'The host refused this request.'),
      403,
    );
  }
  if (status === 429) {
    throw new LatchError('rate-limited', 'An action was just sent. Wait a moment.', 429);
  }
  if (status === 503) {
    // A 503 is not always the screensaver. Tuning and media have their own
    // codes, and the host message says what to fix.
    const mediaPath = path.startsWith('/media');
    const code =
      body.code === 'wayland'
        ? 'wayland'
        : body.code === 'unavailable'
          ? mediaPath
            ? 'media-unavailable'
            : 'tuning-unavailable'
          : body.code === 'tuning'
            ? 'tuning'
            : body.code === 'media'
              ? 'media'
              : body.code === 'login-unavailable'
                ? 'login-unavailable'
                : 'screensaver';
    throw new LatchError(code, String(body.error ?? 'The host refused the request.'), 503);
  }
  if (status < 200 || status >= 300) {
    throw new LatchError(
      'server',
      String(body.error ?? `Host returned HTTP ${status}.`),
      status,
    );
  }
  return body as T;
}

export function fetchHealth(config: HostConfig, timeoutMs = 4000): Promise<Health> {
  return request<Health>(config, '/health', { auth: false, timeoutMs });
}

export function fetchStatus(config: HostConfig): Promise<HostStatus> {
  return request<HostStatus>(config, '/status');
}

export function lockHost(config: HostConfig): Promise<{ locked: boolean; method: string }> {
  return request<{ locked: boolean; method: string }>(config, '/lock', { method: 'POST' });
}

export function unlockHost(config: HostConfig): Promise<{
  unlocked: boolean;
  method: string;
}> {
  return request<{ unlocked: boolean; method: string }>(config, '/unlock', { method: 'POST' });
}

export type PowerResult = {
  scheduled: boolean;
  action: 'reboot' | 'shutdown';
  force: boolean;
  method: string;
  timestamp: string;
};

export function rebootHost(config: HostConfig): Promise<PowerResult> {
  return request<PowerResult>(config, '/reboot', { method: 'POST' });
}

export function shutdownHost(config: HostConfig): Promise<PowerResult> {
  return request<PowerResult>(config, '/shutdown', { method: 'POST' });
}

export function fetchTuning(config: HostConfig): Promise<TuningStatus> {
  return request<TuningStatus>(config, '/tuning');
}

/** One allowlisted Boreas command. The host checks the value again. */
export function applyTuning(
  config: HostConfig,
  action: TuningAction,
  value: string | number,
): Promise<TuningStatus> {
  return request<TuningStatus>(config, '/tuning', {
    method: 'POST',
    body: { action, value },
  });
}

export function fetchMedia(config: HostConfig): Promise<MediaStatus> {
  return request<MediaStatus>(config, '/media');
}

/** One allowlisted media command. The host checks the value again. */
export function applyMedia(
  config: HostConfig,
  action: MediaAction,
  value?: string | number | boolean,
): Promise<MediaStatus> {
  return request<MediaStatus>(config, '/media', {
    method: 'POST',
    body: value === undefined ? { action } : { action, value },
  });
}

export function fetchSchedule(config: HostConfig): Promise<ScheduleStatus> {
  return request<ScheduleStatus>(config, '/schedule');
}

export function schedulePower(
  config: HostConfig,
  action: 'reboot' | 'shutdown',
  minutes: number,
): Promise<ScheduledPower> {
  return request<ScheduledPower>(config, '/schedule', {
    method: 'POST',
    body: { action, minutes },
  });
}

/** Cancel one scheduled action, or every one when no id is given. */
export function cancelScheduledPower(
  config: HostConfig,
  id?: string,
): Promise<{ cancelled: number }> {
  return request<{ cancelled: number }>(config, '/schedule/cancel', {
    method: 'POST',
    body: id === undefined ? {} : { id },
  });
}

export type LoginResult = {
  ok: boolean;
  loggedIn: boolean;
  offerPasskey: boolean;
  savedPassword: boolean;
};

export type PasskeyAnswer = {
  id: string;
  rawId?: string;
  type?: string;
  response: Record<string, string | undefined>;
};

/** Log in with the Linux password. The host types it into the greeter. */
export function loginWithPassword(config: HostConfig, password: string): Promise<LoginResult> {
  return request<LoginResult>(config, '/login', {
    method: 'POST',
    body: { password },
    timeoutMs: 50000,
  });
}

/** The WebAuthn options for using a stored passkey. */
export function fetchPasskeyOptions(config: HostConfig): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(config, '/login/passkey/options', { method: 'POST' });
}

/** Send one passkey answer, plus the challenge it belongs to. */
export function loginWithPasskey(
  config: HostConfig,
  challenge: string,
  answer: PasskeyAnswer,
): Promise<LoginResult> {
  return request<LoginResult>(config, '/login/passkey', {
    method: 'POST',
    body: { ...answer, challenge },
    timeoutMs: 50000,
  });
}

/** The WebAuthn options for a new passkey. The password is checked first. */
export function fetchPasskeyRegistration(
  config: HostConfig,
  password: string,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(config, '/login/passkey/register/options', {
    method: 'POST',
    body: { password },
  });
}

/** Send the new passkey to the host. */
export function registerPasskey(
  config: HostConfig,
  challenge: string,
  answer: PasskeyAnswer,
): Promise<{ ok: boolean; passkeys: number }> {
  return request<{ ok: boolean; passkeys: number }>(config, '/login/passkey/register', {
    method: 'POST',
    body: { ...answer, challenge },
  });
}

/** Remove every passkey on the laptop. */
/**
 * Remove every passkey on the laptop. This is a POST, not a DELETE: the
 * embedded tailnet node only sends GET and POST, on purpose.
 */
export function removePasskeys(config: HostConfig): Promise<{ removed: number }> {
  return request<{ removed: number }>(config, '/login/passkey/remove', { method: 'POST' });
}

export function describeError(error: unknown): string {
  if (error instanceof LatchError) {
    switch (error.code) {
      case 'unauthorized':
        return 'Token rejected. Open settings and paste a valid token.';
      case 'wayland':
        return 'This host runs a Wayland session. Cinnamon screen lock needs an X11 session.';
      case 'screensaver':
        return 'The screensaver did not answer. Check that the Cinnamon desktop session is running.';
      case 'tuning':
        return error.message;
      case 'tuning-unavailable':
        return error.message;
      case 'media':
        return error.message;
      case 'media-unavailable':
        return error.message;
      case 'schedule':
        return error.message;
      case 'unlock-disabled':
        return 'Remote unlock is turned off on this host. Set LATCH_ALLOW_UNLOCK=1 in its env file and restart latchd.';
      case 'power-disabled':
        return 'Remote reboot and shutdown are turned off on this host. Set LATCH_ALLOW_POWER=1 in its env file and restart latchd.';
      case 'not-authorized':
        return 'Linux refused the power command. Install host/polkit/10-latch-power.rules and restart polkit.';
      case 'bad-password':
        return error.message;
      case 'stale-password':
        return 'The saved password is out of date. Type your new password once.';
      case 'no-greeter':
        return 'The laptop is not at the login screen. Use Lock screen or Unlock screen instead.';
      case 'no-password':
        return 'Type your password once to use the passkey.';
      case 'passkey-failed':
        return 'This passkey did not work. Try again, or use your password.';
      case 'passkey-unavailable':
        return 'Passkeys are not set up on this laptop yet.';
      case 'login-disabled':
        return 'Remote login is off on this host, or its passkey domain is not set.';
      case 'login-unavailable':
        return 'The login helper on the laptop did not answer. Check latch-login.socket.';
      case 'rate-limited':
        return 'An action was just sent. Wait a moment and try again.';
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}
