#!/usr/bin/env bash
# Build a sideload APK on this machine.
# The file name carries a -v<version> tag and "-beta-release.apk", so you can keep
# several versions side by side and tell them apart from CI releases.
#
# Usage: ./scripts/build-local-apk.sh [-v <version> | --version <version>] [--stable]
#   Write 1.2.2 or v1.2.2, both work. The option writes the version and
#   versionCode into mobile/app.json before the build, so commit app.json after.
#   With no option, the script uses the version in mobile/app.json as it is.
#   The build is beta unless --stable is given. A beta APK never looks for an
#   official release. A stable APK does, so it can show the update prompt.
set -euo pipefail

usage() {
  printf 'Usage: %s [-v <version> | --version <version>] [--stable]\n' "$(basename "$0")"
  printf '  Example: %s -v 1.2.2\n' "$(basename "$0")"
  printf '  No option: use the version in mobile/app.json, and build beta\n'
}

version=""
channel=beta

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
    --stable)
      channel=stable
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
cd "$root/mobile"

export ANDROID_HOME=${ANDROID_HOME:-$HOME/Android/Sdk}
export JAVA_HOME=${JAVA_HOME:-$HOME/.local/opt/jdk-17.0.21.1+2}

# The embedded tsnet library is a large binary and is not kept in git, so
# build it when it is missing or older than its Go code. The Gradle build needs
# it, and a stale copy would hide a change in the Go layer.
aar="$root/mobile/modules/latch-tailnet/android/libs/latchtailnet.aar"
if [ ! -f "$aar" ] || [ -n "$(find "$root/mobile/modules/latch-tailnet/go" -name '*.go' -newer "$aar" -print -quit)" ]; then
  printf 'The embedded tailnet library is missing or out of date. Building it now.\n'
  "$root/scripts/build-tailnet-aar.sh"
fi

# The version option also writes the version and versionCode into mobile/app.json,
# so the APK inside carries the same version as its file name. Commit app.json.
# A beta build never listens for releases. --stable is the one way to try the
# update prompt from a local build.
version=${version:-$(node -p "require('./app.json').expo.version")}
node "$root/scripts/set-app-version.mjs" "$version" --channel "$channel"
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

tag=""
if [ "$channel" = "beta" ]; then
  tag="-beta"
fi
out="$root/Latch-v${version}${tag}-mobile.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$out"
printf '\nAPK: %s\n' "$out"
sha256sum "$out"
