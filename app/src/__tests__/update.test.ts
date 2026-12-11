import { formatSize, parseLatestRelease } from '../update/release';
import { isCheckDue, localDate } from '../update/schedule';
import { compareVersions, isNewer, parseVersion } from '../update/version';

describe('parseVersion', () => {
  it('reads a plain and a tagged version', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion(' 2.0.10 ')).toEqual({ major: 2, minor: 0, patch: 10 });
  });

  it('drops a pre-release tail', () => {
    expect(parseVersion('1.2.3-beta.1')).toEqual({ major: 1, minor: 2, patch: 3 });
  });

  it('rejects a bad value', () => {
    expect(parseVersion('1.2')).toBeNull();
    expect(parseVersion('1.2.3.4')).toBeNull();
    expect(parseVersion('nightly')).toBeNull();
    expect(parseVersion('')).toBeNull();
  });
});

describe('compareVersions', () => {
  it('orders three numbers', () => {
    expect(compareVersions('1.2.4', '1.2.3')).toBe(1);
    expect(compareVersions('1.2.3', '1.2.4')).toBe(-1);
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });

  it('throws on a bad value', () => {
    expect(() => compareVersions('1.2', '1.2.3')).toThrow();
  });
});

describe('isNewer', () => {
  it('is true only for a higher version', () => {
    expect(isNewer('1.2.4', '1.2.3')).toBe(true);
    expect(isNewer('1.2.3', '1.2.3')).toBe(false);
    expect(isNewer('1.2.2', '1.2.3')).toBe(false);
  });

  it('is false when either side is bad', () => {
    expect(isNewer('nightly', '1.2.3')).toBe(false);
    expect(isNewer('1.2.4', '')).toBe(false);
  });
});

describe('parseLatestRelease', () => {
  const payload = {
    tag_name: 'v1.2.4',
    draft: false,
    prerelease: false,
    html_url: 'https://github.com/Aljayz/latch/releases/tag/v1.2.4',
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://example.test/notes.txt', size: 10 },
      {
        name: 'Latch-1.2.4-release.apk',
        browser_download_url: 'https://example.test/Latch-1.2.4-release.apk',
        size: 96468992,
      },
    ],
  };

  it('picks the APK and the version', () => {
    expect(parseLatestRelease(payload)).toEqual({
      tag: 'v1.2.4',
      version: '1.2.4',
      apkUrl: 'https://example.test/Latch-1.2.4-release.apk',
      sizeBytes: 96468992,
      pageUrl: 'https://github.com/Aljayz/latch/releases/tag/v1.2.4',
    });
  });

  it('skips a draft or a pre-release', () => {
    expect(parseLatestRelease({ ...payload, draft: true })).toBeNull();
    expect(parseLatestRelease({ ...payload, prerelease: true })).toBeNull();
  });

  it('skips a tag that is not a version', () => {
    expect(parseLatestRelease({ ...payload, tag_name: 'nightly' })).toBeNull();
  });

  it('skips a release with no APK', () => {
    expect(parseLatestRelease({ ...payload, assets: [] })).toBeNull();
    expect(parseLatestRelease({ ...payload, assets: [{ name: 'notes.txt' }] })).toBeNull();
  });

  it('skips a value that is not a release', () => {
    expect(parseLatestRelease(null)).toBeNull();
    expect(parseLatestRelease('nope')).toBeNull();
    expect(parseLatestRelease({})).toBeNull();
  });
});

describe('formatSize', () => {
  it('prints whole megabytes, or nothing', () => {
    expect(formatSize(96468992)).toBe('92 MB');
    expect(formatSize(0)).toBe('');
  });
});

describe('daily check', () => {
  it('is due once the local date moves past the stored one', () => {
    const morning = new Date(2026, 11, 11, 8, 0, 0);
    const afterMidnight = new Date(2026, 11, 12, 0, 1, 0);
    expect(localDate(morning)).toBe('2026-12-11');
    expect(isCheckDue(null, morning)).toBe(true);
    expect(isCheckDue('2026-12-11', morning)).toBe(false);
    expect(isCheckDue('2026-12-11', afterMidnight)).toBe(true);
    expect(isCheckDue('2026-12-12', afterMidnight)).toBe(false);
  });
});
