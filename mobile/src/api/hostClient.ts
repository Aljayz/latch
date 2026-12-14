import { isTailnetAvailable, readStatus, requestOverTailnet } from '../network/tailnetNode';
import type {
  AdminRequest,
  ApprovalsReply,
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
  | 'no-greeter'
  | 'login-disabled'
  | 'login-unavailable'
  | 'admin-disabled'
  | 'admin-expired'
  | 'admin-decided'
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
  if (status === 401) {
    throw new LatchError('unauthorized', 'The host rejected this token.', 401);
  }
  if (status === 404 && body.code === 'not-found') {
    throw new LatchError('admin-expired', 'This request expired, or it is gone.', 404);
  }
  if (status === 409) {
    const known: Record<string, LatchErrorCode> = {
      'no-greeter': 'no-greeter',
      decided: 'admin-decided',
    };
    const match = typeof body.code === 'string' ? known[body.code] : undefined;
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
    if (body.code === 'admin-disabled') {
      throw new LatchError(
        'admin-disabled',
        String(body.error ?? 'Admin approval is turned off on this host.'),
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

export function fetchApprovals(config: HostConfig): Promise<ApprovalsReply> {
  return request<ApprovalsReply>(config, '/approvals', { timeoutMs: 5000 });
}

export type ApprovalResult = {
  ok: boolean;
  request: AdminRequest;
};

/**
 * Allow one request once, or for the next five minutes.
 *
 * The password is the one sudo will use. The laptop keeps no copy, so it has to
 * travel with the allow.
 */
export function allowApproval(
  config: HostConfig,
  id: string,
  minutes: 0 | 5,
  password: string,
): Promise<ApprovalResult> {
  return request<ApprovalResult>(config, '/approvals/allow', {
    method: 'POST',
    body: { id, minutes, password },
  });
}

/** End the five-minute allow window now. The next command asks the phone again. */
export function cancelWindow(config: HostConfig): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(config, '/approvals/cancel', {
    method: 'POST',
    body: {},
  });
}

export function denyApproval(config: HostConfig, id: string): Promise<ApprovalResult> {
  return request<ApprovalResult>(config, '/approvals/deny', {
    method: 'POST',
    body: { id },
  });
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

export type LogoutResult = {
  loggedOut: boolean;
  method: string;
  timestamp: string;
};

/** End the desktop session on the host. The laptop shows its login screen. */
export function logoutHost(config: HostConfig): Promise<LogoutResult> {
  return request<LogoutResult>(config, '/logout', { method: 'POST' });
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

/**
 * The cover art of the current track, as a data URI. A file on the laptop
 * cannot travel as a path, so the host reads it and sends the bytes.
 */
export function fetchMediaArt(config: HostConfig): Promise<string> {
  return request<{ image?: string }>(config, '/media/art', { timeoutMs: 8000 }).then(
    (reply) => (typeof reply.image === 'string' ? reply.image : ''),
  );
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
};

/** Log in with the Linux password. The host types it into the greeter. */
export function loginWithPassword(config: HostConfig, password: string): Promise<LoginResult> {
  return request<LoginResult>(config, '/login', {
    method: 'POST',
    body: { password },
    timeoutMs: 50000,
  });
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
      case 'no-greeter':
        return 'The laptop is not at the login screen. Use Lock screen or Unlock screen instead.';
      case 'login-disabled':
        return 'Remote login is off on this host, or its passkey domain is not set.';
      case 'login-unavailable':
        return 'The login helper on the laptop did not answer. Check latch-login.socket.';
      case 'admin-disabled':
        return 'Admin approval is off on this host. Set LATCH_ALLOW_ADMIN=1 in its env file and restart latchd.';
      case 'admin-expired':
        return 'This request expired. The command has to run again.';
      case 'admin-decided':
        return 'This request was already answered.';
      case 'rate-limited':
        return 'An action was just sent. Wait a moment and try again.';
      default:
        return error.message;
    }
  }
  const plain = objectMessage(error);
  if (plain) {
    return plain;
  }
  return 'Something went wrong.';
}

/**
 * The text of an error that is not a LatchError. Native modules reject with a
 * plain `{ error, message }` object, not an Error, so a bare `instanceof
 * Error` check hides its message.
 */
function objectMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error.trim();
  }
  if (!error || typeof error !== 'object') {
    return '';
  }
  const plain = error as { message?: unknown; error?: unknown; code?: unknown };
  for (const value of [plain.message, plain.error]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  if (typeof plain.code === 'string' && plain.code.trim()) {
    return plain.code.trim();
  }
  return '';
}
