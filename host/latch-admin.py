#!/usr/bin/env python3
"""The root side of the sudo approval.

One JSON request on the socket, one JSON reply, then exit. This helper runs as
root because only root may read the stored password. It owns three checks the
askpass client cannot make:

1. The caller is the desktop user, and it really is our askpass program, and
   its parent is sudo. The command then comes from `/proc`, not from the client.
2. The phone decides. The request travels to the daemon, which waits for the
   phone and keeps the audit log.
3. Only after an allow does this helper decrypt the password, and it hands the
   value back for one use.

Built as a socket-activated template: `latch-admin.socket` hands one connection
to `latch-admin@.service`, so no root process waits around.
"""

from __future__ import annotations

import json
import logging
import os
import socket
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

USER = os.environ.get("LATCH_ADMIN_USER", "aljayz")
ASKPASS = os.environ.get("LATCH_ADMIN_ASKPASS", "/usr/local/bin/latch-askpass")
DAEMON_SOCKET = os.environ.get(
    "LATCH_ADMIN_DAEMON_SOCKET",
    str(Path.home() / ".local/state/latchd/admin.sock"),
)
SUDO_EXES = {"/usr/bin/sudo", "/usr/bin/sudoedit"}
PEER_STRUCT = struct.calcsize("3i")

MAX_ARGS = 64
MAX_BYTES = 4096
MAX_PASSWORD = 1024
ASK_TIMEOUT = 56.0


log = logging.getLogger("latch-admin")


@dataclass
class Proc:
    """What one process looks like from `/proc`."""

    exe: str
    ppid: int
    argv: list[str]
    cwd: str


def read_proc(pid: int) -> Proc | None:
    """Read the executable, parent, command and folder of one pid."""
    try:
        # A pid can end between these reads, so every one of them may fail.
        exe = os.path.realpath(f"/proc/{pid}/exe")
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    # Field 4 is the parent pid. The command name in field 2 can hold spaces
    # and brackets, so cut the line after its last ')'.
    tail = stat.rsplit(")", 1)[-1].split()
    if len(tail) < 2:
        return None
    try:
        ppid = int(tail[1])
        raw = Path(f"/proc/{pid}/cmdline").read_bytes()
        cwd = os.readlink(f"/proc/{pid}/cwd")
    except (OSError, ValueError):
        return None
    argv = [item.decode("utf-8", "replace") for item in raw.split(b"\0") if item]
    return Proc(exe=exe, ppid=ppid, argv=argv, cwd=cwd)


def peer_uid() -> int | None:
    """The uid of the process on the other end of the socket."""
    try:
        sock = socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM)
    except OSError:
        return None
    try:
        raw = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, PEER_STRUCT)
    except OSError:
        return None
    finally:
        sock.close()
    _pid, uid, _gid = struct.unpack("3i", raw)
    return uid


def user_uid(name: str) -> int | None:
    try:
        import pwd  # noqa: PLC0415 - only root needs this lookup

        return pwd.getpwnam(name).pw_uid
    except (KeyError, ImportError):
        return None


def askpass_owner() -> tuple[int, int] | None:
    """The owner and mode of the installed askpass program."""
    try:
        info = os.stat(ASKPASS)
    except OSError:
        return None
    return info.st_uid, info.st_mode


def http_request(payload: dict) -> bytes:
    """One HTTP request for the daemon's helper socket."""
    body = json.dumps(payload).encode()
    head = (
        "POST /admin/request HTTP/1.1\r\n"
        "Host: localhost\r\n"
        "Content-Type: application/json\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n"
        "\r\n"
    )
    return head.encode() + body


def http_json(raw: bytes) -> dict:
    """The JSON body of one HTTP reply, or an empty dict."""
    _, _, body = raw.partition(b"\r\n\r\n")
    try:
        reply = json.loads(body or b"{}")
    except ValueError:
        return {}
    return reply if isinstance(reply, dict) else {}


def ask_daemon(payload: dict) -> dict:
    """Send the request to the daemon and wait for the phone's answer."""
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(ASK_TIMEOUT)
    try:
        sock.connect(DAEMON_SOCKET)
        sock.sendall(http_request(payload))
        chunks = []
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            chunks.append(chunk)
    except OSError:
        return {"decision": "unavailable"}
    finally:
        sock.close()
    reply = http_json(b"".join(chunks))
    return reply or {"decision": "unavailable"}


@dataclass
class Deps:
    """Everything the handler touches, so a test can stand in for each part."""

    user: str = USER
    askpass: str = ASKPASS
    uid: int | None = None
    proc: Callable[[int], Proc | None] = field(default=read_proc)
    peer: Callable[[], int | None] = field(default=peer_uid)
    owner: Callable[[], tuple[int, int] | None] = field(default=askpass_owner)
    ask: Callable[[dict], dict] = field(default=ask_daemon)


def _same_file(one: str, other: str) -> bool:
    try:
        return os.path.realpath(one) == os.path.realpath(other)
    except OSError:  # pragma: no cover - defensive
        return False


def _runs_askpass(caller: Proc, askpass: str) -> bool:
    """True when this process is our askpass program.

    `latch-askpass` is a Python script with a shebang, so sudo starts the
    interpreter and `/proc/<pid>/exe` is that interpreter. The script path is
    then the second word of the command line.
    """
    if _same_file(caller.exe, askpass):
        return True
    if len(caller.argv) < 2:
        return False
    script = caller.argv[1]
    if not script.startswith("/"):
        script = os.path.join(caller.cwd, script)
    return _same_file(script, askpass)


def handle(request: object, deps: Deps | None = None) -> dict:
    """Answer one request. Never raises for bad input."""
    deps = deps or Deps()
    if not isinstance(request, dict) or request.get("action") != "askpass":
        return {"ok": False, "code": "not-sudo"}
    pid = request.get("pid")
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return {"ok": False, "code": "not-sudo"}

    # 1. The caller must be the desktop user.
    expected = deps.uid if deps.uid is not None else user_uid(deps.user)
    if expected is None or deps.peer() != expected:
        return {"ok": False, "code": "forbidden"}

    # 2. Our own program must be the one sudo started, and only root may write it.
    owner = deps.owner()
    if owner is None or owner[0] != 0 or owner[1] & 0o022:
        return {"ok": False, "code": "not-sudo"}

    caller = deps.proc(pid)
    if caller is None or not _runs_askpass(caller, deps.askpass):
        return {"ok": False, "code": "not-sudo"}

    # 3. That program is a child of sudo, and sudo holds the real command.
    parent = deps.proc(caller.ppid)
    if parent is None or parent.exe not in SUDO_EXES:
        return {"ok": False, "code": "not-sudo"}
    if not parent.argv or len(parent.argv) > MAX_ARGS or not parent.cwd.startswith("/"):
        return {"ok": False, "code": "not-sudo"}
    total = len(parent.cwd.encode()) + sum(len(arg.encode()) for arg in parent.argv)
    if total > MAX_BYTES:
        return {"ok": False, "code": "not-sudo"}

    reply = deps.ask(
        {
            "action": "request",
            "user": deps.user,
            "argv": parent.argv,
            "cwd": parent.cwd,
            "sudoPid": caller.ppid,
        }
    )
    decision = reply.get("decision") if isinstance(reply, dict) else None
    if decision != "allow":
        return {"ok": False, "code": str(decision or "unavailable")}

    # The phone sent the password with its allow. Keep it in memory only.
    password = reply.get("password") if isinstance(reply, dict) else None
    if not usable(password):
        return {"ok": False, "code": "no-password"}
    return {"ok": True, "password": password}


def usable(password: object) -> bool:
    """A password sudo will accept on its input line."""
    if not isinstance(password, str) or not password:
        return False
    if len(password.encode("utf-8", "replace")) > MAX_PASSWORD:
        return False
    return "\n" not in password and "\r" not in password


def main() -> int:
    logging.basicConfig(
        level=logging.INFO, stream=sys.stderr, format="latch-admin: %(message)s"
    )
    line = sys.stdin.readline()
    try:
        request = json.loads(line or "{}")
    except ValueError:
        request = {}
    try:
        reply = handle(request)
    except Exception:
        # Always answer: a crash reads on the other side as silence.
        log.exception("the request failed")
        reply = {"ok": False, "code": "unavailable"}
    log.info("answer: %s", reply.get("code") or "ok")
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
