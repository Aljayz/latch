"""ASUS ROG and TUF tuning through the Boreas daemon.

Boreas (`boreasd`) owns the kernel interfaces and masks asusd, so Latch must
not write them itself. This module asks `boreasctl` for the state and sends it
one fixed command at a time. It never uses a shell, and every value is checked
against a short allowlist first.
"""

from __future__ import annotations

import json
import logging
import os
import platform
import shutil
import socket
import subprocess
from pathlib import Path

BOREASCTL = os.environ.get("LATCH_BOREASCTL_BIN", "boreasctl")
BOREASD = os.environ.get("LATCH_BOREASD_BIN", "boreasd")
# The command line has no aura effect or speed, but the daemon socket does.
BOREAS_SOCKET = os.environ.get("LATCH_BOREAS_SOCKET", "/run/boreas.sock")
TIMEOUT = float(os.environ.get("LATCH_TUNING_TIMEOUT", "6"))

DMI_DIR = Path(os.environ.get("LATCH_DMI_DIR", "/sys/class/dmi/id"))
# One of these must exist before any command can reach the hardware.
ASUS_INTERFACES = (
    Path("/sys/devices/platform/asus-nb-wmi"),
    Path("/sys/class/firmware-attributes/asus-armoury"),
    Path("/sys/module/asus_wmi"),
    Path("/sys/module/asus_armoury"),
)
ASUS_VENDORS = ("asus", "asustek")
MODEL_HINTS = ("rog", "tuf")

MODES = ("silent", "balanced", "turbo")
GPU_MODES = ("eco", "standard", "optimized", "ultimate", "smart")
CHARGE_MIN, CHARGE_MAX = 40, 100
TEMP_MIN, TEMP_MAX = 75, 95
AURA_MODES = (
    "static",
    "breathe",
    "cycle",
    "rainbow",
    "star",
    "rain",
    "highlight",
    "laser",
    "ripple",
    "strobe",
    "comet",
    "flash",
    "heatmap",
    "gpu",
    "battery",
)
AURA_SPEEDS = ("slow", "normal", "fast")
ROG_KEY_ACTIONS = ("open", "next", "none")
FAN_KEY_ACTIONS = ("next", "none")

log = logging.getLogger("latchd.tuning")


class TuningError(RuntimeError):
    """Raised when a tuning value is refused or the daemon does not answer."""

    def __init__(self, message: str, code: str = "tuning") -> None:
        super().__init__(message)
        self.code = code


def _run(argv: list[str]) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
            check=False,
        )
    except FileNotFoundError as exc:
        raise TuningError(f"{argv[0]} is not installed", "unavailable") from exc
    except subprocess.TimeoutExpired as exc:
        raise TuningError(f"{argv[0]} did not answer in time", "unavailable") from exc


def _raw_status() -> dict:
    proc = _run([BOREASCTL, "status"])
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip().splitlines()
        raise TuningError(
            detail[0] if detail else "Boreas did not give its state",
            "unavailable",
        )
    try:
        data = json.loads(proc.stdout)
    except ValueError as exc:
        raise TuningError("Boreas sent a state the daemon cannot read", "unavailable") from exc
    if not isinstance(data, dict):
        raise TuningError("Boreas sent a state the daemon cannot read", "unavailable")
    return data


def _number(value) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value


def _int(value) -> int | None:
    num = _number(value)
    return int(num) if num is not None else None


def _mode_name(modes: list, mode_id) -> str | None:
    for item in modes:
        if isinstance(item, dict) and item.get("id") == mode_id:
            name = item.get("name")
            if isinstance(name, str):
                return name.lower()
    return None


def _read_dmi(dmi_dir: Path, name: str) -> str:
    try:
        return (dmi_dir / name).read_text(errors="replace").strip()
    except OSError:
        return ""


def _support(
    system: str | None = None,
    dmi_dir: Path | str | None = None,
    kernel_paths=None,
) -> tuple[bool, str | None]:
    """Linux on an ASUS ROG or TUF machine with the ASUS kernel interface.

    The brand and model are only a hint. The kernel interface must be there
    too, because a label alone cannot take a tuning command.
    """
    if system is None:
        system = platform.system()
    if system != "Linux":
        return False, "This host does not run Linux."

    root = Path(dmi_dir) if dmi_dir is not None else DMI_DIR
    vendor = _read_dmi(root, "sys_vendor").lower()
    if not any(name in vendor for name in ASUS_VENDORS):
        return False, "This laptop is not an ASUS."

    model = " ".join(
        (_read_dmi(root, "product_name"), _read_dmi(root, "product_family"))
    ).lower()
    if not any(hint in model for hint in MODEL_HINTS):
        return False, "This ASUS laptop is not a ROG or TUF model."

    paths = ASUS_INTERFACES if kernel_paths is None else kernel_paths
    if not any(Path(path).exists() for path in paths):
        return False, "The ASUS kernel interface (asus-wmi or asus-armoury) is not present."
    return True, None


def _installed(boreasctl: str | None = None, boreasd: str | None = None) -> bool:
    """Boreas needs both its command and its daemon on this host."""
    command = boreasctl if boreasctl is not None else shutil.which(BOREASCTL)
    daemon = boreasd if boreasd is not None else shutil.which(BOREASD)
    return bool(command) and bool(daemon)


def _probe(
    system: str | None = None,
    dmi_dir: Path | str | None = None,
    kernel_paths=None,
    boreasctl: str | None = None,
    boreasd: str | None = None,
) -> tuple[dict, dict | None]:
    """The capability object, and the Boreas state when it answered."""
    supported, reason = _support(system=system, dmi_dir=dmi_dir, kernel_paths=kernel_paths)
    installed = _installed(boreasctl=boreasctl, boreasd=boreasd)
    available = False
    raw = None

    if supported and installed:
        try:
            raw = _raw_status()
        except TuningError as exc:
            reason = f"Boreas is installed but does not answer: {exc}"
        else:
            available = True
            reason = None
    elif supported:
        reason = "Boreas is not installed on this host."

    return {
        "supported": supported,
        "installed": installed,
        "available": available,
        "reason": None if available else reason,
    }, raw


def capabilities(
    system: str | None = None,
    dmi_dir: Path | str | None = None,
    kernel_paths=None,
    boreasctl: str | None = None,
    boreasd: str | None = None,
) -> dict:
    """Linux, ASUS ROG/TUF hardware, Boreas installed and answering."""
    return _probe(
        system=system,
        dmi_dir=dmi_dir,
        kernel_paths=kernel_paths,
        boreasctl=boreasctl,
        boreasd=boreasd,
    )[0]


def _unavailable(caps: dict) -> dict:
    """The shape the app reads when no control may run."""
    return {
        "available": False,
        "supported": caps["supported"],
        "installed": caps["installed"],
        "reason": caps["reason"],
        "profile": None,
        "modes": [],
        "ac": False,
        "auto": {"onAc": None, "onBattery": None},
        "battery": {"capacity": None, "status": None, "limit": None, "powerW": None},
        "fans": {"cpu": None, "gpu": None},
        "temps": {"cpu": None, "gpu": None},
        "keyboard": {"brightness": None, "max": 0},
        "aura": {
            "device": False,
            "mode": None,
            "color": None,
            "speed": None,
            "oneColor": False,
            "modes": [],
        },
        "rogKey": None,
        "fanKey": None,
        "keysListening": False,
        "cpuTemp": {"min": None, "max": None, "target": None, "state": None},
        "gpu": None,
        "fanCurves": [],
        "tempPeak": None,
        "notice": "",
        "capabilities": {
            "modes": False,
            "keyboardBacklight": False,
            "chargeLimit": False,
            "cpuTempTarget": False,
            "gpuMode": False,
            "fanCurves": False,
            "aura": False,
            "auraSpeed": False,
            "keyActions": False,
        },
    }


def _normalise(raw: dict) -> dict:
    modes = raw.get("modes") if isinstance(raw.get("modes"), list) else []
    named = [
        {"id": _int(item.get("id")), "name": str(item.get("name")), "builtin": bool(item.get("builtin"))}
        for item in modes
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    ]

    # The mode id names the chosen mode, and its name is what the app shows.
    # Boreas also reports a hardware profile, but that one says "performance"
    # for Turbo and "quiet" for Silent, so the app could not match a button.
    profile = _mode_name(modes, raw.get("mode"))
    if profile is None and isinstance(raw.get("profile"), str):
        profile = raw["profile"].lower()

    battery = raw.get("battery") if isinstance(raw.get("battery"), dict) else {}
    fans = raw.get("fans") if isinstance(raw.get("fans"), dict) else {}
    temps = raw.get("temps") if isinstance(raw.get("temps"), dict) else {}
    kbd = raw.get("kbd") if isinstance(raw.get("kbd"), dict) else {}
    aura = raw.get("aura") if isinstance(raw.get("aura"), dict) else {}
    cpu_temp = raw.get("cpu_temp") if isinstance(raw.get("cpu_temp"), dict) else {}

    limit = _int(battery.get("limit"))
    temp_available = bool(cpu_temp.get("available"))
    kbd_max = _int(kbd.get("max")) or 0
    gpu = raw.get("gpu") if isinstance(raw.get("gpu"), str) else None
    aura_device = bool(raw.get("aura_device"))
    fan_curves = [str(name) for name in raw.get("fan_curves") or [] if isinstance(name, str)]

    color = aura.get("color")
    aura_color = (
        [c for c in color if isinstance(c, int)][:3]
        if isinstance(color, list) and len(color) >= 3
        else None
    )

    return {
        "available": True,
        "supported": True,
        "installed": True,
        "reason": None,
        "profile": profile,
        "modes": named,
        "ac": bool(raw.get("ac")),
        "auto": {
            "onAc": _mode_name(modes, raw.get("mode_ac")),
            "onBattery": _mode_name(modes, raw.get("mode_battery")),
        },
        "battery": {
            "capacity": _int(battery.get("capacity")),
            "status": battery.get("status") if isinstance(battery.get("status"), str) else None,
            "limit": limit,
            "powerW": _number(battery.get("power_w")),
        },
        "fans": {"cpu": _int(fans.get("cpu")), "gpu": _int(fans.get("gpu"))},
        "temps": {"cpu": _int(temps.get("cpu")), "gpu": _int(temps.get("gpu"))},
        "keyboard": {"brightness": _int(kbd.get("brightness")), "max": kbd_max},
        "aura": {
            "device": aura_device,
            "mode": aura.get("mode") if isinstance(aura.get("mode"), str) else None,
            "color": aura_color,
            "speed": aura.get("speed") if isinstance(aura.get("speed"), str) else None,
            "oneColor": bool(raw.get("aura_one_color")),
            "modes": [str(name) for name in raw.get("aura_modes") or [] if isinstance(name, str)],
        },
        "rogKey": raw.get("rog_key") if isinstance(raw.get("rog_key"), str) else None,
        "fanKey": raw.get("fan_key") if isinstance(raw.get("fan_key"), str) else None,
        "keysListening": bool(raw.get("keys_listening")),
        "cpuTemp": {
            "min": _int(cpu_temp.get("min")),
            "max": _int(cpu_temp.get("max")),
            "target": _int(cpu_temp.get("target")),
            "state": cpu_temp.get("state") if isinstance(cpu_temp.get("state"), str) else None,
        },
        "gpu": gpu,
        "fanCurves": fan_curves,
        "tempPeak": _int((raw.get("temp_peak") or {}).get("max"))
        if isinstance(raw.get("temp_peak"), dict)
        else None,
        "notice": raw.get("notice") if isinstance(raw.get("notice"), str) else "",
        "capabilities": {
            "modes": bool(named),
            "keyboardBacklight": kbd_max > 0,
            "chargeLimit": limit is not None,
            "cpuTempTarget": temp_available,
            "gpuMode": gpu is not None,
            "fanCurves": bool(fan_curves),
            "aura": aura_device,
            "auraSpeed": isinstance(aura.get("speed"), str),
            "keyActions": isinstance(raw.get("rog_key"), str)
            or isinstance(raw.get("fan_key"), str),
        },
    }


def status() -> dict:
    """The current tuning state, or a plain reason when no command may run."""
    caps, raw = _probe()
    if raw is None:
        log.info("tuning unavailable: %s", caps["reason"])
        return _unavailable(caps)
    return _normalise(raw)


def _daemon(payload: dict) -> dict:
    """Send one command to boreasd and return its reply.

    The daemon owns the keyboard lighting, and only its socket can set an aura
    effect or its speed. The socket is a local file, so this stays on the host.
    """
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(TIMEOUT)
            sock.connect(BOREAS_SOCKET)
            sock.sendall((json.dumps(payload) + "\n").encode())
            buf = b""
            while not buf.endswith(b"\n"):
                chunk = sock.recv(65536)
                if not chunk:
                    break
                buf += chunk
    except OSError as exc:
        raise TuningError(f"Boreas did not answer: {exc}", "unavailable") from exc
    try:
        reply = json.loads(buf or b"{}")
    except ValueError as exc:
        raise TuningError("Boreas sent a reply the daemon cannot read", "unavailable") from exc
    if not isinstance(reply, dict) or not reply.get("ok"):
        detail = reply.get("error") if isinstance(reply, dict) else None
        raise TuningError(str(detail or "Boreas refused the change"), "tuning")
    return reply


def _set_aura(mode: str | None = None, speed: str | None = None) -> None:
    """Change the keyboard effect or its speed, and keep the current colors."""
    raw = _raw_status()
    current = raw.get("aura") if isinstance(raw.get("aura"), dict) else {}

    chosen = mode or (current.get("mode") if isinstance(current.get("mode"), str) else "static")
    if chosen not in AURA_MODES:
        raise TuningError(f"unknown keyboard effect {chosen!r}", "invalid")

    picked = speed or (
        current.get("speed") if current.get("speed") in AURA_SPEEDS else "normal"
    )
    if picked not in AURA_SPEEDS:
        raise TuningError("the effect speed must be slow, normal or fast", "invalid")

    color = current.get("color")
    if not (isinstance(color, list) and len(color) >= 3):
        color = [255, 0, 0]
    payload = {
        "cmd": "set_aura",
        "mode": chosen,
        "color": [_int(c) or 0 for c in color[:3]],
        "speed": picked,
    }
    color2 = current.get("color2")
    if isinstance(color2, list) and len(color2) >= 3:
        payload["color2"] = [_int(c) or 0 for c in color2[:3]]
    _daemon(payload)


def _command(action: str, value) -> list[str]:
    if action == "mode":
        if not isinstance(value, str) or value.lower() not in MODES:
            raise TuningError("the mode must be silent, balanced or turbo", "invalid")
        return [BOREASCTL, "mode", value.lower()]

    if action == "keyboard":
        level = _int(value)
        if level is None or not 0 <= level <= 3:
            raise TuningError("the keyboard light must be 0 to 3", "invalid")
        return [BOREASCTL, "kbd", str(level)]

    if action == "charge":
        limit = _int(value)
        if limit is None or not CHARGE_MIN <= limit <= CHARGE_MAX:
            raise TuningError(
                f"the charge limit must be {CHARGE_MIN} to {CHARGE_MAX}",
                "invalid",
            )
        return [BOREASCTL, "charge", str(limit)]

    if action == "cpuTemp":
        if value == "default":
            return [BOREASCTL, "cputemp", "default"]
        target = _int(value)
        if target is None or not TEMP_MIN <= target <= TEMP_MAX:
            raise TuningError(
                f"the CPU temperature target must be {TEMP_MIN} to {TEMP_MAX}",
                "invalid",
            )
        return [BOREASCTL, "cputemp", str(target)]

    if action == "gpu":
        if not isinstance(value, str) or value.lower() not in GPU_MODES:
            raise TuningError("unknown GPU mode", "invalid")
        return [BOREASCTL, "gpu", value.lower()]

    if action == "rogKey":
        if not isinstance(value, str) or value.lower() not in ROG_KEY_ACTIONS:
            raise TuningError("the ROG key must open Boreas, pick the next mode or do nothing", "invalid")
        return [BOREASCTL, "rog-key", value.lower()]

    if action == "fanKey":
        if not isinstance(value, str) or value.lower() not in FAN_KEY_ACTIONS:
            raise TuningError("the fan key must pick the next mode or do nothing", "invalid")
        return [BOREASCTL, "fan-key", value.lower()]

    raise TuningError(f"unknown tuning action {action!r}", "invalid")


def apply(action: str, value) -> dict:
    """Send one allowlisted command to Boreas and return the new state.

    The host checks the capability again here, so a command is refused even
    when a client skips the hidden controls in the app.
    """
    caps, _ = _probe()
    if not caps["available"]:
        raise TuningError(caps["reason"] or "Boreas is not available", "unavailable")

    # The lighting effect and its speed go to the daemon socket, not the tool.
    if action in ("auraEffect", "auraSpeed"):
        if not isinstance(value, str) or value.lower() not in (
            AURA_MODES if action == "auraEffect" else AURA_SPEEDS
        ):
            raise TuningError(
                "unknown keyboard effect"
                if action == "auraEffect"
                else "the effect speed must be slow, normal or fast",
                "invalid",
            )
        _set_aura(
            mode=value.lower() if action == "auraEffect" else None,
            speed=value.lower() if action == "auraSpeed" else None,
        )
        log.info("tuning command: set_aura via %s", BOREAS_SOCKET)
        return status()

    argv = _command(action, value)
    proc = _run(argv)
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip().splitlines()
        raise TuningError(
            detail[0] if detail else f"{' '.join(argv)} failed",
            "tuning",
        )
    log.info("tuning command: %s", " ".join(argv))
    return status()
