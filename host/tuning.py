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
import subprocess
from pathlib import Path

BOREASCTL = os.environ.get("LATCH_BOREASCTL_BIN", "boreasctl")
BOREASD = os.environ.get("LATCH_BOREASD_BIN", "boreasd")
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
        "aura": {"device": False, "mode": None, "color": None, "oneColor": False, "modes": []},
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
        },
    }


def _normalise(raw: dict) -> dict:
    modes = raw.get("modes") if isinstance(raw.get("modes"), list) else []
    named = [
        {"id": _int(item.get("id")), "name": str(item.get("name")), "builtin": bool(item.get("builtin"))}
        for item in modes
        if isinstance(item, dict) and isinstance(item.get("name"), str)
    ]

    profile = raw.get("profile")
    if not isinstance(profile, str):
        profile = _mode_name(modes, raw.get("mode"))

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
            "oneColor": bool(raw.get("aura_one_color")),
            "modes": [str(name) for name in raw.get("aura_modes") or [] if isinstance(name, str)],
        },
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
        },
    }


def status() -> dict:
    """The current tuning state, or a plain reason when no command may run."""
    caps, raw = _probe()
    if raw is None:
        log.info("tuning unavailable: %s", caps["reason"])
        return _unavailable(caps)
    return _normalise(raw)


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

    raise TuningError(f"unknown tuning action {action!r}", "invalid")


def apply(action: str, value) -> dict:
    """Send one allowlisted command to Boreas and return the new state.

    The host checks the capability again here, so a command is refused even
    when a client skips the hidden controls in the app.
    """
    caps, _ = _probe()
    if not caps["available"]:
        raise TuningError(caps["reason"] or "Boreas is not available", "unavailable")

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
