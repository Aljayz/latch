import http.client
import json
import threading

import app
import screensaver


class FakeScreen:
    def __init__(self, session="x11", fail=None):
        self.session = session
        self.fail = fail
        self.locked = False

    def session_type(self):
        return self.session

    def query(self):
        if self.fail:
            raise self.fail
        if self.session == "none":
            return {"active": None, "unknown": True, "source": "none", "raw": "no session"}
        return {"active": self.locked, "raw": "Screensaver is active"}

    def time(self):
        if self.fail:
            raise self.fail
        return 12 if self.locked else 0

    def lock(self):
        if self.fail:
            raise self.fail
        self.locked = True
        return "cinnamon-screensaver-command"

    def unlock(self):
        if self.fail:
            raise self.fail
        if not self.locked:
            return "already-unlocked"
        self.locked = False
        return "cinnamon-screensaver-command --deactivate"


class FakeTuning:
    def capabilities(self):
        return {
            "supported": False,
            "installed": False,
            "available": False,
            "reason": "test host",
        }

    def status(self):
        return {"available": False}

    def apply(self, action, value):
        return {"available": False}


class FakeMedia:
    def capabilities(self):
        return {"supported": True, "installed": True, "available": True, "reason": None}

    def status(self):
        return {"available": True, "volume": {"level": 50}}

    def apply(self, action, value=None):
        return {"available": True, "action": action, "value": value}

    def artwork(self):
        return "data:image/png;base64,iVBORw0KGgo="


class FakeSchedule:
    def __init__(self):
        self.items = []

    def status(self):
        return {"supported": True, "items": self.items}

    def create(self, action, minutes, force=False):
        if not isinstance(minutes, int) or minutes <= 0:
            raise app.schedule_module.ScheduleError("minutes must be 1 to 1440")
        item = {"id": "abc123", "action": action, "force": force, "inSeconds": minutes * 60}
        self.items.append(item)
        return item

    def cancel(self, entry_id=None):
        before = len(self.items)
        self.items = [] if entry_id is None else [i for i in self.items if i["id"] != entry_id]
        return {"cancelled": before - len(self.items)}


class FakePower:
    def __init__(self, allowed=True):
        self.allowed = allowed
        self.scheduled = []

    def authorize(self, action):
        return self.allowed

    def schedule(self, action, force=False):
        self.scheduled.append((action, force))
        return f"systemctl {'-i ' if force else ''}{action}"


class FakeAdmin:
    """A queue that answers without a phone, and records what it was asked."""

    def __init__(self, pending=None):
        self.pending = pending or []
        self.allowed = None
        self.denied = []
        self.cancelled = 0
        self.asked = None

    def pending_state(self):
        return {"pending": self.pending, "window": None}

    def allow(self, request_id, minutes, password):
        if isinstance(minutes, bool) or minutes not in (0, 5):
            raise app.admin_module.AdminError("invalid", "minutes must be 0 or 5")
        if not password:
            raise app.admin_module.AdminError("invalid", "the admin password is missing")
        if request_id != "abc":
            raise app.admin_module.AdminError("not-found", "this request expired")
        self.allowed = (request_id, minutes, password)
        return {"id": request_id, "state": "allowed-once"}

    def deny(self, request_id):
        if request_id != "abc":
            raise app.admin_module.AdminError("not-found", "this request expired")
        self.denied.append(request_id)
        return {"id": request_id, "state": "denied"}

    def cancel_window(self):
        self.cancelled += 1
        return {"ok": True, "window": None}

    def submit(self, user, argv, cwd):
        self.asked = (user, argv, cwd)
        return {"decision": "allow", "password": "hunter2"}

    def close(self):
        pass


def start(
    screen,
    token="s3cret",
    allow_unlock=None,
    power=None,
    allow_power=None,
    media=None,
    schedule=None,
    admin=None,
    allow_admin=None,
):
    service = app.HostService(token, battery_reader=lambda: {
        "present": True, "battery": "BAT0", "capacity": 87,
        "status": "Discharging", "watts": 15.13,
    },         screen=screen, allow_unlock=allow_unlock, power=power or FakePower(),
        allow_power=allow_power, tuning=FakeTuning(), media=media or FakeMedia(),
        schedule=schedule or FakeSchedule(), admin=admin, allow_admin=allow_admin)
    server = app.make_server("127.0.0.1", 0, service)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def request(port, method, path, token=None, body=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    payload = None
    if body is not None:
        payload = json.dumps(body)
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=payload, headers=headers)
    response = conn.getresponse()
    body = json.loads(response.read())
    conn.close()
    return response.status, body


def test_health_without_a_session():
    server, port = start(FakeScreen(session="none"))
    try:
        status, body = request(port, "GET", "/health")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["sessionType"] == "none"
    assert body["lockSupported"] is False
    assert body["loginScreen"] is True


def test_status_without_a_session_reports_unknown():
    server, port = start(FakeScreen(session="none"))
    try:
        status, body = request(port, "GET", "/status", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["screen"]["supported"] is False
    assert body["screen"]["active"] is None


def test_lock_without_a_session_is_503():
    server, port = start(FakeScreen(session="none"))
    try:
        status, body = request(port, "POST", "/lock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 503
    assert body["code"] == "no-session"


def test_unlock_without_a_session_is_503():
    server, port = start(FakeScreen(session="none"))
    try:
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 503
    assert body["code"] == "no-session"


def test_health_is_open_and_reports_x11():
    server, port = start(FakeScreen())
    try:
        status, body = request(port, "GET", "/health")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["sessionType"] == "x11"
    assert body["lockSupported"] is True


def test_status_requires_bearer_token():
    server, port = start(FakeScreen())
    try:
        assert request(port, "GET", "/status")[0] == 401
        assert request(port, "GET", "/status", token="wrong")[0] == 401
        status, body = request(port, "GET", "/status", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["battery"]["capacity"] == 87
    assert body["screen"]["active"] is False


def test_lock_locks_and_reports_method():
    screen = FakeScreen()
    server, port = start(screen)
    try:
        status, body = request(port, "POST", "/lock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["locked"] is True
    assert screen.locked is True


def test_lock_maps_wayland_to_503():
    screen = FakeScreen(
        session="wayland",
        fail=screensaver.ScreensaverError("disabled", "wayland"),
    )
    server, port = start(screen)
    try:
        status, body = request(port, "POST", "/lock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 503
    assert body["code"] == "wayland"
    assert screen.locked is False


def test_lock_maps_dbus_failure_to_503():
    screen = FakeScreen(fail=screensaver.ScreensaverError("Can't connect to screensaver!", "screensaver"))
    server, port = start(screen)
    try:
        status, body = request(port, "POST", "/lock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 503
    assert body["code"] == "screensaver"


def test_unlock_needs_token_and_unlocks():
    screen = FakeScreen()
    screen.locked = True
    server, port = start(screen)
    try:
        assert request(port, "POST", "/unlock")[0] == 401
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["unlocked"] is True
    assert screen.locked is False


def test_unlock_reports_already_unlocked():
    server, port = start(FakeScreen())
    try:
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["unlocked"] is False
    assert body["method"] == "already-unlocked"


def test_unlock_can_be_turned_off():
    screen = FakeScreen()
    screen.locked = True
    server, port = start(screen, allow_unlock=False)
    try:
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 403
    assert body["code"] == "unlock-disabled"
    assert screen.locked is True


def test_unlock_maps_wayland_to_503():
    screen = FakeScreen(
        session="wayland",
        fail=screensaver.ScreensaverError("disabled", "wayland"),
    )
    server, port = start(screen)
    try:
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 503
    assert body["code"] == "wayland"


def test_unlock_is_rate_limited(monkeypatch):
    monkeypatch.setattr(app, "UNLOCK_COOLDOWN", 60.0)
    screen = FakeScreen()
    screen.locked = True
    server, port = start(screen)
    try:
        assert request(port, "POST", "/unlock", token="s3cret")[0] == 200
        status, body = request(port, "POST", "/unlock", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 429
    assert body["code"] == "rate_limited"


def test_health_reports_power_switch():
    server, port = start(FakeScreen())
    try:
        status, body = request(port, "GET", "/health")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["powerEnabled"] is True
    assert body["boreas"]["supported"] is False


def test_reboot_and_shutdown_need_token_and_schedule(monkeypatch):
    monkeypatch.setattr(app, "POWER_COOLDOWN", 0.0)
    power = FakePower()
    server, port = start(FakeScreen(), power=power)
    try:
        assert request(port, "POST", "/reboot")[0] == 401
        status, body = request(port, "POST", "/reboot", token="s3cret")
        assert status == 202
        assert body["scheduled"] is True
        assert body["action"] == "reboot"
        status, body = request(port, "POST", "/shutdown", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 202
    assert body["action"] == "shutdown"
    assert power.scheduled == [("reboot", False), ("shutdown", False)]


def test_power_can_force_past_inhibitors():
    power = FakePower()
    server, port = start(FakeScreen(), power=power)
    try:
        status, body = request(port, "POST", "/shutdown?force=1", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 202
    assert body["force"] is True
    assert power.scheduled == [("shutdown", True)]


def test_power_maps_polkit_refusal_to_403():
    power = FakePower(allowed=False)
    server, port = start(FakeScreen(), power=power)
    try:
        status, body = request(port, "POST", "/shutdown", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 403
    assert body["code"] == "not-authorized"
    assert power.scheduled == []


def test_power_can_be_turned_off():
    power = FakePower()
    server, port = start(FakeScreen(), power=power, allow_power=False)
    try:
        status, body = request(port, "POST", "/reboot", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 403
    assert body["code"] == "power-disabled"
    assert power.scheduled == []


def test_power_is_rate_limited(monkeypatch):
    monkeypatch.setattr(app, "POWER_COOLDOWN", 60.0)
    power = FakePower()
    server, port = start(FakeScreen(), power=power)
    try:
        assert request(port, "POST", "/reboot", token="s3cret")[0] == 202
        status, body = request(port, "POST", "/reboot", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 429
    assert body["code"] == "rate_limited"
    assert power.scheduled == [("reboot", False)]


def test_health_reports_the_media_capability():
    server, port = start(FakeScreen())
    try:
        status, body = request(port, "GET", "/health")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["media"]["available"] is True


def test_media_needs_the_token_and_accepts_one_action():
    server, port = start(FakeScreen())
    try:
        assert request(port, "GET", "/media")[0] == 401
        status, body = request(
            port, "POST", "/media", token="s3cret", body={"action": "playpause"}
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["action"] == "playpause"


def test_the_cover_art_comes_back_for_the_phone():
    server, port = start(FakeScreen())
    try:
        assert request(port, "GET", "/media/art")[0] == 401
        status, body = request(port, "GET", "/media/art", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["image"].startswith("data:image/png;base64,")


def test_the_cover_art_says_so_when_there_is_none():
    media = FakeMedia()
    media.artwork = lambda: None
    server, port = start(FakeScreen(), media=media)
    try:
        status, body = request(port, "GET", "/media/art", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 404
    assert body["code"] == "media"


def test_schedule_create_and_cancel(monkeypatch):
    monkeypatch.setattr(app, "POWER_COOLDOWN", 0.0)
    schedule = FakeSchedule()
    server, port = start(FakeScreen(), schedule=schedule)
    try:
        assert request(port, "POST", "/schedule")[0] == 401
        status, body = request(
            port,
            "POST",
            "/schedule",
            token="s3cret",
            body={"action": "shutdown", "minutes": 30},
        )
        assert status == 201
        assert body["id"] == "abc123"
        status, body = request(port, "GET", "/schedule", token="s3cret")
        assert len(body["items"]) == 1
        status, body = request(port, "POST", "/schedule/cancel", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["cancelled"] == 1
    assert schedule.items == []


def test_schedule_is_refused_when_power_is_off():
    schedule = FakeSchedule()
    server, port = start(FakeScreen(), allow_power=False, schedule=schedule)
    try:
        status, body = request(
            port,
            "POST",
            "/schedule",
            token="s3cret",
            body={"action": "reboot", "minutes": 10},
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 403
    assert body["code"] == "power-disabled"
    assert schedule.items == []


def test_schedule_maps_a_bad_minute_count_to_400():
    server, port = start(FakeScreen())
    try:
        status, body = request(
            port,
            "POST",
            "/schedule",
            token="s3cret",
            body={"action": "reboot", "minutes": 0},
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 400
    assert body["code"] == "invalid"


def test_unknown_route_is_404():
    server, port = start(FakeScreen())
    try:
        assert request(port, "GET", "/shell")[0] == 404
    finally:
        server.shutdown()
        server.server_close()


def test_load_token_from_env_file(tmp_path):
    env_file = tmp_path / "env"
    env_file.write_text('LATCH_TOKEN="abc123"\n')
    assert app.load_token(env_file) == "abc123"


def test_admin_is_off_until_the_host_turns_it_on():
    admin = FakeAdmin()
    server, port = start(FakeScreen(), admin=admin)
    try:
        status, body = request(port, "GET", "/health")
        hidden = request(port, "GET", "/approvals", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert body["adminEnabled"] is False
    assert hidden[0] == 403
    assert hidden[1]["code"] == "admin-disabled"


def test_approvals_lists_the_requests():
    pending = [{"id": "abc", "argv": ["sudo", "id"], "cwd": "/home/aljayz"}]
    server, port = start(FakeScreen(), admin=FakeAdmin(pending=pending), allow_admin=True)
    try:
        status, body = request(port, "GET", "/approvals", token="s3cret")
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["pending"][0]["id"] == "abc"
    assert body["window"] is None


def test_allow_five_minutes_reaches_the_queue():
    admin = FakeAdmin()
    server, port = start(FakeScreen(), admin=admin, allow_admin=True)
    try:
        status, body = request(
            port,
            "POST",
            "/approvals/allow",
            token="s3cret",
            body={"id": "abc", "minutes": 5, "password": "hunter2"},
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["ok"] is True
    assert admin.allowed == ("abc", 5, "hunter2")


def test_allow_rejects_another_duration():
    admin = FakeAdmin()
    server, port = start(FakeScreen(), admin=admin, allow_admin=True)
    try:
        status, body = request(
            port,
            "POST",
            "/approvals/allow",
            token="s3cret",
            body={"id": "abc", "minutes": 3, "password": "hunter2"},
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 400
    assert body["code"] == "invalid"
    assert admin.allowed is None


def test_deny_an_unknown_id_is_404():
    server, port = start(FakeScreen(), admin=FakeAdmin(), allow_admin=True)
    try:
        status, body = request(
            port, "POST", "/approvals/deny", token="s3cret", body={"id": "gone"}
        )
    finally:
        server.shutdown()
        server.server_close()

    assert status == 404
    assert body["code"] == "not-found"


def test_the_window_can_be_cancelled():
    admin = FakeAdmin()
    server, port = start(FakeScreen(), admin=admin, allow_admin=True)
    try:
        status, body = request(port, "POST", "/approvals/cancel", token="s3cret", body={})
    finally:
        server.shutdown()
        server.server_close()

    assert status == 200
    assert body["window"] is None
    assert admin.cancelled == 1


def test_a_cancel_needs_the_token():
    server, port = start(FakeScreen(), admin=FakeAdmin(), allow_admin=True)
    try:
        assert request(port, "POST", "/approvals/cancel", body={})[0] == 401
    finally:
        server.shutdown()
        server.server_close()


def test_approvals_need_the_token():
    server, port = start(FakeScreen(), admin=FakeAdmin(), allow_admin=True)
    try:
        assert request(port, "GET", "/approvals")[0] == 401
    finally:
        server.shutdown()
        server.server_close()


def test_the_helper_is_known_by_its_cgroup():
    unit = "0::/system.slice/system-latch-admin.slice/latch-admin@0-192437-1000.service\n"
    shell = "0::/user.slice/user-1000.slice/session-3.scope\n"
    # The user can start a unit with the same name, but not in the system slice.
    fake = "0::/user.slice/user-1000.slice/user@1000.service/latch-admin@1.service\n"

    assert app.peer_runs_admin_helper(900, read_cgroup=lambda pid: unit) is True
    assert app.peer_runs_admin_helper(900, read_cgroup=lambda pid: shell) is False
    assert app.peer_runs_admin_helper(900, read_cgroup=lambda pid: fake) is False


def test_a_peer_without_a_cgroup_is_refused():
    def gone(_pid):
        raise FileNotFoundError("gone")

    assert app.peer_runs_admin_helper(900, read_cgroup=gone) is False


def test_the_admin_helper_reports_what_the_queue_says():
    admin = FakeAdmin()
    service = app.HostService(
        "s3cret", screen=FakeScreen(), tuning=FakeTuning(), media=FakeMedia(),
        schedule=FakeSchedule(), admin=admin, allow_admin=True,
    )
    status, body = service.admin_request(
        {"action": "request", "user": "aljayz", "argv": ["sudo", "id"], "cwd": "/home"}
    )

    assert status == 200
    assert body == {"decision": "allow", "password": "hunter2"}
    assert admin.asked == ("aljayz", ["sudo", "id"], "/home")


def test_the_admin_helper_is_off_when_the_flag_is_off():
    admin = FakeAdmin()
    service = app.HostService(
        "s3cret", screen=FakeScreen(), tuning=FakeTuning(), media=FakeMedia(),
        schedule=FakeSchedule(), admin=admin, allow_admin=False,
    )

    status, body = service.admin_request({"user": "aljayz"})

    assert status == 200
    assert body == {"decision": "disabled"}
