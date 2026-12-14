import importlib.util
import sys
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "latch_admin", Path(__file__).resolve().parents[1] / "latch-admin.py"
)
latch_admin = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
# dataclasses look the module up by name while the file runs.
sys.modules[SPEC.name] = latch_admin
SPEC.loader.exec_module(latch_admin)

ASKPASS = "/usr/local/bin/latch-askpass"
SUDO = "/usr/bin/sudo"


class Fake:
    """One stand-in for each part the handler touches."""

    def __init__(
        self,
        procs=None,
        peer=1000,
        uid=1000,
        owner=(0, 0o755),
        store=None,
        reply=None,
        secret="hunter2",
    ):
        self.procs = procs or {}
        self.peer_value = peer
        self.uid = uid
        self.owner_value = owner
        self.store = Path(store) if store else Path("/nonexistent/latch-admin.cred")
        self.reply = reply if reply is not None else {"decision": "allow"}
        self.secret = secret
        self.asked = None

    def ask(self, payload):
        self.asked = payload
        return self.reply

    def decrypt(self):
        return self.secret

    def deps(self):
        return latch_admin.Deps(
            user="aljayz",
            askpass=ASKPASS,
            store=self.store,
            uid=self.uid,
            proc=lambda pid: self.procs.get(pid),
            peer=lambda: self.peer_value,
            owner=lambda: self.owner_value,
            ask=self.ask,
            decrypt=self.decrypt,
        )


def good_procs(argv=None, cwd="/home/aljayz/project"):
    askpass = latch_admin.Proc(exe=ASKPASS, ppid=4821, argv=["latch-askpass", "prompt"], cwd=cwd)
    sudo = latch_admin.Proc(exe=SUDO, ppid=1, argv=argv or ["sudo", "apt", "upgrade"], cwd=cwd)
    return {900: askpass, 4821: sudo}


def ask(fake, pid=900):
    return latch_admin.handle({"action": "askpass", "pid": pid}, fake.deps())


def test_an_allow_returns_the_password(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    fake = Fake(procs=good_procs(), store=str(store))

    reply = ask(fake)

    assert reply == {"ok": True, "password": "hunter2"}
    # The command comes from sudo's own /proc entry, never from the askpass client.
    assert fake.asked["argv"] == ["sudo", "apt", "upgrade"]
    assert fake.asked["cwd"] == "/home/aljayz/project"
    assert fake.asked["store"] is True
    assert fake.asked["sudoPid"] == 4821


def test_a_deny_returns_no_password(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    fake = Fake(procs=good_procs(), store=str(store), reply={"decision": "deny"})

    reply = ask(fake)

    assert reply == {"ok": False, "code": "deny"}
    assert "password" not in reply


def test_another_user_may_not_ask(tmp_path):
    fake = Fake(procs=good_procs(), peer=1001)

    assert ask(fake) == {"ok": False, "code": "forbidden"}
    assert fake.asked is None


def test_the_caller_must_be_our_askpass(tmp_path):
    procs = good_procs()
    procs[900] = latch_admin.Proc(exe="/bin/bash", ppid=4821, argv=["bash"], cwd="/home")
    fake = Fake(procs=procs)

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_the_parent_must_be_sudo(tmp_path):
    procs = good_procs()
    procs[4821] = latch_admin.Proc(exe="/bin/bash", ppid=1, argv=["bash"], cwd="/home/aljayz")
    fake = Fake(procs=procs)

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_writable_askpass_file_is_refused():
    fake = Fake(procs=good_procs(), owner=(1000, 0o755))

    assert ask(fake) == {"ok": False, "code": "not-sudo"}

    writable = Fake(procs=good_procs(), owner=(0, 0o775))
    assert ask(writable) == {"ok": False, "code": "not-sudo"}


def test_an_unknown_pid_is_refused():
    fake = Fake(procs={})

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_bad_request_is_refused():
    fake = Fake(procs=good_procs())

    assert latch_admin.handle({"action": "login", "pid": 900}, fake.deps())["code"] == "not-sudo"
    assert latch_admin.handle({"action": "askpass"}, fake.deps())["code"] == "not-sudo"
    assert latch_admin.handle("nope", fake.deps())["code"] == "not-sudo"
    assert latch_admin.handle({"action": "askpass", "pid": -4}, fake.deps())["code"] == "not-sudo"
    assert latch_admin.handle({"action": "askpass", "pid": True}, fake.deps())["code"] == "not-sudo"


def test_a_missing_store_answers_no_store(tmp_path):
    fake = Fake(procs=good_procs(), store=str(tmp_path / "missing.cred"))

    assert ask(fake) == {"ok": False, "code": "no-store"}
    assert fake.asked["store"] is False


def test_a_broken_decrypt_answers_no_store(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    fake = Fake(procs=good_procs(), store=str(store), secret=None)

    assert ask(fake) == {"ok": False, "code": "no-store"}


def test_a_long_command_is_refused(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    many = ["sudo"] + [f"a{n}" for n in range(70)]
    fake = Fake(procs=good_procs(argv=many), store=str(store))

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_command_outside_a_folder_is_refused(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    fake = Fake(procs=good_procs(cwd="relative"), store=str(store))

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_dead_daemon_answers_unavailable(tmp_path):
    store = tmp_path / "latch-admin.cred"
    store.write_text("sealed")
    fake = Fake(procs=good_procs(), store=str(store), reply={"decision": "unavailable"})

    assert ask(fake) == {"ok": False, "code": "unavailable"}
