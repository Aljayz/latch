# Latch: log in to the laptop with a phone passkey

**Status:** design, waiting for approval

## Intent

Today the laptop auto-logs-in at boot and Latch locks the screen a few seconds
later. You asked to remove that. The laptop should stop at the normal LightDM
login screen, and you should log in from Latch instead: type the Linux password
in the app one time, then set up a passkey. After that, a passkey alone gets you
in, with the phone's fingerprint or face.

The reason is distance: the laptop sits somewhere you are not. Typing on its
keyboard is not always possible, but the phone is always in your hand.

## Goals

1. No auto-login. After a power on, the laptop shows the real LightDM greeter.
2. Log in from Latch with the Linux password, once.
3. After a successful password login, Latch asks whether to set up a passkey.
4. With a passkey set up, a passkey alone logs you in, no typing.
5. The passkey is a real Android passkey (Credential Manager, Google Password
   Manager, fingerprint or face).
6. The laptop keyboard keeps working at all times. The passkey is removable.
7. The screen must not lock by itself right after a remote login.

## Non-goals

- No web login page. The passkey sheet opens inside Latch.
- No unlock of an already-started session with the passkey. That stays as it is
  (logind unlock, phone screen lock).
- One user only (`aljayz`). No user picker.
- No passkey in the desktop app, and no browser passkey.
- No public exposure of the daemon.

## Anti-goals

These would mean the work failed even if it "works":

- Faking the login by writing the auto-login file and restarting LightDM.
- Storing the password as plain text, or sending a stored password to any client.
- Typing the password when the laptop is not at the login screen.
- Letting a wrong password lock the account out.

## Facts found on this machine

| Fact | Value |
|------|-------|
| Display manager | LightDM, Xorg on `:0` (vt7) |
| Greeter X auth | `/run/lightdm/root/:0`, root only |
| `latchd` user | `aljayz`, `NoNewPrivileges=true` — it cannot use `pkexec` |
| Tools | `xdotool` present, `libpam.so.0` present, `cryptography` 41.0.7 in system Python |
| WebAuthn library | `fido2` 2.3.0 — pure Python, 1.5 MB, needs only `cryptography` (system 41.0.7 is enough) |
| TPM | `systemd-creds has-tpm2` = partial, no TSS libraries |
| `pam_faillock` | not in `/etc/pam.d/common-auth` |
| Tailscale | `tailscaled` is a system service, reachable before login |
| Tailnet name | `aljayz-mint-2.tail0f89fe.ts.net`, `ts.net` is on the public suffix list |
| App package | `com.aljayz.latch` |
| Signing SHA-256 | release `DD:53:21:...:A6:DA`, debug `FA:C6:17:...:3B:9C` |

### The blocker Android puts in the way

Android checks that the app owns the passkey's domain. Google's servers, not the
phone, fetch `https://<rp-id>/.well-known/assetlinks.json`. The file must be
public, on port 443, with no redirect:

> "Google Password Manager uses that Google service to check assetlinks.json
> files. I.e. assetlinks.json must be available publicly to function."

Our host is tailnet-only. A tailnet name cannot pass that check, so a passkey
keyed to `aljayz-mint-2.tail0f89fe.ts.net` would fail with error 50152 ("RP ID
cannot be validated").

Two ways out, chosen below.

## Approaches

### How the session starts

**A. Type the password into the real greeter (chosen).** A root helper uses
`xdotool` on display `:0` with the greeter's X cookie, then checks `loginctl`
for the new session. This is exactly what a person at the keyboard does. Risk:
blind typing, so the helper must refuse when no greeter is up, and clear the
field when the password is wrong.

**B. Turn on auto-login for one start and restart LightDM (rejected).** No
typing, but the desktop starts unlocked, and if the cleanup step fails the
laptop stays open at every boot.

**C. Kernel-level typing through `/dev/uinput` (rejected).** Also needs root,
and it is harder to test than `xdotool`.

### Where the passkey's domain lives

**A. A GitHub Pages site, `aljayz.github.io` (chosen).** A new public repo holds
one file, `/.well-known/assetlinks.json`, listing `com.aljayz.latch` and its two
certificate fingerprints. The passkey's domain (RP ID) is `aljayz.github.io`.
The daemon stays private, and the site holds no secret. The origin that Latch
sends is `android:apk-key-hash:<cert>`, which the daemon checks against its own
list, so nothing else about the site matters.

**B. Publish the daemon with Tailscale Funnel (rejected).** One command, but it
puts a token-protected control service on the public internet.

**C. Passkey in a browser page (rejected by you).** Works today with no public
file, but the prompt would leave Latch.

### The phone library

`react-native-passkey` 3.7.1 (f-23). Native code, so it needs a dev/release
build — the local APK script already runs `expo prebuild`. The alternative,
`react-native-passkeys` 0.4.2, is older and also needs asset links.

### The server library

**A. `fido2` 2.3.0 by Yubico (chosen).** Tested here on the daemon's own
interpreter, `/usr/bin/python3` 3.12 with the system `cryptography` 41.0.7: a
registration, an assertion whose origin was `android:apk-key-hash:...`, and a
rejection of a foreign origin all behaved correctly. It needs no new package
beyond itself, because its only requirement is `cryptography>=40,<54` and the
system copy is 41.0.7. It is pure Python, 1.5 MB, and offers a
`verify_origin` callback, which is exactly how a non-`https` app origin is
accepted.

**B. `py_webauthn` 3.0.1 (rejected).** Also works — I ran the same probe — but
it requires `cryptography>=49`, so it carries a 16 MB second copy of
`cryptography` (26 MB in total with `cbor2` and `pyOpenSSL`).

**C. Hand-rolled CBOR and ES256 (rejected).** It works, but it is about 200
lines of security code that we would own and test ourselves, for no gain.

Deployment cost of A: the `fido2` directory sits in `host/vendor/` and is copied
next to `app.py` by the deploy that already runs; `app.py` adds that folder to
`sys.path`. The systemd unit, the bind address and the entry point do not change.

## Design

### Parts

```
phone (Latch)            laptop user (daemon)           laptop root (helper)
-------------            -------------------           --------------------
Login screen  --HTTPS--> latchd 127.0.0.1:8765  --unix--> latch-login@.service
 - password               routes, WebAuthn verify        PAM check
 - passkey sheet          passkey records               password store
                          attempt cap                   xdotool into greeter
                                                        loginctl wait
```

### The root helper

A socket-activated one-shot service, so no long-running root process:

- `latch-login.socket`: `ListenStream=/run/latch-login/sock`,
  `SocketMode=0660`, `SocketGroup=aljayz`.
- `latch-login@.service` (Accept=yes): root, `RestrictAddressFamilies=AF_UNIX
  AF_INET AF_INET6`, `ProtectSystem=strict`, `ProtectHome=read-only`,
  `ReadWritePaths=/var/lib/latch-login`, `RuntimeDirectory=latch-login`.

One JSON request on the connection, one JSON reply, then exit.

Requests:

| Request | Reply |
|---------|-------|
| `{"action":"status"}` | `{"greeter": bool, "hasPassword": bool, "sessionType": "none"\|"x11"}` |
| `{"action":"set-password","password":"..."}` | `{"ok": true}` or `{"ok": false, "code": "bad-password"}` |
| `{"action":"forget-password"}` | `{"ok": true}` |
| `{"action":"login"}` | uses the stored password |
| `{"action":"login","password":"..."}` | uses the given password, and saves it when the session appears |

Login failures carry `code` = `bad-password`, `stale-password`, `no-greeter`,
`timeout`, or `not-ready`.

Rules inside the helper:

1. Refuse to type unless `loginctl` shows no active session for the user. That
   is the definition of "at the greeter".
2. Type with `xdotool type --clearmodifiers --delay 40 --file -`, so the
   password never appears in `argv`. Then `xdotool key --clearmodifiers Return`.
3. Passwords longer than 256 bytes, or with a newline, are rejected before use.
4. Wait up to 20 s for a session. On failure, send `BackSpace` once per byte and
   reply `bad-password` or `timeout`.
5. `set-password` runs the PAM check first. Only a correct password is stored.
6. Never write the password to a log, and never send it in a reply.
7. When a login with the **stored** password fails, check that same password
   against PAM. If PAM rejects it, the store is out of date: delete it and reply
   `stale-password`. If PAM accepts it, or cannot check it at all (a hash format
   the C library does not know), the typing failed, not the password: keep the
   store and reply `timeout`.
8. Save a **typed** password only after the session appears. A typo is never
   saved, and a correct one replaces the old value in the same step.

### The password store

`/var/lib/latch-login/password.cred`, written by
`systemd-creds encrypt --name=latch-password --with-key=host`. The host key lives
at `/var/lib/systemd/credential.secret`, readable by root only. TPM binding is
not available here (no TSS libraries), so **root on this laptop can read the
password**. That is the price of logging in while you are away; it goes in the
README.

### When the Linux password changes

The store can hold a password that PAM no longer accepts. That happens when you
change it at the laptop, or when it is changed on another machine.

- **Password login.** You type the new password in the app. PAM accepts it, the
  helper types it, the session opens, and the helper **replaces** the stored
  password with it. Nothing else is needed; the passkey works again straight
  away.
- **Passkey login first.** The helper types the old password. The greeter
  rejects it, no session appears, and the field is cleared. The helper then
  checks the old password against PAM, which also rejects it. So it deletes the
  store and replies `stale-password`.
- **What the app says then.** A dialog: "The saved password is out of date. Type
  your new password once." The password sheet opens by itself. The passkey stays
  registered; it is not deleted.
- **After the store is empty.** `/status` reports `hasPassword: false`. The app
  shows the password sheet when you press **Log in**, and **Use passkey** says
  "Type your password once to use the passkey." A passkey request then returns
  `409 no-password`.
- **No repeated typing.** A stale stored password is typed once, never in a
  loop, and it does not count against the 3-try cap. That cap is for passwords
  you type.
- **A home wipe or a new install** looks the same as a stale store: empty, ask
  for the password once.

The old password never has to be removed by hand. Any successful password login
replaces it.

### PAM check

`ctypes` loads `libpam.so.0`, `pam_start("login", user, conv)` with a
conversation that answers the password prompt, then `pam_authenticate` and
`pam_acct_mgmt`. Failures return `bad-password`.

`pam_faillock` is not enabled here, so the daemon owns the attempt cap: 3 tries
per 10 minutes per client address, then `429 rate-limited`. Any success resets
the count.

### WebAuthn on the laptop

`host/passkey.py` is a thin wrapper over `fido2`:

- `PasskeyError(RuntimeError)` with `.code`: `origin`, `challenge`,
  `signature`, `signcount`, `format`, `disabled`.
- `server(rp_id: str, origins: list[str]) -> Fido2Server`, built with
  `verify_origin=lambda origin: origin in origins` and
  `verify_top_origin=reject_cross_origin`.
- `creation_options(server, user_id, user_name, display_name) -> (dict, state)`.
  The reply is `dict(options.public_key)`, which is already the WebAuthn JSON
  with a base64url challenge (checked here).
- `request_options(server, credentials) -> (dict, state)`.
- `finish_registration(server, state, response) -> {"credentialId": str,
  "credentialData": str, "signCount": int}`.
- `finish_assertion(server, state, credentials, response, stored_sign_count) -> int`
  — the new counter, after our own check that it never goes backwards when both
  values are above zero.
- `credential_from_record(record) -> AttestedCredentialData`.

The library enforces the type, the challenge, the origin, the rpId hash, the
user-presence and user-verification flags, and the ES256 signature. We enforce
single use of the challenge and the sign count.

Challenges are not ours any more: `fido2` puts the challenge in the `state`
object that `creation_options` / `request_options` return. The in-memory store
keeps that `state` keyed by its challenge string (32 bytes, 5-minute expiry, at
most 8, used once), and the route sends the options.

Values decided once, in the unit file:

- `LATCH_RP_ID=aljayz.github.io`
- `LATCH_RP_ORIGINS=android:apk-key-hash:<b64url of release cert>,android:apk-key-hash:<b64url of debug cert>`

`LATCH_RP_ORIGINS` may also hold `https://aljayz.github.io` for a future web
page. It does not today.

Records live in `~/.local/state/latchd/passkeys.json` (mode 0600): credential id,
`credentialData`, sign count, created at, origin. A record can only be added
after a password check or an existing passkey, so writing that file grants
nothing.

### Windows of 5 minutes

A pending ceremony is kept in memory as `fido2`'s `state`, under its challenge
string, with a 5-minute expiry and at most 8 at a time. A state is used once.

### API

| Method | Path | Auth | Body / reply |
|--------|------|------|--------------|
| GET | `/status` | bearer | adds `login: {supported, greeter, hasPassword, passkeys, attemptsLeft}` |
| GET | `/health` | none | adds `loginSupported: bool` |
| POST | `/login` | bearer | `{"password": "..."}` → `{"ok":true,"loggedIn":true,"offerPasskey":bool,"savedPassword":bool}` |
| POST | `/login/passkey/options` | bearer | → `{challenge, rpId, allowCredentials, timeout, userVerification}`; `409 no-password` when the store is empty |
| POST | `/login/passkey` | bearer | assertion → `{"ok":true,"loggedIn":true}` |
| POST | `/login/passkey/register/options` | bearer | `{"password": "..."}` → creation options |
| POST | `/login/passkey/register` | bearer | attestation → `{"ok":true,"passkeys":n}` |
| POST | `/login/passkey/remove` | bearer | → `{"ok":true,"removed":n}` (a POST, because the phone's embedded tailnet node sends only GET and POST) |

Error codes: `bad-password` 401, `stale-password` 409, `no-greeter` 409,
`no-password` 409, `rate-limited` 429, `passkey-failed` 401,
`passkey-unavailable` 409, `login-disabled` 403 (env `LATCH_ALLOW_LOGIN`,
default on).

`offerPasskey` is true when the password login worked and no passkey exists yet.

### App

- `mobile/src/api/hostClient.ts`: `fetchStatus` result gains `login`; new calls
  `loginWithPassword`, `passkeyLoginOptions`, `passkeyLogin`,
  `passkeyRegisterOptions`, `passkeyRegister`, `removePasskeys`; new error codes.
- `mobile/src/passkey/config.ts`: `RP_ID = 'aljayz.github.io'`, `RP_NAME = 'Latch'`.
- `mobile/src/components/LoginSheet.tsx`: the sheet behind the new button.
  **Lock screen** and **Unlock screen** stay exactly where they are, and a
  **Log in** button sits beside them in the same action area. It is enabled only
  when `login.greeter` is true, which is the one time lock and unlock cannot run.
  - **Log in** opens a sheet with two choices: **Use password** (a password
    field and a Log in button) and **Use passkey** (shown only when
    `login.passkeys > 0`). The choice is always the user's, every time.
  - With no passkey yet, **Use passkey** is absent and a line says "No passkey on
    this laptop yet. Set one up after you log in."
  - With a passkey but no stored password, **Use passkey** is disabled and says
    "Type your password once to use the passkey."
  - A `stale-password` reply closes the passkey path and opens the password
    sheet with "The saved password is out of date. Type your new password once."
  - A password login that saved the password says "Password saved. Your passkey
    works again."
  - After a password login with `offerPasskey: true`: "Set up a passkey?" with
    **Set up** and **Not now**.
- `mobile/src/screens/SettingsScreen.tsx`: "Remove passkey" when one exists, with a
  confirmation and the phone lock.
- The passkey sheet runs through `react-native-passkey`; the exact call shapes
  are read from the installed package types in Task 1 of the plan.

### Removals

- `host/lightdm/50-latch-autologin.conf` deleted, and `latch-setup-root` stops
  writing it and deletes an installed one.
- `host/bootlock.py` and its tests deleted; `LATCH_LOCK_AT_LOGIN` removed from
  the unit. With no auto-login, the watcher would lock the screen seconds after
  a remote login.
- README sections about auto-login replaced with the login flow.

## Failure modes and what you see

| Case | Result |
|------|--------|
| Wrong password | "Wrong password. 2 tries left." Nothing typed after the clear. |
| Password changed elsewhere | `stale-password`: "The saved password is out of date. Type your new password once." The sheet opens, the passkey stays. |
| Password login succeeds | The new password replaces the old one; "Password saved. Your passkey works again." |
| No stored password, passkey exists | **Use passkey** is disabled: "Type your password once to use the passkey." |
| Laptop already logged in | **Log in** is disabled; **Lock screen** or **Unlock screen** is the action. |
| 3 wrong passwords | "Too many tries. Wait 10 minutes." |
| Laptop woke at the lock screen, not the greeter | `no-greeter`: "The laptop is already logged in. Unlock it instead." |
| Greeter up, session never appears | `timeout` after 20 s, password field cleared |
| Passkey cancelled | Back to the password option, no error banner |
| Passkey unknown to the laptop | "This passkey is not set up on the laptop." |
| `xdotool` missing | `login-disabled` with the package name to install |
| Phone offline | Normal network error; the laptop keyboard still works |

## What is left to the builder

- Exact look of the login sheet, within the existing card style.
- Whether the password sheet clears the field on failure (the design says yes).
- Log lines and their wording.

## Cost

A project. Roughly 10 tasks: asset links, passkey crypto, helper, daemon routes,
app client, app UI, removals, install, and one real reboot test.
