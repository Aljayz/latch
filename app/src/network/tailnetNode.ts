import { Paths } from 'expo-file-system';

import * as Tailnet from '../../modules/latch-tailnet/src/LatchTailnet';
import type { TailnetAction, TailnetStatus } from '../../modules/latch-tailnet/src/LatchTailnet';
import type { HostConfig } from '../types';

export type { TailnetAction, TailnetStatus };

/** The name this phone shows in the tailnet. */
export const NODE_HOSTNAME = 'latch-phone';

/**
 * App-private storage for the node identity. The same folder on every start
 * means one node in the tailnet, not a new one each time.
 */
export function nodeStateDir(): string {
  return `${Paths.document.uri.replace(/^file:\/\//, '')}/tailnet`;
}

export const isTailnetAvailable = Tailnet.isTailnetAvailable;

export function readStatus(): TailnetStatus {
  return Tailnet.readStatus();
}

export function readAuthURL(): string {
  return Tailnet.readAuthURL();
}

export async function startNode(): Promise<void> {
  await Tailnet.startNode(nodeStateDir(), NODE_HOSTNAME);
}

export async function stopNode(): Promise<void> {
  await Tailnet.stopNode();
}

/** The laptop host and port from the saved host URL. */
export function targetOf(config: HostConfig): { host: string; port: number } {
  const url = new URL(config.baseUrl);
  const port = url.port ? Number(url.port) : 443;
  return { host: url.hostname, port: Number.isFinite(port) && port > 0 ? port : 443 };
}

/** Send one host request through the node and return the status and body. */
export function requestOverTailnet(options: {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}): Promise<{ status: number; body: string }> {
  return Tailnet.httpRequest(options);
}

/** Send one allowlisted action to the saved laptop over the tailnet. */
export async function sendAction(config: HostConfig, action: TailnetAction): Promise<string> {
  const target = targetOf(config);
  return Tailnet.sendCommand({
    targetHost: target.host,
    port: target.port,
    action,
    token: config.token,
  });
}
