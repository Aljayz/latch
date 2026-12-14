# Latch host daemon

Python 3 and the standard library, nothing else. The daemon binds
`127.0.0.1:8765`, so only Tailscale Serve can reach it.

## Routes

| Method | Path      | Auth   | Does                                       |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support       |
| GET    | `/status` | bearer | Battery sysfs values, screensaver state    |
| GET    | `/time`   | bearer | Screensaver active seconds                 |
| POST   | `/lock`   | bearer | Locks the session; 503 `no-session` before login |
| POST   | `/unlock` | bearer | Unlocks it; 403 when disabled, 429 when too soon, 503 before login |
| POST   | `/logout` | bearer | Ends the desktop session with logind; 503 before login |
| POST   | `/reboot` | bearer | Queues `systemctl reboot`; 202 Accepted           |
| POST   | `/shutdown` | bearer | Queues `systemctl poweroff`; 202 Accepted       |
| GET    | `/tuning` | bearer | Boreas state: mode, temps, fans, light, limit |
| POST   | `/tuning` | bearer | One allowlisted Boreas command, JSON body. `auraEffect` and `auraSpeed` go to the daemon socket; `rogKey` and `fanKey` use `boreasctl` |
| GET    | `/media` | bearer | Player, track and output volume                 |
| POST   | `/media` | bearer | One allowlisted player or volume command        |
| GET    | `/schedule` | bearer | Reboots and shutdowns that are waiting     |
| POST   | `/schedule` | bearer | Queues one, JSON body `action` and `minutes` |
| POST   | `/schedule/cancel` | bearer | Cancels one by `id`, or all when no id |
| POST   | `/login` | bearer | Logs in at the greeter with the password |
| GET    | `/approvals` | bearer | Sudo requests that wait for the phone, and the live window |
| POST   | `/approvals/allow` | bearer | Allows one by `id`, JSON `minutes` 0 or 5 |
| POST   | `/approvals/deny` | bearer | Denies one by `id` |
| POST   | `/approvals/cancel` | bearer | Ends the five-minute window now |

## Login from the phone

`latch-login.py` is a root helper, started by `latch-login.socket` once per
request. It is the only part that touches the Linux password. It:

1. Checks the password against `/etc/shadow`.
2. Types it into the LightDM greeter with `xdotool`, on display `:0` with the
greeter's own X cookie, then waits up to 20 s for a session.

The laptop keeps no copy of the password: nothing is written after the request.
The phone may keep one, encrypted in the Android Keystore, and reads it only
after the phone lock.

It refuses to type unless `loginctl` shows no active session, so it cannot send
keys into a desktop someone is using. A wrong password is typed once, then the
field is cleared.

## Admin approval for sudo

A `sudo` command with no terminal runs the program in `SUDO_ASKPASS` to read
the password. Latch puts its own program there, so the command waits for an
answer on the phone instead of a password prompt on the laptop.

Three parts:

1. `latch-askpass` (`/usr/local/bin/latch-askpass`) is a thin client. It runs
   as the caller, holds no secret, and prints the password only when the phone
   allowed the request.
2. `latch-admin.py` is a root helper, started by `latch-admin.socket` once per
   request. It checks that the caller is that askpass program, that its parent
   is `sudo`, and it reads the command from `/proc/<sudo pid>/cmdline` and
   `cwd`. The phone sees what sudo will run, not what a caller claims.
3. The daemon keeps the queue, the five-minute window and the audit log.
   `/approvals` lists the live requests; the app polls it every 3 s while the
dashboard is open.

The sudo password lives on the phone, in the Android Keystore, and the laptop
keeps no copy. An allow carries the password with it, the helper holds it in
memory only for that one request, and sudo reads it from the helper. A
five-minute window keeps one copy in the daemon's memory until the window ends.
No window, no password in memory.

`/etc/sudoers.d/latch-admin` holds two lines, mode 0440, so sudo asks every time
and Latch owns the window:

```
Defaults timestamp_timeout=0
Defaults passwd_tries=1
```

Install the files and turn the feature on:

```bash
sudo install -D -m 0755 latch-askpass /usr/local/bin/latch-askpass
sudo install -D -m 0755 latch-admin.py /usr/lib/latch/host/latch-admin.py
sudo cp systemd/latch-admin.socket systemd/latch-admin@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now latch-admin.socket
```

Then set `LATCH_ALLOW_ADMIN=1` in `~/.config/host-control/env` and restart
`latchd`. Unlike the other switches, it stays off until you do that.

Every event goes to `${LATCH_STATE_DIR:-~/.local/state/latchd}/admin-audit.jsonl`,
mode 0600, one JSON line per event. Each line carries `seq` and the hash of the
line before it, so a removed line shows up. `admin.verify()` checks the chain.

A deny, a timeout of 60 s, a missing daemon or a flag of 0 all leave sudo with
`no password was provided`, and the command does not run. The helper socket is
`${LATCH_STATE_DIR}/admin.sock`, mode 0600, and it answers only a peer uid of 0.

## Media and volume

`media.py` sends fixed commands, one per tap. Playback goes through
`playerctl` (MPRIS over the session bus). The output volume goes through
`wpctl`, or `pactl` when only the PulseAudio tools are there. Each value is
checked first: the volume must be a whole number from 0 to 100.

Neither tool is required. `/media` says which half works:

```json
{"supported": true, "installed": true, "available": true, "reason": null,
 "capabilities": {"playback": true, "volume": true},
 "playback": {"available": true, "player": "spotify", "status": "Playing"},
 "volume": {"available": true, "level": 60, "muted": false}}
```

Install `playerctl` for the buttons: `sudo apt install playerctl`. Without it
`capabilities.playback` is false and `/media` still reports the volume.

## Scheduled power

`schedule.py` queues a reboot or a power off for later. `${LATCH_STATE_DIR:-~/.local/state/latchd}`
keeps the list in `schedule.json`, so a restart of the daemon does not forget
it, and one timer waits for the first entry. It needs the same polkit right as
the power buttons, and `LATCH_ALLOW_POWER=0` turns it off too. A schedule waits
1 to 1440 minutes; up to five can wait at once.

## Tuning with Boreas

`tuning.py` reads `boreasctl status` and sends one fixed command per tap:
`mode`, `kbd`, `charge`, `cputemp` or `gpu`. It never uses a shell, and it
checks each value first (for example `charge` must be 40 to 100). Latch does
not install Boreas and does not talk to the kernel itself.

Boreas is an optional capability, off until the host proves it can work. The
host checks four things: Linux, an ASUS DMI vendor, a ROG or TUF product name
(a hint, not proof), and a real ASUS kernel interface (`asus-wmi` or
`asus-armoury`). It also needs the `boreasctl` command and the `boreasd`
daemon. `/health` and `/tuning` return this object:

```json
{"supported": true, "installed": true, "available": true, "reason": null}
```

`supported` is Linux plus the ROG/TUF hardware and kernel interface.
`installed` means both Boreas binaries were found. `available` means Boreas
answered for this request. Every `POST /tuning` is refused with 503 when
`available` is false, so hiding the controls in an app is not the only guard.
When the host is not supported, the app hides the Tuning tab and shows no
error. All other routes keep working.

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/tuning
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"action":"mode","value":"turbo"}' http://127.0.0.1:8765/tuning
```

## Install on the Mint laptop

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp battery.py screensaver.py session.py power.py tuning.py \
  login.py media.py schedule.py app.py VERSION ~/.local/share/latchd/
cp env.example ~/.config/host-control/env
chmod 600 ~/.config/host-control/env
sed -i "s/replace-with-a-long-random-token/$(openssl rand -hex 32)/" \
  ~/.config/host-control/env
```

Run once in the foreground to test:

```bash
cd ~/.local/share/latchd
XDG_SESSION_TYPE=x11 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus \
  DISPLAY=:0 python3 app.py
```

### Start at boot, before login

The system unit runs the daemon as your user from boot. It does not depend on
the desktop session, and it needs no Linger.

The login helper runs as root from `/usr/lib/latch/host/latch-login.py`, started
by its socket once per request:

```bash
sudo install -D -m 0755 latch-login.py /usr/lib/latch/host/latch-login.py
sudo cp systemd/latchd.service /etc/systemd/system/
sudo cp systemd/latch-login.socket systemd/latch-login@.service \
  /etc/systemd/system/
# Admin approval adds the two units below. See the section on sudo requests.
sudo cp systemd/latch-admin.socket systemd/latch-admin@.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now latchd.service latch-login.socket
```

There is no auto-login. The laptop waits at the greeter, and you log in from
the phone. Edit the user name and the home path in the unit files first.

`session.py` finds the session with `loginctl` and caches it for 2 seconds.
Lock and unlock ask logind first and Cinnamon second. The lock state is read
from `LockedHint` (only when it says yes) or from the Cinnamon query. When
neither answers, `/status` returns `active: null`, never a guess.

`systemd/latchd-user.service` is the old desktop-session unit. Use it only to
roll back.

Then, in another shell:

```bash
TOKEN=$(grep LATCH_TOKEN ~/.config/host-control/env | cut -d= -f2)
curl -s http://127.0.0.1:8765/health
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/status
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/lock
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/unlock
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/reboot
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8765/shutdown
```

`/unlock` tries `loginctl unlock-session`, then
`cinnamon-screensaver-command --deactivate`. It never uses `--exit`, because that stops the
screensaver daemon and breaks later locks. Set `LATCH_ALLOW_UNLOCK=0` in the
env file to turn remote unlock off. The daemon allows one unlock every 2
seconds and logs each attempt.

`/reboot` and `/shutdown` queue `systemctl reboot` and `systemctl poweroff`
after a one second delay, so the HTTP 202 leaves the machine before Tailscale
stops. Add `?force=1` to pass `-i` and ignore inhibitor locks, for example
while an upgrade holds one. Set `LATCH_ALLOW_POWER=0` to turn both off.

## Allow power actions with polkit

The unit has `NoNewPrivileges=true`, so `sudo` cannot raise its rights. Polkit
is the way to allow the action, and it works over D-Bus. The rule also allows
`lock-sessions` and `unlock-sessions`, because the daemon starts as a system
service and is not part of your desktop session:

```bash
sudo cp polkit/10-latch-power.rules /etc/polkit-1/rules.d/
sudo sed -i "s/aljayz/$USER/" /etc/polkit-1/rules.d/10-latch-power.rules
sudo systemctl restart polkit
journalctl -u polkit -n 20
```

Test it as the desktop user without a terminal prompt:

```bash
pkcheck --action-id org.freedesktop.login1.reboot --process $$
echo "exit: $?"   # 0 means allowed
```

Polkit 124 on Linux Mint 22 and Ubuntu 24.04 reads `.rules` files only. Older
releases read `.pkla` files from `/etc/polkit-1/localauthority/50-local.d/`
instead.

Autostart with the desktop session (recommended, it inherits the session env):

```bash
mkdir -p ~/.config/systemd/user
cp systemd/latchd.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now latchd.service
systemctl --user status latchd.service
```

## Lid and power

`/etc/systemd/logind.conf`:

```ini
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
# IdleAction must not be "suspend" or "poweroff"
```

Then `sudo systemctl restart systemd-logind` (it ends your graphical session,
so log out first).

Wayland is not supported: `cinnamon-screensaver` exits in Wayland sessions.
`/health` reports `lockSupported: false` and `/lock` returns 503 with
`code: "wayland"`.

## Tests

```bash
cd host
python3 -m pytest -q
```

## Tailscale

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8765
tailscale serve status --json
```

Apply `tailscale/policy.hujson` in the admin console ACL editor after tagging
the laptop `tag:mint-host`.
