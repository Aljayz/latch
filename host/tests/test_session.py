import session


LIST = "c2 1000 aljayz seat0 tty7 -\n"
SHOW = "Type=x11\nActive=yes\nState=active\nLockedHint=no\n"


def fake_loginctl(monkeypatch, list_out=LIST, show_out=SHOW, fail=None):
    calls = []

    def fake(*args):
        calls.append(args)
        if fail:
            return fail
        if args and args[0] == "list-sessions":
            return list_out
        if args and args[0] == "show-session":
            return show_out
        return ""

    monkeypatch.setattr(session, "_loginctl", fake)
    return calls


def test_find_parses_list_and_show(monkeypatch):
    fake_loginctl(monkeypatch)
    session.clear()

    found = session.find()

    assert found is not None
    assert found["id"] == "c2"
    assert found["type"] == "x11"
    assert found["state"] == "active"
    assert found["locked"] is None


def test_locked_hint_is_true(monkeypatch):
    fake_loginctl(monkeypatch, show_out="Type=x11\nActive=yes\nState=active\nLockedHint=yes\n")
    session.clear()

    assert session.find()["locked"] is True


def test_find_returns_none_with_no_session(monkeypatch):
    fake_loginctl(monkeypatch, list_out="")
    session.clear()

    assert session.find() is None
    assert session.type() == "none"


def test_find_skips_other_users(monkeypatch):
    fake_loginctl(monkeypatch, list_out="c3 1001 someone seat0 tty8 -\n")
    session.clear()

    assert session.find() is None


def test_find_skips_a_short_line(monkeypatch):
    fake_loginctl(monkeypatch, list_out="c2 1000\n")
    session.clear()

    assert session.find() is None


def test_find_ignores_loginctl_failure(monkeypatch):
    fake_loginctl(monkeypatch, fail=None)
    monkeypatch.setattr(session, "_loginctl", lambda *args: None)
    session.clear()

    assert session.find() is None


def test_find_skips_inactive_session(monkeypatch):
    fake_loginctl(monkeypatch, show_out="Type=x11\nActive=no\nState=online\n")
    session.clear()

    assert session.find() is None


def test_lock_uses_the_session_id(monkeypatch):
    calls = fake_loginctl(monkeypatch)

    assert session.lock("c2") is True
    assert ("lock-session", "c2") in calls


def test_unlock_reports_failure(monkeypatch):
    monkeypatch.setattr(session, "_loginctl", lambda *args: None)

    assert session.unlock("c2") is False


def test_find_caches_for_a_moment(monkeypatch):
    calls = fake_loginctl(monkeypatch)
    session.clear()

    session.find()
    session.find()

    assert len([c for c in calls if c[0] == "list-sessions"]) == 1


def test_clear_drops_the_cache(monkeypatch):
    calls = fake_loginctl(monkeypatch)
    session.clear()

    session.find()
    session.clear()
    session.find()

    assert len([c for c in calls if c[0] == "list-sessions"]) == 2
