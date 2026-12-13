# Latch host daemon

Python 3 and the standard library, plus one vendored package: `fido2` 2.3.0 in
`host/vendor/`, which checks passkeys. It needs only the system
`python3-cryptography`. The daemon binds `127.0.0.1:8765`, so only Tailscale
Serve can reach it.

To refill the vendored package:

```bash
python3 -m pip install --target host/vendor -r host/requirements.txt
```

## Routes

| Method | Path      | Auth   | Does                                       |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support       |
| GET    | `/status` | bearer | Battery sysfs values, screensaver state    |
| GET    | `/time`   | bearer | Screensaver active seconds                 |
| POST   | `/lock`   | bearer | Locks the session; 503 `no-session` before login |
| POST   | `/unlock` | bearer | Unlocks it; 403 when disabled, 429 when too soon, 503 before login |
| POST   | `/reboot` | bearer | Queues `systemctl reboot`; 202 Accepted           |
| POST   | `/shutdown` | bearer | Queues `systemctl poweroff`; 202 Accepted       |
| GET    | `/tuning` | bearer | Boreas state: mode, temps, fans, light, limit |
| POST   | `/tuning` | bearer | One allowlisted Boreas command, JSON body       |
| GET    | `/media` | bearer | Player, track and output volume                 |
| POST   | `/media` | bearer | One allowlisted player or volume command        |
| GET    | `/schedule` | bearer | Reboots and shutdowns that are waiting     |
| POST   | `/schedule` | bearer | Queues one, JSON body `action` and `minutes` |
| POST   | `/schedule/cancel` | bearer | Cancels one by `id`, or all when no id |
| POST   | `/login` | bearer | Logs in at the greeter with the password; saves it |
| POST   | `/login/passkey/options` | bearer | Options for a stored passkey |
| POST   | `/login/passkey` | bearer | One passkey answer and its challenge |
| POST   | `/login/passkey/register/options` | bearer | Checks the password, then options for a new passkey |
| POST   | `/login/passkey/register` | bearer | The new passkey and its challenge |
| POST   | `/login/passkey/remove` | bearer | Removes every passkey on this laptop |

## Login from the phone

`latch-login.py` is a root helper, started by `latch-login.socket` once per
request. It is the only part that touches the Linux password. It:

1. Checks the password against `/etc/shadow`.
2. Types it into the LightDM greeter with `xdotool`, on display `:0` with the
greeter's own X cookie, then waits up to 20 s for a session.
3. Keeps the password in `/var/lib/latch-login/password.cred`, encrypted with
   `systemd-creds --with-key=host`. Root on this laptop can read it; a copy on
   another machine cannot be used.

It refuses to type unless `loginctl` shows no active session, so it cannot send
keys into a desktop someone is using. A stored password the account no longer
accepts is deleted after one try, and the app asks for the new one.

`passkey.py` verifies the passkey with `fido2`. The passkey's domain (RP ID) is
`aljayz.github.io`, a public site that holds only
`/.well-known/assetlinks.json`. Android fetches that file from Google's
servers, so it must be public; a tailnet name cannot be used. The signing
fingerprints in it come from `passkey/assetlinks.json` in this repo.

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
cp battery.py screensaver.py session.py bootlock.py power.py tuning.py \
  media.py schedule.py app.py ~/.local/share/latchd/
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
the desktop session, and it needs no Linger:

```bash
sudo cp systemd/latchd.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now latchd.service
```

Auto-login for LightDM:

```bash
sudo cp lightdm/50-latch-autologin.conf /etc/lightdm/lightdm.conf.d/
```

Edit the user name and home path in both files first. After auto-login, the
daemon locks the screen once per boot (`LATCH_LOCK_AT_LOGIN=1`). The marker is
`~/.local/state/latchd/boot-id`, so a restart of the daemon does not lock a
screen that you are using.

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
