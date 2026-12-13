export type Version = { major: number; minor: number; patch: number };

const PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** Read "1.2.3", "v1.2.3" or "1.2.3-beta.1". Returns null on a bad value. */
export function parseVersion(input: string): Version | null {
  const core = input.trim().replace(/^v/i, '').split(/[-+]/)[0];
  const match = PATTERN.exec(core);
  if (!match) {
    return null;
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** 1 when a is newer than b, -1 when older, 0 when the same. Throws on a bad value. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) {
    throw new Error(`Bad version: ${!left ? a : b}`);
  }
  if (left.major !== right.major) {
    return left.major > right.major ? 1 : -1;
  }
  if (left.minor !== right.minor) {
    return left.minor > right.minor ? 1 : -1;
  }
  if (left.patch !== right.patch) {
    return left.patch > right.patch ? 1 : -1;
  }
  return 0;
}

/** True only when both versions are valid and latest is above current. */
export function isNewer(latest: string, current: string): boolean {
  try {
    return compareVersions(latest, current) > 0;
  } catch {
    return false;
  }
}
