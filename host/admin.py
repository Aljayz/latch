"""The approval queue for sudo, and its audit log.

The daemon owns the requests a root helper may release the password for. One
request waits here until the phone decides, until it expires, or until the host
says the feature is off. Every event goes to one append-only log line, so the
laptop keeps a record that a later line cannot hide.

No socket code lives here: the tests call this module directly.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

log = logging.getLogger("latchd.admin")

PENDING_LIMIT = 3
RATE_LIMIT = 20
RATE_WINDOW = 600.0
REQUEST_TTL = 60.0
WINDOW_SECONDS = 300.0
# A decided id keeps its answer for this long, so a late tap reads as decided.
DECIDED_TTL = 120.0
MAX_ARGS = 64
MAX_BYTES = 4096

ALLOWED_MINUTES = (0, 5)


class AdminError(Exception):
    """A decision the phone may not make, with a code the route can send."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def state_dir() -> Path:
    """The folder this daemon may write to: the same one the schedule uses."""
    raw = os.environ.get("LATCH_STATE_DIR", "").strip()
    if raw:
        return Path(raw)
    return Path.home() / ".local/state/latchd"


def audit_path(folder: Path | None = None) -> Path:
    return (folder or state_dir()) / "admin-audit.jsonl"


def default_socket(folder: Path | None = None) -> Path:
    return (folder or state_dir()) / "admin.sock"


def fingerprint(argv: list[str], cwd: str, user: str) -> str:
    """One value for one command, so a repeat can join the first request."""
    joined = "\0".join([user, cwd, *argv])
    return hashlib.sha256(joined.encode("utf-8", "replace")).hexdigest()


def valid_command(argv: object, cwd: object) -> bool:
    """A command this host is willing to show and release a password for."""
    if not isinstance(argv, list) or not argv or len(argv) > MAX_ARGS:
        return False
    if not all(isinstance(arg, str) and arg for arg in argv):
        return False
    if not isinstance(cwd, str) or not cwd.startswith("/"):
        return False
    total = len(cwd.encode()) + sum(len(arg.encode()) for arg in argv)
    return total <= MAX_BYTES


@dataclass
class Request:
    """One sudo command that waits for an answer."""

    id: str
    user: str
    argv: list[str]
    cwd: str
    store: bool
    fingerprint: str
    created: float
    expires: float
    state: str = "pending"
    decided_by: str | None = None
    decided_at: float | None = None
    created_at: str = ""

    def public(self, now: float) -> dict:
        """The shape the phone reads. No password, and nothing secret."""
        return {
            "id": self.id,
            "user": self.user,
            "argv": list(self.argv),
            "cwd": self.cwd,
            "store": self.store,
            "state": self.state,
            "secondsLeft": max(0, int(round(self.expires - now))),
            "createdAt": self.created_at,
        }


def _decision(state: str) -> str:
    if state in ("allowed-once", "allowed-window"):
        return "allow"
    if state == "denied":
        return "deny"
    return "expired"


class Audit:
    """One JSON line per event, chained by the hash of the line before it."""

    def __init__(self, path: Path) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()

    def write(self, event: str, request: Request | None = None, **extra) -> dict:
        with self._lock:
            seq, prev = self._tail()
            record: dict = {"seq": seq + 1, "at": _now_iso(), "event": event, "prev": prev}
            if request is not None:
                record.update(
                    {
                        "id": request.id,
                        "user": request.user,
                        "argv": list(request.argv),
                        "cwd": request.cwd,
                        "fingerprint": request.fingerprint,
                        "store": request.store,
                    }
                )
            record.update(extra)
            line = json.dumps(record, sort_keys=True)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                os.write(fd, (line + "\n").encode("utf-8"))
            finally:
                fcntl.flock(fd, fcntl.LOCK_UN)
                os.close(fd)
            return record

    def _tail(self) -> tuple[int, str]:
        """The last seq and the hash of the last line, or the start of the chain."""
        try:
            raw = self.path.read_bytes()
        except OSError:
            return 0, ""
        lines = [line for line in raw.split(b"\n") if line]
        if not lines:
            return 0, ""
        last = lines[-1]
        try:
            seq = int(json.loads(last).get("seq", len(lines)))
        except (ValueError, TypeError):
            seq = len(lines)
        return seq, hashlib.sha256(last).hexdigest()


def verify(path: Path) -> tuple[bool, str]:
    """Check the whole chain. A removed line breaks it."""
    try:
        raw = Path(path).read_bytes()
    except OSError:
        return True, ""
    prev = ""
    seq = 0
    for number, line in enumerate([item for item in raw.split(b"\n") if item], start=1):
        try:
            record = json.loads(line)
        except ValueError:
            return False, f"line {number} is not JSON"
        if not isinstance(record, dict):
            return False, f"line {number} is not an object"
        if record.get("seq") != seq + 1:
            return False, f"line {number} has the wrong seq"
        if record.get("prev") != prev:
            return False, f"line {number} does not follow the line before it"
        prev = hashlib.sha256(line).hexdigest()
        seq += 1
    return True, ""


class Queue:
    """The live requests, the allow window, and the rate limit."""

    def __init__(
        self,
        audit: Audit | None = None,
        folder: Path | None = None,
        now=time.monotonic,
        enabled: bool = True,
    ) -> None:
        self.audit = audit if audit is not None else Audit(audit_path(folder))
        self.enabled = enabled
        self._now = now
        self._cond = threading.Condition()
        self._pending: dict[str, Request] = {}
        self._recent: dict[str, Request] = {}
        self._hits: list[float] = []
        self._window_until = 0.0
        self._window_user: str | None = None
        # True or False once a root helper reported it, else None.
        self.store_seen: bool | None = None

    # -- the root helper side -------------------------------------------

    def submit(
        self,
        user: str,
        argv: object,
        cwd: object,
        store: bool = True,
        timeout: float = REQUEST_TTL,
    ) -> dict:
        """Show one request to the phone and wait for the answer."""
        if not self.enabled:
            self.audit.write("disabled", user=user, argv=list(argv or []), cwd=str(cwd))
            return {"decision": "disabled"}
        if not valid_command(argv, cwd):
            return {"decision": "rejected"}

        with self._cond:
            now = self._now()
            self.store_seen = bool(store)
            self._sweep(now)
            now = self._now()

            if self._window_live(user, now):
                request = self._new(user, list(argv), str(cwd), store, now)
                request.state = "allowed-window"
                request.decided_by = "window"
                request.decided_at = now
                self.audit.write("allowed-window", request, decidedBy="window")
                return {"decision": "allow", "request": request.public(now)}

            if not self._rate_ok(now):
                self.audit.write("rate-limited", user=user, argv=list(argv), cwd=str(cwd))
                return {"decision": "rate-limited"}

            mark = fingerprint(list(argv), str(cwd), user)
            request = next(
                (item for item in self._pending.values() if item.fingerprint == mark), None
            )
            if request is None:
                if len(self._pending) >= PENDING_LIMIT:
                    self.audit.write("busy", user=user, argv=list(argv), cwd=str(cwd))
                    return {"decision": "busy"}
                request = self._new(user, list(argv), str(cwd), store, now)
                self._pending[request.id] = request
                self._hits.append(now)
                self.audit.write("pending", request)

            # The wait is real time, so a test clock cannot spin this loop.
            deadline = time.monotonic() + timeout
            while request.state == "pending":
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                self._cond.wait(left)
            if request.state == "pending":
                self._expire(request, self._now())
            return {
                "decision": _decision(request.state),
                "request": request.public(self._now()),
            }

    # -- the phone side --------------------------------------------------

    def pending_state(self) -> dict:
        now = self._now()
        with self._cond:
            self._sweep(now)
            now = self._now()
            window = None
            if self._window_live(None, now):
                window = {"secondsLeft": max(0, int(round(self._window_until - now)))}
            return {
                "pending": [item.public(now) for item in self._pending.values()],
                "window": window,
            }

    def allow(self, request_id: object, minutes: object) -> dict:
        if isinstance(minutes, bool) or minutes not in ALLOWED_MINUTES:
            raise AdminError("invalid", "minutes must be 0 or 5")
        with self._cond:
            request = self._find(request_id)
            now = self._now()
            if minutes == 5:
                request.state = "allowed-window"
                self._window_until = now + WINDOW_SECONDS
                self._window_user = request.user
            else:
                request.state = "allowed-once"
            request.decided_by = "phone"
            request.decided_at = now
            self._finish(request, now)
            self.audit.write(request.state, request, decidedBy="phone")
            self._cond.notify_all()
            return request.public(self._now())

    def deny(self, request_id: object) -> dict:
        with self._cond:
            request = self._find(request_id)
            now = self._now()
            request.state = "denied"
            request.decided_by = "phone"
            request.decided_at = now
            self._finish(request, now)
            self.audit.write("denied", request, decidedBy="phone")
            self._cond.notify_all()
            return request.public(self._now())

    # -- internals -------------------------------------------------------

    def _new(self, user: str, argv: list[str], cwd: str, store: bool, now: float) -> Request:
        return Request(
            id=secrets.token_hex(16),
            user=user,
            argv=argv,
            cwd=cwd,
            store=bool(store),
            fingerprint=fingerprint(argv, cwd, user),
            created=now,
            expires=now + REQUEST_TTL,
            created_at=_now_iso(),
        )

    def _window_live(self, user: str | None, now: float) -> bool:
        if not self._window_user or now >= self._window_until:
            return False
        return user is None or user == self._window_user

    def _rate_ok(self, now: float) -> bool:
        self._hits = [hit for hit in self._hits if now - hit < RATE_WINDOW]
        return len(self._hits) < RATE_LIMIT

    def _finish(self, request: Request, now: float) -> None:
        self._pending.pop(request.id, None)
        self._recent[request.id] = request

    def _expire(self, request: Request, now: float) -> None:
        request.state = "expired"
        request.decided_by = "timer"
        request.decided_at = now
        self._finish(request, now)
        self.audit.write("expired", request, decidedBy="timer")
        self._cond.notify_all()

    def _sweep(self, now: float) -> None:
        for request in list(self._pending.values()):
            if request.state == "pending" and now >= request.expires:
                self._expire(request, now)
        for request_id, item in list(self._recent.items()):
            decided = item.decided_at if item.decided_at is not None else now
            if now - decided > DECIDED_TTL:
                del self._recent[request_id]

    def _find(self, request_id: object) -> Request:
        if not isinstance(request_id, str) or not request_id:
            raise AdminError("invalid", "the id is missing")
        self._sweep(self._now())
        request = self._pending.get(request_id)
        if request is not None:
            return request
        old = self._recent.get(request_id)
        # An expired id is gone. Only a real decision holds its answer.
        if old is not None and old.state != "expired":
            raise AdminError("decided", "this request was already decided")
        raise AdminError("not-found", "this request expired, or it never existed")

    def close(self) -> None:
        """Release every waiter, so a shutdown leaves no thread behind."""
        with self._cond:
            for request in list(self._pending.values()):
                if request.state == "pending":
                    request.state = "expired"
                    request.decided_by = "timer"
                    self._finish(request, self._now())
            self._cond.notify_all()
