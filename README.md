# Latch

Latch lets your Android phone check and control your Linux Mint laptop over
Tailscale. You can read the battery, see if the screen is locked, lock the
screen, and unlock it again after the phone confirms it is you.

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
| `host/app.py`                        | HTTP API on `127.0.0.1:8765`                    |
| `host/tailscale/policy.hujson`       | Tag, grant and policy tests                     |
| `app/`                               | Expo / React Native Android client             |
| `app/src/security/deviceAuth.ts`     | Phone screen-lock check (PIN, pattern, biometrics) |
| `Latch-1.1.0-release.apk`            | Built release APK, ready to install             |
| `Latch_com.aljayz.latch_.../`        | Source icon, splash and store images            |

## 1. Set up the host

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp host/battery.py host/screensaver.py host/app.py ~/.local/share/latchd/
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

1. Install `Latch-1.1.0-release.apk` on the phone. Keep a screen lock (PIN,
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

## API

| Method | Path      | Auth   | Returns                                    |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support        |
| GET    | `/status` | bearer | Battery values, screensaver state, time     |
| GET    | `/time`   | bearer | Seconds the screensaver has been active     |
| POST   | `/lock`   | bearer | Locks the session; 503 on Wayland or D-Bus  |
| POST   | `/unlock` | bearer | Unlocks the session; 403 when turned off, 429 when too soon |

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
cd app
npx expo prebuild --platform android   # only when app.json or plugins change
cd android
JAVA_HOME=$HOME/.local/opt/jdk-17.0.21.1+2 \
ANDROID_HOME=$HOME/Android/Sdk \
  ./gradlew assembleRelease
```

The APK lands in `app/android/app/build/outputs/apk/release/app-release.apk`.
The default prebuild signs release builds with the debug keystore, so the file
installs by sideload but the Play Store will reject it. Make your own keystore
before you publish.

Maven Central and the Gradle Plugin Portal answer 403 on this network. The file
`~/.gradle/init.d/maven-central-mirror.gradle` points Gradle at public mirrors.
Delete it on a network that can reach Maven Central.

## Security notes

- The daemon binds `127.0.0.1` only. Keep it that way.
- The token is compared in constant time and lives in a `0600` file on the host.
- The app accepts `https://` host URLs only and stores both URL and token in the
  Android Keystore.
- `/lock` and `/unlock` are the only actions the API exposes. Unlock needs the
  same bearer token, is rate limited to one request every 2 seconds, and writes
  a line to the journal on every attempt.
- Remote unlock can be turned off on the host with `LATCH_ALLOW_UNLOCK=0` in
  `~/.config/host-control/env`. `/health` then reports `unlockEnabled: false`.
- The daemon never calls `cinnamon-screensaver-command --exit`. That stops the
  screensaver daemon, and then the screen cannot be locked again.
- Anyone with the token and tailnet access can unlock the screen. Keep the env
  file at `0600` and unpair the phone if it is lost.
- The Android build keeps `usesCleartextTraffic` off.
