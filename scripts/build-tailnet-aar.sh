#!/usr/bin/env bash
# Build the Go tsnet layer as an Android library (AAR).
#
# The AAR is a large binary, so it is not kept in git. Run this script once
# before you build the app, and again after a change in the Go code.
#
# Needs: Go 1.27 or newer, gomobile at the version below, and the Android NDK.
# The script finds Go and gomobile in ~/.local/toolchain when they are there.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
go_dir="$root/mobile/modules/latch-tailnet/go"
out_dir="$root/mobile/modules/latch-tailnet/android/libs"
out="$out_dir/latchtailnet.aar"
javapkg="com.aljayz.latch.tsnet"

# Pin the tools, so a new release cannot change the build by itself.
gomobile_version="v0.0.0-20261210021432-8278c22f72ca"
tailscale_version="v1.106.5"
android_api="24"
# One ABI by default. The Latch phone is arm64, and every extra ABI puts
# another ~30 MB Go library in the APK. Set ABI to build more than one.
abi="${ABI:-android/arm64}"

find_tool() {
  local name=$1 fallback=$2
  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
  elif [ -x "$fallback" ]; then
    printf '%s\n' "$fallback"
  else
    printf '%s\n' ""
  fi
}

go_bin=$(find_tool go "$HOME/.local/toolchain/go/bin/go")
gomobile_bin=$(find_tool gomobile "$HOME/.local/toolchain/bin/gomobile")
gobind_bin=$(find_tool gobind "$HOME/.local/toolchain/bin/gobind")

if [ -z "$go_bin" ]; then
  echo "Go is missing. Install Go 1.27 or newer and try again." >&2
  exit 1
fi

# gomobile also needs javac. Use a local JDK when the system has only a JRE.
if ! command -v javac >/dev/null 2>&1 && [ -x "$HOME/.local/toolchain/jdk17/bin/javac" ]; then
  export JAVA_HOME="$HOME/.local/toolchain/jdk17"
  export PATH="$JAVA_HOME/bin:$PATH"
fi
if ! command -v javac >/dev/null 2>&1; then
  echo "javac is missing. Install a JDK 17 (a JRE is not enough) and try again." >&2
  exit 1
fi

ndk="${ANDROID_NDK_HOME:-}"
if [ -z "$ndk" ]; then
  sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}"
  for candidate in "$sdk"/ndk/*; do
    [ -d "$candidate" ] && ndk=$candidate
  done
fi
if [ -z "$ndk" ] || [ ! -d "$ndk" ]; then
  echo "The Android NDK is missing. Set ANDROID_NDK_HOME and try again." >&2
  exit 1
fi

if [ -z "$gomobile_bin" ] || [ -z "$gobind_bin" ]; then
  echo "gomobile is missing. Install it with:" >&2
  echo "  GOBIN=\$HOME/.local/toolchain/bin $go_bin install golang.org/x/mobile/cmd/gomobile@$gomobile_version" >&2
  echo "  GOBIN=\$HOME/.local/toolchain/bin $go_bin install golang.org/x/mobile/cmd/gobind@$gomobile_version" >&2
  exit 1
fi

export ANDROID_NDK_HOME="$ndk"
export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$(dirname "$ndk")/..}}"
export PATH="$PATH:$(dirname "$gobind_bin"):$(dirname "$go_bin")"
export GOTOOLCHAIN="${GOTOOLCHAIN:-auto}"

echo "Go:       $("$go_bin" version)"
echo "gomobile: $("$gomobile_bin" version 2>/dev/null || echo "$gomobile_version")"
echo "NDK:      $ndk"
echo "ABI:      $abi"
echo "Pin:      tailscale.com $tailscale_version"

mkdir -p "$out_dir"
cd "$go_dir"

echo "Building the AAR. The first run takes several minutes."
"$gomobile_bin" bind \
  -target="$abi" \
  -androidapi "$android_api" \
  -javapkg="$javapkg" \
  -o "$out" \
  .

# Gradle refuses a local .aar inside a library module, so unpack it here:
# classes.jar for the compile, jni/<abi>/libgojni.so for the native code.
unpacked="$out_dir/latchtailnet"
rm -rf "$unpacked"
mkdir -p "$unpacked"
unzip -q -o "$out" -d "$unpacked"
rm -f "$out"
# Give the unpacked files the time of this build. unzip keeps the 1980
# timestamps from the archive, so they would always look older than the Go
# code, and build-local-apk.sh would build this library again every time.
find "$unpacked" -exec touch {} +

echo
echo "Wrote $unpacked ($(du -sh "$unpacked" | cut -f1))"
echo "Now build the app: cd mobile && npx expo run:android"
