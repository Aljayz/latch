import Constants from 'expo-constants';

const extra = (Constants.expoConfig?.extra ?? {}) as { channel?: unknown };

/** The version this APK was built with. Written by the build scripts. */
export const APP_VERSION: string = Constants.expoConfig?.version ?? '0.0.0';

/** The Android package name, used to open the install settings page. */
export const PACKAGE_NAME: string =
  Constants.expoConfig?.android?.package ?? 'com.aljayz.latch';

/** "beta" for a local build, "stable" for a GitHub release build. */
export const CHANNEL: 'beta' | 'stable' = extra.channel === 'beta' ? 'beta' : 'stable';

/** A beta build never asks GitHub for a release. Update it by hand. */
export const IS_BETA = CHANNEL === 'beta';
