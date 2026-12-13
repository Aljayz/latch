import {
  applyMedia,
  applyTuning,
  cancelScheduledPower,
  describeError,
  fetchMedia,
  fetchSchedule,
  fetchStatus,
  LatchError,
  lockHost,
  loginWithPassword,
  removePasskeys,
  schedulePower,
} from '../api/hostClient';
import type { HostConfig } from '../types';

const config: HostConfig = {
  baseUrl: 'https://mint.tailnet.ts.net',
  token: 'abc123',
  label: 'Mint host',
};

function mockResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

const statusBody = {
  battery: { present: true, battery: 'BAT0', capacity: 87, status: 'Discharging', watts: 15.13 },
  screen: { sessionType: 'x11', supported: true, active: false, secondsActive: 0 },
  timestamp: '2026-12-11T00:00:00+00:00',
};

beforeEach(() => {
  globalThis.fetch = jest.fn();
});

test('sends the bearer token and parses status', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(mockResponse(200, statusBody));

  await expect(fetchStatus(config)).resolves.toEqual(statusBody);
  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/status',
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer abc123' }),
    }),
  );
});

test('POST /lock uses the POST method', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(200, { locked: true, method: 'cinnamon-screensaver-command' }),
  );

  await lockHost(config);

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/lock',
    expect.objectContaining({ method: 'POST' }),
  );
});

test('maps 401 to an unauthorized error', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(401, { error: 'invalid or missing bearer token' }),
  );

  await expect(fetchStatus(config)).rejects.toMatchObject({
    code: 'unauthorized',
    status: 401,
  });
});

test('maps a wayland 503 to a wayland error', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(503, { error: 'disabled', code: 'wayland' }),
  );

  const error = await lockHost(config).catch((err: LatchError) => err);
  expect(error).toBeInstanceOf(LatchError);
  expect((error as LatchError).code).toBe('wayland');
});

test('maps a screensaver 503 to a screensaver error', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(503, { error: "Can't connect to screensaver!", code: 'screensaver' }),
  );

  await expect(lockHost(config)).rejects.toMatchObject({ code: 'screensaver' });
});

test('POST /tuning sends the action as a JSON body', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(200, { available: true, profile: 'turbo' }),
  );

  await applyTuning(config, 'mode', 'turbo');

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/tuning',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ action: 'mode', value: 'turbo' }),
      headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
    }),
  );
});

test('maps a tuning 503 to the host message, not the screensaver', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(503, {
      error: 'Boreas is installed but does not answer: boreasd timed out',
      code: 'tuning',
    }),
  );

  const error = await applyTuning(config, 'mode', 'turbo').catch((err: LatchError) => err);

  expect(error).toBeInstanceOf(LatchError);
  expect((error as LatchError).code).toBe('tuning');
  expect(describeError(error)).toBe(
    'Boreas is installed but does not answer: boreasd timed out',
  );
  expect(describeError(error)).not.toContain('screensaver');
});

test('maps an unavailable tuning host to its own error', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(503, {
      error: 'Boreas is not installed on this host.',
      code: 'unavailable',
    }),
  );

  const error = await applyTuning(config, 'mode', 'turbo').catch((err: LatchError) => err);

  expect((error as LatchError).code).toBe('tuning-unavailable');
  expect(describeError(error)).toBe('Boreas is not installed on this host.');
});

const mediaBody = {
  available: true,
  supported: true,
  installed: true,
  reason: null,
  capabilities: { playback: true, volume: true },
  playback: { available: true, reason: null, player: 'spotify', status: 'Playing' },
  volume: { available: true, reason: null, level: 60, muted: false },
};

test('GET /media parses the player and the volume', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(mockResponse(200, mediaBody));

  const media = await fetchMedia(config);

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/media',
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer abc123' }),
    }),
  );
  expect(media.volume.level).toBe(60);
  expect(media.playback.status).toBe('Playing');
});

test('POST /media sends one action and its value', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(mockResponse(200, mediaBody));

  await applyMedia(config, 'volume', 75);

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/media',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ action: 'volume', value: 75 }),
    }),
  );
});

test('maps a media 503 to its own error, not the screensaver', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(503, { error: 'No volume tool is installed on this host.', code: 'unavailable' }),
  );

  const error = await applyMedia(config, 'volume', 50).catch((err: LatchError) => err);

  expect((error as LatchError).code).toBe('media-unavailable');
  expect(describeError(error)).toBe('No volume tool is installed on this host.');
});

test('POST /schedule sends the action and the wait', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(201, {
      id: 'abc123',
      action: 'shutdown',
      force: false,
      at: '2026-12-12T22:30:00+08:00',
      inSeconds: 1800,
    }),
  );

  const item = await schedulePower(config, 'shutdown', 30);

  expect(item.id).toBe('abc123');
  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/schedule',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ action: 'shutdown', minutes: 30 }),
    }),
  );
});

test('GET /schedule lists the waiting actions', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(200, { supported: true, items: [{ id: 'abc123' }] }),
  );

  await expect(fetchSchedule(config)).resolves.toMatchObject({ items: [{ id: 'abc123' }] });
});

test('POST /schedule/cancel names one id', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(mockResponse(200, { cancelled: 1 }));

  await cancelScheduledPower(config, 'abc123');

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/schedule/cancel',
    expect.objectContaining({ body: JSON.stringify({ id: 'abc123' }) }),
  );
});

test('maps a failed fetch to a network error', async () => {
  (globalThis.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Network request failed'));

  await expect(fetchStatus(config)).rejects.toMatchObject({ code: 'network' });
});

test('POST /login sends the password and reads the offer', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(200, { ok: true, loggedIn: true, offerPasskey: true, savedPassword: true }),
  );

  const result = await loginWithPassword(config, 'hunter2');

  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/login',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ password: 'hunter2' }) }),
  );
  expect(result.offerPasskey).toBe(true);
});

test('a wrong password keeps the tries left', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(401, { error: 'nope', code: 'bad-password', attemptsLeft: 2 }),
  );

  const error = await loginWithPassword(config, 'wrong').catch((err: LatchError) => err);

  expect((error as LatchError).code).toBe('bad-password');
  expect(describeError(error)).toBe('That password was wrong. 2 tries left.');
});

test('a stale saved password is its own error', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(409, { error: 'out of date', code: 'stale-password' }),
  );

  const error = await loginWithPassword(config, '').catch((err: LatchError) => err);

  expect((error as LatchError).code).toBe('stale-password');
  expect(describeError(error)).toContain('out of date');
});

test('a login at a logged-in laptop is no-greeter', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(
    mockResponse(409, { error: 'not at the greeter', code: 'no-greeter' }),
  );

  await expect(loginWithPassword(config, 'x')).rejects.toMatchObject({ code: 'no-greeter' });
});

test('POST /login/passkey/remove returns the removed count', async () => {
  (globalThis.fetch as jest.Mock).mockResolvedValueOnce(mockResponse(200, { ok: true, removed: 2 }));

  await expect(removePasskeys(config)).resolves.toMatchObject({ removed: 2 });
  expect(globalThis.fetch).toHaveBeenCalledWith(
    'https://mint.tailnet.ts.net/login/passkey/remove',
    expect.objectContaining({ method: 'POST' }),
  );
});

test('maps an abort to a timeout error', async () => {
  const abortError = new Error('Aborted');
  abortError.name = 'AbortError';
  (globalThis.fetch as jest.Mock).mockRejectedValueOnce(abortError);

  await expect(fetchStatus(config)).rejects.toMatchObject({ code: 'timeout' });
});
