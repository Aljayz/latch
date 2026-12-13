import json
import socket
import threading

import pytest

import app
import login

TOKEN = "test-token"


class FakeScreen:
    def __init__(self, session="none"):
        self.session = session
        self.locked = False

    def session_type(self):
        return self.session

    def query(self):
        return {"active": self.locked, "source": "logind"}

    def time(self):
        return 0

    def lock(self):
        self.locked = True
        return "logind"

    def unlock(self):
        self.locked = False
        return "logind"


class FakeHelper:
    def __init__(self, reply=None, status=None):
        self.reply = reply if reply is not None else {"ok": True}
        self.status_reply = (
            status if status is not None else {"ok": True, "greeter": True, "sessionType": "none"}
        )
        self.asked = "unset"

    def status(self):
        return self.status_reply

    def login(self, password):
        self.asked = password
        return self.reply


@pytest.fixture(autouse=True)
def login_on(monkeypatch):
    monkeypatch.setenv("LATCH_ALLOW_LOGIN", "1")


def service(tmp_path, helper=None, session="none", allow_login=True) -> app.HostService:
    return app.HostService(
        TOKEN,
        battery_reader=lambda: {"present": False},
        screen=FakeScreen(session),
        allow_unlock=True,
        allow_power=True,
        login_helper=helper or FakeHelper(),
        allow_login=allow_login,
    )


# -- Helper over a real Unix socket ---------------------------------------


def test_helper_reads_one_reply(tmp_path):
    path = tmp_path / "sock"
    seen = {}
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(path))
    server.listen(1)
    server.settimeout(5)

    def serve():
        try:
            conn, _ = server.accept()
        except OSError:
            return
        with conn:
            seen.update(json.loads(conn.makefile().readline()))
            conn.sendall(b'{"ok": true, "greeter": true}\n')

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        reply = login.Helper(str(path)).status()
    finally:
        thread.join(timeout=5)
        server.close()

    assert seen == {"action": "status"}
    assert reply["greeter"] is True


def test_helper_sends_the_password(tmp_path):
    path = tmp_path / "sock"
    seen = {}
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(path))
    server.listen(1)
    server.settimeout(5)

    def serve():
        try:
            conn, _ = server.accept()
        except OSError:
            return
        with conn:
            seen.update(json.loads(conn.makefile().readline()))
            conn.sendall(b'{"ok": true}\n')

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    try:
        login.Helper(str(path)).login("right")
    finally:
        thread.join(timeout=5)
        server.close()

    assert seen == {"action": "login", "password": "right"}


def test_helper_without_a_socket_raises(tmp_path):
    with pytest.raises(login.LoginError):
        login.Helper(str(tmp_path / "missing")).status()


# -- Attempts -------------------------------------------------------------


def test_attempts_block_after_the_limit():
    now = [0.0]
    attempts = login.Attempts(limit=3, window=600, clock=lambda: now[0])

    assert attempts.allow() is True
    for _ in range(3):
        attempts.fail()

    assert attempts.allow() is False
    assert attempts.left() == 0


def test_attempts_forget_old_failures():
    now = [0.0]
    attempts = login.Attempts(limit=3, window=600, clock=lambda: now[0])
    for _ in range(3):
        attempts.fail()

    now[0] = 601.0

    assert attempts.allow() is True


def test_attempts_reset_clears_the_count():
    attempts = login.Attempts()
    attempts.fail()
    attempts.fail()

    attempts.reset()

    assert attempts.left() == 3


# -- Routes ---------------------------------------------------------------


def test_login_accepts_a_password(tmp_path):
    service_instance = service(tmp_path)

    status, body = service_instance.login({"password": "x"})

    assert status == 200
    assert body["ok"] is True


def test_login_without_a_password_is_400(tmp_path):
    service_instance = service(tmp_path)

    status, body = service_instance.login({})

    assert status == 400
    assert body["code"] == "invalid"


def test_login_wrong_password_is_401_and_counts(tmp_path):
    helper = FakeHelper(reply={"ok": False, "code": "bad-password"})
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "wrong"})

    assert status == 401
    assert body["code"] == "bad-password"
    assert service_instance.attempts.left() == 2


class SilentHelper(FakeHelper):
    """The helper that types the password but never answers latchd."""

    def login(self, password):
        self.asked = password
        raise login.LoginError("the login helper sent nothing")


def test_a_silent_helper_with_a_new_session_is_success(tmp_path):
    """The greeter logged in, but the answer was lost. The session is the truth."""
    helper = SilentHelper(status={"ok": True, "greeter": False, "sessionType": "x11"})
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True


def test_a_silent_helper_without_a_session_is_503(tmp_path):
    service_instance = service(tmp_path, SilentHelper())

    status, body = service_instance.login({"password": "right"})

    assert status == 503
    assert body["code"] == "login-unavailable"


def test_a_confused_helper_with_a_new_session_is_success(tmp_path):
    """An answer we do not know, but the laptop is logged in: say so."""
    helper = FakeHelper(
        reply={"ok": False, "code": "not-ready"},
        status={"ok": True, "greeter": False, "sessionType": "x11"},
    )
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True


def test_a_wrong_password_stays_wrong_when_a_session_exists(tmp_path):
    helper = FakeHelper(
        reply={"ok": False, "code": "bad-password"},
        status={"ok": True, "greeter": False, "sessionType": "x11"},
    )
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "wrong"})

    assert status == 401
    assert body["code"] == "bad-password"


def test_login_rate_limited_after_three(tmp_path):
    helper = FakeHelper(reply={"ok": False, "code": "bad-password"})
    service_instance = service(tmp_path, helper)
    for _ in range(3):
        service_instance.login({"password": "wrong"})

    status, body = service_instance.login({"password": "wrong"})

    assert status == 429
    assert body["code"] == "rate-limited"


def test_login_at_the_greeter_is_200(tmp_path):
    service_instance = service(tmp_path)

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True
    assert "offerPasskey" not in body


def test_login_not_at_the_greeter_is_409(tmp_path):
    service_instance = service(tmp_path, FakeHelper(reply={"ok": False, "code": "no-greeter"}))

    status, body = service_instance.login({"password": "right"})

    assert status == 409
    assert body["code"] == "no-greeter"


def test_login_when_turned_off_is_403(tmp_path):
    service_instance = service(tmp_path, allow_login=False)

    status, body = service_instance.login({"password": "right"})

    assert status == 403
    assert body["code"] == "login-disabled"


def test_status_carries_the_login_block(tmp_path):
    service_instance = service(tmp_path, FakeHelper())

    _status, body = service_instance.status()

    assert body["login"]["greeter"] is True
    assert body["login"]["attemptsLeft"] == 3
    assert "passkeys" not in body["login"]


def test_health_carries_login_supported(tmp_path):
    service_instance = service(tmp_path, session="x11")

    _status, body = service_instance.health()

    assert body["loginSupported"] is True


def test_the_passkey_routes_are_gone():
    """The app logs in with a password on the phone, so the host keeps no passkey."""
    source = (app.__file__ or "").replace(".pyc", ".py")
    with open(source, encoding="utf-8") as handle:
        assert "passkey" not in handle.read().lower()
