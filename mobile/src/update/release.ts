import { parseVersion } from './version';

export type Release = {
  tag: string;
  version: string;
  apkUrl: string;
  sizeBytes: number;
  pageUrl: string;
};

type ApiAsset = {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
};

type ApiRelease = {
  tag_name?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  html_url?: unknown;
  assets?: unknown;
};

/**
 * Pick the APK out of a GitHub "latest release" answer. Returns null when the
 * answer is a draft, a pre-release, a tag that is not a version, or has no APK.
 */
export function parseLatestRelease(payload: unknown): Release | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const body = payload as ApiRelease;
  if (typeof body.tag_name !== 'string' || body.draft === true || body.prerelease === true) {
    return null;
  }
  const version = body.tag_name.trim().replace(/^v/i, '');
  if (!parseVersion(version)) {
    return null;
  }
  const assets = Array.isArray(body.assets) ? (body.assets as ApiAsset[]) : [];
  const apk = assets.find(
    (asset) =>
      typeof asset.name === 'string' &&
      asset.name.toLowerCase().endsWith('.apk') &&
      typeof asset.browser_download_url === 'string',
  );
  if (!apk) {
    return null;
  }
  return {
    tag: body.tag_name,
    version,
    apkUrl: String(apk.browser_download_url),
    sizeBytes: typeof apk.size === 'number' ? apk.size : 0,
    pageUrl: typeof body.html_url === 'string' ? body.html_url : '',
  };
}

/** "92 MB", or "" when the size is unknown. */
export function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) {
    return '';
  }
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}
