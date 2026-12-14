import importlib.util
import json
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
        reply=None,
    ):
        self.procs = procs or {}
        self.peer_value = peer
        self.uid = uid
        self.owner_value = owner
        self.reply = reply if reply is not None else {"decision": "allow", "password": "hunter2"}
        self.asked = None

    def ask(self, payload):
        self.asked = payload
        return self.reply

    def deps(self):
        return latch_admin.Deps(
            user="aljayz",
            askpass=ASKPASS,
            uid=self.uid,
            proc=lambda pid: self.procs.get(pid),
            peer=lambda: self.peer_value,
            owner=lambda: self.owner_value,
            ask=self.ask,
        )


def good_procs(argv=None, cwd="/home/aljayz/project"):
    askpass = latch_admin.Proc(exe=ASKPASS, ppid=4821, argv=["latch-askpass", "prompt"], cwd=cwd)
    sudo = latch_admin.Proc(exe=SUDO, ppid=1, argv=argv or ["sudo", "apt", "upgrade"], cwd=cwd)
    return {900: askpass, 4821: sudo}


def ask(fake, pid=900):
    return latch_admin.handle({"action": "askpass", "pid": pid}, fake.deps())


def test_the_daemon_gets_one_http_post():
    raw = latch_admin.http_request({"action": "request", "user": "aljayz"})
    head, _, body = raw.partition(b"\r\n\r\n")

    assert head.startswith(b"POST /admin/request HTTP/1.1\r\n")
    assert b"Content-Length: %d\r\n" % len(body) in head
    assert b"Connection: close" in head
    assert json.loads(body) == {"action": "request", "user": "aljayz"}


def test_the_reply_body_is_read_from_the_headers():
    raw = b"HTTP/1.1 200 OK\r\nContent-Length: 24\r\n\r\n{\"decision\": \"allow\"}"

    assert latch_admin.http_json(raw) == {"decision": "allow"}
    assert latch_admin.http_json(b"not a reply") == {}
    assert latch_admin.http_json(b"HTTP/1.1 400 Bad\r\n\r\n[]") == {}


def test_an_allow_returns_the_password(tmp_path):
    fake = Fake(procs=good_procs())

    reply = ask(fake)

    assert reply == {"ok": True, "password": "hunter2"}
    # The command comes from sudo's own /proc entry, never from the askpass client.
    assert fake.asked["argv"] == ["sudo", "apt", "upgrade"]
    assert fake.asked["cwd"] == "/home/aljayz/project"
    assert fake.asked["sudoPid"] == 4821


def test_a_deny_returns_no_password(tmp_path):
    fake = Fake(procs=good_procs(), reply={"decision": "deny"})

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


def test_a_script_run_by_its_interpreter_is_accepted(tmp_path):
    # sudo runs the shebang line, so /proc/<pid>/exe is python and the script
    # path sits in the command line.
    procs = good_procs()
    procs[900] = latch_admin.Proc(
        exe="/usr/bin/python3.12",
        ppid=4821,
        argv=["/usr/bin/python3.12", ASKPASS, "[sudo] password for aljayz:"],
        cwd="/home/aljayz/project",
    )
    fake = Fake(procs=procs)

    assert ask(fake) == {"ok": True, "password": "hunter2"}


def test_another_script_is_refused(tmp_path):
    procs = good_procs()
    procs[900] = latch_admin.Proc(
        exe="/usr/bin/python3.12",
        ppid=4821,
        argv=["/usr/bin/python3.12", "/tmp/other-script", "prompt"],
        cwd="/home/aljayz/project",
    )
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


def test_an_allow_without_a_password_answers_no_password(tmp_path):
    fake = Fake(procs=good_procs(), reply={"decision": "allow"})

    assert ask(fake) == {"ok": False, "code": "no-password"}


def test_a_broken_password_is_refused(tmp_path):
    for bad in ("", None, 42, "two\nlines", "x" * 2000):
        fake = Fake(procs=good_procs(), reply={"decision": "allow", "password": bad})

        assert ask(fake) == {"ok": False, "code": "no-password"}


def test_a_long_command_is_refused(tmp_path):
    many = ["sudo"] + [f"a{n}" for n in range(70)]
    fake = Fake(procs=good_procs(argv=many))

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_command_outside_a_folder_is_refused(tmp_path):
    fake = Fake(procs=good_procs(cwd="relative"))

    assert ask(fake) == {"ok": False, "code": "not-sudo"}


def test_a_dead_daemon_answers_unavailable(tmp_path):
    fake = Fake(procs=good_procs(), reply={"decision": "unavailable"})

    assert ask(fake) == {"ok": False, "code": "unavailable"}
