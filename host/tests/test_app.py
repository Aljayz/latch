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


def start(screen, token="s3cret"):
    service = app.HostService(token, battery_reader=lambda: {
        "present": True, "battery": "BAT0", "capacity": 87,
        "status": "Discharging", "watts": 15.13,
    }, screen=screen)
    server = app.make_server("127.0.0.1", 0, service)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


def request(port, method, path, token=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    conn.request(method, path, headers=headers)
    response = conn.getresponse()
    body = json.loads(response.read())
    conn.close()
    return response.status, body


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
