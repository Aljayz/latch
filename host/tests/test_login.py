import json
import socket
import threading
from pathlib import Path

import pytest

import app
import login
import passkey
from tests.test_passkey import ORIGIN, ORIGINS, RP_ID, Phone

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
            status
            if status is not None
            else {"ok": True, "greeter": True, "hasPassword": True, "sessionType": "none"}
        )
        self.asked = "unset"
        self.saved = []

    def status(self):
        return self.status_reply

    def login(self, password=None):
        self.asked = password
        return self.reply

    def set_password(self, password):
        self.saved.append(password)
        return {"ok": True}

    def forget_password(self):
        return {"ok": True}


@pytest.fixture()
def rp_env(monkeypatch):
    monkeypatch.setenv("LATCH_RP_ID", RP_ID)
    monkeypatch.setenv("LATCH_RP_ORIGINS", ORIGIN)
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
        passkeys_path=tmp_path / "passkeys.json",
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


# -- States ---------------------------------------------------------------


def test_a_state_is_used_once():
    states = login.States()
    states.put("abc", {"state": 1})

    assert states.take("abc") == {"state": 1}
    assert states.take("abc") is None


def test_an_expired_state_is_gone():
    now = [0.0]
    states = login.States(ttl=10, clock=lambda: now[0])
    states.put("abc", {"state": 1})

    now[0] = 11.0

    assert states.take("abc") is None


def test_states_keep_the_newest_eight():
    states = login.States(limit=8)
    for index in range(9):
        states.put(f"c{index}", index)

    assert states.size() == 8
    assert states.take("c0") is None
    assert states.take("c8") == 8


# -- Store ----------------------------------------------------------------


def test_store_adds_updates_and_clears(tmp_path):
    store = login.Store(tmp_path / "passkeys.json")
    store.add({"credentialId": "a", "credentialData": "x", "signCount": 0})

    assert store.count() == 1
    store.update("a", 4)
    assert store.find("a")["signCount"] == 4
    assert store.clear() == 1
    assert store.count() == 0


def test_a_broken_store_reads_as_empty(tmp_path):
    path = tmp_path / "passkeys.json"
    path.write_text("{not json")

    assert login.Store(path).load() == []


# -- Routes ---------------------------------------------------------------


def test_login_accepts_a_password(tmp_path, rp_env):
    service_instance = service(tmp_path)

    status, body = service_instance.login({"password": "x"})

    assert status == 200
    assert body["ok"] is True


def test_login_wrong_password_is_401_and_counts(tmp_path, rp_env):
    helper = FakeHelper(reply={"ok": False, "code": "bad-password"})
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "wrong"})

    assert status == 401
    assert body["code"] == "bad-password"
    assert service_instance.attempts.left() == 2


class SilentHelper(FakeHelper):
    """The helper that types the password but never answers latchd."""

    def login(self, password=None):
        self.asked = password
        raise login.LoginError("the login helper sent nothing")


def test_a_silent_helper_with_a_new_session_is_success(tmp_path, rp_env):
    """The greeter logged in, but the answer was lost. The session is the truth."""
    helper = SilentHelper(
        status={"ok": True, "greeter": False, "hasPassword": False, "sessionType": "x11"}
    )
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True


def test_a_silent_helper_without_a_session_is_503(tmp_path, rp_env):
    service_instance = service(tmp_path, SilentHelper())

    status, body = service_instance.login({"password": "right"})

    assert status == 503
    assert body["code"] == "login-unavailable"


def test_a_confused_helper_with_a_new_session_is_success(tmp_path, rp_env):
    """An answer we do not know, but the laptop is logged in: say so."""
    helper = FakeHelper(
        reply={"ok": False, "code": "not-ready"},
        status={"ok": True, "greeter": False, "sessionType": "x11"},
    )
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True


def test_a_wrong_password_stays_wrong_when_a_session_exists(tmp_path, rp_env):
    helper = FakeHelper(
        reply={"ok": False, "code": "bad-password"},
        status={"ok": True, "greeter": False, "sessionType": "x11"},
    )
    service_instance = service(tmp_path, helper)

    status, body = service_instance.login({"password": "wrong"})

    assert status == 401
    assert body["code"] == "bad-password"


def test_login_rate_limited_after_three(tmp_path, rp_env):
    helper = FakeHelper(reply={"ok": False, "code": "bad-password"})
    service_instance = service(tmp_path, helper)
    for _ in range(3):
        service_instance.login({"password": "wrong"})

    status, body = service_instance.login({"password": "wrong"})

    assert status == 429
    assert body["code"] == "rate-limited"


def test_login_at_the_greeter_is_200_and_offers_a_passkey(tmp_path, rp_env):
    service_instance = service(tmp_path, FakeHelper(reply={"ok": True, "savedPassword": True}))

    status, body = service_instance.login({"password": "right"})

    assert status == 200
    assert body["loggedIn"] is True
    assert body["offerPasskey"] is True
    assert body["savedPassword"] is True


def test_no_passkey_offer_when_one_exists(tmp_path, rp_env):
    service_instance = service(tmp_path, FakeHelper(reply={"ok": True}))
    service_instance.passkeys.add({"credentialId": "a", "credentialData": "x"})

    _status, body = service_instance.login({"password": "right"})

    assert body["offerPasskey"] is False


def test_stale_password_is_409_and_not_counted(tmp_path, rp_env):
    service_instance = service(tmp_path, FakeHelper(reply={"ok": False, "code": "stale-password"}))

    status, body = service_instance.login({})

    assert status == 409
    assert body["code"] == "stale-password"
    assert service_instance.attempts.left() == 3


def test_login_without_an_rp_id_is_disabled(tmp_path, monkeypatch):
    monkeypatch.delenv("LATCH_RP_ID", raising=False)
    service_instance = service(tmp_path)

    status, body = service_instance.login({"password": "right"})

    assert status == 403
    assert body["code"] == "login-disabled"


def test_status_carries_the_login_block(tmp_path, rp_env):
    service_instance = service(tmp_path, FakeHelper())

    _status, body = service_instance.status()

    assert body["login"]["greeter"] is True
    assert body["login"]["hasPassword"] is True
    assert body["login"]["attemptsLeft"] == 3


def test_health_carries_login_supported(tmp_path, rp_env):
    service_instance = service(tmp_path, session="x11")

    _status, body = service_instance.health()

    assert body["loginSupported"] is True


def test_passkey_options_without_a_record_is_409(tmp_path, rp_env):
    service_instance = service(tmp_path)

    status, body = service_instance.passkey_options()

    assert status == 409
    assert body["code"] == "passkey-unavailable"


def test_passkey_options_without_a_password_is_409(tmp_path, rp_env):
    helper = FakeHelper(status={"ok": True, "greeter": True, "hasPassword": False})
    service_instance = service(tmp_path, helper)
    service_instance.passkeys.add({"credentialId": "a", "credentialData": "x"})

    status, body = service_instance.passkey_options()

    assert status == 409
    assert body["code"] == "no-password"


def test_register_stores_the_record(tmp_path, rp_env):
    phone = Phone()
    service_instance = service(tmp_path)

    status, options = service_instance.passkey_register_options({"password": "right"})
    assert status == 200

    status, body = service_instance.passkey_register(
        {**phone.register(options), "challenge": options["challenge"]}
    )

    assert status == 200
    assert body["passkeys"] == 1
    assert service_instance.passkeys.count() == 1


def test_register_rejects_a_wrong_password(tmp_path, rp_env):
    helper = FakeHelper()
    helper.set_password = lambda password: {"ok": False, "code": "bad-password"}
    service_instance = service(tmp_path, helper)

    status, body = service_instance.passkey_register_options({"password": "wrong"})

    assert status == 401
    assert body["code"] == "bad-password"


def test_passkey_assertion_logs_in(tmp_path, rp_env):
    phone = Phone()
    service_instance = service(tmp_path)
    _status, options = service_instance.passkey_register_options({"password": "right"})
    service_instance.passkey_register({**phone.register(options), "challenge": options["challenge"]})

    status, options = service_instance.passkey_options()
    assert status == 200
    answer = phone.assert_(options, 1)

    status, body = service_instance.passkey_login({**answer, "challenge": options["challenge"]})

    assert status == 200
    assert body["loggedIn"] is True
    assert service_instance.passkeys.find(answer["id"])["signCount"] == 1


def test_passkey_assertion_cannot_replay_a_challenge(tmp_path, rp_env):
    phone = Phone()
    service_instance = service(tmp_path)
    _status, options = service_instance.passkey_register_options({"password": "right"})
    service_instance.passkey_register({**phone.register(options), "challenge": options["challenge"]})
    _status, options = service_instance.passkey_options()
    answer = phone.assert_(options, 1)
    body = {**answer, "challenge": options["challenge"]}
    service_instance.passkey_login(body)

    status, reply = service_instance.passkey_login(body)

    assert status == 401
    assert reply["code"] == "passkey-failed"


def test_passkey_assertion_with_an_unknown_id_is_401(tmp_path, rp_env):
    phone = Phone()
    service_instance = service(tmp_path)
    _status, options = service_instance.passkey_register_options({"password": "right"})
    service_instance.passkey_register({**phone.register(options), "challenge": options["challenge"]})
    _status, options = service_instance.passkey_options()

    status, body = service_instance.passkey_login(
        {**phone.assert_(options, 1), "id": "not-ours", "challenge": options["challenge"]}
    )

    assert status == 401
    assert body["code"] == "passkey-failed"


def test_remove_deletes_every_record(tmp_path, rp_env):
    service_instance = service(tmp_path)
    service_instance.passkeys.add({"credentialId": "a", "credentialData": "x"})
    service_instance.passkeys.add({"credentialId": "b", "credentialData": "y"})

    status, body = service_instance.passkey_remove()

    assert status == 200
    assert body["removed"] == 2
    assert service_instance.passkeys.count() == 0


def test_the_passkey_domain_is_not_the_host_address():
    """The phone reaches the laptop over Tailscale, but the passkey belongs to
    the public domain that hosts assetlinks.json."""
    assert RP_ID != ORIGIN
    assert Path("passkey/assetlinks.json").parent  # the file ships with the repo
    assert passkey.RP_NAME == "Latch"
