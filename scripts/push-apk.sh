#!/usr/bin/env bash
# Copy the newest built APK to the phone over MTP.
# Older Latch APKs in the repo root are removed first, so the root keeps only
# the new one, and older Latch APKs on the phone are removed too, so the phone
# keeps only the new one.
#
# The newest APK is the one with the highest version in its file name, so an
# older build that was copied again cannot win. No file name is needed.
#
# Use:  ./scripts/push-apk.sh [folder]
# The folder is made on the phone when it is missing.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
device=${LATCH_PHONE:-Xiaomi_REDMI_15C_99IFEQINKZCIR8VO}
folder=${1:-personal-projects}
base="mtp://$device/Internal%20shared%20storage/$folder"

# Pick the APK with the highest version, not the newest file on disk.
apk=$(ls -1 "$root"/Latch-v*-mobile.apk 2>/dev/null |
  sed -E 's#.*/Latch-v([0-9]+(\.[0-9]+)*)-.*#\1 &#' |
  sort -V | tail -1 | cut -d' ' -f2-) || true
if [ -z "${apk:-}" ]; then
  printf 'No APK in %s. Build one with ./scripts/build-local-apk.sh first.\n' "$root" >&2
  exit 1
fi
name=$(basename "$apk")

# Keep the repo root tidy: remove every other Latch APK there, so only the
# build that this run sends is left.
for old in "$root"/Latch-v*-mobile.apk; do
  [ -e "$old" ] || continue
  if [ "$old" = "$apk" ]; then
    continue
  fi
  rm -f "$old"
  printf 'Removed old %s from the repo root.\n' "$(basename "$old")"
done

command -v gio >/dev/null 2>&1 || {
  printf 'gio is missing. Install gvfs with: sudo apt install gvfs-backends\n' >&2
  exit 1
}

# The phone must be plugged in and unlocked, or the mount is not there.
if ! gio list "mtp://$device/" >/dev/null 2>&1; then
  printf 'Cannot reach the phone at %s.\n' "$device" >&2
  printf 'Plug it in, unlock it, and choose "File transfer" on the phone.\n' >&2
  exit 1
fi

# A folder that is already there makes gio mkdir fail, so only add a missing one.
if ! gio list "$base" >/dev/null 2>&1; then
  printf 'Making the folder %s on the phone.\n' "$folder"
  gio mkdir "$base"
fi

# Remove every older Latch APK in this folder, so only the new one stays.
# A failed remove is not fatal: the copy still has to work.
while IFS= read -r old; do
  old=${old%/}
  case "$old" in
    Latch-v*-mobile.apk) ;;
    *) continue ;;
  esac
  if [ "$old" = "$name" ]; then
    continue
  fi
  if gio remove "$base/$old"; then
    printf 'Removed old %s from the phone.\n' "$old"
  else
    printf 'Could not remove old %s.\n' "$old" >&2
  fi
done < <(gio list "$base" 2>/dev/null || true)

size=$(du -h "$apk" | cut -f1)
printf 'Sending %s (%s) to %s\n' "$name" "$size" "$folder"
gio copy -p "$apk" "$base/"

# gio copy can end quietly on a full phone, so look for the file afterwards.
if gio list "$base" | grep -Fxq "$name"; then
  printf 'Done. %s is in %s on the phone.\n' "$name" "$folder"
else
  printf 'The copy did not land. Check the free space on the phone.\n' >&2
  exit 1
fi
