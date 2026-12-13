"""The daemon side of the login.

Two small pieces, kept free of sockets to the outside and easy to test:

- `Helper` talks to the root helper's Unix socket.
- `Attempts` caps how often a typed password can fail.
"""

from __future__ import annotations

import json
import os
import socket
import time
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

    def login(self, password: str) -> dict:
        return self.call({"action": "login", "password": password})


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
