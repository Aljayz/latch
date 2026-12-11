#!/usr/bin/env bash
# Build a sideload APK on this machine.
# The file name carries a -v<version> tag and "-beta-release.apk", so you can keep
# several versions side by side and tell them apart from CI releases.
#
# Usage: ./scripts/build-local-apk.sh [-v <version> | --version <version>]
#   Write 1.2.2 or v1.2.2, both work. The option writes the version and
#   versionCode into app/app.json before the build, so commit app.json after.
#   With no option, the script uses the version in app/app.json as it is.
set -euo pipefail

usage() {
  printf 'Usage: %s [-v <version> | --version <version>]\n' "$(basename "$0")"
  printf '  Example: %s -v 1.2.2\n' "$(basename "$0")"
  printf '  No option: use the version in app/app.json\n'
}

version=""

while [ $# -gt 0 ]; do
  case "$1" in
    -v | --version)
      [ $# -ge 2 ] || { printf 'Error: %s needs a version.\n' "$1" >&2; usage >&2; exit 2; }
      version=$2
      shift 2
      ;;
    -v=* | --version=*)
      version=${1#*=}
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'Error: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root/app"

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
export JAVA_HOME=${JAVA_HOME:-$HOME/.local/opt/jdk-17.0.21.1+2}

# The version option also writes the version and versionCode into app/app.json,
# so the APK inside carries the same version as its file name. Commit app.json.
# A local build is always the beta channel, so it never listens for releases.
version=${version:-$(node -p "require('./app.json').expo.version")}
node "$root/scripts/set-app-version.mjs" "$version" --channel beta
version=$(node -p "require('./app.json').expo.version")

# Sign with the shared Latch key, so the phone accepts a new APK as an update.
keystore_props=${LATCH_KEYSTORE_PROPERTIES:-$HOME/.config/latch/release.keystore.properties}
if [ ! -f "$keystore_props" ]; then
  printf 'Error: no signing key. Expected %s.\n' "$keystore_props" >&2
  exit 2
fi
set -a
# shellcheck disable=SC1090
. "$keystore_props"
set +a

npx expo prebuild --platform android --no-install
printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties

cd android
./gradlew assembleRelease --no-daemon
cd ..

out="$root/Latch-v${version}-beta-release.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$out"
printf '\nAPK: %s\n' "$out"
sha256sum "$out"
