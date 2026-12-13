#!/usr/bin/env bash
# Build the Latch desktop package on this machine.
# The file name carries a v<version> tag, so several versions can sit together
# and a local build is easy to tell apart from a CI release.
#
# Usage: ./scripts/build-local-desktop.sh [-v <version>] [--stable] [-deb | --deb]
#   -v 1.2.2   set the package version. mobile/app.json is not changed.
#              With no option, the version comes from mobile/app.json.
#   --stable   build a stable package. It looks for official releases daily.
#              Without it the build is beta: BETA in the file name and window.
#   -deb       build the Debian package only. It is the only target for now.
#   No target  build every target this machine can build.
set -euo pipefail

usage() {
  printf 'Usage: %s [-v <version>] [--beta | --stable] [-deb | --deb]\n' "$(basename "$0")"
  printf '  Example: %s -v 1.2.2 -deb\n' "$(basename "$0")"
  printf '  Default: beta, and every target this machine can build\n'
}

version=""
channel=beta
targets=()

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
    -deb | --deb)
      targets+=(deb)
      shift
      ;;
    --beta)
      channel=beta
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

version=${version#v}
version=${version:-$(node -p "require('$root/mobile/app.json').expo.version")}
if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  printf 'Error: bad version "%s". Write it like 1.2.2.\n' "$version" >&2
  exit 2
fi

# Every target the host can build. Windows goes here later.
if [ ${#targets[@]} -eq 0 ]; then
  targets=(deb)
fi

build_deb() {
  if ! command -v dpkg-deb >/dev/null; then
    printf 'Error: dpkg-deb is not installed, so the Debian package cannot be built.\n' >&2
    exit 2
  fi
  "$root/desktop/build-deb.sh" "$version" --channel "$channel" >/dev/null
  suffix=""
  if [ "$channel" = "beta" ]; then
    suffix="-beta"
  fi
  built="$root/Latch-${version}${suffix}-desktop.deb"
  if [ ! -f "$built" ]; then
    printf 'Error: the package was not made.\n' >&2
    exit 1
  fi
  out="$root/Latch-v${version}${suffix}-desktop.deb"
  mv -f "$built" "$out"
  printf '\nDEB (%s): %s\n' "$channel" "$out"
  sha256sum "$out"
}

printf 'Channel: %s\n' "$channel"

for target in "${targets[@]}"; do
  case "$target" in
    deb) build_deb ;;
    *)
      printf 'Error: %s cannot be built yet.\n' "$target" >&2
      exit 2
      ;;
  esac
done
