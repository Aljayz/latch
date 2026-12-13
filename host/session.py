"""Find this user's desktop session through systemd-logind.

`loginctl lock-session` and `loginctl unlock-session` reach the desktop without
an X11 connection, so the daemon can lock and unlock even when its own process
was started before the login. The answer is cached for a short time because the
phone polls every few seconds.
"""

from __future__ import annotations

import os
import subprocess
import time

LOGINCTL = os.environ.get("LATCH_LOGINCTL_BIN", "loginctl")
TIMEOUT = float(os.environ.get("LATCH_LOGINCTL_TIMEOUT", "4"))
CACHE_SECONDS = 2.0

_cache: tuple[float, dict | None] | None = None


def _loginctl(*args: str) -> str | None:
    """Run loginctl and return its stdout, or None when it fails."""
    try:
        proc = subprocess.run(
            [LOGINCTL, *args],
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
            check=False,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout


def _properties(session_id: str) -> dict[str, str]:
    output = _loginctl(
        "show-session",
        session_id,
        "-p",
        "Type",
        "-p",
        "Active",
        "-p",
        "State",
        "-p",
        "LockedHint",
    )
    props: dict[str, str] = {}
    for line in (output or "").splitlines():
        key, sep, value = line.partition("=")
        if sep and key.strip():
            props[key.strip()] = value.strip()
    return props


def _own_session_ids() -> list[str]:
    """Ids of this uid's sessions, from `loginctl list-sessions`.

    The columns are `ID UID USER SEAT TTY` and a trailing `-` on some releases,
    so only the first three fields are read.
    """
    output = _loginctl("list-sessions", "--no-legend")
    uid = str(os.getuid())
    ids = []
    for line in (output or "").splitlines():
        fields = line.split()
        if len(fields) < 3 or fields[1] != uid:
            continue
        ids.append(fields[0])
    return ids


def find(refresh: bool = False) -> dict | None:
    """The first active session of this user, or None before login.

    Keys: id, type, active, state, locked. `locked` is True when logind says
    so, else None: Cinnamon does not always report it.
    """
    global _cache
    now = time.monotonic()
    if not refresh and _cache is not None and now - _cache[0] < CACHE_SECONDS:
        return _cache[1]

    found: dict | None = None
    for session_id in _own_session_ids():
        props = _properties(session_id)
        if props.get("Active") != "yes":
            continue
        found = {
            "id": session_id,
            "type": (props.get("Type") or "unknown").lower(),
            "active": True,
            "state": props.get("State") or "unknown",
            "locked": True if props.get("LockedHint") == "yes" else None,
        }
        break

    _cache = (now, found)
    return found


def clear() -> None:
    """Drop the cache, so the next call asks logind again."""
    global _cache
    _cache = None


def type() -> str:
    """Session type of the desktop: "x11", "wayland", or "none"."""
    found = find()
    return found["type"] if found else "none"


def _act(action: str, session_id: str) -> bool:
    return _loginctl(action, session_id) is not None


def lock(session_id: str) -> bool:
    """Ask logind to lock a session. True when the request was accepted."""
    return _act("lock-session", session_id)


def unlock(session_id: str) -> bool:
    """Ask logind to unlock a session. True when the request was accepted."""
    return _act("unlock-session", session_id)


def terminate(session_id: str) -> bool:
    """Ask logind to end a session. The desktop goes back to the login screen."""
    return _act("terminate-session", session_id)
