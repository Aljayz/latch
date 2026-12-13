#!/usr/bin/env bash
# Build the Latch desktop app for Linux Mint and Ubuntu.
# Usage: desktop/build-deb.sh <version> [--channel stable|beta]
#
# A stable package looks for a newer official release once a day. A beta
# package never does, and it carries BETA in its file name and in the window.
# The channel and the version are written into /usr/lib/latch/build-info.
#
# The Tauri bundle is turned off on purpose: Latch adds the Python daemon, the
# root helper and one menu entry to the same package, so this script stages it.
set -euo pipefail

usage() {
  printf 'Usage: %s <version> [--channel stable|beta]\n' "$(basename "$0")"
  printf '  Example: %s 1.2.3 --channel beta\n' "$(basename "$0")"
}

version="${1:-}"
if ! printf '%s' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  usage >&2
  exit 2
fi
shift

channel=stable
while [ $# -gt 0 ]; do
  case "$1" in
    --channel)
      [ $# -ge 2 ] || { printf 'Error: --channel needs beta or stable.\n' >&2; exit 2; }
      channel=$2
      shift 2
      ;;
    --channel=*)
      channel=${1#*=}
      shift
      ;;
    *)
      printf 'Error: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done
case "$channel" in
  stable | beta) ;;
  *)
    printf 'Error: bad channel "%s". Use stable or beta.\n' "$channel" >&2
    exit 2
    ;;
esac

for tool in npm cargo dpkg-deb; do
  command -v "$tool" >/dev/null || {
    printf 'Error: %s is not installed, so the package cannot be built.\n' "$tool" >&2
    exit 2
  }
done

root=$(cd "$(dirname "$0")/.." && pwd)
app="$root/desktop"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

# The version must reach Cargo and the page too. `tauri --config version` only
# changes the bundle, so the compiler and the window would keep the old number.
sed -i "0,/^version = \".*\"/s//version = \"$version\"/" "$app/src-tauri/Cargo.toml"
sed -i "0,/\"version\": \"[^\"]*\"/s//\"version\": \"$version\"/" \
  "$app/src-tauri/tauri.conf.json" "$app/package.json"
printf 'version=%s\nchannel=%s\n' "$version" "$channel" > "$app/build-info"

built=$(sed -n 's/^version = "\(.*\)"/\1/p' "$app/src-tauri/Cargo.toml" | head -n 1)
if [ "$built" != "$version" ]; then
  printf 'Error: src-tauri/Cargo.toml still says "%s".\n' "$built" >&2
  exit 1
fi

# The web view and the Rust binary.
if [ ! -d "$app/node_modules" ]; then
  (cd "$app" && npm ci --no-audit --no-fund)
fi
(cd "$app" && npx tauri build --no-bundle --config "{\"version\":\"$version\"}")
binary="$app/src-tauri/target/release/latch-setup"
if [ ! -x "$binary" ]; then
  printf 'Error: the build did not make %s.\n' "$binary" >&2
  exit 1
fi

install -d "$stage/DEBIAN" \
  "$stage/usr/bin" \
  "$stage/usr/lib/latch/host" \
  "$stage/usr/share/applications" \
  "$stage/usr/share/pixmaps" \
  "$stage/usr/share/icons/hicolor/128x128/apps" \
  "$stage/usr/share/icons/hicolor/512x512/apps"

# The app, the root helper, the daemon and its units.
install -m 0755 "$binary" "$stage/usr/lib/latch/latch-setup"
install -m 0755 "$app/latch-setup-root" "$stage/usr/lib/latch/latch-setup-root"
ln -s /usr/lib/latch/latch-setup "$stage/usr/bin/latch-setup"

cp "$root/host/"*.py "$root/host/env.example" "$stage/usr/lib/latch/host/"
cp -r "$root/host/systemd" "$root/host/polkit" "$stage/usr/lib/latch/host/"
# The vendored WebAuthn package. Pure Python, so no wheels to build.
cp -r "$root/host/vendor" "$stage/usr/lib/latch/host/"

# The version and the channel the window shows, and whether it looks for updates.
printf 'version=%s\nchannel=%s\n' "$version" "$channel" \
  > "$stage/usr/lib/latch/build-info"

install -m 0644 "$app/latch-setup.desktop" \
  "$stage/usr/share/applications/latch-setup.desktop"
install -m 0644 "$app/src-tauri/icons/128x128.png" "$stage/usr/share/pixmaps/latch.png"
install -m 0644 "$app/src-tauri/icons/128x128.png" \
  "$stage/usr/share/icons/hicolor/128x128/apps/latch.png"
install -m 0644 "$app/src-tauri/icons/icon.png" \
  "$stage/usr/share/icons/hicolor/512x512/apps/latch.png"

# The repo umask must not decide the modes inside the package.
chmod 0755 "$stage"
find "$stage" -type d -exec chmod 0755 {} +
find "$stage" -type f -exec chmod 0644 {} +
chmod 0755 "$stage/usr/lib/latch/latch-setup" \
  "$stage/usr/lib/latch/latch-setup-root"

cat > "$stage/DEBIAN/control" <<EOF
Package: latch-setup
Version: $version
Architecture: $(dpkg --print-architecture)
Section: admin
Priority: optional
Maintainer: Aljayz <aljayz@users.noreply.github.com>
Depends: libwebkit2gtk-4.1-0, libgtk-3-0, python3, tailscale
Installed-Size: $(du -sk "$stage" | cut -f1)
Description: Latch setup for this laptop
 Set up Latch on this laptop and show the address and token to type
 into the Latch app on the phone. It adds a background service, a
 root login helper with its socket and one polkit rule. It needs
 Tailscale, installed and signed in on this laptop.
EOF

suffix=""
if [ "$channel" = "beta" ]; then
  suffix="-beta"
fi
out="$root/Latch-${version}${suffix}-desktop.deb"
dpkg-deb --root-owner-group --build "$stage" "$out" >/dev/null
echo "$out"
