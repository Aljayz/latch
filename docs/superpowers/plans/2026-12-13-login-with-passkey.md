# Log in with a phone passkey — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or superpowers:subagent-driven-development). Steps use `- [ ]` checkboxes.

**Goal:** Remove the laptop's auto-login and add a Latch login flow: Linux password in the app once, then a real Android passkey for every later login.

**Architecture:** A socket-activated root helper (`latch-login@.service`) owns the secret side: PAM check, `systemd-creds` password store, and `xdotool` typing into the LightDM greeter. `latchd` owns the HTTP side: routes, WebAuthn verification with `host/passkey.py`, and passkey records. The phone runs `react-native-passkey` against the RP ID `aljayz.github.io`, whose public `assetlinks.json` is the only thing outside the tailnet.

**Tech Stack:** Python 3 standard library plus vendored `fido2` 2.3.0, systemd socket activation, LightDM, `xdotool`, `react-native-passkey` 3.7.1, Expo SDK 57 / RN 0.86.

**Spec:** `docs/superpowers/specs/2026-12-13-login-with-passkey-design.md`

## Global Constraints

- `127.0.0.1:8765` stays the only bind address.
- Bearer token check stays constant time; the new routes require it.
- RP ID: `aljayz.github.io`. Origin allowlist: `android:apk-key-hash:` for the release and debug certificates.
- ES256 (`alg: -7`) only. User verification required.
- Never put the password in `argv`, a log line, or a reply.
- Refuse to type unless `loginctl` shows no active session for the user.
- 3 login tries per 10 minutes, then `429 rate-limited`.
- Read every `loginctl`/PAM/xdotool call with a timeout of 4 s or less, except the 20 s login wait.
- `cinnamon-screensaver-command --exit` stays banned.
- One vendored package on the host: `fido2==2.3.0`, pure Python, in `host/vendor/`. Nothing else new, and no systemd unit change.
- App copy is plain English, short sentences.

## Review Focus

- Two passwords in a row, the second wrong: the field must be cleared, and the second attempt must not append to the first.
- Password with spaces, `$`, quotes, or `#`: `xdotool type --file -` must send it literally.
- Password longer than 256 bytes or containing a newline: rejected before typing.
- Greeter gone between `status` and `login` (someone logged in at the keyboard): `no-greeter`, no keys sent.
- Replay of an old passkey assertion: challenge is single-use and expires in 5 minutes.
- Sign count that goes backwards: `passkey-failed`, no login.
- Stored password that PAM no longer accepts: `stale-password` once, the store is deleted, the passkey stays.
- Typed password that works after a password change: the store is replaced in that same request, not left old.
- A typed password that works but the session never appears: nothing is saved.

---

### Task 1: Asset links and the passkey package

**Files:**
- Create: `passkey/assetlinks.json`
- Create: `mobile/src/passkey/config.ts`
- Modify: `mobile/package.json`
- Test: none (checks are commands)

**Interfaces:**
- Produces: `mobile/src/passkey/config.ts` exporting `RP_ID = 'aljayz.github.io'` and `RP_NAME = 'Latch'`.
- Produces: the installed `react-native-passkey` API, recorded in this task.

- [ ] **Step 1: Write `passkey/assetlinks.json`** with both fingerprints, in the order release, then debug:

```json
[
  {
    "relation": ["delegate_permission/common.get_login_creds"],
    "target": {
      "namespace": "android_app",
      "package_name": "com.aljayz.latch",
      "sha256_cert_fingerprints": [
        "DD:53:21:11:9D:7B:BF:6B:BA:5B:78:BC:42:81:1D:DB:19:F4:7C:25:B3:53:5F:D2:1C:F1:AD:4F:84:FD:A6:DA",
        "FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C"
      ]
    }
  }
]
```

- [ ] **Step 2: Publish it.** Create a public repo `Aljayz/aljayz.github.io`, put this file at `.well-known/assetlinks.json`, add an empty `.nojekyll`, enable Pages on `main`. Then check the public URL:

Run: `curl -s -o /dev/null -w '%{http_code} %{content_type}\n' https://aljayz.github.io/.well-known/assetlinks.json`
Expected: `200 application/json`

- [ ] **Step 3: Ask Google to check the link.**

Run: `curl -s 'https://digitalassetlinks.googleapis.com/v1/assetlinks:check?source.web.site=https://aljayz.github.io&relation=delegate_permission/common.get_login_creds&target.android_app.package_name=com.aljayz.latch&target.android_app.certificate.sha256_fingerprint=DD:53:21:11:9D:7B:BF:6B:BA:5B:78:BC:42:81:1D:DB:19:F4:7C:25:B3:53:5F:D2:1C:F1:AD:4F:84:FD:A6:DA'`
Expected: `"linked": true`

- [ ] **Step 4: Install the library.** `cd mobile && npx expo install react-native-passkey`. Then read `mobile/node_modules/react-native-passkey/lib/typescript/*.d.ts` and write down the exact request and reply field names for `create` and `get` in `docs/superpowers/plans/2026-12-13-login-with-passkey.md` (append a short "Library API" note). Later tasks use those names, not guesses.

- [ ] **Step 5: Add `mobile/src/passkey/config.ts`** with the two exports above.

- [ ] **Step 6: Check.** Run `cd mobile && npx tsc --noEmit && npx jest --silent`. Expected: exit 0.

- [ ] **Step 7: Commit.**

### Task 2: Passkey verification with python-fido2

**Files:**
- Create: `host/passkey.py`, `host/requirements.txt`
- Modify: `.gitignore`
- Test: `host/tests/test_passkey.py`

**Interfaces:**
- Consumes: nothing.
- Produces: `PasskeyError(RuntimeError)` with `.code`: `origin`, `challenge`, `signature`, `signcount`, `format`, `disabled`.
- Produces: `server(rp_id: str, origins: list[str]) -> Fido2Server`.
- Produces: `creation_options(server, user_id: bytes, user_name: str, display_name: str) -> tuple[dict, object]`; the dict is `dict(options.public_key)`.
- Produces: `request_options(server, credentials: list) -> tuple[dict, object]`.
- Produces: `finish_registration(server, state, response: dict) -> dict` → `{"credentialId": str, "credentialData": str, "signCount": int}`.
- Produces: `finish_assertion(server, state, credentials: list, response: dict, stored_sign_count: int) -> int` — the new counter.
- Produces: `credential_from_record(record: dict) -> AttestedCredentialData`; `challenge_of(options: dict) -> str`.

- [ ] **Step 1: Vendor the library.** `mkdir -p host/vendor && python3 -m pip install --quiet --target host/vendor fido2==2.3.0`, write `fido2==2.3.0` into `host/requirements.txt`, and add `host/vendor/` to `.gitignore`. Then put the same two packages into the test venv: `host/.venv/bin/pip install --quiet fido2==2.3.0 cryptography`.

- [ ] **Step 2: Check the library loads with the system interpreter.** Run: `PYTHONPATH=host/vendor /usr/bin/python3 -c "import fido2, cryptography; print(fido2.__version__, cryptography.__version__)"`. Expected: `2.3.0 41.0.7`.

- [ ] **Step 3: Write the failing tests.** A helper `make_phone()` builds a P-256 key and a fake authenticator with `fido2.cbor.dumps` and `cryptography`. Assert:
  - `test_creation_options_are_webauthn_json` → `options["challenge"]` is a base64url string, `options["rp"]["id"] == "aljayz.github.io"`.
  - `test_registration_returns_a_record` → `credentialId` and `credentialData` are set, `signCount == 0`.
  - `test_assertion_accepts_a_valid_signature` → returns `1`.
  - `test_assertion_rejects_a_foreign_origin` → `PasskeyError` code `origin`.
  - `test_assertion_rejects_a_wrong_rp_id` → code `origin` or `challenge`.
  - `test_assertion_rejects_a_lower_sign_count` → code `signcount`.
  - `test_assertion_rejects_a_replayed_challenge` → the second call with the same state fails.
  - `test_credential_from_record_round_trips`.

- [ ] **Step 4: Run** `cd host && .venv/bin/python -m pytest tests/test_passkey.py -q`. Expected: FAIL, module not found.

- [ ] **Step 5: Implement `host/passkey.py`.** At import time, add `/usr/lib/latch/vendor` and `Path(__file__).parent / "vendor"` to `sys.path` if they exist. Wrap `ValueError` from `register_complete` / `authenticate_complete` as `PasskeyError` with the code taken from the message (`origin` when it mentions origin, `challenge` when it mentions challenge, else `signature`). Build `credentials` from records with `AttestedCredentialData(b64url_decode(record["credentialData"]))`.

- [ ] **Step 6: Run** the same command. Expected: PASS.

- [ ] **Step 7: Commit.**

### Task 3: Root helper

**Files:**
- Create: `host/latch-login.py`
- Create: `host/systemd/latch-login.socket`
- Create: `host/systemd/latch-login@.service`
- Test: `host/tests/test_latch_login.py`

**Interfaces:**
- Produces: `handle(request: dict, deps: Deps) -> dict` where `Deps` holds `pam_check`, `read_password`, `write_password`, `clear_password`, `session_type`, `type_password`, `wait_for_session`, `user`.
- Produces: request/reply shapes exactly as in the spec's helper table.
- Consumes: nothing from other tasks.

- [ ] **Step 1: Write the failing tests**, with fake `Deps`:
  - `test_status_reports_greeter_and_store`
  - `test_login_uses_the_stored_password`
  - `test_login_with_a_wrong_password_types_nothing` → `clear_password` not called, code `bad-password`
  - `test_login_refuses_without_a_greeter` → code `no-greeter`, `type_password` never called
  - `test_login_clears_the_field_after_a_timeout` → `clear_password` called once with the byte length
  - `test_set_password_checks_pam_first` → wrong password not stored
  - `test_stored_password_rejected_by_pam_is_stale` → code `stale-password`, field cleared once, credential deleted
  - `test_stored_password_accepted_by_pam_keeps_the_store` → PAM accepts, no session → code `timeout`, store kept
  - `test_typed_password_is_saved_only_after_the_session` → saved once on success, not called on failure
  - `test_password_with_a_newline_is_rejected` → code `not-ready`
  - `test_unknown_action_returns_not_ready`
  - `test_bad_json_returns_not_ready`

- [ ] **Step 2: Run** `cd host && .venv/bin/python -m pytest tests/test_latch_login.py -q`. Expected: FAIL.

- [ ] **Step 3: Implement `handle` and the real `Deps`.** Real parts: PAM through `ctypes` (`pam_start`, `pam_authenticate`, `pam_acct_mgmt`, `pam_end`, conversation answering the first echo-off prompt), store through `systemd-creds encrypt/decrypt` on `/var/lib/latch-login/password.cred`, secret deletion with `os.unlink`, typing through `xdotool type --clearmodifiers --delay 40 --file -` then `xdotool key --clearmodifiers Return` with `DISPLAY=:0` and `XAUTHORITY=/run/lightdm/root/:0`, session wait through `loginctl list-sessions --no-legend`.

- [ ] **Step 4: Add the two units.** Socket: `ListenStream=/run/latch-login/sock`, `SocketMode=0660`, `SocketGroup=aljayz`, `DirectoryMode=0750`. Service template: `StandardInput=socket`, `StandardOutput=socket`, `User=root`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=/var/lib/latch-login`, `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`.

- [ ] **Step 5: Run** the tests. Expected: PASS.

- [ ] **Step 6: Commit.**

### Task 4: Daemon login routes

**Files:**
- Create: `host/login.py`
- Modify: `host/app.py`, `host/systemd/latchd.service`
- Test: `host/tests/test_login.py`, `host/tests/test_app.py`

**Interfaces:**
- Consumes: `passkey.server`, `passkey.creation_options`, `passkey.request_options`, `passkey.finish_registration`, `passkey.finish_assertion`, `passkey.credential_from_record`, `passkey.challenge_of`, `passkey.PasskeyError`.
- Produces: `login.Helper(socket_path: str)` with `status() -> dict`, `login(password: str | None) -> dict`, `set_password(password: str) -> dict`, `forget_password() -> dict`; `login.Attempts(limit: int = 3, window: float = 600)` with `allow() -> bool`, `fail() -> None`, `reset() -> None`.
- Produces: `login.Store(path: Path)` with `load() -> list[dict]`, `add(record) -> int`, `clear() -> int`.
- Produces: `login.States(ttl: float = 300, limit: int = 8)` with `put(challenge: str, state: object) -> None`, `take(challenge: str) -> object | None`, `size() -> int`.
- Produces: routes in the spec's API table; `login` block in `/status`.

- [ ] **Step 1: Write the failing tests.** Helper client: a fake Unix socket server returning each reply. Attempts: three `fail()` then `allow()` is False; `reset()` restores it; the window expires with a fake clock. States: `take` is single use; an expired one returns None; the ninth `put` drops the oldest. Routes: `test_login_requires_token`, `test_login_wrong_password_is_401`, `test_login_at_the_greeter_is_200`, `test_login_offer_passkey_when_none_exists`, `test_login_not_offered_when_a_passkey_exists`, `test_login_rate_limited_after_three_failures`, `test_passkey_options_include_the_stored_ids`, `test_passkey_assertion_logs_in`, `test_passkey_assertion_unknown_id_is_401`, `test_register_requires_a_password`, `test_register_stores_the_record`, `test_delete_removes_all`, `test_stale_password_is_409_and_not_counted`, `test_passkey_options_without_a_password_is_409`, `test_login_reports_a_saved_password`.

- [ ] **Step 2: Run** `cd host && .venv/bin/python -m pytest tests/test_login.py tests/test_app.py -q`. Expected: FAIL.

- [ ] **Step 3: Implement.** `HostService` gains `login_helper`, `attempts`, `states`, `passkeys` and `allow_login` (env `LATCH_ALLOW_LOGIN`, default on). `app.py` imports `passkey` only after `host/vendor` is on `sys.path`. Add `LATCH_RP_ID` and `LATCH_RP_ORIGINS` to `host/systemd/latchd.service`. Empty `origins` or a missing helper makes `/status` `login.supported = false` and the login routes `409 login-disabled`.

- [ ] **Step 4: Run** all host tests. Expected: PASS.

- [ ] **Step 5: Commit.**

### Task 5: Remove auto-login and the boot lock

**Files:**
- Delete: `host/bootlock.py`, `host/tests/test_bootlock.py`, `host/lightdm/50-latch-autologin.conf`
- Modify: `host/app.py` (`bootlock` import and `bootlock.start`), `host/systemd/latchd.service` (`LATCH_LOCK_AT_LOGIN`), `desktop/latch-setup-root`, `README.md`, `host/README.md`

**Interfaces:**
- Produces: `latch-setup-root` installs `latch-login.socket`, `latch-login@.service`, `latch-login.py`, removes any installed auto-login file, and leaves LightDM at the greeter.

- [ ] **Step 1: Delete the boot lock** with its tests and the unit line; drop the import and call in `main()`.
- [ ] **Step 2: Update `latch-setup-root`.** Remove the `50-latch-autologin.conf` write; add `rm -f /etc/lightdm/lightdm.conf.d/50-latch-autologin.conf`; `install -d -m 0750 /var/lib/latch-login`; copy `latch-login.py` to `$here/latch-login.py`; install and enable `latch-login.socket`; `systemctl daemon-reload`.
- [ ] **Step 3: README.** Replace the auto-login paragraphs with the login flow, and add the plain sentence that root on the laptop can read the stored password.
- [ ] **Step 4: Check.** `cd host && .venv/bin/python -m pytest -q` and `bash -n desktop/latch-setup-root`. Expected: tests pass, no syntax error.

- [ ] **Step 5: Commit.**

### Task 6: App client

**Files:**
- Modify: `mobile/src/api/hostClient.ts`, `mobile/src/types.ts`
- Test: `mobile/src/__tests__/hostClient.test.ts`

**Interfaces:**
- Produces: `LoginState = { supported: boolean; greeter: boolean; hasPassword: boolean; passkeys: number; attemptsLeft: number }` on `HostStatus.login`.
- Produces: `loginWithPassword(config, password: string): Promise<{ offerPasskey: boolean }>`, `passkeyLoginOptions(config)`, `passkeyLogin(config, credential)`, `passkeyRegisterOptions(config, password)`, `passkeyRegister(config, credential)`, `removePasskeys(config)`.
- Consumes: the HTTP shapes from Task 4.

- [ ] **Step 1: Write the failing tests** in the existing style: a 401 `bad-password` maps to code `bad-password`; 429 maps to `rate-limited`; 409 maps to `no-greeter`; a 200 login returns `{ offerPasskey: true }`; `removePasskeys` returns the removed count.

- [ ] **Step 2: Run** `cd mobile && npx jest src/__tests__/hostClient.test.ts --silent`. Expected: FAIL.

- [ ] **Step 3: Implement.** Follow the existing `request()` helper; extend `LatchErrorCode` with `bad-password`, `no-greeter`, `rate-limited`, `passkey-failed`, `login-disabled`; add messages to `describeError`.

- [ ] **Step 4: Run** the test file, then `npx tsc --noEmit`. Expected: pass.

- [ ] **Step 5: Commit.**

### Task 7: App login UI

**Files:**
- Create: `mobile/src/components/LoginSheet.tsx`
- Create: `mobile/src/passkey/ceremony.ts`
- Modify: `mobile/src/screens/DashboardScreen.tsx`, `mobile/src/screens/SettingsScreen.tsx`
- Test: `mobile/src/__tests__/LoginSheet.test.tsx`

**Interfaces:**
- Consumes: the Task 6 client calls, `RP_ID`, `RP_NAME`, the library API noted in Task 1.
- Produces: `ceremony.ts` with `createPasskey(options) -> unknown` and `getPasskey(options) -> unknown`, both wrapping `react-native-passkey` and the phone lock from `requireDeviceUnlock`.

- [ ] **Step 1: Write the failing tests** with mocked client calls: the password sheet shows an error and keeps the sheet open on `bad-password`; "Set up a passkey?" appears only when `offerPasskey` is true; **Not now** closes it; **Use passkey** is offered only when `passkeys > 0`; `stale-password` opens the password sheet with its own message; **Use passkey** is disabled when `hasPassword` is false; a saved password shows its confirmation.

- [ ] **Step 2: Run** `cd mobile && npx jest src/__tests__/LoginSheet.test.tsx --silent`. Expected: FAIL.

- [ ] **Step 3: Implement `LoginSheet`** per the spec, and add a **Log in** button beside the existing Lock/Unlock button in `DashboardScreen`, enabled only when `status.login.greeter` is true. The sheet offers **Use password** and, when a passkey is registered, **Use passkey**; after a password login, the setup prompt; messages from the spec's failure table, including the out-of-date password and the saved-password note.

- [ ] **Step 4: `SettingsScreen`** gains **Remove passkey** when `passkeys > 0`, with a confirmation and `requireDeviceUnlock`.

- [ ] **Step 5: Run** `cd mobile && npx tsc --noEmit && npx jest --silent`. Expected: exit 0.

- [ ] **Step 6: Commit.**

### Task 8: Build and install

**Files:**
- Modify: `mobile/app.json` (version bump), `README.md` (install steps)

- [ ] **Step 1: Host.** Copy the daemon and helper into `~/.local/share/latchd/` and `/usr/lib/latch/` as the package does, including `host/vendor/`; install both units; remove `/etc/lightdm/lightdm.conf.d/50-latch-autologin.conf`; `systemctl daemon-reload`; restart `latchd` and `latch-login.socket`.
- [ ] **Step 2: Check the greeter path by hand.** With no session (log out to the greeter is not possible while running this), at least check `systemctl status latch-login.socket` and that `loginctl` shows the running session. Full check happens in Step 5.
- [ ] **Step 3: Phone.** `./scripts/build-local-apk.sh -v 1.4.4` and install the APK on the phone.
- [ ] **Step 4: Read the phone's app link state.** `adb shell pm get-app-links com.aljayz.latch`. Expected: `aljayz.github.io` state `1024` → `verified` after the phone fetches the file.
- [ ] **Step 5: Reboot test.** Reboot, wait for the greeter, then:
  - log in with the password in Latch → desktop appears, passkey prompt shown;
  - set up the passkey;
  - reboot again, log in with the passkey only;
  - reboot again, log in at the laptop keyboard to prove the fallback.
- [ ] **Step 6: Update the README** with what actually happened, then commit.

## Rollback

`systemctl disable --now latch-login.socket`, remove the two units and `/var/lib/latch-login`, restore the previous `latchd` files, `systemctl daemon-reload`. The laptop keyboard at the greeter never depended on this work. The GitHub Pages file can stay; it holds no secret.
