import json
import os
import stat
import threading
import time

import admin
import pytest


def build(tmp_path, clock, enabled=True):
    audit = admin.Audit(tmp_path / "admin-audit.jsonl")
    return admin.Queue(audit=audit, now=lambda: clock[0], enabled=enabled)


def wait_for_pending(queue, count=1, limit=2.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        pending = queue.pending_state()["pending"]
        if len(pending) >= count:
            return pending
        time.sleep(0.01)
    return queue.pending_state()["pending"]


def submit_in_thread(queue, argv, replies, index=0, timeout=5.0):
    def work():
        replies[index] = queue.submit("aljayz", argv, "/home/aljayz/project", timeout=timeout)

    thread = threading.Thread(target=work)
    thread.start()
    return thread


def test_deny_releases_nothing_and_is_logged(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "apt", "upgrade"], replies)

    request = wait_for_pending(queue)[0]
    reply = queue.deny(request["id"])
    thread.join(2)

    assert reply["state"] == "denied"
    assert replies[0]["decision"] == "deny"
    events = [json.loads(line) for line in queue.audit.path.read_text().splitlines()]
    assert [item["event"] for item in events] == ["pending", "denied"]
    assert events[1]["decidedBy"] == "phone"


def test_allow_once_wakes_the_helper_with_one_use(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)

    request = wait_for_pending(queue)[0]
    queue.allow(request["id"], 0, "hunter2")
    thread.join(2)

    assert replies[0]["decision"] == "allow"
    assert replies[0]["request"]["state"] == "allowed-once"
    # The phone's password goes to the helper once, and is then gone.
    assert replies[0]["password"] == "hunter2"
    assert queue._secrets == {}
    assert queue.pending_state()["pending"] == []
    # One use only: the next request waits for a new card.
    assert queue.pending_state()["window"] is None


def test_allow_five_minutes_covers_the_next_request(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)
    request = wait_for_pending(queue)[0]
    queue.allow(request["id"], 5, "hunter2")
    thread.join(2)

    second = queue.submit("aljayz", ["sudo", "systemctl", "status"], "/home/aljayz")

    assert second["decision"] == "allow"
    assert second["request"]["state"] == "allowed-window"
    # The window hands the same password to every command inside it.
    assert second["password"] == "hunter2"
    assert queue.pending_state()["window"]["secondsLeft"] == 300

    clock[0] += 301
    late = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.05)
    assert late["decision"] == "expired"
    # A window that ended keeps no password.
    assert queue._window_password is None
def test_an_allow_without_a_password_is_refused(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)
    request = wait_for_pending(queue)[0]

    for bad in ("", None, "two\nlines", "x" * 2000):
        with pytest.raises(admin.AdminError) as caught:
            queue.allow(request["id"], 0, bad)
        assert caught.value.code == "invalid"

    queue.deny(request["id"])
    thread.join(2)
    assert replies[0]["decision"] == "deny"


def test_a_second_window_replaces_the_first(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)
    first = wait_for_pending(queue)[0]
    queue.allow(first["id"], 5, "hunter2")
    thread.join(2)

    clock[0] += 301
    replies2 = [None]
    thread2 = submit_in_thread(queue, ["sudo", "id2"], replies2)
    second = wait_for_pending(queue)[0]
    queue.allow(second["id"], 5, "hunter2")
    thread2.join(2)

    assert replies2[0]["decision"] == "allow"
    assert queue.pending_state()["window"]["secondsLeft"] == 300


def test_the_phone_can_end_the_window_early(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)
    request = wait_for_pending(queue)[0]
    queue.allow(request["id"], 5, "hunter2")
    thread.join(2)

    reply = queue.cancel_window()

    assert reply["window"] is None
    # The standing allowance is gone at once, and with it the password.
    assert queue.pending_state()["window"] is None
    assert queue._window_password is None
    # The next command has to wait for the phone again.
    late = queue.submit("aljayz", ["sudo", "systemctl", "status"], "/home/aljayz", timeout=0.05)
    assert late["decision"] == "expired"
    events = [json.loads(line)["event"] for line in queue.audit.path.read_text().splitlines()]
    assert "window-cancelled" in events


def test_cancelling_without_a_window_writes_nothing(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)

    assert queue.cancel_window()["window"] is None
    assert queue.cancel_window()["window"] is None

    # Nothing was allowed, so there is nothing to write in the log.
    assert not queue.audit.path.exists()


def test_an_unanswered_request_expires(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)

    reply = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.05)

    assert reply["decision"] == "expired"
    assert reply["request"]["state"] == "expired"
    events = [json.loads(line)["event"] for line in queue.audit.path.read_text().splitlines()]
    assert events == ["pending", "expired"]
    with pytest.raises(admin.AdminError) as caught:
        queue.allow(reply["request"]["id"], 0, "hunter2")
    assert caught.value.code == "not-found"


def test_a_decided_id_says_so(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None]
    thread = submit_in_thread(queue, ["sudo", "id"], replies)
    request = wait_for_pending(queue)[0]
    queue.allow(request["id"], 0, "hunter2")
    thread.join(2)

    with pytest.raises(admin.AdminError) as caught:
        queue.deny(request["id"])
    assert caught.value.code == "decided"


def test_only_three_requests_wait_at_once(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None, None, None]
    threads = [
        submit_in_thread(queue, ["sudo", f"id{n}"], replies, index=n) for n in range(3)
    ]
    wait_for_pending(queue, 3)

    busy = queue.submit("aljayz", ["sudo", "four"], "/home/aljayz")

    assert busy["decision"] == "busy"
    for item in queue.pending_state()["pending"]:
        queue.deny(item["id"])
    for thread in threads:
        thread.join(2)
    assert [reply["decision"] for reply in replies] == ["deny", "deny", "deny"]


def test_twenty_requests_in_ten_minutes_is_the_limit(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)

    for _ in range(admin.RATE_LIMIT):
        reply = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.01)
        assert reply["decision"] == "expired"

    blocked = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz")
    assert blocked["decision"] == "rate-limited"

    clock[0] += admin.RATE_WINDOW + 1
    allowed = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.01)
    assert allowed["decision"] == "expired"


def test_a_repeated_command_joins_the_waiting_request(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    replies = [None, None]
    first = submit_in_thread(queue, ["sudo", "apt", "upgrade"], replies, index=0)
    second = submit_in_thread(queue, ["sudo", "apt", "upgrade"], replies, index=1)

    pending = wait_for_pending(queue, 1)
    time.sleep(0.1)
    pending = queue.pending_state()["pending"]
    assert len(pending) == 1

    queue.allow(pending[0]["id"], 0, "hunter2")
    first.join(2)
    second.join(2)
    assert [reply["decision"] for reply in replies] == ["allow", "allow"]


def test_the_flag_off_answers_disabled(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock, enabled=False)

    reply = queue.submit("aljayz", ["sudo", "id"], "/home/aljayz")

    assert reply == {"decision": "disabled"}
    events = [json.loads(line)["event"] for line in queue.audit.path.read_text().splitlines()]
    assert events == ["disabled"]


def test_a_command_outside_the_limits_is_refused(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)

    assert queue.submit("aljayz", [], "/home/aljayz") == {"decision": "rejected"}
    assert queue.submit("aljayz", ["sudo"], "relative/path") == {"decision": "rejected"}
    too_many = ["sudo"] + [f"a{n}" for n in range(70)]
    assert queue.submit("aljayz", too_many, "/home/aljayz") == {"decision": "rejected"}
    assert queue.audit.path.exists() is False


def test_the_log_is_private_and_chained(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    for _ in range(2):
        queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.01)

    path = queue.audit.path
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert admin.verify(path) == (True, "")

    lines = path.read_text().splitlines()
    assert len(lines) == 4
    records = [json.loads(line) for line in lines]
    assert [record["seq"] for record in records] == [1, 2, 3, 4]


def test_a_removed_line_breaks_the_chain(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    for _ in range(2):
        queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.01)

    lines = queue.audit.path.read_text().splitlines()
    queue.audit.path.write_text("\n".join([lines[0], *lines[2:]]) + "\n")

    ok, reason = admin.verify(queue.audit.path)
    assert ok is False
    assert "seq" in reason


def test_the_audit_file_has_no_password(tmp_path):
    clock = [1000.0]
    queue = build(tmp_path, clock)
    queue.submit("aljayz", ["sudo", "id"], "/home/aljayz", timeout=0.01)

    text = queue.audit.path.read_text()
    assert "password" not in text
    assert os.stat(queue.audit.path).st_size > 0
