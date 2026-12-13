import { File, Paths } from 'expo-file-system';
import { getContentUriAsync } from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';
import * as SecureStore from 'expo-secure-store';

import { APP_VERSION, IS_BETA } from './channel';
import { parseLatestRelease, type Release } from './release';
import { isCheckDue, localDate } from './schedule';
import { isNewer } from './version';

export const RELEASE_API = 'https://api.github.com/repos/Aljayz/latch/releases/latest';
const LAST_CHECK_KEY = 'latch.update.last-check.v1';
const APK_TYPE = 'application/vnd.android.package-archive';
const GRANT_READ = 1;

export type UpdateInfo = Release & { currentVersion: string };

async function readLastCheck(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(LAST_CHECK_KEY);
  } catch {
    return null;
  }
}

/**
 * Ask GitHub for the latest official release. Returns null when this build is
 * a beta, when nothing is newer, or when the release has no APK.
 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (IS_BETA) {
    return null;
  }
  const response = await fetch(RELEASE_API, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Latch-Android',
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status}.`);
  }
  const release = parseLatestRelease(await response.json());
  // A good answer, even "no new version", counts as this day's check.
  await SecureStore.setItemAsync(LAST_CHECK_KEY, localDate()).catch(() => undefined);
  if (!release || !isNewer(release.version, APP_VERSION)) {
    return null;
  }
  return { ...release, currentVersion: APP_VERSION };
}

/** Check at most once a day. The app runs this when it opens after midnight. */
export async function checkForUpdateOnceADay(): Promise<UpdateInfo | null> {
  if (IS_BETA) {
    return null;
  }
  if (!isCheckDue(await readLastCheck())) {
    return null;
  }
  return checkForUpdate();
}

/** Download the APK, then open the Android installer. */
export async function downloadAndInstall(release: Release): Promise<void> {
  const target = new File(Paths.cache, `latch-${release.version}.apk`);
  if (target.exists) {
    target.delete();
  }
  const file = await File.downloadFileAsync(release.apkUrl, target, { idempotent: true });
  const contentUri = await getContentUriAsync(file.uri);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    flags: GRANT_READ,
    type: APK_TYPE,
  });
}

/** Android asks once for "install unknown apps". This opens that page. */
export async function openInstallSettings(packageName: string): Promise<void> {
  await IntentLauncher.startActivityAsync('android.settings.MANAGE_UNKNOWN_APP_SOURCES', {
    data: `package:${packageName}`,
  });
}
