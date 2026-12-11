from pathlib import Path

import battery


def make_battery(root: Path, name: str, **values) -> Path:
    node = root / name
    node.mkdir(parents=True)
    node.joinpath("present").write_text("1\n")
    for key, value in values.items():
        node.joinpath(key).write_text(f"{value}\n")
    return node


def test_reads_bat0_and_computes_watts(tmp_path):
    make_battery(
        tmp_path,
        "BAT0",
        capacity=87,
        status="Discharging",
        voltage_now=12100000,
        current_now=1200000,
    )

    result = battery.read_battery(tmp_path)

    assert result["present"] is True
    assert result["battery"] == "BAT0"
    assert result["capacity"] == 87
    assert result["status"] == "Discharging"
    # (12.1 V * 1.20 A)
    assert result["watts"] == 14.52


def test_skips_absent_bat0_and_uses_bat1(tmp_path):
    absent = tmp_path / "BAT0"
    absent.mkdir()
    absent.joinpath("present").write_text("0\n")
    make_battery(tmp_path, "BAT1", capacity=42, status="Charging", voltage_now=8000000)

    result = battery.read_battery(tmp_path)

    assert result["battery"] == "BAT1"
    assert result["capacity"] == 42
    assert result["status"] == "Charging"
    assert result["watts"] is None


def test_zero_current_now_gives_null_watts(tmp_path):
    make_battery(
        tmp_path,
        "BAT0",
        capacity=100,
        status="Full",
        voltage_now=12600000,
        current_now=0,
    )

    result = battery.read_battery(tmp_path)

    assert result["capacity"] == 100
    assert result["watts"] is None


def test_missing_capacity_file_degrades_gracefully(tmp_path):
    make_battery(tmp_path, "BAT0", status="Discharging")

    result = battery.read_battery(tmp_path)

    assert result["present"] is True
    assert result["capacity"] is None
    assert result["status"] == "Discharging"


def test_no_battery(tmp_path):
    result = battery.read_battery(tmp_path)

    assert result == {
        "present": False,
        "battery": None,
        "capacity": None,
        "status": None,
        "watts": None,
    }
