"""Cinnamon screensaver control over the desktop user's D-Bus session bus.

cinnamon-screensaver-command fails with "Can't connect to screensaver!" when
it runs without the graphical session environment, so every call gets an
explicit environment. It also refuses to run in Wayland sessions.
"""

from __future__ import annotations

import os
import subprocess

COMMAND = os.environ.get("LATCH_SCREENSAVER_BIN", "cinnamon-screensaver-command")
TIMEOUT = float(os.environ.get("LATCH_SCREENSAVER_TIMEOUT", "5"))


class ScreensaverError(RuntimeError):
    """Raised when the desktop cannot answer or refuses the request."""

    def __init__(self, message: str, code: str = "screensaver") -> None:
        super().__init__(message)
        self.code = code


def session_type() -> str:
    """XDG_SESSION_TYPE of the daemon, lowercased ("x11", "wayland", ...)."""
    return (os.environ.get("XDG_SESSION_TYPE") or "unknown").strip().lower()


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


def query() -> dict:
    """Return {"active": bool, "raw": str}."""
    output = _run(["--query"])
    low = output.lower()
    # Cinnamon prints "The screensaver is inactive" when it is off, so test
    # the negative forms before the plain word "active".
    if "inactive" in low or "not active" in low or "not currently active" in low:
        active = False
    else:
        active = "active" in low
    return {"active": active, "raw": output}


def time() -> int | None:
    """Seconds the screensaver has been active, None when unavailable."""
    output = _run(["--time"])
    for word in output.replace("\n", " ").split():
        if word.isdigit():
            return int(word)
    return None


def _loginctl(action: str) -> bool:
    session_id = os.environ.get("XDG_SESSION_ID")
    if not session_id:
        return False
    try:
        proc = subprocess.run(
            ["loginctl", action, session_id],
            env=session_env(),
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
            check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return False
    return proc.returncode == 0


def _loginctl_lock() -> bool:
    return _loginctl("lock-session")


def lock() -> str:
    """Lock the screen and return the method that did it."""
    try:
        _run(["--lock"])
        return "cinnamon-screensaver-command"
    except ScreensaverError as exc:
        if exc.code == "wayland" or not _loginctl_lock():
            raise
    return "loginctl lock-session"


def unlock() -> str:
    """Unlock the screen and return the method that did it.

    `--deactivate` only asks the screensaver to leave the screen, so the
    lock state is checked again afterwards. `loginctl unlock-session` is the
    second attempt. `--exit` is never used: it stops the screensaver daemon,
    and then the screen cannot be locked again until it is restarted.
    """
    if not query().get("active"):
        return "already-unlocked"
    try:
        _run(["--deactivate"])
    except ScreensaverError as exc:
        if exc.code == "wayland":
            raise
    if not query().get("active"):
        return "cinnamon-screensaver-command --deactivate"
    if _loginctl("unlock-session") and not query().get("active"):
        return "loginctl unlock-session"
    raise ScreensaverError("the screensaver did not unlock", "screensaver")
