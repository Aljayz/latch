"""Lock the desktop once per boot, after the session appears.

The daemon starts at boot, before anyone logs in. Auto-login then opens the
session a few seconds later. This watcher waits for it and locks it, so a
powered-on laptop ends at a locked screen. The boot id is written to a marker,
so a crash or a restart of the daemon in the same boot does not lock a screen
that someone is using.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path

import session

STATE_DIR = Path(
    os.environ.get("LATCH_STATE_DIR") or (Path.home() / ".local/state/latchd")
)
BOOT_ID_FILE = Path("/proc/sys/kernel/random/boot_id")

POLL_SECONDS = 2.0
SETTLE_SECONDS = 5.0
DEADLINE_SECONDS = 180.0

log = logging.getLogger("latchd.bootlock")


def enabled() -> bool:
    value = os.environ.get("LATCH_LOCK_AT_LOGIN", "1").strip().lower()
    return value not in {"0", "false", "no", "off"}


def boot_id() -> str:
    try:
        return BOOT_ID_FILE.read_text().strip()
    except OSError:
        return ""


def already_locked() -> bool:
    """True when the marker holds this boot's id."""
    current = boot_id()
    if not current:
        return False
    try:
        return (STATE_DIR / "boot-id").read_text().strip() == current
    except OSError:
        return False


def mark() -> None:
    current = boot_id()
    if not current:
        return
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        (STATE_DIR / "boot-id").write_text(current)
    except OSError as exc:
        log.warning("cannot write the boot marker: %s", exc)


def run(
    lock_fn,
    poll: float = POLL_SECONDS,
    settle: float = SETTLE_SECONDS,
    deadline: float = DEADLINE_SECONDS,
) -> bool:
    """Wait for a session, lock it once, and return True when it locked."""
    if already_locked():
        log.info("the screen was already locked in this boot")
        return False

    end = time.monotonic() + deadline
    while time.monotonic() < end:
        if session.find(refresh=True):
            # Let Cinnamon finish starting before the lock request.
            time.sleep(settle)
            try:
                method = lock_fn()
            except Exception as exc:  # the desktop is not ready yet
                log.warning("lock at boot failed: %s", exc)
                return False
            mark()
            log.warning("screen locked after boot via %s", method)
            return True
        time.sleep(poll)

    log.info("no desktop session appeared, so the screen was not locked")
    return False


def start(lock_fn) -> threading.Thread | None:
    """Start the watcher in a daemon thread. None when turned off."""
    if not enabled() or not boot_id():
        return None
    thread = threading.Thread(
        target=run, args=(lock_fn,), name="latchd-lock-at-boot", daemon=True
    )
    thread.start()
    return thread
