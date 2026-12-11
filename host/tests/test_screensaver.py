import screensaver


def test_query_inactive(monkeypatch):
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "The screensaver is inactive")
    assert screensaver.query()["active"] is False


def test_query_active(monkeypatch):
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "The screensaver is active")
    assert screensaver.query()["active"] is True


def test_time_reads_seconds(monkeypatch):
    monkeypatch.setattr(
        screensaver,
        "_run",
        lambda args, timeout=None: "The screensaver has been active for 92 seconds",
    )
    assert screensaver.time() == 92


def test_time_returns_none_when_inactive(monkeypatch):
    monkeypatch.setattr(
        screensaver,
        "_run",
        lambda args, timeout=None: "The screensaver is not currently active.",
    )
    assert screensaver.time() is None


def test_run_rejects_wayland_sessions(monkeypatch):
    monkeypatch.setenv("XDG_SESSION_TYPE", "wayland")
    try:
        screensaver._run(["--query"])
    except screensaver.ScreensaverError as exc:
        assert exc.code == "wayland"
    else:  # pragma: no cover
        raise AssertionError("expected ScreensaverError")


def test_run_maps_dbus_failure(monkeypatch):
    monkeypatch.setenv("XDG_SESSION_TYPE", "x11")

    class Proc:
        returncode = 1
        stdout = ""
        stderr = "Can't connect to screensaver!"

    monkeypatch.setattr(screensaver.subprocess, "run", lambda *a, **k: Proc())
    try:
        screensaver._run(["--lock"])
    except screensaver.ScreensaverError as exc:
        assert exc.code == "screensaver"
    else:  # pragma: no cover
        raise AssertionError("expected ScreensaverError")


def test_unlock_skips_when_already_unlocked(monkeypatch):
    calls = []
    monkeypatch.setattr(screensaver, "query", lambda: {"active": False, "raw": "inactive"})
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: calls.append(args) or "")

    assert screensaver.unlock() == "already-unlocked"
    assert calls == []


def test_unlock_uses_deactivate(monkeypatch):
    state = {"active": True}
    calls = []

    def fake_run(args, timeout=None):
        calls.append(args)
        state["active"] = False
        return "Screensaver deactivated"

    monkeypatch.setattr(screensaver, "query", lambda: {"active": state["active"], "raw": ""})
    monkeypatch.setattr(screensaver, "_run", fake_run)

    assert screensaver.unlock() == "cinnamon-screensaver-command --deactivate"
    assert calls == [["--deactivate"]]


def test_unlock_falls_back_to_loginctl(monkeypatch):
    state = {"active": True}
    calls = []

    monkeypatch.setattr(screensaver, "query", lambda: {"active": state["active"], "raw": ""})
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "")

    def fake_loginctl(action):
        calls.append(action)
        state["active"] = False
        return True

    monkeypatch.setattr(screensaver, "_loginctl", fake_loginctl)

    assert screensaver.unlock() == "loginctl unlock-session"
    assert calls == ["unlock-session"]


def test_unlock_fails_when_still_locked(monkeypatch):
    monkeypatch.setattr(screensaver, "query", lambda: {"active": True, "raw": ""})
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "")
    monkeypatch.setattr(screensaver, "_loginctl", lambda action: True)

    try:
        screensaver.unlock()
    except screensaver.ScreensaverError as exc:
        assert exc.code == "screensaver"
    else:  # pragma: no cover
        raise AssertionError("expected ScreensaverError")


def test_lock_falls_back_to_loginctl(monkeypatch):
    monkeypatch.setenv("XDG_SESSION_TYPE", "x11")
    monkeypatch.setenv("XDG_SESSION_ID", "3")
    calls = []

    def fake_run(args, **kwargs):
        calls.append(args)
        raise screensaver.ScreensaverError("Can't connect to screensaver!")

    monkeypatch.setattr(screensaver, "_run", fake_run)
    monkeypatch.setattr(screensaver, "_loginctl_lock", lambda: calls.append(["loginctl"]) or True)

    assert screensaver.lock() == "loginctl lock-session"
    assert ["loginctl"] in calls
