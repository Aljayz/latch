#!/usr/bin/env python3
"""Latch host control daemon.

Binds to 127.0.0.1 only. Tailscale Serve terminates TLS and proxies to it.
Every route except /health needs a bearer token from the env file.
"""

from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import signal
import socket
import struct
import sys
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import admin as admin_module
import login as login_module
import media as media_module
import power as power_module
import schedule as schedule_module
import screensaver
import tuning as tuning_module
from battery import read_battery



def _version() -> str:
    """The version this host carries: the VERSION file beside app.py.

    scripts/set-app-version.mjs writes that file from mobile/app.json, so the
    daemon and the phone app always report the same number.
    """
    try:
        text = Path(__file__).with_name("VERSION").read_text().strip()
    except OSError:
        return "unknown"
    return text or "unknown"


VERSION = _version()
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


def _flag_off(name: str) -> bool:
    """An allow switch that stays off until this host turns it on.

    Admin approval releases a password, so it is the one feature that does not
    switch itself on.
    """
    value = os.environ.get(name, "0").strip().lower()
    return value in {"1", "true", "yes", "on"}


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
        admin: object | None = None,
        allow_admin: bool | None = None,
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
        if allow_admin is None:
            allow_admin = _flag_off("LATCH_ALLOW_ADMIN")
        self.allow_admin = allow_admin
        if admin is None:
            admin = admin_module.Queue(enabled=allow_admin)
        self.admin = admin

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
            "adminEnabled": self.allow_admin,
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

    def logout(self) -> tuple[int, dict]:
        """End the laptop's desktop session. The laptop shows its login screen."""
        missing = self._no_session()
        if missing:
            return missing
        try:
            method = self.screen.logout()
        except screensaver.ScreensaverError as exc:
            return 503, {"error": str(exc), "code": exc.code}
        log.warning("desktop session ended remotely via %s", method)
        return 200, {"loggedOut": True, "method": method, "timestamp": _now()}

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
        """True when this host may type a password into its login screen."""
        return bool(self.allow_login)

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
            "attemptsLeft": self.attempts.left(),
        }

    def _login_blocked(self) -> tuple[int, dict] | None:
        if not self.login_supported():
            return 403, {
                "error": "remote login is not set up on this host",
                "code": "login-disabled",
            }
        return None

    def _login_result(self, reply: dict) -> tuple[int, dict]:
        """Turn one helper reply into an HTTP answer."""
        code = reply.get("code")
        if reply.get("ok"):
            self.attempts.reset()
            log.warning("remote login: the session started")
            return 200, {
                "ok": True,
                "loggedIn": True,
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
        if code == "no-greeter":
            return 409, {
                "error": "the laptop is not at the login screen",
                "code": "no-greeter",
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
    LOGIN_REFUSALS = ("bad-password", "no-greeter")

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

    def _after_a_silent_helper(self) -> tuple[int, dict] | None:
        """The helper said nothing useful. Look at the session before failing."""
        if not self._session_running():
            return None
        log.warning("remote login: the helper gave no clear answer, but the session is up")
        return self._login_result({"ok": True})

    def login(self, payload: dict) -> tuple[int, dict]:
        blocked = self._login_blocked()
        if blocked:
            return blocked
        password = payload.get("password")
        if not isinstance(password, str) or not password:
            return 400, {"error": "the password is missing", "code": "invalid"}
        if not self.attempts.allow():
            return 429, {
                "error": "too many wrong passwords, wait a few minutes",
                "code": "rate-limited",
            }
        try:
            reply = self.login_helper.login(password)
        except login_module.LoginError as exc:
            recovered = self._after_a_silent_helper()
            if recovered is not None:
                return recovered
            return 503, {"error": str(exc), "code": exc.code}
        if not reply.get("ok"):
            log.warning("remote login: the helper answered %r", reply.get("code"))
            if reply.get("code") not in self.LOGIN_REFUSALS:
                recovered = self._after_a_silent_helper()
                if recovered is not None:
                    return recovered
        return self._login_result(reply)

    # -- admin approval --------------------------------------------------

    def _admin_blocked(self) -> tuple[int, dict] | None:
        if not self.allow_admin:
            return 403, {
                "error": "admin approval is turned off on this host",
                "code": "admin-disabled",
            }
        return None

    def approvals(self) -> tuple[int, dict]:
        """The requests that wait for the phone, and the live allow window."""
        blocked = self._admin_blocked()
        if blocked:
            return blocked
        return 200, self.admin.pending_state()

    def approve(self, payload: dict) -> tuple[int, dict]:
        """Allow one request once, or for five minutes."""
        blocked = self._admin_blocked()
        if blocked:
            return blocked
        try:
            request = self.admin.allow(
                payload.get("id"), payload.get("minutes", 0), payload.get("password")
            )
        except admin_module.AdminError as exc:
            return self._admin_error(exc)
        log.warning("admin request allowed (%s minutes) from the phone", payload.get("minutes", 0))
        return 200, {"ok": True, "request": request}

    def deny(self, payload: dict) -> tuple[int, dict]:
        blocked = self._admin_blocked()
        if blocked:
            return blocked
        try:
            request = self.admin.deny(payload.get("id"))
        except admin_module.AdminError as exc:
            return self._admin_error(exc)
        log.warning("admin request denied from the phone")
        return 200, {"ok": True, "request": request}

    def cancel_window(self) -> tuple[int, dict]:
        """End the five-minute allow window before its time runs out."""
        blocked = self._admin_blocked()
        if blocked:
            return blocked
        reply = self.admin.cancel_window()
        log.warning("the sudo allow window was stopped from the phone")
        return 200, reply

    def _admin_error(self, exc: admin_module.AdminError) -> tuple[int, dict]:
        status = 404 if exc.code == "not-found" else 409 if exc.code == "decided" else 400
        return status, {"error": str(exc), "code": exc.code}

    def admin_request(self, payload: dict) -> tuple[int, dict]:
        """One request from the root helper. It waits while the phone decides."""
        if not self.allow_admin:
            return 200, {"decision": "disabled"}
        user = payload.get("user")
        if not isinstance(user, str) or not user:
            return 400, {"error": "the user is missing", "code": "invalid"}
        reply = self.admin.submit(user, payload.get("argv"), payload.get("cwd"))
        return 200, reply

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

    def media_art(self) -> tuple[int, dict]:
        """The cover art of the current track, as a data URI the phone can use."""
        getter = getattr(self.media, "artwork", None)
        if getter is None:
            return 404, {"error": "this host does not read cover art", "code": "media"}
        try:
            image = getter()
        except media_module.MediaError as exc:
            return 503, {"error": str(exc), "code": exc.code}
        if not image:
            return 404, {"error": "there is no cover art for this track", "code": "media"}
        return 200, {"image": image}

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
        if path == "/media/art":
            if self._require_auth():
                self._send(*self.service.media_art())
            return
        if path == "/schedule":
            if self._require_auth():
                self._send(*self.service.schedule_status())
            return
        if path == "/approvals":
            if self._require_auth():
                self._send(*self.service.approvals())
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
        if path == "/logout":
            if self._require_auth():
                self._send(*self.service.logout())
            return
        if path == "/reboot":
            if self._require_auth():
                self._send(*self.service.reboot(force))
            return
        if path == "/shutdown":
            if self._require_auth():
                self._send(*self.service.shutdown(force))
            return
        if path == "/login":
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
            self._send(*self.service.login(payload))
            return
        if path in ("/approvals/allow", "/approvals/deny", "/approvals/cancel"):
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
            if path == "/approvals/allow":
                self._send(*self.service.approve(payload))
            elif path == "/approvals/deny":
                self._send(*self.service.deny(payload))
            else:
                self._send(*self.service.cancel_window())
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


class UnixHTTPServer(ThreadingHTTPServer):
    """The same small HTTP server, on a Unix socket instead of a TCP port.

    A blocking request holds one thread for up to a minute while the phone
    decides, so this stays threaded.
    """

    address_family = socket.AF_UNIX

    def server_bind(self) -> None:
        # A socket left behind by a crash would block the bind.
        try:
            os.unlink(self.server_address)
        except OSError:
            pass
        super().server_bind()
        os.chmod(self.server_address, 0o600)


# The unit the root helper runs in, as its cgroup names it.
ADMIN_UNIT_MARK = "latch-admin@"
# User units live under user.slice, so they cannot fake the mark by name.
ADMIN_SLICE_MARK = "system.slice"


def _read_cgroup(pid: int) -> str:
    return Path(f"/proc/{pid}/cgroup").read_text()


def peer_runs_admin_helper(pid: int, read_cgroup=None) -> bool:
    """True when the peer runs in the systemd unit only root can start.

    The daemon runs as the desktop user, and on some machines that user manager
    lives in its own user namespace. There host root reads as uid 65534, so a
    uid test refuses a real root helper. The cgroup is the reliable mark: only
    systemd writes it, and it names the unit inside the system slice. A user
    can start a unit called latch-admin@ too, but that unit lands under
    user.slice, so the slice is part of the test.
    """
    reader = read_cgroup or _read_cgroup
    try:
        text = reader(pid)
    except OSError:
        return False
    return ADMIN_UNIT_MARK in text and ADMIN_SLICE_MARK in text


class AdminHandler(LatchHandler):
    """The listener the root helper uses: Unix socket only, root peer only."""

    def log_message(self, fmt: str, *args) -> None:
        # A Unix socket has no address, and the base class would crash on one.
        log.info("admin helper - %s", fmt % args)

    def _peer(self) -> tuple[int, int, int] | None:
        try:
            raw = self.connection.getsockopt(
                socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i")
            )
        except OSError:
            return None
        return struct.unpack("3i", raw)

    def do_GET(self) -> None:  # noqa: N802 - the base class names it this way
        self._send(404, {"error": "not found", "code": "not_found"})

    def do_POST(self) -> None:  # noqa: N802 - the base class names it this way
        peer = self._peer()
        if peer is None:
            self._send(403, {"error": "the admin helper must run as root", "code": "forbidden"})
            return
        pid, uid, gid = peer
        allowed = peer_runs_admin_helper(pid)
        if not allowed:
            log.info("admin helper refused: pid %s uid %s gid %s is not the unit", pid, uid, gid)
            self._send(403, {"error": "the admin helper must run as root", "code": "forbidden"})
            return
        path = self.path.split("?")[0]
        if path != "/admin/request":
            self._send(404, {"error": "not found", "code": "not_found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length > 64 * 1024:
            self._send(413, {"error": "the body is too big", "code": "invalid"})
            return
        body = self.rfile.read(length) if length else b""
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            self._send(400, {"error": "the body is not JSON", "code": "invalid"})
            return
        if not isinstance(payload, dict):
            self._send(400, {"error": "the body must be an object", "code": "invalid"})
            return
        self._send(*self.service.admin_request(payload))


def make_admin_server(path: Path, service: HostService) -> UnixHTTPServer | None:
    """Start the helper listener, or say why it is off and keep serving HTTP."""
    handler = type("BoundAdminHandler", (AdminHandler,), {"service": service})
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        return UnixHTTPServer(str(path), handler)
    except OSError as exc:
        log.warning("the admin helper socket is off: %s", exc)
        return None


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
    # The root helper talks to the queue through this socket. Only root may
    # connect, so the mode stays 0600 even inside the state folder.
    admin_server = make_admin_server(admin_module.default_socket(), service)
    if admin_server is not None:
        import threading

        threading.Thread(target=admin_server.serve_forever, daemon=True).start()
        log.info("the admin helper socket is at %s", admin_server.server_address)

    def stop(signum, _frame):
        log.info("signal %s, shutting down", signum)
        # shutdown() must not run on the serving thread.
        import threading

        service.admin.close()
        threading.Thread(target=server.shutdown, daemon=True).start()
        if admin_server is not None:
            threading.Thread(target=admin_server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    log.info("latchd %s listening on http://%s:%d", VERSION, args.host, args.port)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        if admin_server is not None:
            admin_server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
