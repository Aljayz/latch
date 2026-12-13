"""Screen lock control: systemd-logind first, Cinnamon's D-Bus command second.

logind reaches the desktop session without an X11 connection, so the daemon
works when it was started at boot, before the login. Cinnamon's own command is
used when it can answer, and it is the only way to read the idle seconds.

cinnamon-screensaver-command fails with "Can't connect to screensaver!" when the
X display is not reachable. It also refuses to run in Wayland sessions.

The lock state is never guessed: when neither logind nor the X query can answer,
`query()` returns `active: None`.
"""

from __future__ import annotations

import os
import subprocess

import session

COMMAND = os.environ.get("LATCH_SCREENSAVER_BIN", "cinnamon-screensaver-command")
TIMEOUT = float(os.environ.get("LATCH_SCREENSAVER_TIMEOUT", "5"))

NO_SESSION = "No desktop session is open. Log in at the laptop once."


class ScreensaverError(RuntimeError):
    """Raised when the desktop cannot answer or refuses the request."""

    def __init__(self, message: str, code: str = "screensaver") -> None:
        super().__init__(message)
        self.code = code


def session_type() -> str:
    """Type of the desktop session: "x11", "wayland", or "none" before login."""
    return session.type()


def session_env() -> dict[str, str]:
    """Environment that reaches the active graphical session's session bus."""
    uid = os.getuid()
    runtime_dir = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{uid}"
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", os.path.expanduser("~")),
        "XDG_RUNTIME_DIR": runtime_dir,
        "DBUS_SESSION_BUS_ADDRESS": f"unix:path={runtime_dir}/bus",
        "DISPLAY": os.environ.get("DISPLAY") or ":0",
    }
    for name in ("XAUTHORITY", "XDG_SESSION_ID", "USER", "LANG"):
        value = os.environ.get(name)
        if value:
            env[name] = value
    return env


def _run(args: list[str], timeout: float | None = None) -> str:
    if session_type() == "wayland":
        raise ScreensaverError(
            "cinnamon-screensaver is disabled in wayland sessions", "wayland"
        )
    try:
        proc = subprocess.run(
            [COMMAND, *args],
            env=session_env(),
            capture_output=True,
            text=True,
            timeout=timeout or TIMEOUT,
            check=False,
        )
    except FileNotFoundError as exc:
        raise ScreensaverError(f"{COMMAND} not found", "screensaver") from exc
    except subprocess.TimeoutExpired as exc:
        raise ScreensaverError(f"{COMMAND} timed out", "timeout") from exc

    output = f"{proc.stdout}\n{proc.stderr}".strip()
    low = output.lower()
    if "can't connect to screensaver" in low or "cannot connect to screensaver" in low:
        raise ScreensaverError(output, "screensaver")
    if "wayland" in low:
        raise ScreensaverError(output, "wayland")
    if proc.returncode != 0:
        raise ScreensaverError(output or f"{COMMAND} exited {proc.returncode}")
    return output


def _parse_active(output: str) -> bool:
    low = output.lower()
    # Cinnamon prints "The screensaver is inactive" when it is off, so test
    # the negative forms before the plain word "active".
    if "inactive" in low or "not active" in low or "not currently active" in low:
        return False
    return "active" in low


def _x_state() -> bool | None:
    """Screensaver state from the X display: True, False, or None if no answer."""
    try:
        return _parse_active(_run(["--query"]))
    except ScreensaverError:
        return None


def _session_or_raise() -> dict:
    found = session.find()
    if not found:
        raise ScreensaverError(NO_SESSION, "no-session")
    if found["type"] == "wayland":
        raise ScreensaverError(
            "cinnamon-screensaver is disabled in wayland sessions", "wayland"
        )
    return found


def query() -> dict:
    """Return {"active": bool | None, "unknown": bool, "source": str, "raw": str}."""
    found = session.find()
    if not found:
        return {"active": None, "unknown": True, "source": "none", "raw": "no session"}
    if found["type"] == "wayland":
        return {
            "active": None,
            "unknown": True,
            "source": "wayland",
            "raw": "wayland session",
        }
    # logind only reports the hint when the desktop sets it, so trust "yes" only.
    if found.get("locked") is True:
        return {
            "active": True,
            "unknown": False,
            "source": "logind",
            "raw": "LockedHint=yes",
        }
    state = _x_state()
    if state is None:
        return {
            "active": None,
            "unknown": True,
            "source": "logind",
            "raw": "the X display did not answer",
        }
    return {
        "active": state,
        "unknown": False,
        "source": "screensaver",
        "raw": f"{COMMAND} --query",
    }


def time() -> int | None:
    """Seconds the screensaver has been active, None when unavailable."""
    _session_or_raise()
    output = _run(["--time"])
    for word in output.replace("\n", " ").split():
        if word.isdigit():
            return int(word)
    return None


def lock() -> str:
    """Lock the screen and return the method that did it.

    logind is asked first because it works without X. When X can answer and
    still reports an unlocked screen, Cinnamon is asked directly.
    """
    found = _session_or_raise()
    accepted = session.lock(found["id"])
    if accepted and _x_state() is not False:
        return "loginctl lock-session"
    try:
        _run(["--lock"])
    except ScreensaverError:
        if accepted:
            return "loginctl lock-session"
        raise
    return f"{COMMAND} --lock"


def logout() -> str:
    """End the desktop session and return the method that did it.

    logind ends the session on its own, so this works in an X11 session and in
    a Wayland one. The laptop shows its login screen afterwards.
    """
    found = session.find()
    if not found:
        raise ScreensaverError(NO_SESSION, "no-session")
    if session.terminate(found["id"]):
        return "loginctl terminate-session"
    raise ScreensaverError("logind did not end the session")


def unlock() -> str:
    """Unlock the screen and return the method that did it.

    logind is asked first. `--deactivate` is the second attempt. `--exit` is
    never used: it stops the screensaver daemon, and then the screen cannot be
    locked again until it is restarted.
    """
    found = _session_or_raise()
    if _x_state() is False:
        return "already-unlocked"

    method = ""
    if session.unlock(found["id"]):
        method = "loginctl unlock-session"
        if _x_state() is False:
            return method

    try:
        _run(["--deactivate"])
        method = f"{COMMAND} --deactivate"
    except ScreensaverError:
        if not method:
            raise

    state = _x_state()
    if state is False or state is None:
        return method
    raise ScreensaverError("the screensaver did not unlock", "screensaver")
