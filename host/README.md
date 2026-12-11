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

## Install on the Mint laptop

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp battery.py screensaver.py app.py ~/.local/share/latchd/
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
```

`/unlock` tries `cinnamon-screensaver-command --deactivate`, then
`loginctl unlock-session`. It never uses `--exit`, because that stops the
screensaver daemon and breaks later locks. Set `LATCH_ALLOW_UNLOCK=0` in the
env file to turn remote unlock off. The daemon allows one unlock every 2
seconds and logs each attempt.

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
