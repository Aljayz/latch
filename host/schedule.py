"""A reboot or power off at a later time.

The entries are kept in a small JSON file, so a restart of the daemon does not
forget them, and one timer waits for the first one. The action itself still
goes through `power.schedule`, so polkit and the one second head start behave
the same as a power button pressed in the app.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import threading
import time
from datetime import datetime
from pathlib import Path

import power as power_module

STATE_DIR = Path(os.environ.get("LATCH_STATE_DIR", str(Path.home() / ".local/state/latchd")))
SCHEDULE_FILE = Path(os.environ.get("LATCH_SCHEDULE_FILE", str(STATE_DIR / "schedule.json")))

ACTIONS = ("reboot", "shutdown")
MIN_MINUTES = 1
MAX_MINUTES = 24 * 60
MAX_ITEMS = 5

log = logging.getLogger("latchd.schedule")

_lock = threading.Lock()
_timer: threading.Timer | None = None
_entries: list[dict] | None = None

# Tests replace this with a stand-in that records the action instead of running it.
power = power_module


class ScheduleError(RuntimeError):
    """Raised when a schedule is refused or does not exist."""

    def __init__(self, message: str, code: str = "invalid") -> None:
        super().__init__(message)
        self.code = code


def _minutes(value) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ScheduleError("minutes must be a number")
    if value != int(value):
        raise ScheduleError("minutes must be a whole number")
    minutes = int(value)
    if not MIN_MINUTES <= minutes <= MAX_MINUTES:
        raise ScheduleError(f"minutes must be {MIN_MINUTES} to {MAX_MINUTES}")
    return minutes


def _action(value) -> str:
    if not isinstance(value, str) or value.lower() not in ACTIONS:
        raise ScheduleError("the action must be reboot or shutdown")
    return value.lower()


def _load() -> list[dict]:
    """Read the saved entries once; a missing or broken file means none."""
    global _entries
    if _entries is not None:
        return _entries
    entries: list[dict] = []
    try:
        raw = json.loads(SCHEDULE_FILE.read_text())
    except (OSError, ValueError):
        raw = None
    if isinstance(raw, list):
        now = time.time()
        for item in raw:
            if not isinstance(item, dict):
                continue
            if not isinstance(item.get("action"), str) or item["action"] not in ACTIONS:
                continue
            at = item.get("at")
            if not isinstance(at, (int, float)) or at <= now:
                continue
            entries.append(
                {
                    "id": str(item.get("id") or secrets.token_hex(3)),
                    "action": item["action"],
                    "force": bool(item.get("force")),
                    "at": float(at),
                    "minutes": int(item.get("minutes") or 0),
                }
            )
    _entries = entries
    return _entries


def _save(entries: list[dict]) -> None:
    try:
        SCHEDULE_FILE.parent.mkdir(parents=True, exist_ok=True)
        temp = SCHEDULE_FILE.with_suffix(".tmp")
        temp.write_text(json.dumps(entries))
        temp.replace(SCHEDULE_FILE)
    except OSError as exc:  # pragma: no cover - depends on the machine
        log.warning("could not save the schedule: %s", exc)


def _item(entry: dict) -> dict:
    return {
        "id": entry["id"],
        "action": entry["action"],
        "force": entry["force"],
        "at": datetime.fromtimestamp(entry["at"]).astimezone().isoformat(timespec="seconds"),
        "inSeconds": max(0, round(entry["at"] - time.time())),
    }


def status() -> dict:
    with _lock:
        entries = sorted(_load(), key=lambda item: item["at"])
        return {"supported": True, "items": [_item(entry) for entry in entries]}


def _fire() -> None:
    """The timer body: run the first entry and wait for the next one."""
    global _entries, _timer
    with _lock:
        entries = sorted(_load(), key=lambda item: item["at"])
        if not entries:
            _timer = None
            return
        entry = entries.pop(0)
        _entries = entries
        _save(entries)
        _arm_locked()
    try:
        power.schedule(entry["action"], entry["force"])
    except Exception as exc:  # pragma: no cover - defensive
        log.error("scheduled %s failed: %s", entry["action"], exc)
    else:
        log.warning("scheduled %s started", entry["action"])


def _arm_locked() -> None:
    """Start one timer for the first entry. The caller holds the lock."""
    global _timer
    if _timer is not None:
        _timer.cancel()
        _timer = None
    entries = sorted(_load(), key=lambda item: item["at"])
    if not entries:
        return
    delay = max(0.2, entries[0]["at"] - time.time())
    timer = threading.Timer(delay, _fire)
    timer.daemon = True
    _timer = timer
    timer.start()


def arm() -> None:
    """Pick up the saved entries, for example when the daemon starts."""
    with _lock:
        _arm_locked()


def create(action: str, minutes, force: bool = False) -> dict:
    """Add an entry and return the new item."""
    reboot = _action(action)
    wait = _minutes(minutes)
    with _lock:
        entries = _load()
        if len(entries) >= MAX_ITEMS:
            raise ScheduleError(f"there are already {MAX_ITEMS} schedules")
        entry = {
            "id": secrets.token_hex(3),
            "action": reboot,
            "force": bool(force),
            "at": time.time() + wait * 60,
            "minutes": wait,
        }
        entries.append(entry)
        _save(entries)
        _arm_locked()
        log.info("scheduled %s in %s minutes", reboot, wait)
        return _item(entry)


def cancel(entry_id: str | None = None) -> dict:
    """Remove one entry by id, or all of them when no id is given."""
    global _entries
    with _lock:
        entries = _load()
        if entry_id is None:
            kept: list[dict] = []
        else:
            if not isinstance(entry_id, str):
                raise ScheduleError("the id must be a string")
            kept = [entry for entry in entries if entry["id"] != entry_id]
            if len(kept) == len(entries):
                raise ScheduleError("no schedule has that id", "missing")
        _entries = kept
        _save(kept)
        _arm_locked()
        return {"cancelled": len(entries) - len(kept)}
