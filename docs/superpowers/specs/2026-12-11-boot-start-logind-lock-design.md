# Latch: start at boot and lock through logind

Date: 2026-12-11. Status: waiting for approval.

## Intent

Today the phone only reaches the laptop after a manual login. `latchd` is a
user service tied to the Cinnamon session, and the lock commands need an X11
screen on `:0`. The app is useless at the login screen, and the user must log
in at the laptop first.

Goal: after `power on`, with no typing at the laptop, the app shows the host,
locks and unlocks the screen, and reboots or shuts down.

## Why this shape

- **No login screen at all is not possible.** The lock state and the Cinnamon
  screensaver belong to a real desktop session. A virtual X server has no
  screensaver of the user's desktop.
- **Auto-login gives a real session.** LightDM signs the user in at boot, so
  Cinnamon runs and the daemon can reach it.
- **logind makes the daemon independent of X.** `loginctl lock-session` and
  `loginctl unlock-session` signal the session agent. The daemon no longer
  needs `DISPLAY` to lock, unlock, or read the lock state.
- **A system unit starts at boot.** It does not need Linger and does not
  depend on `graphical-session.target`.

## Approaches considered

1. **Auto-login only.** Cheapest. The daemon keeps its X dependency, so a
   Cinnamon restart or a slow X start breaks lock and unlock.
2. **Boot unit only.** Only status, reboot and shutdown work before login. The
   app loses its main purpose until someone logs in at the laptop.
3. **Auto-login plus logind lock (chosen).** Full app after power on, and the
   daemon survives a desktop restart. More work: daemon, tests, units, README.

## Goals

- `latchd` answers on `127.0.0.1:8765` within a few seconds of boot, before
  any login.
- After power on, the laptop ends at a locked Cinnamon screen, while the daemon
  works.
- `/lock`, `/unlock`, `/status`, `/reboot`, `/shutdown` work with no X server
  reachable.
- The app says what the host is doing when no session exists yet.

## Non-goals

- Wayland support.
- Working with the laptop powered off (Wake-on-LAN, remote power on).
- Changing the phone's authentication or the bearer token.
- Changing the dashboard look beyond the new "at the login screen" state.

## Anti-goals

- A downloaded root helper or a setuid binary.
- Remote unlock with no phone screen lock.
- A daemon that reports "unlocked" when it does not know.

## How it works

### 1. Auto-login (system config)

New file `/etc/lightdm/lightdm.conf.d/50-latch-autologin.conf`:

```ini
[Seat:*]
autologin-user=aljayz
autologin-user-timeout=0
```

LightDM already runs the `lightdm` service at boot, so the seat starts the
Cinnamon X11 session for `aljayz` with no typing.

Risk accepted by the user: the desktop runs behind the lock screen, and the
disk is not encrypted. Physical access was already enough to read the disk.

### 2. The daemon starts at boot (system unit)

Install `host/systemd/latchd-system.service` as
`/etc/systemd/system/latchd.service` (edited for the real user name), then
`systemctl daemon-reload && systemctl enable --now latchd`.

Changes to that file:

- `Restart=always` (not `on-failure`), `RestartSec=3`.
- `After=network-online.target lightdm.service`.
- `Environment=XAUTHORITY=/home/aljayz/.Xauthority` so the X fallback can still
  connect after login.
- Keep `User=aljayz`, `HOME`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS`.
- Hardening: `NoNewPrivileges=true`, `PrivateTmp=true`,
  `ProtectSystem=strict`, `ReadOnlyPaths=/sys/class/power_supply`,
  `ProtectHome=read-only` plus `ReadWritePaths=%h/.local/state/latchd`.

The user unit `~/.config/systemd/user/latchd.service` is disabled and removed,
so two daemons never fight for the port.

No Linger: the system unit covers boot.

### 3. Session discovery (new `host/session.py`)

- `find()` asks `loginctl list-sessions --no-legend` for the rows of this uid,
  then `loginctl show-session <id> -p Type -p Active -p State -p LockedHint`.
  It returns the first active session, else `None`. Cached for 2 seconds.
- `type()` returns `"x11"`, `"wayland"`, or `"none"` when there is no session.
- A cached `None` is re-checked at most every 2 seconds, so a login appears in
  the app quickly.

### 4. Lock and unlock (changed `host/screensaver.py`)

Order changes from X first to logind first:

- `lock()`: try `loginctl lock-session <id>`; if that fails, try
  `cinnamon-screensaver-command --lock` when X answers. Returns the method.
- `unlock()`: try `loginctl unlock-session <id>`; then
  `cinnamon-screensaver-command --deactivate`; verify the state afterwards.
  `--exit` stays banned.
- No session: raise `ScreensaverError(message, "no-session")`.
- Wayland still short-circuits to `"wayland"`.

### 5. Lock state without X

Cinnamon does not set logind's `LockedHint` (checked: no support in
`cinnamon-screensaver`), so the hint is only trusted when it says `yes`.

Order in `query()`:

1. `LockedHint=yes` → locked, source `logind`.
2. X answers `cinnamon-screensaver-command --query` → that answer, source
   `screensaver`.
3. Neither → `{"active": None, "unknown": True}`, never a guess.

`/status` therefore returns `screen.locked` as `true`, `false`, or `null`, and
`screen.source`.

### 6. Lock the screen once per boot

The daemon starts before a session exists. When it first finds an active
session after a boot, it locks it (if `LATCH_LOCK_AT_LOGIN=1`, the default).

- Marker: `~/.local/state/latchd/boot-id` holds
  `/proc/sys/kernel/random/boot_id`. The same boot never locks twice, so a
  daemon restart or crash does not lock a screen the user is using.
- Wait loop: check every 2 seconds, up to 3 minutes, then give up quietly.
  Give logind 5 seconds after the session appears, so Cinnamon has started.
- `LATCH_LOCK_AT_LOGIN=0` turns this off.

### 7. Power actions must keep working without a session

`/etc/polkit-1/rules.d/10-latch-power.rules` is **not installed on this
machine** (the daemon only worked because its process sat in an active
session). Install it, and add the two lock actions:

```
org.freedesktop.login1.lock-sessions
org.freedesktop.login1.unlock-sessions
```

for `subject.user == "aljayz"` only. Trade-off: any process of this user could
then unlock the screen. That is already true for this user's active session,
and the phone still needs the bearer token and the phone lock.

If polkit still refuses `unlock-sessions` from the system unit, the fallback is
a small user agent started by Cinnamon that listens on a `0600` unix socket in
`$XDG_RUNTIME_DIR` and runs `cinnamon-screensaver-command`. That is the plan B;
we try polkit first.

### 8. App changes

- `ScreenState` gains `locked?: boolean | null` and `source?: string`.
- Dashboard: when `screen.sessionType === 'none'` or `locked === null`, show
  **At the login screen** and disable **Lock screen**. No fake state.
- When `code === 'no-session'`, the error message says "Log in at the laptop
  once. Latch works after that." Power buttons stay enabled.

## Files touched

- `host/session.py` (new), `host/screensaver.py`, `host/app.py`
- `host/tests/test_session.py` (new), `test_screensaver.py`, `test_app.py`
- `host/systemd/latchd-system.service`, `host/polkit/10-latch-power.rules`
- `mobile/src/types.ts`, `mobile/src/screens/DashboardScreen.tsx`
- `host/README.md`, `README.md`
- System config (needs sudo): the LightDM drop-in, the system unit, polkit rule

## Verification

1. `cd host && python3 -m pytest -q` passes.
2. `cd mobile && npx tsc --noEmit && npx jest` passes.
3. `sudo systemctl restart lightdm`? No: reboot the laptop. Then, with nobody
   typing:
   - the Cinnamon screen is locked,
   - the app shows the host, locked,
   - **Unlock screen** from the app unlocks it,
   - **Lock screen** locks it again,
   - reboot and shutdown work from the app.
4. Log out to the login screen. The app shows **At the login screen** and
   reboot/shutdown still work.
5. `journalctl -u latchd -f` shows the method for each action.

## Rollback

Remove the LightDM drop-in, `systemctl disable --now latchd`, re-enable the
user unit, restore the polkit rule. No repo data is at risk.

## Open points for the implementer

- Exact `loginctl` output parsing is checked against this machine's
  `loginctl list-sessions` format.
- Polkit action names are confirmed with `pkcheck` before the rule is written.
- If `loginctl lock-session` is denied from the system unit, use the plan B
  agent.
