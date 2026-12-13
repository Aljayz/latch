import json
import types

import pytest

import tuning
from app import HostService

STATUS = {
    "mode": 0,
    "modes": [
        {"id": 2, "name": "Silent", "builtin": True},
        {"id": 0, "name": "Balanced", "builtin": True},
        {"id": 1, "name": "Turbo", "builtin": True},
    ],
    "mode_ac": 0,
    "mode_battery": 2,
    "profile": "balanced",
    "ac": True,
    "battery": {"capacity": 90, "status": "Charging", "limit": 90, "power_w": None},
    "fans": {"cpu": 2900, "gpu": 3000},
    "fan_curves": ["cpu", "gpu"],
    "temps": {"cpu": 64, "gpu": 54},
    "gpu": None,
    "kbd": {"brightness": 3, "max": 3},
    "aura": {"mode": "static", "color": [255, 0, 0], "color2": None, "zones": None},
    "aura_device": True,
    "aura_modes": ["static", "breathe"],
    "aura_one_color": True,
    "cpu_temp": {"min": 75, "max": 96, "target": None, "state": "off", "available": True},
    "temp_peak": {"max": 93, "at": "12.12 16:45:48", "mode": "Balanced"},
    "notice": "",
}

READY = {"supported": True, "installed": True, "available": True, "reason": None}


@pytest.fixture
def ready(monkeypatch):
    """A supported host where Boreas is installed, without touching this machine."""
    monkeypatch.setattr(tuning, "_support", lambda **kwargs: (True, None))
    monkeypatch.setattr(tuning, "_installed", lambda **kwargs: True)


def fake_run(command_rc=0, status_rc=0, payload=None):
    body = json.dumps(STATUS if payload is None else payload)
    calls = []

    def run(argv):
        calls.append(argv)
        if "status" in argv:
            return types.SimpleNamespace(
                returncode=status_rc,
                stdout=body if status_rc == 0 else "",
                stderr="" if status_rc == 0 else "Boreas did not give its state",
            )
        return types.SimpleNamespace(
            returncode=command_rc, stdout="", stderr="boreasd refused it"
        )

    return run, calls


def write_dmi(
    tmp_path,
    vendor="ASUSTeK COMPUTER INC.",
    product="ASUS TUF Gaming A15 FA506NCR",
    family="ASUS TUF Gaming A15",
):
    root = tmp_path / "dmi"
    root.mkdir()
    (root / "sys_vendor").write_text(f"{vendor}\n")
    (root / "product_name").write_text(f"{product}\n")
    (root / "product_family").write_text(f"{family}\n")
    return root


def kernel_path(tmp_path, present=True):
    path = tmp_path / "asus-interface"
    if present:
        path.mkdir()
    return [path]


def test_non_asus_laptop_is_not_supported(tmp_path):
    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(tmp_path, vendor="LENOVO"),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="/usr/bin/boreasctl",
        boreasd="/usr/bin/boreasd",
    )

    assert caps["supported"] is False
    assert caps["available"] is False
    assert "not an ASUS" in caps["reason"]


def test_asus_zenbook_is_not_supported(tmp_path):
    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(
            tmp_path,
            product="ASUS ZenBook 14 UX3405MA",
            family="Zenbook",
        ),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="/usr/bin/boreasctl",
        boreasd="/usr/bin/boreasd",
    )

    assert caps["supported"] is False
    assert "ROG or TUF" in caps["reason"]


def test_rog_on_windows_is_not_supported(tmp_path):
    caps = tuning.capabilities(
        system="Windows",
        dmi_dir=write_dmi(tmp_path),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="boreasctl",
        boreasd="boreasd",
    )

    assert caps["supported"] is False
    assert "Linux" in caps["reason"]


def test_rog_without_the_kernel_interface_is_not_supported(tmp_path):
    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(tmp_path),
        kernel_paths=kernel_path(tmp_path, present=False),
        boreasctl="boreasctl",
        boreasd="boreasd",
    )

    assert caps["supported"] is False
    assert "kernel interface" in caps["reason"]


def test_linux_rog_without_boreas_is_installed_false(tmp_path):
    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(tmp_path),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="",
        boreasd="",
    )

    assert caps["supported"] is True
    assert caps["installed"] is False
    assert caps["available"] is False
    assert "not installed" in caps["reason"]


def test_linux_rog_with_boreas_ready(monkeypatch, tmp_path):
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(tmp_path),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="boreasctl",
        boreasd="boreasd",
    )

    assert caps == READY
    assert calls == [["boreasctl", "status"]]


def test_linux_rog_with_a_silent_daemon_is_not_available(monkeypatch, tmp_path):
    run, _ = fake_run(status_rc=1)
    monkeypatch.setattr(tuning, "_run", run)

    caps = tuning.capabilities(
        system="Linux",
        dmi_dir=write_dmi(tmp_path),
        kernel_paths=kernel_path(tmp_path),
        boreasctl="boreasctl",
        boreasd="boreasd",
    )

    assert caps["supported"] is True
    assert caps["installed"] is True
    assert caps["available"] is False
    assert "does not answer" in caps["reason"]


def test_status_normalises_the_boreas_state(ready, monkeypatch):
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    state = tuning.status()

    assert calls == [["boreasctl", "status"]]
    assert state["available"] is True
    assert state["supported"] is True
    assert state["installed"] is True
    assert state["profile"] == "balanced"
    assert [mode["name"] for mode in state["modes"]] == ["Silent", "Balanced", "Turbo"]
    assert state["auto"] == {"onAc": "balanced", "onBattery": "silent"}
    assert state["battery"]["limit"] == 90
    assert state["temps"] == {"cpu": 64, "gpu": 54}
    assert state["keyboard"] == {"brightness": 3, "max": 3}
    assert state["aura"]["color"] == [255, 0, 0]
    assert state["cpuTemp"]["state"] == "off"
    assert state["capabilities"] == {
        "modes": True,
        "keyboardBacklight": True,
        "chargeLimit": True,
        "cpuTempTarget": True,
        "gpuMode": False,
        "fanCurves": True,
        "aura": True,
        "auraSpeed": False,
        "keyActions": False,
    }


def test_status_reports_a_silent_daemon(ready, monkeypatch):
    run, _ = fake_run(status_rc=1)
    monkeypatch.setattr(tuning, "_run", run)

    state = tuning.status()

    assert state["available"] is False
    assert state["supported"] is True
    assert state["installed"] is True
    assert "does not answer" in state["reason"]


def test_status_without_boreas_keeps_the_supported_flag(monkeypatch):
    monkeypatch.setattr(tuning, "_support", lambda **kwargs: (True, None))
    monkeypatch.setattr(tuning, "_installed", lambda **kwargs: False)

    state = tuning.status()

    assert state["available"] is False
    assert state["supported"] is True
    assert state["installed"] is False
    assert state["modes"] == []
    assert state["capabilities"]["modes"] is False


def test_apply_sends_one_fixed_command_and_reads_back(ready, monkeypatch):
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    state = tuning.apply("keyboard", 2)

    assert ["boreasctl", "kbd", "2"] in calls
    assert calls[0] == ["boreasctl", "status"]
    assert state["available"] is True


def test_apply_accepts_the_cpu_temp_default(ready, monkeypatch):
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    tuning.apply("cpuTemp", "default")

    assert ["boreasctl", "cputemp", "default"] in calls


def test_apply_is_refused_when_the_host_is_not_supported(monkeypatch):
    monkeypatch.setattr(
        tuning, "_support", lambda **kwargs: (False, "This laptop is not an ASUS.")
    )
    monkeypatch.setattr(tuning, "_installed", lambda **kwargs: True)
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    with pytest.raises(tuning.TuningError) as info:
        tuning.apply("mode", "turbo")

    assert info.value.code == "unavailable"
    assert calls == []


def test_apply_is_refused_when_boreas_is_not_installed(monkeypatch):
    monkeypatch.setattr(tuning, "_support", lambda **kwargs: (True, None))
    monkeypatch.setattr(tuning, "_installed", lambda **kwargs: False)
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    with pytest.raises(tuning.TuningError) as info:
        tuning.apply("mode", "turbo")

    assert info.value.code == "unavailable"
    assert calls == []


@pytest.mark.parametrize(
    "action,value",
    [
        ("mode", "turbo; reboot"),
        ("mode", "next"),
        ("keyboard", 4),
        ("keyboard", -1),
        ("charge", 39),
        ("charge", 101),
        ("charge", True),
        ("cpuTemp", 100),
        ("cpuTemp", "hot"),
        ("gpu", "mux"),
        ("rm", "-rf"),
    ],
)
def test_apply_refuses_anything_not_allowlisted(ready, monkeypatch, action, value):
    run, calls = fake_run()
    monkeypatch.setattr(tuning, "_run", run)

    with pytest.raises(tuning.TuningError) as info:
        tuning.apply(action, value)

    assert info.value.code == "invalid"
    assert all(call == ["boreasctl", "status"] for call in calls)


def test_apply_passes_a_failed_command_as_a_tuning_error(ready, monkeypatch):
    run, _ = fake_run(command_rc=2)
    monkeypatch.setattr(tuning, "_run", run)

    with pytest.raises(tuning.TuningError) as info:
        tuning.apply("mode", "turbo")

    assert info.value.code == "tuning"
    assert "boreasd refused it" in str(info.value)


class FakeTuning:
    def capabilities(self):
        return {"supported": False, "installed": False, "available": False, "reason": "test host"}

    def status(self):
        return {"available": False}

    def apply(self, action, value):
        tuning._command(action, value)
        return {"available": True}


class RefusingTuning(FakeTuning):
    def apply(self, action, value):
        raise tuning.TuningError("Boreas is not installed on this host.", "unavailable")


def test_service_reports_boreas_in_the_handshake():
    status, body = HostService("tok", tuning=FakeTuning()).health()

    assert status == 200
    assert body["boreas"]["supported"] is False
    assert body["boreas"]["reason"] == "test host"


def test_service_maps_refusals_to_http_codes():
    service = HostService("tok", tuning=FakeTuning())

    status, body = service.tuning_apply({"action": "mode", "value": "next"})
    assert status == 400
    assert body["code"] == "invalid"

    status, body = service.tuning_apply({"value": "turbo"})
    assert status == 400
    assert body["code"] == "invalid"


def test_service_maps_an_unavailable_host_to_503():
    status, body = HostService("tok", tuning=RefusingTuning()).tuning_apply(
        {"action": "mode", "value": "turbo"}
    )

    assert status == 503
    assert body["code"] == "unavailable"
