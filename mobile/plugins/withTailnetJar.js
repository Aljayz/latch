// Add the Go tsnet classes to the app.
//
// scripts/build-tailnet-aar.sh unpacks the gomobile AAR into a plain
// `classes.jar` plus `jni/<abi>/libgojni.so`. The module compiles against the
// jar, but Gradle does not put a local jar of a library module into the app's
// dex. The app then has the Kotlin code that calls `Tailnet` and no `Tailnet`
// class, and every call fails with:
//   java.lang.NoClassDefFoundError: com.aljayz.latch.tsnet.tailnet.Tailnet
// The app therefore depends on the same jar here. The module uses it as
// `compileOnly`, so the classes appear once in the APK.
const { withAppBuildGradle } = require('expo/config-plugins');

const JAR = '../../modules/latch-tailnet/android/libs/latchtailnet/classes.jar';
const LINE = `    implementation files('${JAR}')\n`;

module.exports = function withTailnetJar(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      return cfg;
    }
    const gradle = cfg.modResults.contents;
    if (gradle.includes(JAR)) {
      return cfg;
    }
    const at = gradle.indexOf('dependencies {');
    if (at === -1) {
      throw new Error('withTailnetJar: no dependencies block in app/build.gradle');
    }
    const start = at + 'dependencies {'.length;
    cfg.modResults.contents = gradle.slice(0, start) + '\n' + LINE + gradle.slice(start);
    return cfg;
  });
};
