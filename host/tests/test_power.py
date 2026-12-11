import types

import power


def fake_run(returncode=0, stdout="", stderr=""):
    calls = []

    def run(argv, timeout=power.TIMEOUT):
        calls.append(argv)
        return types.SimpleNamespace(returncode=returncode, stdout=stdout, stderr=stderr)

    return run, calls


def test_authorize_maps_exit_codes(monkeypatch):
    run, _ = fake_run(returncode=0)
    monkeypatch.setattr(power, "_run", run)
    assert power.authorize("reboot") is True

    run, _ = fake_run(returncode=1)
    monkeypatch.setattr(power, "_run", run)
    assert power.authorize("shutdown") is False

    run, _ = fake_run(returncode=127)
    monkeypatch.setattr(power, "_run", run)
    assert power.authorize("reboot") is None


def test_schedule_names_the_systemctl_command(monkeypatch):
    monkeypatch.setattr(power, "DELAY", 600.0)
    assert power.schedule("reboot") == "systemctl reboot"
    assert power.schedule("shutdown", force=True) == "systemctl -i poweroff"


def test_schedule_rejects_unknown_action():
    try:
        power.schedule("suspend")
    except power.PowerError as exc:
        assert exc.code == "power"
    else:  # pragma: no cover
        raise AssertionError("expected PowerError")
