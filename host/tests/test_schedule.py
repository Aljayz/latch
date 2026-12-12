import json
import time

import pytest

import schedule


class FakePower:
    def __init__(self):
        self.ran = []

    def schedule(self, action, force=False):
        self.ran.append((action, force))
        return f"systemctl {action}"


@pytest.fixture
def store(tmp_path, monkeypatch):
    """A schedule in a temporary folder, with a stand-in for systemctl."""
    power = FakePower()
    monkeypatch.setattr(schedule, "SCHEDULE_FILE", tmp_path / "schedule.json")
    monkeypatch.setattr(schedule, "_entries", None)
    monkeypatch.setattr(schedule, "_timer", None)
    monkeypatch.setattr(schedule, "power", power)
    yield power
    if schedule._timer is not None:
        schedule._timer.cancel()
    schedule._entries = None
    schedule._timer = None


def test_create_queues_a_reboot(store):
    item = schedule.create("reboot", 15)

    assert item["action"] == "reboot"
    assert item["force"] is False
    assert 14 * 60 <= item["inSeconds"] <= 15 * 60
    assert schedule.status()["items"][0]["id"] == item["id"]


def test_create_keeps_the_force_flag(store):
    item = schedule.create("shutdown", 30, force=True)

    assert item["force"] is True
    assert schedule.status()["items"][0]["force"] is True


def test_the_saved_schedule_survives_a_restart(store):
    item = schedule.create("shutdown", 60)

    schedule._entries = None  # a fresh daemon reads the file
    items = schedule.status()["items"]

    assert [entry["id"] for entry in items] == [item["id"]]


def test_entries_are_sorted_by_time(store):
    later = schedule.create("shutdown", 60)
    sooner = schedule.create("reboot", 5)

    assert [entry["id"] for entry in schedule.status()["items"]] == [
        sooner["id"],
        later["id"],
    ]


def test_cancel_removes_one_entry(store):
    first = schedule.create("reboot", 10)
    second = schedule.create("shutdown", 20)

    assert schedule.cancel(first["id"]) == {"cancelled": 1}
    assert [entry["id"] for entry in schedule.status()["items"]] == [second["id"]]


def test_cancel_without_an_id_clears_everything(store):
    schedule.create("reboot", 10)
    schedule.create("shutdown", 20)

    assert schedule.cancel() == {"cancelled": 2}
    assert schedule.status()["items"] == []


def test_cancel_of_an_unknown_id_is_refused(store):
    schedule.create("reboot", 10)

    with pytest.raises(schedule.ScheduleError) as info:
        schedule.cancel("nope")

    assert info.value.code == "missing"
    assert len(schedule.status()["items"]) == 1


@pytest.mark.parametrize("minutes", [0, -1, 1.5, 1441, True, "30", None])
def test_minutes_must_be_a_whole_number_in_range(store, minutes):
    with pytest.raises(schedule.ScheduleError) as info:
        schedule.create("reboot", minutes)

    assert info.value.code == "invalid"
    assert schedule.status()["items"] == []


def test_the_action_must_be_reboot_or_shutdown(store):
    with pytest.raises(schedule.ScheduleError):
        schedule.create("suspend", 10)
    with pytest.raises(schedule.ScheduleError):
        schedule.create("reboot; rm -rf /", 10)


def test_only_a_few_entries_fit(store):
    for _ in range(schedule.MAX_ITEMS):
        schedule.create("reboot", 10)

    with pytest.raises(schedule.ScheduleError) as info:
        schedule.create("reboot", 10)

    assert "already" in str(info.value)


def test_expired_entries_are_dropped_when_read(store, tmp_path):
    path = schedule.SCHEDULE_FILE
    path.write_text(
        json.dumps(
            [
                {"id": "old", "action": "reboot", "at": time.time() - 60},
                {"id": "soon", "action": "shutdown", "at": time.time() + 600},
            ]
        )
    )

    assert [entry["id"] for entry in schedule.status()["items"]] == ["soon"]


def test_a_broken_file_means_no_schedule(store):
    schedule.SCHEDULE_FILE.write_text("not json")

    assert schedule.status() == {"supported": True, "items": []}


def test_the_timer_runs_the_first_action(store, monkeypatch):
    entry = schedule.create("reboot", 10, force=True)
    # Move the entry into the past, then run the timer body by hand.
    schedule._entries[0]["at"] = time.time() - 1
    schedule.SCHEDULE_FILE.write_text(json.dumps(schedule._entries))

    schedule._fire()

    assert store.ran == [("reboot", True)]
    assert schedule.status()["items"] == []
    assert entry["id"]
