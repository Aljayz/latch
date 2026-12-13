import importlib.util
import sys
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "latch_login", Path(__file__).resolve().parents[1] / "latch-login.py"
)
latch_login = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
# dataclasses look the module up by name while the file runs.
sys.modules[SPEC.name] = latch_login
SPEC.loader.exec_module(latch_login)


class FakeDeps:
    def __init__(self, password="right", correct="right", session="none"):
        self.stored = password
        self.correct = correct
        self.current = session
        self.typed = []
        self.cleared = []
        self.saved = []
        self.forgot = 0
        self.session_after = "x11"

    def session(self):
        return self.current

    def type_it(self, password):
        self.typed.append(password)
        self.current = self.session_after

    def wait(self):
        return self.current != "none"

    def clear(self, length):
        self.cleared.append(length)

    def read(self):
        return self.stored

    def write(self, password):
        self.saved.append(password)
        self.stored = password
        return True

    def forget(self):
        self.forgot += 1
        self.stored = None

    checkable = True

    def check(self, password):
        if not self.checkable:
            return None
        return password == self.correct


def deps(**kwargs):
    return FakeDeps(**kwargs)


def login(password, d):
    body = {"action": "login"}
    if password is not None:
        body["password"] = password
    return latch_login.handle(body, d)


def test_status_reports_greeter_and_store():
    d = deps(password="right")

    reply = latch_login.handle({"action": "status"}, d)

    assert reply == {"ok": True, "greeter": True, "hasPassword": True, "sessionType": "none"}


def test_status_reports_a_missing_store():
    d = deps(password=None)

    reply = latch_login.handle({"action": "status"}, d)

    assert reply["hasPassword"] is False


def test_login_uses_the_stored_password():
    d = deps(password="secret")

    reply = login(None, d)

    assert reply["ok"] is True
    assert d.typed == ["secret"]
    assert d.saved == []


def test_login_with_a_wrong_password_types_nothing():
    d = deps(password="old")
    d.type_it = lambda password: (_ for _ in ()).throw(RuntimeError("no display"))

    reply = login(None, d)

    assert reply["code"] == "timeout"
    assert d.forgot == 0


def test_login_refuses_without_a_greeter():
    d = deps(session="x11")

    reply = login("right", d)

    assert reply["code"] == "no-greeter"
    assert d.typed == []


def test_login_clears_the_field_after_a_timeout():
    d = deps(password="right")
    d.session_after = "none"

    reply = login("right", d)

    assert reply["code"] == "timeout"
    assert d.cleared == [5]


def test_stored_password_rejected_by_the_account_is_stale():
    d = deps(password="old", correct="new")
    d.session_after = "none"

    reply = login(None, d)

    assert reply["code"] == "stale-password"
    assert d.forgot == 1
    assert d.cleared == [3]


def test_stored_password_still_right_keeps_the_store():
    d = deps(password="right", correct="right")
    d.session_after = "none"

    reply = login(None, d)

    assert reply["code"] == "timeout"
    assert d.forgot == 0


def test_an_unknown_hash_keeps_the_store():
    d = deps(password="right")
    d.checkable = False
    d.session_after = "none"

    reply = login(None, d)

    assert reply["code"] == "timeout"
    assert d.forgot == 0


def test_set_password_without_a_checkable_hash_is_not_ready():
    d = deps()
    d.checkable = False

    reply = latch_login.handle({"action": "set-password", "password": "right"}, d)

    assert reply["code"] == "not-ready"
    assert d.saved == []


def test_typed_password_is_saved_only_after_the_session():
    d = deps(password=None, correct="new")

    reply = login("new", d)

    assert reply["ok"] is True
    assert d.saved == ["new"]
    assert reply["savedPassword"] is True


def test_typed_password_that_fails_the_greeter_is_not_saved():
    d = deps(password=None, correct="new")
    d.session_after = "none"

    reply = login("new", d)

    assert reply["code"] == "timeout"
    assert d.saved == []


def test_set_password_checks_the_account_first():
    d = deps(correct="right")

    reply = latch_login.handle({"action": "set-password", "password": "wrong"}, d)

    assert reply["code"] == "bad-password"
    assert d.saved == []


def test_password_with_a_newline_is_rejected():
    d = deps()

    reply = login("two\nlines", d)

    assert reply["code"] == "not-ready"
    assert d.typed == []


def test_forget_password_clears_the_store():
    d = deps(password="right")

    reply = latch_login.handle({"action": "forget-password"}, d)

    assert reply == {"ok": True}
    assert d.forgot == 1


def test_unknown_action_returns_not_ready():
    assert latch_login.handle({"action": "nope"}, deps())["code"] == "not-ready"


def test_bad_json_returns_not_ready():
    assert latch_login.handle({}, deps())["code"] == "not-ready"


@pytest.mark.parametrize(
    "value",
    ["", "x" * 257, None, 5, "line\nbreak", "carriage\rreturn"],
)
def test_valid_password_policy(value):
    assert latch_login.valid_password(value) is False


def test_valid_password_policy_accepts_an_ordinary_password():
    assert latch_login.valid_password("correct horse $tapl3 #") is True
