// Sign release builds with the shared Latch key, so the phone accepts a new
// APK as an update over the installed app. Values come from the environment:
// LATCH_KEYSTORE_FILE, LATCH_KEYSTORE_PASSWORD, LATCH_KEY_ALIAS, LATCH_KEY_PASSWORD.
const { withAppBuildGradle } = require('expo/config-plugins');

const RELEASE_CONFIG = `        release {
            if (!System.getenv('LATCH_KEYSTORE_FILE')) {
                throw new GradleException('Set LATCH_KEYSTORE_FILE, LATCH_KEYSTORE_PASSWORD, LATCH_KEY_ALIAS and LATCH_KEY_PASSWORD to sign a release build.')
            }
            storeFile file(System.getenv('LATCH_KEYSTORE_FILE'))
            storePassword System.getenv('LATCH_KEYSTORE_PASSWORD')
            keyAlias System.getenv('LATCH_KEY_ALIAS')
            keyPassword System.getenv('LATCH_KEY_PASSWORD')
        }
`;

const DEBUG_SIGNING = 'signingConfig signingConfigs.debug';

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      return cfg;
    }
    let gradle = cfg.modResults.contents;
    if (gradle.includes('signingConfigs.release')) {
      return cfg;
    }
    // Add the release config to the signingConfigs block.
    if (!gradle.includes('    signingConfigs {\n')) {
      throw new Error('withReleaseSigning: no signingConfigs block in app/build.gradle');
    }
    gradle = gradle.replace('    signingConfigs {\n', `    signingConfigs {\n${RELEASE_CONFIG}`);

    // The release build type is the last one that points at the debug key.
    const at = gradle.lastIndexOf(DEBUG_SIGNING);
    if (at === -1) {
      throw new Error('withReleaseSigning: no debug signingConfig line in app/build.gradle');
    }
    gradle =
      gradle.slice(0, at) + 'signingConfig signingConfigs.release' + gradle.slice(at + DEBUG_SIGNING.length);

    cfg.modResults.contents = gradle;
    return cfg;
  });
};
