# Embedded tailnet (Android)

This module puts Tailscale inside the Latch phone app with `tsnet`. The phone
needs no Tailscale app, no VPN service and no root. Traffic goes only between
the phone node and the laptop node in your own tailnet.

## What the app can do

These calls, and nothing else:

| Call | Meaning |
| --- | --- |
| `startNode(hostname, authKey?)` | Start the node in the app files folder, which keeps the same node. The optional auth key joins a new node with no sign-in page. Also starts the foreground service. |
| `readAuthURL()` | The Tailscale sign-in link for the first run. |
| `readStatus()` | `disconnected`, `needs-auth` or `connected`, plus the node address, the saved sign-in and the on/off choice. |
| `listPeers()` | The other machines in the tailnet: name, MagicDNS name, address, online. |
| `httpRequest(options)` | Send one `GET` or `POST` to an allowlisted laptop path and return the status and body. |
| `sendCommand(...)` | Send one allowlisted action to the laptop. |
| `isSignedIn()` | True when a saved sign-in can start the node with no new login. |
| `isNodeOn()` | True when the person left the node on. |
| `stopNode()` | Stop the node and keep its identity. The next start needs no login. |
| `signOut()` | Stop the node, forget the sign-in and erase the node folder. |

## Staying on after the app closes

The node runs in the app process, so Android would stop it when the person
closes Latch. `TailnetService` is a foreground service that holds the process
while the node is on, with a low-importance notification. Android starts the
service again (`START_STICKY`) if it kills the process, and the module starts
the node again in its `OnCreate`, so opening Latch after a kill puts the node
back on by itself.

The on/off choice and the fact of a finished sign-in live in SharedPreferences
(`latch-tailnet`). The identity stays in `filesDir/tailnet`, so a stop, a start
and an update all reuse one sign-in. Only `signOut()` erases it.

The node is a userspace process inside the app, so the app's own `fetch`
cannot reach the tailnet: Android knows nothing about the node. Every host call
must go through `httpRequest`, which uses the node's `HTTPClient()`.

## Node identity across updates

The node keeps its state in the app files folder (`filesDir/tailnet`), which
Android keeps when it installs an update. The module picks that folder on the
native side, so a change in an Expo path helper cannot move it. The sign-in is
kept on `stopNode()` too. An update therefore reuses the same node instead of
adding a second one to the tailnet.

A full uninstall erases the folder, and Android asks for that when the new APK
has a different signing key. Sign the updates with the same key to keep the
node.

## Keep one node

The file `filesDir/tailnet/tailscaled.state` is the sign-in. It holds the node
key that Tailscale enrolled for this phone. The browser page only approved that
key, so the browser session is not the sign-in and Latch does not need it.

Start the node with the same folder every time. A start with an empty folder
makes Tailscale enroll a new machine, and the tailnet then shows a second node.
Only `signOut()` erases the folder, so a stop, a restart and an update all keep
one node.

The actions are `lock`, `sleep`, `reboot` and `shutdown`. A shell command can
never pass through, because the Go layer builds the URL path from a fixed list.

## Layout

```
mobile/modules/latch-tailnet/
  go/                     the Go tsnet layer (one package, gomobile-ready)
  android/                the Expo module and the built library (libs/latchtailnet/)
  src/LatchTailnet.ts     the typed TypeScript wrapper
```

## Build the AAR

The built library holds compiled Tailscale and is large, so it stays out of git.

```bash
./scripts/build-tailnet-aar.sh
```

The script writes `android/libs/latchtailnet/` (about 30 MB per ABI) and does
not keep the `.aar` itself: Gradle cannot package a local `.aar` inside a
library module, so the script unpacks it into `classes.jar` and
`jni/<abi>/libgojni.so` for the module. Both are ignored by git.

The default builds arm64 only, which is what the Latch phone runs. Each extra
ABI adds about 30 MB to the APK, so build one ABI unless you need more. To build
for more, set `ABI=android/arm64,android/arm,android/amd64`.

Needs Go 1.27 or newer, a JDK 17 (a JRE is not enough, because `gomobile` runs
`javac`), gomobile (the script prints the pinned version when it is missing)
and the Android NDK. `tailscale.com` is pinned to `v1.106.5` in `go/go.mod`,
and gomobile is a tool dependency there, so `go mod tidy` keeps it.

Then build the app as usual: `cd app && npx expo run:android`.

## Where the Go classes come from

The module uses the Go jar as `compileOnly`, and the app adds the same jar in
`mobile/plugins/withTailnetJar.js` (listed in `app.json`). Gradle does not put a
local jar of a library module into the app's dex. Without the plugin the APK
has the calls and no `Tailnet` class, and every call fails with
`java.lang.NoClassDefFoundError: com.aljayz.latch.tsnet.tailnet.Tailnet`.
Do not change either side alone, and keep the plugin in `app.json`.
`scripts/build-local-apk.sh` fails the build when the class is missing from the
APK.

## Android interface note

Android denies `NETLINK_ROUTE` to an app since API 30, so Go's
`net.Interfaces()` fails with `netlinkrib: permission denied`, and `tsnet`
would stop at `Start`. `go/getifaddrs.go` registers a `netmon.InterfaceGetter`
that reads the interfaces with libc `getifaddrs` instead. bionic builds
`getifaddrs` on `ioctl(SIOCGIFCONF)`, the same path `java.net.NetworkInterface`
uses, so the app sandbox allows it. `go/interface_android.go` registers it at
init on Android only.

## Request contract

`httpRequest` allows only `GET` and `POST`, only `https`, and only these paths:
`/health`, `/status`, `/time`, `/lock`, `/unlock`, `/reboot`, `/shutdown`.
It sends only `Authorization`, `Accept` and `Content-Type`, and it returns the
host status and body as sent, so the app maps its own error codes.

Every `sendCommand` sends `POST https://<laptop>:<port>/<action>` with:

- `Authorization: Bearer <token>`
- `X-Latch-Timestamp: <unix seconds>` — the laptop must refuse a value more than
  30 seconds from its own clock
- `X-Latch-Nonce: <32 hex chars>` — the laptop must refuse a repeat
- body `{"timestamp": <unix seconds>, "nonce": "<value>"}`

The phone refuses to send a request that is already stale or in the future, so
a clock problem shows up before a request leaves the phone.

## Tailnet ACL for the phone

Restrict the phone node to one laptop and one port. Replace `mint-laptop` with
your laptop name in the tailnet.

```json
{
  // Tag the phone node, so the rule names the phone and not your account.
  "tagOwners": {
    "tag:latch-phone": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["tag:latch-phone"],
      "dst": ["mint-laptop"],
      "ip": ["tcp:443"]
    }
  ],
  "ssh": []
}
```

Notes:

- An interactive sign-in cannot add a tag. To use `tag:latch-phone`, change
  `src` to `autogroup:member` and keep the `dst` and `ip` limits.
- Nothing else is reachable from the phone node, and the phone node exposes no
  listener at all: it only dials out.
- The laptop needs `tailscale serve --bg --https=443 http://127.0.0.1:8765`
  (the existing Latch host setup) or a tsnet listener on the laptop side.

## Limits you must know

- **No remote unlock from the lock screen.** The phone can lock the laptop and
  make it sleep, reboot or shut down. It cannot type the password into the
  greeter, and this module does not pretend to. Unlock stays a local action.
- **The laptop does not check the timestamp or the nonce yet.** `host/app.py`
  checks a bearer token and a cooldown, and it listens on `127.0.0.1` behind
  `tailscale serve`. The 30-second window and the nonce replay check are on the
  phone side only until the host adds them. This is a desktop change, so it is
  not part of the mobile work.
- **`sleep` has no host route yet.** `host/app.py` serves `/lock`, `/unlock`,
  `/reboot` and `/shutdown`. A `sleep` request gets HTTP 404 until the host
  adds a `/sleep` route that maps to a fixed system call.
- **This is Android only.** The iOS build needs its own AAR step (a framework)
  and is not done.
