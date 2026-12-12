# Latch desktop setup app — design

Date: 2026-12-11. Scope chosen by the user: set up the laptop and show the link.

## Intent

A person who does not use a terminal must be able to make a Linux Mint laptop
ready for Latch, then type two values into the phone. Today that person needs
`cp`, `systemctl`, `sudo`, `tailscale serve` and a token from a file.

## Goals

- One click sets up the host: daemon files, token, Tailscale Serve, boot
  service, auto-login, polkit rule.
- The window shows **Latch is running** with the address and the token, each
  with a Copy button, plus three short steps for the phone.
- Three states only: not set up, running, needs a fix. No logs, no settings.
- A `.deb` for Mint and Ubuntu, built by hand and by the release workflow.
- The release now carries two files: the APK and the `.deb`.

## Non-goals

- Phone controls on the desktop (lock, unlock, reboot).
- A tray icon.
- Windows or macOS.
- Changing the phone app.
- Pairing with a QR code. Typing the token stays the way to pair.

## Decisions

- **Tauri v2 with Rust and a React page.** The GTK window was replaced on
  2026-12-11: it was hard to grow, and the same code cannot move to Windows or
  macOS. Tauri uses the system web view, so nothing is bundled and the package
  stays small. Tailwind CSS for the look and Lucide for the icons, the same
  choices the phone app already makes. Linux only for now.
- **`.deb` for the machine's architecture.** The Rust binary is not `all`.
  `build-deb.sh` runs `tauri build --no-bundle` and stages the package itself,
  because the daemon and the root helper ride along.
- **Coarse IPC.** The page sends one command and gets one full snapshot. No
  per-tick events and no polling, so the window is quiet when nothing changes.
- **Root work in one helper** (`desktop/latch-setup-root`), run through `pkexec`
  from the window. The window itself never runs as root. The helper fills in the
  real user name, home path and uid, so it is not tied to `aljayz`.
- **The token is kept.** Setup writes a token only when none exists, so a phone
  that is already paired keeps working.
- **The old user unit is stopped** before the boot unit starts, so two daemons
  do not fight for port 8765.

## States

| State | Status line | Button |
|-------|-------------|--------|
| setup | Not set up yet | Set up this laptop |
| ready | Latch is running (green) | none |
| network | Tailscale is off | Check again |
| fix | Needs a fix | Fix it |

The address comes from `tailscale status --json` (`Self.DNSName`), so the
window shows `https://<host>.<tailnet>.ts.net`.

## Files

- `desktop/src/` — the React page, Tailwind styles and Lucide icons.
- `desktop/src-tauri/src/backend.rs` — files, service, Tailscale, GitHub check.
- `desktop/src-tauri/src/commands.rs` — `snapshot`, `run_setup`,
  `check_update`. Each returns a full snapshot.
- `desktop/latch-setup-root` — the root helper.
- `desktop/latch-setup.desktop` — menu entry.
- `desktop/build-deb.sh` — builds the binary, then stages `/usr/lib/latch`,
  `/usr/bin/latch-setup`, the menu entry and the icon into the `.deb`.
- `.github/workflows/release.yml` — `desktop` job: installs the WebKitGTK and
  Rust toolchain, checks the page and the crate, builds the `.deb`, uploads it,
  and attaches it to the tag's release.

## Checks

- `npm run typecheck` and `cargo check` in `desktop/`
- `bash -n desktop/latch-setup-root` and `bash -n desktop/build-deb.sh`
- `latch-setup --self-test` prints the state without a window
- `dpkg-deb -c Latch-<version>-desktop.deb` lists the files
- On the laptop: install the `.deb`, open Latch, run the setup, and pair the
  phone with the shown values.
