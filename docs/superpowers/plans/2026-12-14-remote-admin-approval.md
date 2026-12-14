# Plan: remote approval for sudo

Date: 2026-12-14. Design: `docs/superpowers/specs/2026-12-14-remote-admin-approval-design.md`.

Scope: `sudo` only. No GUI polkit password box, no setuid binary, no `sudo`
wrapper in `PATH`. `LATCH_ALLOW_ADMIN` defaults to `0`.

Each step lists the files, the test, the command and the expected result. Run
the host tests from `host/` with `.venv/bin/python -m pytest -q`.

## 1. The queue and the audit log

- Files: `host/admin.py` (new), `host/tests/test_admin.py` (new).
- Contents: `Request`, `fingerprint`, `valid_command`, `Audit`, `verify`,
  `Queue` with `submit`, `pending_state`, `allow`, `deny`, `close`.
- Test: deny; allow once; allow 5 minutes; a request inside the window; a
  second window replaces the first; expiry; the three pending cap; 20 requests
  per 10 minutes; a repeated command joins the first request; a flag of 0;
  a command outside the limits; mode 0600; the hash chain; a removed line.
- Command: `.venv/bin/python -m pytest tests/test_admin.py -q`
- Expected: 14 passed.

Notes:

- A blocked `submit` waits on real time. A test clock would otherwise spin.
- An expired id answers `not-found`. Only a real decision answers `decided`.

## 2. The daemon routes

- Files: `host/app.py`, `host/tests/test_app.py`.
- `GET /approvals`, `POST /approvals/allow`, `POST /approvals/deny`, all bearer
  protected. `minutes` is 0 or 5, else 400. Unknown or expired id is 404. A
  decided id is 409. A flag of 0 is 403 `admin-disabled`.
- `HostService` gains `admin` and `allow_admin`, so the tests pass a fake queue.
- Test: the list, allow 5, a bad duration, an unknown id, a missing token, the
  helper path, and the flag off.
- Command: `.venv/bin/python -m pytest tests/test_app.py -q`
- Expected: all pass, including the 8 new tests.

## 3. The helper socket and `/health`

- Files: `host/app.py`.
- `UnixHTTPServer` over `socket.AF_UNIX`, `chmod 0600`, stale socket removed on
  bind, threaded so a waiting request holds one thread.
- `AdminHandler` answers only a peer uid of 0, only `POST /admin/request`.
- `/health` adds `adminEnabled` and `adminStore` (`null` until a helper reports).
- `latchd.service` already writes `/home/aljayz/.local/state/latchd` through
  `ReadWritePaths`, so the socket fits there. No unit change.
- Command: `.venv/bin/python -m pytest -q`
- Expected: 207 or more passed.

## 4. The askpass client

- File: `host/latch-askpass` (new, mode 0755, owner root when installed).
- One JSON request to `/run/latch-admin/sock`, wait up to 70 s, then the
  password to stdout with no newline, or one stderr line and exit 1.
- It ignores `argv[1]`: sudo passes its prompt text there.
- Test: by hand with `sudo -A true` on the laptop, after step 6.

## 5. The root helper and its units

- Files: `host/latch-admin.py`, `host/systemd/latch-admin.socket`,
  `host/systemd/latch-admin@.service`, `host/tests/test_latch_admin.py`.
- Checks, in order: peer uid is the desktop user; the askpass file is owned by
  root and not writable by group or others; the caller is that exact program;
  its parent is `sudo`; the command fits the limits; then the daemon decides;
  then `systemd-creds decrypt` reads the store, once.
- Test: allow, deny, another user, another program, another parent, a writable
  askpass file, an unknown pid, a bad request, a missing store, a broken
  decrypt, a long command, a relative folder, a dead daemon.
- Command: `.venv/bin/python -m pytest tests/test_latch_admin.py -q`
- Expected: 13 passed.

## 6. Docs and the env file

- `host/env.example`: `LATCH_ALLOW_ADMIN=0`.
- `host/README.md`: the three routes, and a section on the store, the sudoers
  file, the install and the audit log.
- `README.md`: one sentence and three folder rows.

## 7. The phone

- `mobile/src/types.ts`: `AdminRequest`, `ApprovalsReply`, two `/health` fields.
- `mobile/src/api/hostClient.ts`: `fetchApprovals`, `allowApproval`,
  `denyApproval`, and the `admin-disabled`, `admin-expired`, `admin-decided`
  codes.
- `mobile/src/network/adminApprovalView.ts`: the pure helpers for the card.
- `mobile/src/network/adminApprovals.ts`: the 3 s poll, the three answers, and
  the 2 s result text. It polls only in the foreground, with the tailnet up.
- `mobile/src/components/AdminRequestCard.tsx`: the card, under the status card.
- `mobile/src/storage/adminAlerts.ts`: the phone's own show/hide choice.
- `mobile/src/screens/DashboardScreen.tsx`: the card, the result and the window.
- `mobile/src/screens/SettingsScreen.tsx`: one "Admin approval" row.
- `mobile/src/__tests__/adminApproval.test.ts`: the helpers and the choice.
- Command: `cd mobile && npx tsc --noEmit && npx jest`
- Expected: no type errors, every suite passes.

## 8. The laptop, by hand

These need root, so the user runs them:

1. `read -rsp 'sudo password: ' PW; printf '%s' "$PW" | sudo systemd-creds encrypt --name=latch-admin - /etc/credstore/latch-admin.cred; unset PW`
2. `/etc/sudoers.d/latch-admin`, mode 0440, with `Defaults timestamp_timeout=0`
   and `Defaults passwd_tries=1`. Check with `sudo -l`.
3. Install the two files and the two units, then
   `sudo systemctl enable --now latch-admin.socket`.
4. `export SUDO_ASKPASS=/usr/local/bin/latch-askpass`, then `sudo -A true`.
5. `LATCH_ALLOW_ADMIN=1` in the env file, and restart `latchd`.

## 9. Device checks

- `sudo -A true` shows the card within 2 s. Deny makes sudo fail.
- Allow once runs the command, once.
- Allow 5 minutes runs the next two commands with no card.
- Lock the phone, tap Allow once: the phone lock appears first.
- `tail -5 ~/.local/state/latchd/admin-audit.jsonl` shows one line per event.
- `journalctl -u 'latch-admin@*' -n 50` shows no password.

None of these run without the laptop, the phone and the root install.
