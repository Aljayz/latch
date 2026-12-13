"""The daemon side of the login.

Four small pieces, kept free of sockets to the outside and easy to test:

- `Helper` talks to the root helper's Unix socket.
- `Attempts` caps how often a typed password can fail.
- `States` holds one pending passkey ceremony, once.
- `Store` keeps the public passkey records.
"""

from __future__ import annotations

import json
import os
import socket
import time
from pathlib import Path
from typing import Callable

SOCKET_PATH = os.environ.get("LATCH_LOGIN_SOCKET", "/run/latch-login/sock")
# The helper may type for 15 seconds and then wait 20 seconds for a session,
# so wait longer than both together.
CALL_TIMEOUT = 45.0


class LoginError(RuntimeError):
    """The root helper could not be reached or answered badly."""

    def __init__(self, message: str, code: str = "login-unavailable") -> None:
        super().__init__(message)
        self.code = code


class Helper:
    """One request and one reply over the helper's Unix socket."""

    def __init__(self, path: str = SOCKET_PATH, timeout: float = CALL_TIMEOUT) -> None:
        self.path = path
        self.timeout = timeout

    def call(self, request: dict) -> dict:
        payload = (json.dumps(request) + "\n").encode()
        chunks: list[bytes] = []
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
                sock.settimeout(self.timeout)
                sock.connect(self.path)
                sock.sendall(payload)
                sock.shutdown(socket.SHUT_WR)
                while True:
                    block = sock.recv(65536)
                    if not block:
                        break
                    chunks.append(block)
        except OSError as exc:
            raise LoginError(f"the login helper did not answer ({exc})") from exc
        if not chunks:
            raise LoginError("the login helper sent nothing")

        try:
            reply = json.loads(b"".join(chunks) or b"{}")
        except ValueError as exc:
            raise LoginError("the login helper sent no JSON") from exc
        if not isinstance(reply, dict):
            raise LoginError("the login helper sent no object")
        return reply

    def status(self) -> dict:
        return self.call({"action": "status"})

    def login(self, password: str | None = None) -> dict:
        body: dict = {"action": "login"}
        if password is not None:
            body["password"] = password
        return self.call(body)

    def set_password(self, password: str) -> dict:
        return self.call({"action": "set-password", "password": password})

    def forget_password(self) -> dict:
        return self.call({"action": "forget-password"})


class Attempts:
    """`limit` failures inside `window` seconds, then a wait."""

    def __init__(
        self,
        limit: int = 3,
        window: float = 600.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window = window
        self.clock = clock
        self.failures: list[float] = []

    def _recent(self) -> list[float]:
        now = self.clock()
        self.failures = [at for at in self.failures if now - at < self.window]
        return self.failures

    def allow(self) -> bool:
        return len(self._recent()) < self.limit

    def fail(self) -> None:
        self._recent()
        self.failures.append(self.clock())

    def reset(self) -> None:
        self.failures = []

    def left(self) -> int:
        return max(0, self.limit - len(self._recent()))


class States:
    """One pending passkey ceremony per challenge, used once, 5 minutes."""

    def __init__(
        self,
        ttl: float = 300.0,
        limit: int = 8,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.ttl = ttl
        self.limit = limit
        self.clock = clock
        self.items: dict[str, tuple[float, object]] = {}

    def _prune(self) -> None:
        now = self.clock()
        for key in [key for key, (expires, _) in self.items.items() if expires <= now]:
            del self.items[key]

    def put(self, challenge: str, state: object) -> None:
        self._prune()
        while len(self.items) >= self.limit:
            oldest = next(iter(self.items))
            del self.items[oldest]
        self.items[challenge] = (self.clock() + self.ttl, state)

    def take(self, challenge: str) -> object | None:
        self._prune()
        entry = self.items.pop(challenge, None)
        return entry[1] if entry else None

    def size(self) -> int:
        self._prune()
        return len(self.items)


class Store:
    """The passkey records: credential data, sign count, when it was made."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def load(self) -> list[dict]:
        try:
            data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return []
        records = data.get("passkeys") if isinstance(data, dict) else None
        if not isinstance(records, list):
            return []
        return [record for record in records if isinstance(record, dict)]

    def _save(self, records: list[dict]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"passkeys": records}, indent=1))
        tmp.chmod(0o600)
        tmp.replace(self.path)

    def add(self, record: dict) -> int:
        records = self.load()
        records.append(record)
        self._save(records)
        return len(records)

    def count(self) -> int:
        return len(self.load())

    def update(self, credential_id: str, sign_count: int) -> None:
        records = self.load()
        for record in records:
            if record.get("credentialId") == credential_id:
                record["signCount"] = sign_count
        self._save(records)

    def find(self, credential_id: str) -> dict | None:
        for record in self.load():
            if record.get("credentialId") == credential_id:
                return record
        return None

    def clear(self) -> int:
        records = self.load()
        if not records:
            return 0
        try:
            self.path.unlink()
        except OSError:
            self._save([])
        return len(records)
