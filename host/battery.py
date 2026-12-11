"""Battery telemetry from the Linux kernel sysfs tree.

No external commands are used: every value is read from
/sys/class/power_supply/BAT* (BAT0, BAT1, BAT2 ...), so the daemon works
without upower, acpi or any other tool.
"""

from __future__ import annotations

import os
from pathlib import Path

# Overridable so the tests can point at a temporary tree.
POWER_SUPPLY = Path(os.environ.get("LATCH_POWER_SUPPLY", "/sys/class/power_supply"))

# voltage_now and current_now are in microvolts and microamps.
MICRO_SCALE = 1_000_000_000_000.0


def _read(base: Path, name: str) -> str | None:
    try:
        return (base / name).read_text().strip()
    except OSError:
        return None


def _read_int(base: Path, name: str) -> int | None:
    raw = _read(base, name)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def batteries(root: Path = POWER_SUPPLY) -> list[Path]:
    """Return the present battery nodes, sorted (BAT0 before BAT1)."""
    found = []
    for node in sorted(root.glob("BAT*")):
        if node.is_dir() and _read(node, "present") == "1":
            found.append(node)
    return found


def read_battery(root: Path = POWER_SUPPLY) -> dict:
    """Return capacity, status and instantaneous wattage.

    Optional sysfs files never raise: the matching field is null instead.
    """
    nodes = batteries(root)
    if not nodes:
        return {
            "present": False,
            "battery": None,
            "capacity": None,
            "status": None,
            "watts": None,
        }

    node = nodes[0]
    voltage = _read_int(node, "voltage_now")
    current = _read_int(node, "current_now")

    watts = None
    if voltage is not None and current is not None and voltage >= 1 and current >= 1:
        watts = round((voltage * current) / MICRO_SCALE, 2)

    return {
        "present": True,
        "battery": node.name,
        "capacity": _read_int(node, "capacity"),
        "status": _read(node, "status"),
        "watts": watts,
    }
