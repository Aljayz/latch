#!/usr/bin/env python3
"""The root side of the Latch login.

One JSON request on the socket, one JSON reply, then exit. It owns the three
things the daemon cannot do as your user:

1. Check the Linux password against `/etc/shadow`.
2. Keep the password in `systemd-creds`, bound to this machine.
3. Type it into the LightDM greeter with `xdotool`, then wait for the session.

The password never goes in `argv`, a log line, or a reply.

Built as a socket-activated template: `latch-login.socket` hands one connection
to `latch-login@.service`, so no root process waits around.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import warnings
from dataclasses import dataclass
from pathlib import Path
import logging
from typing import Callable

warnings.filterwarnings("ignore", category=DeprecationWarning)

USER = os.environ.get("LATCH_LOGIN_USER", "aljayz")
STORE = Path(os.environ.get("LATCH_LOGIN_STORE", "/var/lib/latch-login/password.cred"))
DISPLAY = os.environ.get("LATCH_LOGIN_DISPLAY", ":0")
XAUTHORITY = os.environ.get("LATCH_LOGIN_XAUTHORITY", "/run/lightdm/root/:0")
XDOTOOL = os.environ.get("LATCH_LOGIN_XDOTOOL", "xdotool")
LOGINCTL = os.environ.get("LATCH_LOGIN_LOGINCTL", "loginctl")
SHADOW = Path(os.environ.get("LATCH_LOGIN_SHADOW", "/etc/shadow"))

MAX_PASSWORD = 256
TYPE_TIMEOUT = 15
WAIT_SECONDS = 20.0
POLL_SECONDS = 0.5
COMMAND_TIMEOUT = 4

log = logging.getLogger("latch-login")


# --------------------------------------------------------------------------
# Small helpers
# --------------------------------------------------------------------------


def run(args: list[str], timeout: float = COMMAND_TIMEOUT, env: dict | None = None) -> str:
    """Run one command with a timeout. Empty text when it fails."""
    try:
        proc = subprocess.run(
            args, capture_output=True, text=True, timeout=timeout, check=False, env=env
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return ""
    if proc.returncode != 0:
        return ""
    return proc.stdout


def valid_password(password: object) -> bool:
    """A password we are willing to type: text, not empty, one line, not huge."""
    if not isinstance(password, str):
        return False
    if not password or len(password.encode()) > MAX_PASSWORD:
        return False
    return "\n" not in password and "\r" not in password


def shadow_hash(user: str = USER) -> str:
    """The stored hash for a user, or an empty string when it is not usable."""
    try:
        lines = SHADOW.read_text().splitlines()
    except OSError:
        return ""
    for line in lines:
        fields = line.split(":")
        if len(fields) > 1 and fields[0] == user:
            stored = fields[1]
            if not stored or stored.startswith("!") or stored in {"*", "x", "!!"}:
                return ""
            return stored
    return ""


def check_password(password: str) -> bool | None:
    """True when right, False when wrong, None when this hash cannot be checked.

    None matters: a hash format the C library does not know must never be
    reported as a wrong password, or a correct one would be thrown away.
    """
    stored = shadow_hash()
    if not stored:
        return None
    try:
        import crypt  # noqa: PLC0415 - standard library on Python 3.12

        answer = crypt.crypt(password, stored)
    except (ImportError, ValueError, OSError):
        return None
    if not answer or answer.startswith("*"):
        return None
    import hmac

    return hmac.compare_digest(answer, stored)


def session_type(user: str = USER) -> str:
    """The desktop session type of the user, or "none" at the greeter."""
    listed = run([LOGINCTL, "list-sessions", "--no-legend"])
    for line in listed.splitlines():
        fields = line.split()
        if len(fields) < 3 or fields[2] != user:
            continue
        props = run([LOGINCTL, "show-session", fields[0], "-p", "Type", "-p", "Active"])
        values = {}
        for row in props.splitlines():
            key, _, value = row.partition("=")
            values[key.strip()] = value.strip()
        if values.get("Active") == "yes":
            return (values.get("Type") or "unknown").lower()
    return "none"


def _x_env() -> dict:
    env = dict(os.environ)
    env["DISPLAY"] = DISPLAY
    env["XAUTHORITY"] = XAUTHORITY
    return env


def type_password(password: str) -> None:
    """Type the password with xdotool. It goes in on stdin, never in argv."""
    proc = subprocess.run(
        [XDOTOOL, "type", "--clearmodifiers", "--delay", "40", "--file", "-"],
        input=password,
        text=True,
        capture_output=True,
        timeout=TYPE_TIMEOUT,
        check=False,
        env=_x_env(),
    )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or "xdotool could not type")
    run([XDOTOOL, "key", "--clearmodifiers", "Return"], env=_x_env())


def clear_field(length: int) -> None:
    """Erase what was typed, so a wrong password does not stack up."""
    run(
        [
            XDOTOOL,
            "key",
            "--clearmodifiers",
            "--repeat",
            str(max(1, length)),
            "--delay",
            "10",
            "BackSpace",
        ],
        env=_x_env(),
    )


def wait_for_session(timeout: float = WAIT_SECONDS) -> bool:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if session_type() != "none":
            return True
        time.sleep(POLL_SECONDS)
    return False


def read_password() -> str | None:
    if not STORE.is_file():
        return None
    text = run(["systemd-creds", "decrypt", "--name=latch-password", str(STORE), "-"])
    return text.rstrip("\n") or None


def write_password(password: str) -> bool:
    try:
        STORE.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.run(
            [
                "systemd-creds",
                "encrypt",
                "--name=latch-password",
                "--with-key=host",
                "-",
                str(STORE),
            ],
            input=password,
            text=True,
            capture_output=True,
            timeout=TYPE_TIMEOUT,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    if proc.returncode != 0:
        log.warning("cannot write the password store: %s", proc.stderr.strip())
        return False
    STORE.chmod(0o600)
    return True


def clear_password() -> None:
    try:
        STORE.unlink()
    except OSError:
        pass


# --------------------------------------------------------------------------
# The one request
# --------------------------------------------------------------------------


@dataclass
class Deps:
    user: str = USER
    check: Callable[[str], bool | None] = check_password
    read: Callable[[], str | None] = read_password
    write: Callable[[str], bool] = write_password
    forget: Callable[[], None] = clear_password
    session: Callable[[], str] = session_type
    type_it: Callable[[str], None] = type_password
    clear: Callable[[int], None] = clear_field
    wait: Callable[[], bool] = wait_for_session


def _status(deps: Deps) -> dict:
    current = deps.session()
    return {
        "ok": True,
        "greeter": current == "none",
        "hasPassword": deps.read() is not None,
        "sessionType": current,
    }


def handle(request: dict, deps: Deps | None = None) -> dict:
    """Answer one request. Never raises for bad input."""
    deps = deps or Deps()

    if not isinstance(request, dict):
        return {"ok": False, "code": "not-ready", "detail": "the request is not an object"}
    action = request.get("action")

    if action == "status":
        try:
            return _status(deps)
        except Exception:  # pragma: no cover - defensive
            return {"ok": False, "code": "not-ready"}

    if action == "forget-password":
        deps.forget()
        return {"ok": True}

    if action == "set-password":
        password = request.get("password")
        if not valid_password(password):
            return {"ok": False, "code": "not-ready", "detail": "the password is not usable"}
        verdict = deps.check(password)
        if verdict is None:
            return {
                "ok": False,
                "code": "not-ready",
                "detail": "this password hash cannot be checked",
            }
        if verdict is False:
            return {"ok": False, "code": "bad-password"}
        if not deps.write(password):
            return {"ok": False, "code": "not-ready", "detail": "the store refused the password"}
        return {"ok": True, "hasPassword": True}

    if action != "login":
        return {"ok": False, "code": "not-ready", "detail": "unknown action"}

    typed = "password" in request
    if typed:
        password = request.get("password")
        if not valid_password(password):
            return {"ok": False, "code": "not-ready", "detail": "the password is not usable"}
    else:
        password = deps.read()
        if not password:
            return {"ok": False, "code": "no-password"}

    try:
        current = deps.session()
    except Exception:  # pragma: no cover - defensive
        return {"ok": False, "code": "not-ready"}
    if current != "none":
        return {"ok": False, "code": "no-greeter", "sessionType": current}

    try:
        deps.type_it(password)
    except Exception as exc:
        log.warning("typing failed: %s", exc)
        return {"ok": False, "code": "timeout", "detail": "the keys were not sent"}

    if deps.wait():
        # A typed password is saved only now, so a typo is never stored.
        saved = deps.write(password) if typed else False
        return {
            "ok": True,
            "typed": True,
            "sessionType": deps.session(),
            "savedPassword": bool(saved),
        }

    deps.clear(len(password.encode()))
    # The greeter said no. Ask the password itself which side failed.
    verdict = deps.check(password)
    if verdict is not False:
        # Right, or not checkable: either way the password is not the problem.
        return {"ok": False, "code": "timeout", "detail": "the greeter did not answer"}
    if not typed:
        deps.forget()
        return {"ok": False, "code": "stale-password"}
    return {"ok": False, "code": "bad-password"}


def main() -> int:
    logging.basicConfig(
        level=logging.INFO, stream=sys.stderr, format="latch-login: %(message)s"
    )
    line = sys.stdin.readline()
    try:
        request = json.loads(line or "{}")
    except ValueError:
        request = {}
    try:
        reply = handle(request)
    except Exception:
        # Always answer: a crashing helper reads on the other side as silence.
        log.exception("the request failed")
        reply = {"ok": False, "code": "not-ready", "detail": "the helper hit an error"}
    action = request.get("action") if isinstance(request, dict) else None
    if action != "status":
        log.info("%s: %s", action or "empty", reply.get("code") or "ok")
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
