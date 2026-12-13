#!/usr/bin/env python3
"""Latch host control daemon.

Binds to 127.0.0.1 only. Tailscale Serve terminates TLS and proxies to it.
Every route except /health needs a bearer token from the env file.
"""

from __future__ import annotations

import argparse
import getpass
import hashlib
import hmac
import json
import logging
import os
import signal
import sys
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import login as login_module
import media as media_module
import passkey
import power as power_module
import schedule as schedule_module
import screensaver
import tuning as tuning_module
from battery import read_battery

VERSION = "1.5.1"
UNLOCK_COOLDOWN = float(os.environ.get("LATCH_UNLOCK_COOLDOWN", "2"))
POWER_COOLDOWN = float(os.environ.get("LATCH_POWER_COOLDOWN", "5"))
DEFAULT_ENV_FILE = Path.home() / ".config/host-control/env"
AUTH_SCHEME = "bearer "

log = logging.getLogger("latchd")


def load_token(env_file: Path) -> str:
    """Read LATCH_TOKEN from the environment, else from a KEY=VALUE file."""
    token = os.environ.get("LATCH_TOKEN", "").strip()
    if token:
        return token
    if env_file.is_file():
        for line in env_file.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == "LATCH_TOKEN":
                token = value.strip().strip("'\"")
                if token:
                    return token
    raise SystemExit(f"LATCH_TOKEN is not set (checked the environment and {env_file})")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _flag(name: str) -> bool:
    """An allow switch from the environment, on unless it is 0/false/no/off."""
    value = os.environ.get(name, "1").strip().lower()
    return value not in {"0", "false", "no", "off"}


class HostService:
    """Route logic, kept free of socket code so the tests can call it directly."""

    def __init__(
        self,
        token: str,
        battery_reader=read_battery,
        screen=screensaver,
        allow_unlock: bool | None = None,
        power=power_module,
        allow_power: bool | None = None,
        tuning=tuning_module,
        media=media_module,
        schedule=schedule_module,
        login_helper=None,
        allow_login: bool | None = None,
        passkeys_path=None,
    ) -> None:
        self.token = token
        self.battery_reader = battery_reader
        self.screen = screen
        self.power = power
        self.tuning = tuning
        self.media = media
        self.schedule = schedule
        if allow_unlock is None:
            allow_unlock = _flag("LATCH_ALLOW_UNLOCK")
        if allow_power is None:
            allow_power = _flag("LATCH_ALLOW_POWER")
        self.allow_unlock = allow_unlock
        self.allow_power = allow_power
        self._last_unlock = 0.0
        self._last_power = 0.0
        self.login_helper = login_helper or login_module.Helper()
        self.allow_login = _flag("LATCH_ALLOW_LOGIN") if allow_login is None else allow_login
        self.attempts = login_module.Attempts()
        self.states = login_module.States()
        self.passkeys = login_module.Store(
            Path(passkeys_path)
            if passkeys_path
            else Path.home() / ".local/state/latchd/passkeys.json"
        )
        self.rp_id = os.environ.get("LATCH_RP_ID", "").strip()
        self.rp_origins = [
            origin.strip()
            for origin in os.environ.get("LATCH_RP_ORIGINS", "").split(",")
            if origin.strip()
        ]
        self._server_cache = None

    def authorized(self, header: str | None) -> bool:
        if not header or not header.lower().startswith(AUTH_SCHEME):
            return False
        supplied = header[len(AUTH_SCHEME) :].strip()
        return hmac.compare_digest(supplied, self.token)

    def _session(self) -> str:
        try:
            return self.screen.session_type()
        except Exception:  # pragma: no cover - defensive
            return "unknown"

    def health(self) -> tuple[int, dict]:
        session = self._session()
        wayland = session == "wayland"
        no_session = session == "none"
        body = {
            "ok": True,
            "service": "latchd",
            "version": VERSION,
            "sessionType": session,
            "lockSupported": not wayland and not no_session,
            "loginScreen": no_session,
            "unlockEnabled": self.allow_unlock,
            "powerEnabled": self.allow_power,
            "loginSupported": self.login_supported(),
        }
        caps = self.boreas()
        if caps is not None:
            body["boreas"] = caps
        sound = self.media_capabilities()
        if sound is not None:
            body["media"] = sound
        if wayland:
            body["warning"] = "cinnamon-screensaver is disabled in wayland sessions"
        return 200, body

    def status(self) -> tuple[int, dict]:
        session = self._session()
        screen: dict = {
            "sessionType": session,
            "supported": session not in ("wayland", "none"),
        }
        try:
            screen.update(self.screen.query())
        except screensaver.ScreensaverError as exc:
            screen.update({"active": None, "error": str(exc), "code": exc.code})
            log.warning("screensaver query failed: %s", exc)
        if screen["supported"]:
            try:
                screen["secondsActive"] = self.screen.time()
            except screensaver.ScreensaverError:
                screen["secondsActive"] = None
        return 200, {
            "battery": self.battery_reader(),
            "screen": screen,
            "login": self.login_state(),
            "timestamp": _now(),
        }

    def _no_session(self) -> tuple[int, dict] | None:
        if self._session() == "none":
            return 503, {"error": screensaver.NO_SESSION, "code": "no-session"}
        return None

    def lock(self) -> tuple[int, dict]:
        if self._session() == "wayland":
            return 503, {
                "error": "cinnamon-screensaver is disabled in wayland sessions",
                "code": "wayland",
            }
        missing = self._no_session()
        if missing:
            return missing
        try:
            method = self.screen.lock()
        except screensaver.ScreensaverError as exc:
            return 503, {"error": str(exc), "code": exc.code}
        log.info("screen locked via %s", method)
        return 200, {"locked": True, "method": method, "timestamp": _now()}

    def unlock(self) -> tuple[int, dict]:
        if not self.allow_unlock:
            return 403, {
                "error": "remote unlock is turned off on this host",
                "code": "unlock-disabled",
            }
        if self._session() == "wayland":
            return 503, {
                "error": "cinnamon-screensaver is disabled in wayland sessions",
                "code": "wayland",
            }
        missing = self._no_session()
        if missing:
            return missing
        now = time.monotonic()
        if now - self._last_unlock < UNLOCK_COOLDOWN:
            return 429, {"error": "an unlock was just sent", "code": "rate_limited"}
        self._last_unlock = now
        try:
            method = self.screen.unlock()
        except screensaver.ScreensaverError as exc:
            log.warning("remote unlock failed: %s", exc)
            return 503, {"error": str(exc), "code": exc.code}
        log.warning("screen unlocked remotely via %s", method)
        return 200, {
            "unlocked": method != "already-unlocked",
            "method": method,
            "timestamp": _now(),
        }

    # -- login ----------------------------------------------------------

    def login_supported(self) -> bool:
        """True when this host can log you in: the switch, the RP ID and an origin."""
        return bool(self.allow_login and self.rp_id and self.rp_origins)

    def _passkey_server(self):
        if self._server_cache is None and self.login_supported():
            try:
                self._server_cache = passkey.server(self.rp_id, self.rp_origins)
            except Exception:  # pragma: no cover - defensive
                log.warning("cannot build the passkey server")
                self._server_cache = None
        return self._server_cache

    def _helper_status(self) -> dict:
        try:
            reply = self.login_helper.status()
        except login_module.LoginError:
            return {}
        return reply if isinstance(reply, dict) and reply.get("ok") else {}

    def login_state(self) -> dict:
        status = self._helper_status()
        greeter = status.get("greeter")
        if greeter is None:
            greeter = self._session() == "none"
        return {
            "supported": self.login_supported(),
            "greeter": bool(greeter),
            "hasPassword": bool(status.get("hasPassword")),
            "passkeys": self.passkeys.count(),
            "attemptsLeft": self.attempts.left(),
        }

    def _login_blocked(self) -> tuple[int, dict] | None:
        if not self.login_supported():
            return 403, {
                "error": "remote login is not set up on this host",
                "code": "login-disabled",
            }
        return None

    def _login_result(self, reply: dict, offer: bool = False) -> tuple[int, dict]:
        """Turn one helper reply into an HTTP answer. Shared by both paths."""
        code = reply.get("code")
        if reply.get("ok"):
            self.attempts.reset()
            log.warning("remote login: the session started")
            return 200, {
                "ok": True,
                "loggedIn": True,
                "offerPasskey": bool(offer),
                "savedPassword": bool(reply.get("savedPassword")),
                "timestamp": _now(),
            }
        if code == "bad-password":
            self.attempts.fail()
            left = self.attempts.left()
            log.warning("remote login: wrong password, %s tries left", left)
            return 401, {
                "error": f"the password was wrong, {left} tries left",
                "code": "bad-password",
                "attemptsLeft": left,
            }
        if code == "stale-password":
            log.warning("the stored password is out of date; the store is now empty")
            return 409, {
                "error": "the saved password is out of date",
                "code": "stale-password",
            }
        if code == "no-greeter":
            return 409, {
                "error": "the laptop is not at the login screen",
                "code": "no-greeter",
            }
        if code == "no-password":
            return 409, {
                "error": "type the password once to use the passkey",
                "code": "no-password",
            }
        if code == "timeout":
            return 504, {
                "error": "the login screen did not answer",
                "code": "timeout",
            }
        return 503, {
            "error": "the login helper could not log you in",
            "code": "login-unavailable",
        }

    # Answers that mean the login definitely did not happen. Any other answer,
    # or none at all, is checked against the real session before it counts as a
    # failure: the greeter may log in and still say nothing useful.
    LOGIN_REFUSALS = ("bad-password", "stale-password", "no-password", "no-greeter")

    def _session_running(self) -> bool:
        """True when this user has a desktop session right now."""
        try:
            status = self.login_helper.status()
        except login_module.LoginError:
            status = {}
        greeter = status.get("greeter") if isinstance(status, dict) else None
        if greeter is not None:
            return not greeter
        return self._session() not in ("none", "unknown")

    def _after_a_silent_helper(self, offer: bool) -> tuple[int, dict] | None:
        """The helper said nothing useful. Look at the session before failing."""
        if not self._session_running():
            return None
        log.warning("remote login: the helper gave no clear answer, but the session is up")
        return self._login_result({"ok": True}, offer=offer)

    def login(self, payload: dict) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        password = payload.get("password")
        if password is not None and not isinstance(password, str):
            return 400, {"error": "the password must be text", "code": "invalid"}
        if not self.attempts.allow():
            return 429, {
                "error": "too many wrong passwords, wait a few minutes",
                "code": "rate-limited",
            }
        offer = password is not None and self.passkeys.count() == 0 and self._passkey_server() is not None
        try:
            reply = self.login_helper.login(password)
        except login_module.LoginError as exc:
            recovered = self._after_a_silent_helper(offer)
            if recovered is not None:
                return recovered
            return 503, {"error": str(exc), "code": exc.code}
        if not reply.get("ok"):
            log.warning("remote login: the helper answered %r", reply.get("code"))
            if reply.get("code") not in self.LOGIN_REFUSALS:
                recovered = self._after_a_silent_helper(offer)
                if recovered is not None:
                    return recovered
        return self._login_result(reply, offer=offer)

    def passkey_options(self) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        server = self._passkey_server()
        if server is None:
            return 409, {
                "error": "passkeys are not set up on this laptop",
                "code": "passkey-unavailable",
            }
        records = self.passkeys.load()
        if not records:
            return 409, {
                "error": "no passkey is set up on this laptop",
                "code": "passkey-unavailable",
            }
        status = self._helper_status()
        if status and not status.get("hasPassword"):
            return 409, {
                "error": "type the password once to use the passkey",
                "code": "no-password",
            }
        try:
            credentials = [passkey.credential_from_record(record) for record in records]
            options, state = passkey.request_options(server, credentials)
        except passkey.PasskeyError as exc:
            return 409, {"error": str(exc), "code": "passkey-unavailable"}
        challenge = passkey.challenge_of(options)
        self.states.put(challenge, state)
        return 200, {**options, "challenge": challenge}

    def passkey_login(self, payload: dict) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        server = self._passkey_server()
        if server is None:
            return 409, {
                "error": "passkeys are not set up on this laptop",
                "code": "passkey-unavailable",
            }
        challenge = payload.get("challenge")
        if not isinstance(challenge, str) or not challenge:
            return 400, {"error": "the challenge is missing", "code": "invalid"}
        state = self.states.take(challenge)
        if state is None:
            return 401, {
                "error": "the passkey answer was too old, or already used",
                "code": "passkey-failed",
            }
        record = self.passkeys.find(str(payload.get("id") or ""))
        if record is None:
            return 401, {
                "error": "this passkey is not set up on the laptop",
                "code": "passkey-failed",
            }
        try:
            credential = passkey.credential_from_record(record)
            count = passkey.finish_assertion(
                server, state, [credential], payload, int(record.get("signCount") or 0)
            )
        except passkey.PasskeyError as exc:
            log.warning("passkey login failed: %s", exc)
            return 401, {
                "error": "the passkey did not check out",
                "code": "passkey-failed",
            }
        except Exception:  # pragma: no cover - defensive
            log.warning("passkey login failed: the answer could not be read")
            return 401, {
                "error": "the passkey did not check out",
                "code": "passkey-failed",
            }
        self.passkeys.update(record["credentialId"], count)
        try:
            reply = self.login_helper.login()
        except login_module.LoginError as exc:
            recovered = self._after_a_silent_helper(False)
            if recovered is not None:
                return recovered
            return 503, {"error": str(exc), "code": exc.code}
        if not reply.get("ok") and reply.get("code") not in self.LOGIN_REFUSALS:
            log.warning("remote login: the helper answered %r", reply.get("code"))
            recovered = self._after_a_silent_helper(False)
            if recovered is not None:
                return recovered
        return self._login_result(reply)

    def _user_id(self) -> bytes:
        name = getpass.getuser()
        return hashlib.sha256(f"latch:{name}".encode()).digest()[:16]

    def passkey_register_options(self, payload: dict) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        server = self._passkey_server()
        if server is None:
            return 409, {
                "error": "passkeys are not set up on this laptop",
                "code": "passkey-unavailable",
            }
        password = payload.get("password")
        if not isinstance(password, str) or not password:
            return 400, {"error": "the password is missing", "code": "invalid"}
        try:
            reply = self.login_helper.set_password(password)
        except login_module.LoginError as exc:
            return 503, {"error": str(exc), "code": exc.code}
        if not reply.get("ok"):
            if reply.get("code") == "bad-password":
                self.attempts.fail()
                return 401, {"error": "the password was wrong", "code": "bad-password"}
            return 503, {
                "error": "the login helper could not save the password",
                "code": "login-unavailable",
            }
        self.attempts.reset()
        try:
            options, state = passkey.creation_options(
                server, self._user_id(), getpass.getuser(), "Latch laptop login"
            )
        except passkey.PasskeyError as exc:
            return 503, {"error": str(exc), "code": "passkey-unavailable"}
        existing = [
            {"type": "public-key", "id": record["credentialId"]}
            for record in self.passkeys.load()
            if record.get("credentialId")
        ]
        if existing:
            options["excludeCredentials"] = existing
        challenge = passkey.challenge_of(options)
        self.states.put(challenge, state)
        return 200, {**options, "challenge": challenge}

    def passkey_register(self, payload: dict) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        server = self._passkey_server()
        if server is None:
            return 409, {
                "error": "passkeys are not set up on this laptop",
                "code": "passkey-unavailable",
            }
        challenge = payload.get("challenge")
        if not isinstance(challenge, str) or not challenge:
            return 400, {"error": "the challenge is missing", "code": "invalid"}
        state = self.states.take(challenge)
        if state is None:
            return 401, {
                "error": "the passkey answer was too old, or already used",
                "code": "passkey-failed",
            }
        try:
            record = passkey.finish_registration(server, state, payload)
        except passkey.PasskeyError as exc:
            log.warning("passkey registration failed: %s", exc)
            return 401, {"error": "the passkey did not check out", "code": "passkey-failed"}
        except Exception:  # pragma: no cover - defensive
            log.warning("passkey registration failed: the answer could not be read")
            return 401, {"error": "the passkey did not check out", "code": "passkey-failed"}
        record["createdAt"] = _now()
        record["rpId"] = self.rp_id
        count = self.passkeys.add(record)
        log.warning("a passkey was added for this laptop")
        return 200, {"ok": True, "passkeys": count}

    def passkey_remove(self) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        removed = self.passkeys.clear()
        if removed:
            log.warning("the laptop's passkeys were removed")
        return 200, {"ok": True, "removed": removed}

    def time(self) -> tuple[int, dict]:
        missing = self._no_session()
        if missing:
            return missing
        try:
            return 200, {"seconds": self.screen.time()}
        except screensaver.ScreensaverError as exc:
            return 503, {"error": str(exc), "code": exc.code}

    def _power(self, action: str, force: bool = False) -> tuple[int, dict]:
        if not self.allow_power:
            return 403, {
                "error": "remote power control is turned off on this host",
                "code": "power-disabled",
            }
        now = time.monotonic()
        if now - self._last_power < POWER_COOLDOWN:
            return 429, {"error": "a power action was just sent", "code": "rate_limited"}
        try:
            allowed = self.power.authorize(action)
        except Exception:  # pragma: no cover - defensive
            allowed = None
        if allowed is False:
            return 403, {
                "error": "polkit does not allow this user to " + action,
                "code": "not-authorized",
            }
        self._last_power = now
        try:
            method = self.power.schedule(action, force)
        except power_module.PowerError as exc:
            return 503, {"error": str(exc), "code": exc.code}
        log.warning("power action scheduled: %s (force=%s) via %s", action, force, method)
        return 202, {
            "scheduled": True,
            "action": action,
            "force": force,
            "method": method,
            "timestamp": _now(),
        }

    def reboot(self, force: bool = False) -> tuple[int, dict]:
        return self._power("reboot", force)

    def shutdown(self, force: bool = False) -> tuple[int, dict]:
        return self._power("shutdown", force)

    def tuning_status(self) -> tuple[int, dict]:
        return 200, self.tuning.status()

    def boreas(self) -> dict | None:
        """The capability object for the handshake, or None if the module is old."""
        check = getattr(self.tuning, "capabilities", None)
        if check is None:
            return None
        try:
            return check()
        except Exception:  # pragma: no cover - defensive
            return None

    def tuning_apply(self, payload: dict) -> tuple[int, dict]:
        action = payload.get("action")
        if not isinstance(action, str):
            return 400, {"error": "action must be a string", "code": "invalid"}
        try:
            return 200, self.tuning.apply(action, payload.get("value"))
        except tuning_module.TuningError as exc:
            status = 400 if exc.code == "invalid" else 503
            return status, {"error": str(exc), "code": exc.code}

    def media_capabilities(self) -> dict | None:
        """The media capability for the handshake, or None if the module is old."""
        check = getattr(self.media, "capabilities", None)
        if check is None:
            return None
        try:
            return check()
        except Exception:  # pragma: no cover - defensive
            return None

    def media_status(self) -> tuple[int, dict]:
        try:
            return 200, self.media.status()
        except media_module.MediaError as exc:
            return 503, {"error": str(exc), "code": exc.code}

    def media_apply(self, payload: dict) -> tuple[int, dict]:
        action = payload.get("action")
        if not isinstance(action, str):
            return 400, {"error": "action must be a string", "code": "invalid"}
        try:
            return 200, self.media.apply(action, payload.get("value"))
        except media_module.MediaError as exc:
            status = 400 if exc.code == "invalid" else 503
            return status, {"error": str(exc), "code": exc.code}

    def schedule_status(self) -> tuple[int, dict]:
        return 200, self.schedule.status()

    def schedule_create(self, payload: dict) -> tuple[int, dict]:
        """Queue a reboot or shutdown for later; it needs the same right as now."""
        if not self.allow_power:
            return 403, {
                "error": "remote power control is turned off on this host",
                "code": "power-disabled",
            }
        now = time.monotonic()
        if now - self._last_power < POWER_COOLDOWN:
            return 429, {"error": "a power action was just sent", "code": "rate_limited"}
        try:
            item = self.schedule.create(
                payload.get("action"),
                payload.get("minutes"),
                bool(payload.get("force")),
            )
        except schedule_module.ScheduleError as exc:
            return 400, {"error": str(exc), "code": exc.code}
        self._last_power = now
        log.warning("power scheduled: %s in %ss", item["action"], item["inSeconds"])
        return 201, item

    def schedule_cancel(self, payload: dict) -> tuple[int, dict]:
        entry_id = payload.get("id")
        if entry_id is not None and not isinstance(entry_id, str):
            return 400, {"error": "the id must be a string", "code": "invalid"}
        try:
            return 200, self.schedule.cancel(entry_id)
        except schedule_module.ScheduleError as exc:
            return 400, {"error": str(exc), "code": exc.code}


class LatchHandler(BaseHTTPRequestHandler):
    service: HostService
    server_version = f"latchd/{VERSION}"
    sys_version = ""

    def log_message(self, fmt: str, *args) -> None:
        log.info("%s - %s", self.address_string(), fmt % args)

    def _send(self, status: int, body: dict) -> None:
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def _require_auth(self) -> bool:
        if self.service.authorized(self.headers.get("Authorization")):
            return True
        self._send(401, {"error": "invalid or missing bearer token", "code": "unauthorized"})
        return False

    def do_GET(self) -> None:
        path = self.path.split("?")[0]
        if path == "/health":
            self._send(*self.service.health())
            return
        if path == "/status":
            if self._require_auth():
                self._send(*self.service.status())
            return
        if path == "/time":
            if self._require_auth():
                self._send(*self.service.time())
            return
        if path == "/tuning":
            if self._require_auth():
                self._send(*self.service.tuning_status())
            return
        if path == "/media":
            if self._require_auth():
                self._send(*self.service.media_status())
            return
        if path == "/schedule":
            if self._require_auth():
                self._send(*self.service.schedule_status())
            return
        self._send(404, {"error": "not found", "code": "not_found"})

    def do_POST(self) -> None:
        path, _, query = self.path.partition("?")
        # Read the body once, so the connection stays usable.
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        force = "force=1" in query or "force=true" in query
        if path == "/lock":
            if self._require_auth():
                self._send(*self.service.lock())
            return
        if path == "/unlock":
            if self._require_auth():
                self._send(*self.service.unlock())
            return
        if path == "/reboot":
            if self._require_auth():
                self._send(*self.service.reboot(force))
            return
        if path == "/shutdown":
            if self._require_auth():
                self._send(*self.service.shutdown(force))
            return
        if path == "/login/passkey/options":
            if self._require_auth():
                self._send(*self.service.passkey_options())
            return
        if path in (
            "/login",
            "/login/passkey",
            "/login/passkey/register/options",
            "/login/passkey/register",
            "/login/passkey/remove",
        ):
            if not self._require_auth():
                return
            if len(body) > 8 * 1024:
                self._send(413, {"error": "the body is too big", "code": "invalid"})
                return
            try:
                payload = json.loads(body or b"{}")
            except ValueError:
                self._send(400, {"error": "the body is not JSON", "code": "invalid"})
                return
            if not isinstance(payload, dict):
                self._send(400, {"error": "the body must be an object", "code": "invalid"})
                return
            if path == "/login":
                self._send(*self.service.login(payload))
            elif path == "/login/passkey":
                self._send(*self.service.passkey_login(payload))
            elif path == "/login/passkey/register/options":
                self._send(*self.service.passkey_register_options(payload))
            elif path == "/login/passkey/remove":
                self._send(*self.service.passkey_remove())
            else:
                self._send(*self.service.passkey_register(payload))
            return
        if path in ("/tuning", "/media", "/schedule", "/schedule/cancel"):
            if not self._require_auth():
                return
            if len(body) > 8 * 1024:
                self._send(413, {"error": "the body is too big", "code": "invalid"})
                return
            try:
                payload = json.loads(body or b"{}")
            except ValueError:
                self._send(400, {"error": "the body is not JSON", "code": "invalid"})
                return
            if not isinstance(payload, dict):
                self._send(400, {"error": "the body must be an object", "code": "invalid"})
                return
            if path == "/tuning":
                self._send(*self.service.tuning_apply(payload))
            elif path == "/media":
                self._send(*self.service.media_apply(payload))
            elif path == "/schedule":
                self._send(*self.service.schedule_create(payload))
            else:
                self._send(*self.service.schedule_cancel(payload))
            return
        self._send(404, {"error": "not found", "code": "not_found"})


def make_server(host: str, port: int, service: HostService) -> ThreadingHTTPServer:
    handler = type("BoundLatchHandler", (LatchHandler,), {"service": service})
    return ThreadingHTTPServer((host, port), handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Latch host control daemon")
    parser.add_argument("--host", default=os.environ.get("LATCH_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("LATCH_PORT", "8765")))
    parser.add_argument(
        "--env-file",
        default=os.environ.get("LATCH_ENV_FILE", str(DEFAULT_ENV_FILE)),
    )
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=os.environ.get("LATCH_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    token = load_token(Path(args.env_file))
    service = HostService(token)
    # A schedule made before the last restart still runs.
    schedule_module.arm()
    server = make_server(args.host, args.port, service)

    def stop(signum, _frame):
        log.info("signal %s, shutting down", signum)
        # shutdown() must not run on the serving thread.
        import threading

        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    log.info("latchd %s listening on http://%s:%d", VERSION, args.host, args.port)
    try:
        server.serve_forever()
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
