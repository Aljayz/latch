import { applyTuning, describeError, fetchStatus, LatchError, lockHost } from '../api/hostClient';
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

test('maps a failed fetch to a network error', async () => {
  (globalThis.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Network request failed'));

  await expect(fetchStatus(config)).rejects.toMatchObject({ code: 'network' });
});

test('maps an abort to a timeout error', async () => {
  const abortError = new Error('Aborted');
  abortError.name = 'AbortError';
  (globalThis.fetch as jest.Mock).mockRejectedValueOnce(abortError);

  await expect(fetchStatus(config)).rejects.toMatchObject({ code: 'timeout' });
});
