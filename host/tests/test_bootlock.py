import bootlock


def test_run_locks_once_when_a_session_appears(monkeypatch, tmp_path):
    monkeypatch.setattr(bootlock, "STATE_DIR", tmp_path)
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-1")
    monkeypatch.setattr(bootlock.session, "find", lambda refresh=False: {"id": "c2"})
    calls = []

    assert bootlock.run(lambda: calls.append(1) or "loginctl lock-session", settle=0) is True
    assert calls == [1]
    assert bootlock.already_locked() is True


def test_run_skips_a_boot_that_already_locked(monkeypatch, tmp_path):
    monkeypatch.setattr(bootlock, "STATE_DIR", tmp_path)
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-1")
    monkeypatch.setattr(bootlock.session, "find", lambda refresh=False: {"id": "c2"})
    bootlock.mark()
    calls = []

    assert bootlock.run(lambda: calls.append(1), settle=0) is False
    assert calls == []


def test_run_gives_up_without_a_session(monkeypatch, tmp_path):
    monkeypatch.setattr(bootlock, "STATE_DIR", tmp_path)
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-1")
    monkeypatch.setattr(bootlock.session, "find", lambda refresh=False: None)
    calls = []

    assert bootlock.run(lambda: calls.append(1), poll=0, deadline=0) is False
    assert calls == []
    assert bootlock.already_locked() is False


def test_run_keeps_quiet_when_the_lock_fails(monkeypatch, tmp_path):
    monkeypatch.setattr(bootlock, "STATE_DIR", tmp_path)
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-1")
    monkeypatch.setattr(bootlock.session, "find", lambda refresh=False: {"id": "c2"})

    def fail():
        raise RuntimeError("Can't connect to screensaver!")

    assert bootlock.run(fail, settle=0) is False
    assert bootlock.already_locked() is False


def test_already_locked_ignores_another_boot(monkeypatch, tmp_path):
    monkeypatch.setattr(bootlock, "STATE_DIR", tmp_path)
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-2")
    (tmp_path / "boot-id").write_text("boot-1")

    assert bootlock.already_locked() is False


def test_start_is_off_when_disabled(monkeypatch):
    monkeypatch.setenv("LATCH_LOCK_AT_LOGIN", "0")

    assert bootlock.start(lambda: None) is None


def test_start_runs_a_daemon_thread(monkeypatch):
    monkeypatch.setenv("LATCH_LOCK_AT_LOGIN", "1")
    monkeypatch.setattr(bootlock, "boot_id", lambda: "boot-1")
    monkeypatch.setattr(bootlock, "run", lambda lock_fn: None)

    thread = bootlock.start(lambda: None)

    assert thread is not None
    assert thread.daemon is True
    thread.join(timeout=1)
