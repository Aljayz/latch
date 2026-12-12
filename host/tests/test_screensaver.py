import pytest

import screensaver

X11 = {"id": "c2", "type": "x11", "active": True, "state": "active", "locked": None}


def with_session(monkeypatch, found=None):
    found = X11 if found is None else found
    monkeypatch.setattr(screensaver.session, "find", lambda refresh=False: found)


def test_query_active(monkeypatch):
    with_session(monkeypatch)
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "The screensaver is active")

    state = screensaver.query()

    assert state["active"] is True
    assert state["unknown"] is False


def test_query_inactive(monkeypatch):
    with_session(monkeypatch)
    monkeypatch.setattr(
        screensaver, "_run", lambda args, timeout=None: "The screensaver is inactive"
    )

    assert screensaver.query()["active"] is False


def test_query_trusts_the_lock_hint_without_x(monkeypatch):
    with_session(monkeypatch, dict(X11, locked=True))

    def no_x(args, timeout=None):
        raise screensaver.ScreensaverError("Can't connect to screensaver!")

    monkeypatch.setattr(screensaver, "_run", no_x)

    state = screensaver.query()

    assert state["active"] is True
    assert state["source"] == "logind"


def test_query_is_unknown_without_a_session(monkeypatch):
    with_session(monkeypatch, found=False)

    state = screensaver.query()

    assert state["active"] is None
    assert state["unknown"] is True
    assert state["source"] == "none"


def test_query_is_unknown_in_wayland(monkeypatch):
    with_session(monkeypatch, {"id": "c2", "type": "wayland", "locked": None})

    assert screensaver.query()["active"] is None
    assert screensaver.query()["source"] == "wayland"


def test_query_is_unknown_when_x_does_not_answer(monkeypatch):
    with_session(monkeypatch)

    def no_x(args, timeout=None):
        raise screensaver.ScreensaverError("Can't connect to screensaver!")

    monkeypatch.setattr(screensaver, "_run", no_x)

    state = screensaver.query()

    assert state["active"] is None
    assert state["unknown"] is True


def test_time_reads_seconds(monkeypatch):
    with_session(monkeypatch)
    monkeypatch.setattr(
        screensaver,
        "_run",
        lambda args, timeout=None: "The screensaver has been active for 92 seconds",
    )

    assert screensaver.time() == 92


def test_time_needs_a_session(monkeypatch):
    with_session(monkeypatch, found=False)

    with pytest.raises(screensaver.ScreensaverError) as err:
        screensaver.time()

    assert err.value.code == "no-session"


def test_run_rejects_wayland_sessions(monkeypatch):
    with_session(monkeypatch, {"id": "c2", "type": "wayland", "locked": None})

    with pytest.raises(screensaver.ScreensaverError) as err:
        screensaver._run(["--query"])

    assert err.value.code == "wayland"


def test_run_maps_dbus_failure(monkeypatch):
    with_session(monkeypatch)

    class Proc:
        returncode = 1
        stdout = ""
        stderr = "Can't connect to screensaver!"

    monkeypatch.setattr(screensaver.subprocess, "run", lambda *a, **k: Proc())

    with pytest.raises(screensaver.ScreensaverError) as err:
        screensaver._run(["--lock"])

    assert err.value.code == "screensaver"


def test_lock_uses_logind_first(monkeypatch):
    with_session(monkeypatch)
    calls = []
    monkeypatch.setattr(screensaver.session, "lock", lambda sid: calls.append(sid) or True)
    monkeypatch.setattr(screensaver, "_x_state", lambda: None)

    assert screensaver.lock() == "loginctl lock-session"
    assert calls == ["c2"]


def test_lock_falls_back_to_cinnamon(monkeypatch):
    with_session(monkeypatch)
    monkeypatch.setattr(screensaver.session, "lock", lambda sid: False)
    states = iter([True, True])
    monkeypatch.setattr(screensaver, "_x_state", lambda: next(states, True))
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "Screen locked")

    assert screensaver.lock() == "cinnamon-screensaver-command --lock"


def test_lock_needs_a_session(monkeypatch):
    with_session(monkeypatch, found=False)

    with pytest.raises(screensaver.ScreensaverError) as err:
        screensaver.lock()

    assert err.value.code == "no-session"


def test_unlock_skips_when_already_unlocked(monkeypatch):
    with_session(monkeypatch)
    calls = []
    monkeypatch.setattr(screensaver, "_x_state", lambda: False)
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: calls.append(args) or "")

    assert screensaver.unlock() == "already-unlocked"
    assert calls == []


def test_unlock_uses_logind(monkeypatch):
    with_session(monkeypatch)
    calls = []
    monkeypatch.setattr(screensaver.session, "unlock", lambda sid: calls.append(sid) or True)
    states = iter([True, False])
    monkeypatch.setattr(screensaver, "_x_state", lambda: next(states, False))

    assert screensaver.unlock() == "loginctl unlock-session"
    assert calls == ["c2"]


def test_unlock_uses_deactivate_when_logind_fails(monkeypatch):
    with_session(monkeypatch)
    calls = []
    monkeypatch.setattr(screensaver.session, "unlock", lambda sid: False)
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: calls.append(args) or "")
    states = iter([True, False])
    monkeypatch.setattr(screensaver, "_x_state", lambda: next(states, False))

    assert screensaver.unlock() == "cinnamon-screensaver-command --deactivate"
    assert calls == [["--deactivate"]]


def test_unlock_fails_when_still_locked(monkeypatch):
    with_session(monkeypatch)
    monkeypatch.setattr(screensaver.session, "unlock", lambda sid: True)
    monkeypatch.setattr(screensaver, "_run", lambda args, timeout=None: "")
    monkeypatch.setattr(screensaver, "_x_state", lambda: True)

    with pytest.raises(screensaver.ScreensaverError):
        screensaver.unlock()
