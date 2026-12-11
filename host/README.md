# Latch host daemon

Python 3 only, standard library only. It binds `127.0.0.1:8765`, so only
Tailscale Serve can reach it.

## Routes

| Method | Path      | Auth   | Does                                       |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support       |
| GET    | `/status` | bearer | Battery sysfs values, screensaver state    |
| GET    | `/time`   | bearer | Screensaver active seconds                 |
| POST   | `/lock`   | bearer | Locks the Cinnamon session                 |
| POST   | `/unlock` | bearer | Unlocks it; 403 when disabled, 429 when too soon |
| POST   | `/reboot` | bearer | Queues `systemctl reboot`; 202 Accepted           |
| POST   | `/shutdown` | bearer | Queues `systemctl poweroff`; 202 Accepted       |

## Install on the Mint laptop

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp battery.py screensaver.py power.py app.py ~/.local/share/latchd/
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

`/unlock` tries `cinnamon-screensaver-command --deactivate`, then
`loginctl unlock-session`. It never uses `--exit`, because that stops the
screensaver daemon and breaks later locks. Set `LATCH_ALLOW_UNLOCK=0` in the
env file to turn remote unlock off. The daemon allows one unlock every 2
seconds and logs each attempt.

`/reboot` and `/shutdown` queue `systemctl reboot` and `systemctl poweroff`
after a one second delay, so the HTTP 202 leaves the machine before Tailscale
stops. Add `?force=1` to pass `-i` and ignore inhibitor locks, for example
while an upgrade holds one. Set `LATCH_ALLOW_POWER=0` to turn both off.

## Allow power actions with polkit

The user service has `NoNewPrivileges=true`, so `sudo` cannot raise its rights.
Polkit is the way to allow the action, and it works over D-Bus:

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
