"""Reboot and power off the machine through systemd-logind.

`systemctl` asks systemd-logind over the system bus, and polkit decides if the
desktop user may do it. The daemon never calls sudo, so the systemd unit can
keep `NoNewPrivileges=true` and the other hardening options.

The action is queued on a short timer. That gives the HTTP reply time to leave
the machine before tailscaled and the network interfaces go down.
"""

from __future__ import annotations

import logging
import os
import subprocess
import threading

SYSTEMCTL = os.environ.get("LATCH_SYSTEMCTL_BIN", "systemctl")
PKCHECK = os.environ.get("LATCH_PKCHECK_BIN", "pkcheck")
TIMEOUT = float(os.environ.get("LATCH_POWER_TIMEOUT", "8"))
DELAY = float(os.environ.get("LATCH_POWER_DELAY", "1.0"))

ACTIONS = {"reboot": "reboot", "shutdown": "poweroff"}
POLKIT = {
    "reboot": "org.freedesktop.login1.reboot",
    "shutdown": "org.freedesktop.login1.power-off",
}

log = logging.getLogger("latchd.power")


class PowerError(RuntimeError):
    """Raised when the machine cannot take the request."""

    def __init__(self, message: str, code: str = "power") -> None:
        super().__init__(message)
        self.code = code


def _verb(action: str) -> str:
    try:
        return ACTIONS[action]
    except KeyError as exc:
        raise PowerError(f"unknown power action {action!r}", "power") from exc


def _argv(action: str, force: bool = False) -> list[str]:
    argv = [SYSTEMCTL]
    if force:
        # -i: ignore inhibitor locks, e.g. during an upgrade.
        argv.append("-i")
    argv.append(_verb(action))
    return argv


def _run(argv: list[str], timeout: float = TIMEOUT):
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except FileNotFoundError as exc:
        raise PowerError(f"{argv[0]} not found", "power") from exc
    except subprocess.TimeoutExpired as exc:
        raise PowerError(f"{argv[0]} timed out", "timeout") from exc


def authorize(action: str) -> bool | None:
    """Ask polkit if this user may do the action.

    True means yes, False means no, None means the check is not available and
    the request is passed on to systemctl.
    """
    action_id = POLKIT.get(action)
    if not action_id:
        return None
    try:
        proc = _run([PKCHECK, "--action-id", action_id, "--process", str(os.getpid())])
    except PowerError:
        return None
    if proc.returncode == 0:
        return True
    if proc.returncode in (1, 2):
        return False
    return None


def _fire(action: str, force: bool) -> None:
    argv = _argv(action, force)
    try:
        proc = _run(argv, timeout=20)
    except PowerError as exc:
        log.error("power command failed: %s", exc)
        return
    if proc.returncode != 0:
        output = f"{proc.stdout}\n{proc.stderr}".strip()
        log.error("power command failed: %s", output or f"exit {proc.returncode}")
    else:
        log.warning("power action started: %s", " ".join(argv))


def schedule(action: str, force: bool = False) -> str:
    """Queue the action and return the command that will run."""
    argv = _argv(action, force)
    timer = threading.Timer(DELAY, _fire, args=(action, force))
    timer.daemon = True
    timer.start()
    return " ".join(argv)
