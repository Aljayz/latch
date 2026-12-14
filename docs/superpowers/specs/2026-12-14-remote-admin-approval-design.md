# Latch: remote approval for sudo

Date: 2026-12-14. Status: waiting for approval.

## Intent

An agentic AI on the laptop needs admin rights. Today it stops at the sudo
password prompt, and you must be at the laptop to answer. You want the phone to
show the request and let you decide: **allow once**, **allow 5 minutes**, or
**deny**.

Scope: `sudo` only. A graphical polkit password box is out of scope.

## Why this shape

- **sudo already has a hook for this.** When `sudo` has no terminal, it runs the
  program in `SUDO_ASKPASS` and reads the password from its standard output.
  Latch puts its own program there. sudo needs no patch and no `sudo` wrapper in
  `PATH`.
- **The askpass program is not root.** sudo runs it as the requesting user. It
  cannot read a root-only secret. So the askpass program is a thin client: it
  sends the request to a small root helper over a Unix socket, and the root
  helper does the privileged steps.
- **The request command comes from `/proc`.** The askpass program gets only a
  prompt string ("[sudo] password for aljayz:"), not the command. Its parent
  process is sudo, so the root helper reads
  `/proc/<sudo pid>/cmdline` and `/proc/<sudo pid>/cwd`. That is the command
  sudo will run, not a claim by the AI.
- **One tap needs a stored password.** sudo accepts a password, not a yes/no.
  "Allow once" must release a password at that moment. The laptop keeps the
  password in a `systemd-creds` store that only root can decrypt. The phone
  decides whether the root helper decrypts and releases it.
- **The duration belongs to Latch, not sudo.** `Defaults timestamp_timeout=0`
  makes sudo ask on every command, so Latch sees every request. "Allow 5
  minutes" is a window that Latch keeps, not sudo's credential cache.

Alternatives rejected:

1. **A `sudo` wrapper earlier in `PATH`.** The AI can call `/usr/bin/sudo`
   directly, and every other tool sees the wrapper. Not a gate.
2. **Print a fixed password from a file.** A readable password is worse than the
   current prompt, and the phone would have no part in it.
3. **A setuid askpass program.** The project already bans setuid binaries. A
   socket-activated root helper is the same shape as `latch-login`.
4. **sudoers `NOPASSWD` with a time limit.** sudo cannot revoke a rule mid-run,
   and a rule edit is a bigger hammer than a password release.

## Goals

- `sudo` with no terminal on the laptop shows a card on the phone in under 2 s.
- Three choices: allow once, allow 5 minutes, deny.
- Deny, timeout, or a missing daemon makes sudo fail. It never runs the command.
- Every request, decision and outcome goes into an append-only audit log on the
  laptop.
- The password never appears in `argv`, an environment variable, a log line, an
  HTTP reply, or the audit log.

## Non-goals

- GUI polkit prompts, and any polkit change.
- `pkexec`, `doas`, or a graphical password dialog.
- An `sudo` that runs inside a real terminal. There sudo types its own prompt,
  and Latch cannot see it.
- Push notifications. The phone learns about a request only while the app is
  open and polling.
- A history screen in the app. The audit log is a file on the laptop.
- Passwordless sudo, and changes to the sudoers rules for the normal user.

## Anti-goals

- Any setuid binary, or a sudo replacement in `PATH`.
- An allow that does not need the phone lock first.
- Releasing the password with no matching, live request.
- A route the phone can use to submit or repeat requests.
- A card that shows a guessed command, or a request without a command.

## How it works

```
agent: sudo apt upgrade
   |
   | sudo has no tty, so it runs SUDO_ASKPASS
   v
/usr/local/bin/latch-askpass        (user, thin client)
   |
   | Unix socket /run/latch-admin/sock, one JSON request, waits
   v
latch-admin@.service                (root, one process per request)
   |  checks: peer uid, peer's parent is sudo, reads /proc, store present
   |
   | Unix socket ~/.local/state/latchd/admin.sock, waits up to 55 s
   v
latchd                              (desktop user, 127.0.0.1:8765)
   |  queue + window + audit log
   ^
   | HTTPS through tailscale serve, GET /approvals, POST /approvals/*
   |
phone: card with Allow once / Allow 5 minutes / Deny
```

### 1. The askpass client: `host/latch-askpass`

A small Python file, installed as `/usr/local/bin/latch-askpass`, mode 0755,
owned by root.

1. Connect to `/run/latch-admin/sock`.
2. Send `{"action": "askpass", "pid": <own pid>}`, then close the write side.
3. Wait up to 70 s for one JSON reply.
4. On `{"ok": true, "password": "..."}`: write the password to standard output,
   no newline, and exit 0.
5. On anything else: write one short line to standard error
   (`latch: request denied`), write nothing to standard output, and exit 1.

It never touches `/proc`, the store, or the daemon. sudo turns a non-zero exit
into `sudo: no password was provided`.

### 2. The root helper: `host/latch-admin.py`

Installed as `/usr/lib/latch/host/latch-admin.py`. Socket-activated, one process
per connection, by `latch-admin.socket` and `latch-admin@.service`. These two
units copy the shape of `latch-login.socket` and `latch-login@.service`,
including `StandardInput=socket`, `StandardOutput=socket`,
`StandardError=journal`, `NoNewPrivileges=true`, `ProtectSystem=strict`,
`ProtectHome=read-only` and `RestrictAddressFamilies=AF_UNIX`.

Steps for one request:

1. Read the peer credentials with `SO_PEERCRED`. Refuse unless the uid is the
   desktop user (`LATCH_ADMIN_USER`).
2. Check the caller: `/proc/<pid>/exe` must be `latch-askpass`, and the parent of
   that pid (`/proc/<pid>/stat` field 4) must be a process whose
   `/proc/<ppid>/exe` is sudo (`/usr/bin/sudo` or `/usr/bin/sudoedit`). Refuse
   otherwise, with `code: "not-sudo"`.
3. Read the command: `/proc/<ppid>/cmdline` split on NUL, and
   `/proc/<ppid>/cwd` as a real path. Refuse when the command is empty or
   longer than 64 arguments or 4096 bytes.
4. Check the store file (`/etc/credstore/latch-admin.cred`). Keep the answer,
   do not decrypt yet.
5. Connect to the daemon socket (`LATCH_ADMIN_SOCKET`, default
   `~/.local/state/latchd/admin.sock`). Send one request:

   ```json
   {"action": "request", "user": "aljayz", "argv": ["sudo", "apt", "upgrade"],
    "cwd": "/home/aljayz/project", "sudoPid": 4821, "store": true}
   ```

6. Wait up to 55 s for `{"decision": "allow"}` or `{"decision": "deny"}`,
   `{"decision": "expired"}`, or `{"decision": "disabled"}`.
7. On `allow`: `systemd-creds decrypt --name=latch-admin
   /etc/credstore/latch-admin.cred -`, read at most 1 KiB, refuse a value with a
   newline, and reply `{"ok": true, "password": "..."}`. On a decrypt failure,
   reply `{"ok": false, "code": "no-store"}`.
8. On anything else, reply `{"ok": false, "code": <decision>}`.
9. Exit. No file is written, and nothing stays in memory.

Timeouts: 4 s for each `/proc` read, 56 s for the daemon call, 4 s for
`systemd-creds`. One process per request means no state is shared between
requests.

### 3. The daemon: `host/admin.py` and routes

New module `host/admin.py` holds the logic with no socket code, so the tests can
call it directly:

- `Request`: `id` (16 random hex bytes), `argv`, `cwd`, `user`, `fingerprint`,
  `createdAt`, `expiresAt`, `state` (`pending`, `allowed-once`,
  `allowed-window`, `denied`, `expired`), `decidedAt`.
- `fingerprint(argv, cwd, user)`: `sha256` of the user, the arguments and the
  folder, joined with NUL bytes.
- `Queue`:
  - `submit(request, timeout)` blocks on a `threading.Condition` until a decision
    or `timeout`, then returns the decision.
  - `decide(id, mode)` sets the state and wakes the waiter.
  - `pending()` lists the live requests, oldest first.
  - `sweep(now)` marks a request `expired` after 60 s and drops it from the
    pending list. It runs on each call to `pending()` and `submit()`.
  - Rules: at most 3 pending at once; 20 requests per 10 minutes, then
    `rate-limited`; a second request with the same fingerprint while one is
    pending returns the same id and waits on it.
  - Window: one live 5-minute window at a time, keyed by user. A request inside
    the window is allowed at once, with state `allowed-window` and
    `decidedBy: "window"`. A second "allow 5 minutes" replaces the first; it does
    not stack.
- `Audit`: appends one JSON line per event to
  `${LATCH_STATE_DIR:-~/.local/state/latchd}/admin-audit.jsonl`, mode 0600,
  `O_APPEND`, with a `flock` around the write. Each line carries `seq`, `at`,
  `event` (`pending`, `allowed-once`, `allowed-window`, `denied`, `expired`,
  `rate-limited`), the request fields, `decidedBy` (`phone`, `window`, `timer`),
  and `prev` (the `sha256` of the previous line). The result is one line per
  event, in order, and a removed line breaks the chain.

Routes, all bearer-token protected, on the existing listener:

| Method | Path | Body | Answer |
| ------ | ---- | ---- | ------ |
| GET | `/approvals` | — | `{"pending": [...], "window": {"secondsLeft": 300} or null}` |
| POST | `/approvals/allow` | `{"id": "...", "minutes": 0}` | `{"ok": true, "request": {...}}` |
| POST | `/approvals/deny` | `{"id": "..."}` | `{"ok": true, "request": {...}}` |

`minutes` is `0` (once) or `5`. Any other value is `400 invalid`. An unknown or
expired id is `404 not-found`. A decided id is `409 decided`. A request that
expires between the phone's poll and its tap gets `404`, and the card goes away
with "This request expired."

One more listener, Unix only, at `${LATCH_STATE_DIR}/admin.sock`, mode 0600. It
accepts only `POST /admin/request` and only from a peer uid of 0
(`SO_PEERCRED`). Every other path and peer gets `404` or `403`, and the
connection is closed. It shares `HostService` and `Queue`, so there is no second
copy of the state.

`/health` gains one field: `adminEnabled: true|false`. It also gains
`adminStore: true|false` once any root helper request has reported it, else
`null`.

### 4. Phone card

New component `mobile/src/components/AdminRequestCard.tsx`, shown on the
dashboard under the status card when a request is pending. It follows the same
look as `NodeOffCard`.

```
+--------------------------------------------------+
| ADMIN REQUEST                          57 s left |
|                                                  |
| sudo apt upgrade                                 |
| /home/aljayz/project                             |
|                                                  |
| [ Allow 5 minutes ]  [ Allow once ]              |
| Deny                                             |
+--------------------------------------------------+
```

- The command is shown exactly as `/proc` gave it, in the app's mono style,
  wrapped, up to 6 lines, then cut with `…`.
- The folder is shown under it, cut at 48 characters.
- **Allow once** is primary, **Allow 5 minutes** is secondary, **Deny** is a text
  button. The secondary position for the window is deliberate: the wider right
  is the safer choice.
- Any of the three runs the existing `requireDeviceUnlock()` gate from
  `mobile/src/security/deviceAuth.ts` first. A locked phone cannot approve.
- After the tap the card shows `Allowed once` / `Allowed for 5 minutes` /
  `Denied` for 2 s, then closes. A failed call shows the host's message and
  keeps the card.
- When `store` is false for the request, the card says "No admin password on the
  laptop. Add it first." and disables both allow buttons, so you cannot approve
  something that cannot work.

Polling: `fetchApprovals` every 3 s while the dashboard is mounted, the app is
in the foreground, the tailnet node is connected, and the phone is unlocked by
the gate. No poll on other screens. One extra request per 3 s to a local daemon
over the tailnet is small.

New API calls in `mobile/src/api/hostClient.ts`: `fetchApprovals`,
`allowApproval(config, id, minutes)`, `denyApproval(config, id)`, plus types in
`mobile/src/types.ts`.

### 5. Setup on the laptop

1. **Store the password once, as root.** The phone does not send it.

   ```bash
   read -rsp 'sudo password: ' PW; printf '%s' "$PW" | sudo systemd-creds encrypt \
     --name=latch-admin - /etc/credstore/latch-admin.cred; unset PW
   ```

   `systemd-creds` encrypts to the machine's credential secret
   (`/var/lib/systemd/credential.secret`), so a copied file does not open on
   another machine. Mint 22 has `systemd-creds` (systemd 255); check it first
   with `systemd-creds --version`.

2. **Point sudo at Latch.** `/etc/sudoers.d/latch-admin`, mode 0440:

   ```
   Defaults timestamp_timeout=0
   Defaults passwd_tries=1
   ```

   No `NOPASSWD` rule is added. `timestamp_timeout=0` makes sudo ask every time,
   so every command comes to the phone. The plan checks with `sudo -l` that both
   defaults are read.

3. **Set `SUDO_ASKPASS`** for the AI's shell:
   `export SUDO_ASKPASS=/usr/local/bin/latch-askpass` in `~/.profile`, and in the
   agent's own environment file. `sudo -A` works too. sudo uses askpass on its
   own only when it has no terminal.

4. **Install the files and units:**

   ```bash
   sudo install -D -m 0755 host/latch-askpass /usr/local/bin/latch-askpass
   sudo install -D -m 0755 host/latch-admin.py /usr/lib/latch/host/latch-admin.py
   sudo cp host/systemd/latch-admin.socket host/systemd/latch-admin@.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now latch-admin.socket
   ```

   Then `LATCH_ALLOW_ADMIN=1` in `~/.config/host-control/env`.

5. **Turn it on in the app.** Settings gains one row, "Admin approval", with the
   shared `TailnetSwitch` look. It reads `adminEnabled` from `/health` and says
   "Turn this on only if you want requests from this laptop to reach the phone."
   When `LATCH_ALLOW_ADMIN` is 0, the host refuses every request with
   `disabled`, the root helper answers `{"ok": false, "code": "disabled"}`, and
   sudo fails the same way it does today.

Default off: unlike the other `LATCH_ALLOW_*` flags, `LATCH_ALLOW_ADMIN`
defaults to `0`. A feature that releases a password does not switch itself on.

### 6. Failure behaviour

| Case | sudo sees | Audit |
| ---- | --------- | ----- |
| Deny | `no password was provided` | `denied`, `decidedBy: phone` |
| No answer in 60 s | the same | `expired`, `decidedBy: timer` |
| Daemon down | the same, in under 5 s | nothing (the helper cannot reach it) |
| Flag off | the same | `disabled` |
| Store missing or broken | the same, after the allow | `allowed-once` plus `released: false` in the helper's reply, not in the log |
| Too many requests | the same | `rate-limited` |
| Password wrong | sudo's normal retry message, one try | `allowed-once` |

`released` stays out of the audit log because the daemon cannot see the decrypt.
The card hides this case by disabling allow when `store` is false.

## Files touched

- `host/admin.py` (new): queue, window, audit.
- `host/latch-askpass` (new): thin client.
- `host/latch-admin.py` (new): root helper.
- `host/systemd/latch-admin.socket`, `host/systemd/latch-admin@.service` (new).
- `host/app.py`: `/approvals`, `/approvals/allow`, `/approvals/deny`,
  `/admin/request`, the Unix listener, `adminEnabled` in `/health`.
- `host/env.example`, `host/README.md`, `README.md`.
- `host/tests/test_admin.py` (new), `host/tests/test_app.py`.
- `mobile/src/components/AdminRequestCard.tsx` (new).
- `mobile/src/api/hostClient.ts`, `mobile/src/types.ts`,
  `mobile/src/screens/DashboardScreen.tsx`,
  `mobile/src/screens/SettingsScreen.tsx`.
- `mobile/src/__tests__/adminApproval.test.ts` (new): the poll and the decision
  state as pure functions, in the style of `tailnetToggle.test.ts`.

## Verification

1. `cd host && python3 -m pytest -q` passes, including: deny, allow once, window,
   expiry, rate limit, duplicate fingerprint, a peer uid that is not 0, a caller
   whose parent is not sudo, a missing store, a command with 65 arguments, and an
   audit chain that breaks when a line is removed.
2. `cd mobile && npx tsc --noEmit && npx jest` passes.
3. On the laptop, with the app open on the dashboard:
   - `sudo -A true` shows the card within 2 s. **Deny** makes sudo fail.
   - `sudo -A true` again, **Allow once**: sudo runs, and the card closes.
   - `sudo -A apt-get -s upgrade`, **Allow 5 minutes**, then
     `sudo -A id` twice: both run with no new card. After 5 minutes a new card
     appears.
   - Turn the tailnet switch off, run `sudo -A true`: sudo fails in under 5 s.
   - Lock the phone, run `sudo -A true`, tap **Allow once**: the phone lock gate
     appears first.
   - `tail -5 ~/.local/state/latchd/admin-audit.jsonl` shows one line per event
     in order.
4. `journalctl -u 'latch-admin@*' -n 50` shows no password and no command
   output.

The device steps cannot run without the laptop, the phone and the root install.
I will not claim them until you run them.

## Risks and limits

- **The laptop can be the attacker.** Root on the laptop can read the store, the
  audit log and the queue. The approval gate protects against an AI with only
  user rights, which is the case that matters here. It does not protect against
  root.
- **The stored password is a real secret.** Its value is the one-tap approval.
  Rotate it by re-running the `systemd-creds` step. Delete the file to turn the
  feature off.
- **The window is blunt.** During 5 minutes, any process of your user that runs
  sudo receives the password without a new card. The card says so. The window
  cannot stack, and it ends early when you deny a request.
- **The command text is what sudo will run, not a full analysis.** Latch shows
  `/proc/<sudo pid>/cmdline`. It does not expand shell substitutions that the
  calling shell already did, and it does not check the file behind the command.
- **No approval while the app is closed.** There is no push notification. The
  request expires after 60 s.
- **A terminal hides the request.** When sudo has a tty, it types its own prompt
  and Latch is not involved.
- **Wayland, Windows and remote hosts** are unchanged and out of scope.

## Rollback

`sudo systemctl disable --now latch-admin.socket`, remove
`/etc/sudoers.d/latch-admin`, remove `SUDO_ASKPASS` from `~/.profile`, delete
`/etc/credstore/latch-admin.cred`, and set `LATCH_ALLOW_ADMIN=0`. sudo returns
to its normal prompt and Latch keeps working.

## Open points for the implementer

- Confirm that `/proc/<pid>/stat` field 4 matches `/proc/<pid>/cwd` ownership on
  this kernel, and that sudo's child pid is the askpass process.
- Confirm `systemd-creds decrypt` writes no trailing newline, and that sudo
  accepts the value as it is.
- Confirm sudo reads `SUDO_ASKPASS` from a non-login shell's environment on this
  sudo version (`sudo -V` shows the default `env_keep`).
- Confirm `SO_PEERCRED` gives the askpass pid on the first `recv`, not the
  process group.
- Check the poll cost with the real 5 s status poll still running: two polls
  should not fight.
