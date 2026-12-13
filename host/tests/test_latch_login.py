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
    def __init__(self, correct="right", session="none"):
        self.correct = correct
        self.current = session
        self.typed = []
        self.cleared = []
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

    checkable = True

    def check(self, password):
        if not self.checkable:
            return None
        return password == self.correct


def deps(**kwargs):
    return FakeDeps(**kwargs)


def login(password, d):
    return latch_login.handle({"action": "login", "password": password}, d)


def test_status_reports_the_greeter():
    d = deps()

    reply = latch_login.handle({"action": "status"}, d)

    assert reply == {"ok": True, "greeter": True, "sessionType": "none"}


def test_status_with_a_session_reports_no_greeter():
    d = deps(session="x11")

    reply = latch_login.handle({"action": "status"}, d)

    assert reply["greeter"] is False


def test_a_right_password_logs_in():
    d = deps()

    reply = login("right", d)

    assert reply["ok"] is True
    assert d.typed == ["right"]


def test_a_wrong_password_is_refused():
    d = deps()
    d.session_after = "none"

    reply = login("wrong", d)

    assert reply["code"] == "bad-password"
    assert d.cleared == [5]


def test_a_timeout_with_a_right_password_keeps_no_blame():
    d = deps()
    d.session_after = "none"

    reply = login("right", d)

    assert reply["code"] == "timeout"


def test_an_unknown_hash_never_counts_as_a_wrong_password():
    d = deps()
    d.checkable = False
    d.session_after = "none"

    reply = login("right", d)

    assert reply["code"] == "timeout"


def test_login_refuses_without_a_greeter():
    d = deps(session="x11")

    reply = login("right", d)

    assert reply["code"] == "no-greeter"
    assert d.typed == []


def test_a_login_without_a_password_is_refused():
    reply = latch_login.handle({"action": "login"}, deps())

    assert reply["code"] == "not-ready"


def test_password_with_a_newline_is_rejected():
    d = deps()

    reply = login("two\nlines", d)

    assert reply["code"] == "not-ready"
    assert d.typed == []


def test_unknown_action_returns_not_ready():
    assert latch_login.handle({"action": "nope"}, deps())["code"] == "not-ready"


def test_the_old_password_store_actions_are_gone():
    assert latch_login.handle({"action": "set-password", "password": "x"}, deps())["code"] == (
        "not-ready"
    )
    assert latch_login.handle({"action": "forget-password"}, deps())["code"] == "not-ready"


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
