# Boot start and logind lock — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]` checkboxes.

**Goal:** Start `latchd` at boot, auto-login the desktop, and lock or unlock the screen through systemd-logind so no X11 display is needed.

**Architecture:** A system unit runs the daemon as the desktop user from boot. A new `host/session.py` finds the session with `loginctl` and caches it. `host/screensaver.py` tries `loginctl` first and the Cinnamon command second, and never guesses the lock state. `host/bootlock.py` locks the screen once per boot after the session appears. The app shows "At the login screen" when no session exists.

**Tech Stack:** Python 3 standard library, systemd units, polkit JS rules, LightDM, Expo/React Native.

**Spec:** `docs/superpowers/specs/2026-12-11-boot-start-logind-lock-design.md`

## Global Constraints

- Standard library only on the host. No new Python dependencies.
- `127.0.0.1:8765` stays the only bind address.
- Bearer token check stays constant time.
- X11 only. Wayland keeps `code: "wayland"`.
- Never report `locked` as a guess. Unknown is `null`.
- `cinnamon-screensaver-command --exit` stays banned.
- Read every loginctl call with a timeout of 4 seconds or less.

## Review Focus

- `loginctl list-sessions` prints extra columns on some releases: the parser must not crash.
- `loginctl` missing or slow: the daemon must still answer `/health` and `/status`.
- A session that appears after boot and then changes id: the cache must refresh within 2 seconds.
- The same boot must not lock the screen twice after a daemon restart.
- Two daemons on port 8765: the user unit must be disabled when the system unit starts.

---

### Task 1: Session lookup

**Files:**
- Create: `host/session.py`
- Test: `host/tests/test_session.py`

**Interfaces:**
- Produces: `session.find(refresh: bool = False) -> dict | None` with keys `id`, `type`, `active`, `state`, `locked`; `session.type() -> str` ("x11", "wayland", "none"); `session.lock(session_id: str) -> bool`; `session.unlock(session_id: str) -> bool`; `session.clear() -> None`.

- [ ] **Step 1: Write the failing tests**

```python
def test_find_parses_list_and_show(monkeypatch):
    monkeypatch.setattr(session, "_loginctl", fake)   # list-sessions -> "c2 1000 aljayz seat0 tty7 -\n"
                                                      # show-session -> "Type=x11\nActive=yes\nState=active\nLockedHint=no\n"
    assert session.find()["id"] == "c2"
    assert session.find()["type"] == "x11"

def test_find_returns_none_with_no_session(monkeypatch): ...
def test_find_skips_other_users(monkeypatch): ...
def test_find_handles_short_list_line(monkeypatch): ...
def test_find_ignores_loginctl_failure(monkeypatch): ...
def test_lock_uses_session_id(monkeypatch): ...
```

- [ ] **Step 2: Run** `cd host && python3 -m pytest tests/test_session.py -q`. Expected: FAIL, module not found.

- [ ] **Step 3: Implement `host/session.py`.** Run `loginctl list-sessions --no-legend`, keep rows whose uid matches `os.getuid()`, then `loginctl show-session <id> -p Type -p Active -p State -p LockedHint`. Pick the first with `Active=yes`. Cache for 2 seconds; `clear()` empties the cache.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit.**

### Task 2: Session-first lock and unlock

**Files:**
- Modify: `host/screensaver.py`
- Test: `host/tests/test_screensaver.py`

**Interfaces:**
- Consumes: `session.find`, `session.lock`, `session.unlock`, `session.type`.
- Produces: `query() -> {"active": bool | None, "unknown": bool, "source": str, "raw": str}`; `lock() -> str`; `unlock() -> str`; `session_type() -> str`.

- [ ] **Step 1: Write the failing tests.** `query()` returns `active is None` when there is no session and X fails; `lock()` uses `loginctl` when X fails; `lock()` raises `ScreensaverError(code="no-session")` when there is no session; `unlock()` uses `loginctl` first; `LockedHint=yes` reads as locked without X.

- [ ] **Step 2: Run** `python3 -m pytest tests/test_screensaver.py -q`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.** Order: logind, then X. `query()` trusts `LockedHint=yes` only.

- [ ] **Step 4: Run** the tests. Expected: PASS.

- [ ] **Step 5: Commit.**

### Task 3: Lock once per boot

**Files:**
- Create: `host/bootlock.py`
- Test: `host/tests/test_bootlock.py`

**Interfaces:**
- Produces: `bootlock.start(lock_fn) -> threading.Thread | None`; `bootlock.run(lock_fn, poll, wait, deadline) -> bool`; `bootlock.boot_id() -> str`; `bootlock.already_locked() -> bool`; `bootlock.mark() -> None`.

- [ ] **Step 1: Write the failing tests.** Marker in a temp dir via `LATCH_STATE_DIR`; same boot id returns `already_locked() is True`; `run` calls `lock_fn` once when `session.find` returns a session and never when `LATCH_LOCK_AT_LOGIN=0`.

- [ ] **Step 2: Run** `python3 -m pytest tests/test_bootlock.py -q`. Expected: FAIL.

- [ ] **Step 3: Implement** with `/proc/sys/kernel/random/boot_id`, state file `boot-id` in `~/.local/state/latchd`, poll 2 s, settle wait 5 s, deadline 180 s.

- [ ] **Step 4: Run** the tests. Expected: PASS.

- [ ] **Step 5: Commit.**

### Task 4: Routes for a missing session

**Files:**
- Modify: `host/app.py`
- Test: `host/tests/test_app.py`

**Interfaces:**
- Produces: `/health` adds `"sessionType": "none"` and `"lockSupported": false`; `/status` `screen` keeps `active` as `bool | None` and adds `source`; `/lock`, `/unlock`, `/time` return 503 `code: "no-session"`; `main()` starts `bootlock`.

- [ ] **Step 1: Write the failing tests.** `test_status_without_session`, `test_lock_without_session_is_503`, `test_health_without_session`.

- [ ] **Step 2: Run** `python3 -m pytest tests/test_app.py -q`. Expected: FAIL.

- [ ] **Step 3: Implement.** Fill `screen` from `query()`; map `no-session` in `lock`, `unlock`, `time`.

- [ ] **Step 4: Run** all host tests. Expected: PASS.

- [ ] **Step 5: Commit.**

### Task 5: App shows the login screen state

**Files:**
- Modify: `mobile/src/types.ts`, `mobile/src/screens/DashboardScreen.tsx`
- Test: none (typecheck plus one existing suite)

**Interfaces:**
- `ScreenState` gains `source?: string`, `unknown?: boolean`.

- [ ] **Step 1: Add the fields.** `active?: boolean | null`.
- [ ] **Step 2: Dashboard.** `const noSession = screen?.sessionType === 'none' || screen?.code === 'no-session';` Title "At the login screen", hint "Log in at the laptop once. Latch works after that.", lock button disabled.
- [ ] **Step 3: Run** `cd mobile && npx tsc --noEmit && npx jest`. Expected: exit 0, tests pass.
- [ ] **Step 4: Commit.**

### Task 6: Units, LightDM and polkit

**Files:**
- Rename: `host/systemd/latchd.service` → `host/systemd/latchd-user.service`
- Rename: `host/systemd/latchd-system.service` → `host/systemd/latchd.service`
- Create: `host/lightdm/50-latch-autologin.conf`
- Modify: `host/polkit/10-latch-power.rules`, `host/README.md`, `README.md`

- [ ] **Step 1: System unit.** `After=network-online.target lightdm.service`, `Restart=always`, `XAUTHORITY=/home/aljayz/.Xauthority`, `ProtectSystem=strict`, `ProtectHome=read-only`, `ReadWritePaths=/home/aljayz/.local/state/latchd`.
- [ ] **Step 2: LightDM drop-in** with `autologin-user=aljayz`, `autologin-user-timeout=0`.
- [ ] **Step 3: Polkit** adds `org.freedesktop.login1.lock-sessions` and `org.freedesktop.login1.unlock-sessions` for `aljayz`.
- [ ] **Step 4: Docs** for install, rollback and the login-screen state.
- [ ] **Step 5: Commit.**

### Task 7: Install on the laptop and check

- [ ] **Step 1:** copy the daemon to `~/.local/share/latchd/`.
- [ ] **Step 2 (root):** install the LightDM drop-in, the polkit rule, the system unit; `systemctl daemon-reload`; disable the user unit; enable and start `latchd`.
- [ ] **Step 3:** `curl /health` and `/status` with the token; expect a real answer.
- [ ] **Step 4:** ask the user to reboot, then check the app.

## Rollback

Remove `/etc/lightdm/lightdm.conf.d/50-latch-autologin.conf`, `systemctl disable --now latchd`, re-enable the user unit, remove the polkit rule, `systemctl daemon-reload`.
