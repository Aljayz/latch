# Latch

Latch lets your Android phone check and control your Linux Mint laptop over
Tailscale. You can read the battery, see if the screen is locked, lock the
screen, unlock it again, and reboot or shut the machine down. Every sensitive
action needs the phone lock first.

## How it fits together

```
Android app  --HTTPS-->  tailscale serve  -->  127.0.0.1:8765 (Python daemon)
 (app/)                   (.ts.net TLS)          reads sysfs, locks Cinnamon
```

- The daemon listens on loopback only. Other devices cannot reach port 8765
  directly, over Wi-Fi or over the tailnet.
- `tailscale serve` gives a valid `https://<host>.<tailnet>.ts.net` name and
  proxies to the daemon. Android release builds block plain HTTP, so this is
  the only route into the host.
- The daemon also needs a bearer token. The app keeps the token in the Android
  Keystore through `expo-secure-store`.

## Folder layout

| Path                                 | What it is                                     |
| ------------------------------------ | ---------------------------------------------- |
| `host/`                              | Python daemon, systemd units, tailnet policy    |
| `host/battery.py`                    | Reads `/sys/class/power_supply/BAT*`            |
| `host/screensaver.py`                | Calls `cinnamon-screensaver-command` on D-Bus   |
| `host/power.py`                      | Queues `systemctl reboot` and `poweroff`        |
| `host/polkit/10-latch-power.rules`   | Lets the desktop user run the power actions     |
| `host/app.py`                        | HTTP API on `127.0.0.1:8765`                    |
| `host/tailscale/policy.hujson`       | Tag, grant and policy tests                     |
| `app/`                               | Expo / React Native Android client             |
| `app/src/security/deviceAuth.ts`     | Phone screen-lock check (PIN, pattern, biometrics) |
| `.github/workflows/release.yml`      | Builds the APK on a tag and adds it to the release |
| `scripts/build-local-apk.sh`         | Builds a beta APK on this machine               |
| `Latch-v1.2.1-beta-release.apk`      | Built local APK, ready to install               |
| `Latch_com.aljayz.latch_.../`        | Source icon, splash and store images            |

## 1. Set up the host

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp host/battery.py host/screensaver.py host/power.py host/app.py ~/.local/share/latchd/
cp host/env.example ~/.config/host-control/env
chmod 600 ~/.config/host-control/env
sed -i "s/replace-with-a-long-random-token/$(openssl rand -hex 32)/" \
  ~/.config/host-control/env
```

Start it once by hand to test:

```bash
cd ~/.local/share/latchd
XDG_SESSION_TYPE=x11 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus \
  DISPLAY=:0 python3 app.py
```

Then start it with your desktop session so it always has the session bus:

```bash
mkdir -p ~/.config/systemd/user
cp host/systemd/latchd.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now latchd.service
```

The daemon needs an **X11** Cinnamon session. `cinnamon-screensaver` stops with
an error in Wayland sessions. See `host/README.md` for the lid-switch settings
and the local `curl` checks.

Reboot and shutdown run through systemd-logind, so polkit must allow your user.
Linux Mint 22 and Ubuntu 24.04 read JavaScript rules:

```bash
sudo cp host/polkit/10-latch-power.rules /etc/polkit-1/rules.d/
sudo sed -i "s/aljayz/$USER/" /etc/polkit-1/rules.d/10-latch-power.rules
sudo systemctl restart polkit
```

The daemon does not use `sudo`, so `NoNewPrivileges=true` stays in the unit.

## 2. Expose it with Tailscale

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8765
tailscale serve status --json
```

Turn on MagicDNS and HTTPS Certificates in the Tailscale admin console first.
Tag the laptop `tag:mint-host`, then paste `host/tailscale/policy.hujson` into
the policy file editor. The grant lets members reach `tcp:443` on the laptop
and gives the laptop no way to start connections back to your devices.

## 3. Pair the phone

1. Install `Latch-v1.2.1-beta-release.apk` (local build) or
   `Latch-1.2.1-release.apk` (GitHub release) on the phone. Keep a screen lock (PIN,
   pattern, password or fingerprint) on the phone. Latch asks for it.
2. Turn Tailscale on for the phone.
3. Open Latch and enter:
   - Host URL: `https://<host>.<tailnet>.ts.net`
   - Token: the value of `LATCH_TOKEN` in `~/.config/host-control/env`
4. Tap **Test connection**, then **Save and connect**.

The dashboard shows the battery ring, charging state, draw in watts, the lock
state and the session type. **Lock screen** asks for confirmation first.

When the host screen is locked, the button changes to **Unlock screen**. That
needs two steps: a confirmation dialog, then the Android screen lock prompt
(PIN, pattern, password, fingerprint or face). If the phone has no screen lock,
the app tells you to set one first.

Latch also locks itself when it opens and when it comes back from the
background. Screenshots are blocked, and the recents preview is blank.

The **Power** card has **Reboot** and **Shut down**. Both ask for a confirmation,
then the phone lock. After a reboot, the app shows `Rebooting…` and polls again
after about 45 seconds. After a shutdown, the app stays in an expected offline
state and does not show a network error.

## API

| Method | Path      | Auth   | Returns                                    |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support        |
| GET    | `/status` | bearer | Battery values, screensaver state, time     |
| GET    | `/time`   | bearer | Seconds the screensaver has been active     |
| POST   | `/lock`   | bearer | Locks the session; 503 on Wayland or D-Bus  |
| POST   | `/unlock` | bearer | Unlocks the session; 403 when turned off, 429 when too soon |
| POST   | `/reboot` | bearer | Queues a reboot; 202 Accepted                |
| POST   | `/shutdown` | bearer | Queues a power off; 202 Accepted          |

Add `?force=1` to `/reboot` or `/shutdown` to ignore inhibitors.

## Tests

```bash
# Host daemon
cd host
python3 -m venv .venv && .venv/bin/pip install pytest
.venv/bin/python -m pytest -q

# Android app
cd app
npm install
npx tsc --noEmit
npx jest
npx expo export --platform android
```

## Build the APK again

You need JDK 17 and the Android SDK. This machine has them at
`~/.local/opt/jdk-17.0.21.1+2` and `~/Android/Sdk`.

```bash
./scripts/build-local-apk.sh -v 1.2.2
./scripts/build-local-apk.sh --version 1.2.2
```

The `-v` option sets the tag in the file name. Write `1.2.2`, not `v1.2.2`: the
script adds the `v`. A local build keeps that `-v<version>` tag and the `beta`
mark in its name, for example `Latch-v1.2.2-beta-release.apk`, so you can tell it
apart from a release that GitHub Actions built. With no option, the script uses
the version in `app/app.json`. The raw Gradle output stays in
`app/android/app/build/outputs/apk/release/app-release.apk`.

The option also writes the version and a new `versionCode` into `app/app.json`
before the build, so the APK inside carries the same version as its file name.
`versionCode` becomes `major * 10000 + minor * 100 + patch`: `1.2.2` gives
`10202`, so it always grows and the phone accepts the update. You do not edit
`app.json` by hand; just commit it after the build.

The default prebuild signs release builds with the debug keystore, so the file
installs by sideload but the Play Store will reject it. Make your own keystore
before you publish.

## Build a GitHub release

Push a tag with the version you want, no edit to `app/app.json` needed:

```bash
git tag v1.2.1
git push origin v1.2.1
```

`.github/workflows/release.yml` installs the app dependencies, builds the APK
on Ubuntu, and attaches `Latch-1.2.1-release.apk` to the GitHub release for that
tag. You can also start the workflow by hand from the Actions tab; it then
keeps the APK as a run artifact and makes no release.

On a tag the workflow writes the tag version into `app/app.json` before the
build, the same way the local script does. A manual run uses the version that is
already in `app.json`.

Both builds sign with the same release key, so the phone takes a new APK as an
update over the installed app. The key stays out of the repo:

```
~/.config/latch/release.keystore              the key itself
~/.config/latch/release.keystore.properties   its passwords, mode 0600
```

`scripts/build-local-apk.sh` reads that file. For GitHub, add three repository
secrets: `LATCH_KEYSTORE_BASE64` (`base64 -w0 ~/.config/latch/release.keystore`),
`LATCH_KEYSTORE_PASSWORD` and `LATCH_KEY_PASSWORD`. The alias is always `latch`.
`app/plugins/withReleaseSigning.js` writes the signing config into the native
project during prebuild, so the key never lands in the repo.

## Updates in the app

A stable build looks at the latest official release once a day. Android cannot
wake the app at midnight, so the check runs the next time you open Latch after
midnight. When a newer version is there, Latch shows the version, the file size
and an **Install now** button. It downloads the APK, then Android asks once to
allow "Install unknown apps" for Latch. **Later** hides the prompt until the next
day. **Settings → App version** shows the version, a **Beta** pill, and a
**Check for updates** button.

A beta build (`--channel beta`, which the local script always sets) never asks
GitHub for a release and has no update button. Install a new beta by hand.

The version in `app.json` stays a plain `1.2.3`. The beta mark is
`extra.channel`, not part of the version, because the `versionCode` is built
from the three numbers.

Maven Central and the Gradle Plugin Portal answer 403 on this network. The file
`~/.gradle/init.d/maven-central-mirror.gradle` points Gradle at public mirrors.
Delete it on a network that can reach Maven Central.

## Security notes

- The daemon binds `127.0.0.1` only. Keep it that way.
- The token is compared in constant time and lives in a `0600` file on the host.
- The app accepts `https://` host URLs only and stores both URL and token in the
  Android Keystore.
- `/lock`, `/unlock`, `/reboot` and `/shutdown` are the only actions the API
  exposes. Each needs the bearer token and writes a line to the journal.
  Unlock allows one request every 2 seconds, power actions one every 5.
- Power actions go through polkit, not `sudo`, so the daemon keeps
  `NoNewPrivileges=true` and cannot gain root by itself. Remove
  `/etc/polkit-1/rules.d/10-latch-power.rules` to take the right away again.
- Remote power control can be turned off with `LATCH_ALLOW_POWER=0` in
  `~/.config/host-control/env`. `/health` then reports `powerEnabled: false`.
- Remote unlock can be turned off on the host with `LATCH_ALLOW_UNLOCK=0` in
  `~/.config/host-control/env`. `/health` then reports `unlockEnabled: false`.
- The daemon never calls `cinnamon-screensaver-command --exit`. That stops the
  screensaver daemon, and then the screen cannot be locked again.
- Anyone with the token and tailnet access can unlock the screen. Keep the env
  file at `0600` and unpair the phone if it is lost.
- The Android build keeps `usesCleartextTraffic` off.
