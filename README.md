# Latch

Latch lets your Android phone check and control your Linux Mint laptop over
Tailscale. You can read the battery, see if the screen is locked, lock the
screen, unlock it again, play or pause media and set the volume, and reboot or
shut the machine down, now or at a time you pick. A `sudo` command on the
laptop can also wait for your yes or no on the phone. Every sensitive action
needs the phone lock first.

## How it fits together

```
Android app  --HTTPS-->  tailscale serve  -->  127.0.0.1:8765 (Python daemon)
 (mobile/)                   (.ts.net TLS)          reads sysfs, locks Cinnamon
```

- The daemon listens on loopback only. Other devices cannot reach port 8765
  directly, over Wi-Fi or over the tailnet.
- `tailscale serve` gives a valid `https://<host>.<tailnet>.ts.net` name and
  proxies to the daemon. Android release builds block plain HTTP, so this is
  the only route into the host.
- The laptop needs the Tailscale app, signed in to your tailnet. The phone
  runs Tailscale inside Latch, so it needs no separate app and no VPN setting.
- The daemon also needs a bearer token. The app keeps the token in the Android
  Keystore through `expo-secure-store`.
- The phone can also keep the laptop password there, so a fingerprint, face or
  phone PIN logs the laptop in without typing.

## Folder layout

| Path                                 | What it is                                     |
| ------------------------------------ | ---------------------------------------------- |
| `host/`                              | Python daemon, systemd units, tailnet policy    |
| `host/battery.py`                    | Reads `/sys/class/power_supply/BAT*`            |
| `host/screensaver.py`                | Calls `cinnamon-screensaver-command` on D-Bus   |
| `host/power.py`                      | Queues `systemctl reboot` and `poweroff`        |
| `host/schedule.py`                   | Runs a reboot or power off at a later time      |
| `host/media.py`                      | `playerctl`, `wpctl` and `pactl` controls       |
| `host/tuning.py`                     | Boreas mode, fan, charge and light commands     |
| `host/login.py`                      | Talks to the login helper, counts wrong tries  |
| `host/latch-login.py`                | Root helper: checks the password, types it     |
| `host/admin.py`                      | Queue, five-minute window and audit log for sudo |
| `host/latch-admin.py`                | Root helper: checks the caller, releases the password |
| `host/latch-askpass`                 | The `SUDO_ASKPASS` client sudo runs           |
| `host/polkit/10-latch-power.rules`   | Lets the desktop user run the power actions     |
| `host/app.py`                        | HTTP API on `127.0.0.1:8765`                    |
| `host/VERSION`                       | Version both the daemon and the app report      |
| `host/tailscale/policy.hujson`       | Tag, grant and policy tests                     |
| `mobile/`                             | Expo / React Native Android client             |
| `desktop/`                           | Tauri v2 laptop app (Rust + React + Tailwind)  |
| `mobile/src/security/deviceAuth.ts`     | Phone screen-lock check (PIN, pattern, biometrics) |
| `.github/workflows/release.yml`      | Builds the APK on a tag and adds it to the release |
| `scripts/build-local-apk.sh`         | Builds a beta APK on this machine               |
| `Latch-v1.5.4-beta-mobile.apk`       | Built local APK, ready to install               |
| `Latch_com.aljayz.latch_.../`        | Source icon, splash and store images            |

## 1. Set up the host

```bash
mkdir -p ~/.local/share/latchd ~/.config/host-control
cp host/battery.py host/screensaver.py host/session.py host/power.py \
  host/tuning.py host/media.py host/schedule.py host/login.py host/app.py \
  host/VERSION ~/.local/share/latchd/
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

Then start it at boot, before any login. Replace `aljayz` and the home path in
the units with your user name:

```bash
sudo install -D -m 0755 host/latch-login.py /usr/lib/latch/host/latch-login.py
sudo cp host/systemd/latchd.service /etc/systemd/system/
sudo cp host/systemd/latch-login.socket host/systemd/latch-login@.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now latchd.service latch-login.socket
systemctl --user disable --now latchd.service   # the old unit, if you made it
```

There is no auto-login. After a power on the laptop waits at the LightDM login
screen. The phone sends the password; a root helper checks it against
`/etc/shadow` and types it into the real login screen with `xdotool`.

The laptop keeps no copy of the password. The phone can keep one, encrypted in
the Android Keystore, and reads it only after your fingerprint, face or phone
PIN. The laptop keyboard always works.

`host/systemd/latchd-user.service` is the old session-scoped unit; keep it only
for rollback.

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

The rule is required now: the daemon is a system service, so the power and lock
actions do not come from your desktop session. It allows your user to lock and
unlock the screen, so any process of your user can do the same. The daemon does
not use `sudo`, so `NoNewPrivileges=true` stays in the unit.

## 2. Install Tailscale and expose the daemon

Install the Tailscale app on the laptop if it is not there yet
(`https://tailscale.com/download/linux`), then log in to your tailnet. The
Latch window shows **Tailscale is not on this laptop** and a **Get Tailscale**
button until it finds it.

Then expose the daemon. Serve needs root, so the Latch window runs this step
as root when you press **Finish setup**. By hand, use `sudo`:

```bash
sudo tailscale serve --bg --https=443 http://127.0.0.1:8765
tailscale serve status --json
```

Turn on MagicDNS and HTTPS Certificates in the Tailscale admin console. Tag the
laptop `tag:mint-host`, then paste `host/tailscale/policy.hujson` into the
policy file editor. The grant lets members reach `tcp:443` on the laptop and
gives the laptop no way to start connections back to your devices.

## 3. Pair the phone

1. Install `Latch-v1.5.4-beta-mobile.apk` (local build) or `Latch-<version>-release.apk`
   (GitHub release) on the phone. Keep a screen lock (PIN, pattern, password or
   fingerprint) on the phone. Latch asks for it.
2. Open Latch. Three screens, in this order:
   - **Join your private network.** Tailscale runs inside Latch, so the phone
     needs no Tailscale app. Sign in once. The app keeps that sign-in after an
     update.
   - **Pick your laptop.** Tap the machine that runs the Latch host.
   - **Enter the token.** The host name is filled in. Paste the value of
     `LATCH_TOKEN` from `~/.config/host-control/env`.
3. Tap **Connect**. Latch checks the token with one request, then opens the
   dashboard.

The dashboard shows the battery ring, charging state, draw in watts, the lock
state and the session type. **Lock screen** asks for confirmation first.

When the host screen is locked, the button changes to **Unlock screen**. That
needs two steps: a confirmation dialog, then the Android screen lock prompt
(PIN, pattern, password, fingerprint or face). If the phone has no screen lock,
the app tells you to set one first.

Latch also locks itself when it opens. When you switch to another app, the
session stays open for one minute. Come back inside that minute and Latch stays
open. Come back later, or leave it in the background for a minute, and it asks
for the phone lock again. Screenshots are blocked, and the recents preview is
blank.

The **Power** card has **Reboot** and **Shut down**. Both ask for a confirmation,
then the phone lock. After a reboot, the app shows `Rebooting…` and polls again
after about 45 seconds. After a shutdown, the app stays in an expected offline
state and does not show a network error.

**Scheduled power** queues a reboot or a power off for 15 minutes to 2 hours
from now. The timer runs on the laptop, so the phone can close. A waiting
schedule is listed with its time and a cancel button.

The **Media** card shows the track that plays, with play or pause, previous and
next. It also shows and sets the output volume, and mutes it. Playback needs
`playerctl` on the laptop (`sudo apt install playerctl`). The volume works with
the PipeWire or PulseAudio tools that Mint already has.

## Log in to the laptop from the phone

The laptop waits at the LightDM login screen after a power on. Tap **Log in** on
the dashboard, then choose one of two ways:

- **Use password.** Type the Linux password once. The host types it into the
  real login screen with `xdotool`. The next time, the sheet offers to save it
  on this phone.
- **Phone unlock.** The phone asks for your fingerprint, face or phone PIN, then
  sends the saved password. The password stays encrypted on the phone.

The laptop keeps no copy of the password. A wrong password counts down from
three tries; a fourth answer waits a few minutes.

## Tailscale on the phone

Tailscale runs inside Latch, so the phone needs no separate Tailscale app and
no VPN setting. Sign in once on the first screen. The node keeps its key in the
app's own storage, so an app update does not ask for a new sign-in. Keep the
Tailscale app off on this phone: only the node inside Latch should run there.

No other app can reach the daemon: the phone sends its requests through the
tailnet address, and the daemon stays on loopback.

In the Tailscale admin console, find the phone under **Machines** and choose
**Disable key expiry**. Otherwise the node signs itself out after its expiry
period, and Latch asks for a new sign-in.

The sign-in page opens inside Latch, in the phone's in-app browser sheet. The
page only approves the node key that Latch made. That key is the session, and
it stays in the app files folder, so Latch never needs the browser again.

Whole-app updates keep the node. A full uninstall, or an update signed with a
different key, erases the app data and the node identity with it. Tailscale
then sees the phone as a new machine, with a new name. Sign every Latch update
with the same key, and choose Update, never uninstall.

## API

| Method | Path      | Auth   | Returns                                    |
| ------ | --------- | ------ | ------------------------------------------ |
| GET    | `/health` | none   | Liveness, session type, lock support        |
| GET    | `/status` | bearer | Battery values, screensaver state, time     |
| GET    | `/time`   | bearer | Seconds the screensaver has been active     |
| POST   | `/lock`   | bearer | Locks the session; 503 on Wayland or D-Bus  |
| POST   | `/unlock` | bearer | Unlocks the session; 403 when turned off, 429 when too soon |
| POST   | `/logout` | bearer | Ends the desktop session; 503 before login  |
| POST   | `/reboot` | bearer | Queues a reboot; 202 Accepted                |
| POST   | `/shutdown` | bearer | Queues a power off; 202 Accepted          |
| GET    | `/tuning` | bearer | Boreas mode, temps, fans, keyboard light    |
| POST   | `/tuning` | bearer | One allowlisted Boreas command, e.g. mode, `auraEffect`, `auraSpeed`, `rogKey`, `fanKey` |
| GET    | `/media`  | bearer | Player, track and output volume             |
| POST   | `/media`  | bearer | One allowlisted player or volume command    |
| GET    | `/schedule` | bearer | Reboots and shutdowns that are waiting    |
| POST   | `/schedule` | bearer | Queues one; body `{"action", "minutes"}`  |
| POST   | `/schedule/cancel` | bearer | Cancels one by `id`, or all without one |
| POST   | `/login` | bearer | Body `{"password"}`; logs in at the greeter |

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

## The laptop app (Linux Mint)

`desktop/` holds one window for the laptop. It sets up the host for a person
who does not use a terminal, then shows the address and the token to type into
the phone.

- It copies the daemon files, makes the token, and starts the service.
- One password prompt installs the boot service, the login helper with its
  socket, and the polkit rule. It removes any old auto-login file.
- It shows **Latch is running**, the **Address** and the **Token**, each with a
  **Copy** button.
- It shows **Get Tailscale** when Tailscale is not installed, and asks you to
  log in when it is not signed in.

The window is a Tauri v2 app: a Rust backend and a React page in the system web
view. On Linux the web view is WebKitGTK; Windows uses WebView2 and macOS uses
WKWebView. No browser is bundled.

The window uses the Tailscale you install on the laptop. It reads
`tailscale status --json` and never changes your Tailscale settings.

- Latch looks for the `tailscale` command on `PATH`, then in the usual install
  folders of the OS. A window opened from the menu still finds it.
- It names your OS, like **Linux Mint 22.3**, **macOS** or **Windows**.
- When the command is not on the machine, the window shows the install command
  for that OS (`curl -fsSL https://tailscale.com/install.sh | sh` on most Linux,
  `sudo pacman -S tailscale` on Arch, `brew install tailscale` on macOS,
  `winget install Tailscale.Tailscale` on Windows) and a **Get Tailscale**
  button that opens the download page for that OS.
- A **Help with setup** card lists the steps until Latch is ready.
- When Tailscale is off or not signed in, the window tells you to open it and
  log in.
- **Finish setup** installs the service, then runs
  `sudo tailscale serve --bg --https=443 http://127.0.0.1:8765` as root.
- The `.deb` needs the `tailscale` package, so a person cannot install Latch
  without it.
- An **Advanced** section at the bottom of the window installs two optional
  programs with one password prompt: **Media control** (`playerctl`, which adds
  the Media card) and **Fan and power tuning** (Boreas, which adds the Tuning
  tab). Each one shows **Installed** when it is already on the laptop.

| Path                              | What it is                              |
| --------------------------------- | --------------------------------------- |
| `desktop/src/`                    | React page, Tailwind styles, Lucide icons |
| `desktop/src-tauri/src/backend.rs` | Files, service, Tailscale scan, OS helper, GitHub check |
| `desktop/src/components/Advanced.tsx` | Optional installs: playerctl and Boreas |
| `desktop/src-tauri/src/commands.rs`| The typed commands the page calls |
| `desktop/latch-setup-root`        | Root helper, run through `pkexec`       |

The page sends one command and gets one full snapshot back. There are no
per-tick events, so the window stays quiet when nothing changes.

To work on the window, install the build dependencies once, then run it in
development:

```bash
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev \
  libayatana-appindicator3-dev libxdo-dev
cd desktop && npm install && npm run tauri dev
```

`latch-setup --self-test` prints the version, channel, state and whether the
token is set, without opening a window.

Build the package:

```bash
./scripts/build-local-desktop.sh -v 1.2.2 -deb
```

`-v` sets the version; with no option it uses `mobile/app.json`. `-deb` builds the
Debian package only. With no target the script builds every target this machine
can build. Debian is the only target for now; Windows comes later, so a new
target goes in the `targets` list and a `build_<target>` function.

A local build is **beta**: the file name is `Latch-v1.2.2-beta-desktop.deb`, and
the window shows `Latch 1.2.2` with a **BETA** mark. A beta build never asks
GitHub for a release.

Add `--stable` to build a stable package instead:

```bash
./scripts/build-local-desktop.sh -v 1.2.2 --stable -deb
```

A stable package asks GitHub once a day for the newest official release. When a
newer version is out, the window shows **Version 1.2.3 is ready** and a **Get the
update** button, which opens the download. The answer is cached in
`~/.cache/latch/update-check.json`, so it asks once a day, not on every open.

That writes `Latch-v1.2.2-desktop.deb`. Double click the file to install it, then
open **Latch** from the menu. The same window shows the state of the host, so a
person can open it again to read the address and token.

`desktop/build-deb.sh <version>` is the lower-level script. It runs
`tauri build` with the bundle turned off, then stages the binary, the daemon,
the root helper and the menu entry into one package. The release workflow calls
it directly and names its file `Latch-<version>-desktop.deb`.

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
the version in `mobile/app.json`.

Add `--stable` to build a stable APK instead:

```bash
./scripts/build-local-apk.sh -v 1.2.2 --stable
```

A stable APK is named `Latch-v1.2.2-release.apk`, has no Beta mark, and looks
for the official release once a day. That is the local way to try the update
prompt. A beta APK never asks GitHub. The raw Gradle output stays in
`mobile/android/app/build/outputs/apk/release/app-release.apk`.

The option also writes the version and a new `versionCode` into `mobile/app.json`
before the build, so the APK inside carries the same version as its file name.
`versionCode` becomes `major * 10000 + minor * 100 + patch`: `1.2.2` gives
`10202`, so it always grows and the phone accepts the update. You do not edit
`app.json` by hand; just commit it after the build.

The default prebuild signs release builds with the debug keystore, so the file
installs by sideload but the Play Store will reject it. Make your own keystore
before you publish.

## Build a GitHub release

Push a tag with the version you want, no edit to `mobile/app.json` needed:

```bash
git tag v1.2.1
git push origin v1.2.1
```

`.github/workflows/release.yml` installs the app dependencies, builds the APK
on Ubuntu, and attaches `Latch-1.2.1-release.apk` and
`Latch-1.2.1-desktop.deb` to the GitHub release for that tag. You can also
start the workflow by hand from the Actions tab; it then keeps both files as run
artifacts and makes no release.

On a tag the workflow writes the tag version into `mobile/app.json` before the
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
`mobile/plugins/withReleaseSigning.js` writes the signing config into the native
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
- The saved laptop password also lives in the Android Keystore. Latch reads it
  only after the phone lock check, and deletes it when the laptop rejects it.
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
