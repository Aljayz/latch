import types

import pytest

import media


def fake_run(replies):
    """A stand-in for subprocess.run that answers by the first matching argv."""
    calls = []

    def run(argv):
        calls.append(list(argv))
        for expected, (rc, out, err) in replies.items():
            if not all(word in argv for word in expected):
                continue
            return types.SimpleNamespace(returncode=rc, stdout=out, stderr=err)
        return types.SimpleNamespace(returncode=1, stdout="", stderr="no such command")

    run.calls = calls
    return run


def test_wpctl_volume_is_read(monkeypatch):
    run = fake_run({("get-volume",): (0, "Volume: 0.95\n", "")})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_volume("wpctl")

    assert state == {"available": True, "reason": None, "level": 95, "muted": False}


def test_wpctl_reports_a_muted_sink(monkeypatch):
    run = fake_run({("get-volume",): (0, "Volume: 0.42 [MUTED]\n", "")})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_volume("wpctl")

    assert state["level"] == 42
    assert state["muted"] is True


def test_pactl_volume_and_mute_are_read(monkeypatch):
    run = fake_run(
        {
            ("get-sink-volume",): (
                0,
                "Volume: front-left: 43253 /  66% / -10.79 dB\n",
                "",
            ),
            ("get-sink-mute",): (0, "Mute: no\n", ""),
        }
    )
    monkeypatch.setattr(media, "_run", run)

    state = media._read_volume("pactl")

    assert state == {"available": True, "reason": None, "level": 66, "muted": False}


def test_a_missing_mixer_is_not_available(monkeypatch):
    run = fake_run({})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_volume(None)

    assert state["available"] is False
    assert "wpctl" in state["reason"]
    assert run.calls == []


def test_playback_is_read_from_playerctl(monkeypatch):
    line = media.FIELD_SEP.join(["spotify", "Playing", "Nils Frahm", "Says", "Spaces"])
    run = fake_run({("metadata",): (0, line + "\n", "")})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_playback()

    assert state["available"] is True
    assert state["player"] == "spotify"
    assert state["status"] == "Playing"
    assert state["artist"] == "Nils Frahm"
    assert state["title"] == "Says"


def test_no_player_keeps_playback_available(monkeypatch):
    run = fake_run({("metadata",): (1, "", "No players found")})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_playback()

    assert state["available"] is True
    assert state["player"] is None
    assert "No media player" in state["reason"]


def test_a_silent_playerctl_is_not_available(monkeypatch):
    run = fake_run({("metadata",): (1, "", "Cannot autolaunch D-Bus")})
    monkeypatch.setattr(media, "_run", run)

    state = media._read_playback()

    assert state["available"] is False
    assert state["reason"] == "Cannot autolaunch D-Bus"


def test_non_linux_is_not_supported():
    state = media._probe(system="Windows")

    assert state["supported"] is False
    assert state["available"] is False
    assert state["capabilities"] == {"playback": False, "volume": False}


def test_status_keeps_volume_when_playerctl_is_missing(monkeypatch):
    run = fake_run({("get-volume",): (0, "Volume: 0.20\n", "")})
    monkeypatch.setattr(media, "_run", run)

    state = media._probe(system="Linux", mixer="wpctl", playerctl="")

    assert state["available"] is True
    assert state["installed"] is True
    assert state["capabilities"] == {"playback": False, "volume": True}
    assert state["volume"]["level"] == 20
    assert "playerctl" in state["playback"]["reason"]


def test_status_without_any_tool_is_not_available(monkeypatch):
    run = fake_run({})
    monkeypatch.setattr(media, "_run", run)

    state = media._probe(system="Linux", mixer="", playerctl="")

    assert state["available"] is False
    assert state["installed"] is False
    assert "No media tools" in state["reason"]


def test_capabilities_is_the_short_object(monkeypatch):
    run = fake_run({("get-volume",): (0, "Volume: 0.50\n", "")})
    monkeypatch.setattr(media, "_run", run)

    caps = media.capabilities(system="Linux", mixer="wpctl", playerctl="")

    assert caps == {"supported": True, "installed": True, "available": True, "reason": None}


def test_volume_command_is_a_fixed_argv(monkeypatch):
    assert media._command("volume", 42, "wpctl", True) == [
        media.WPCTL,
        "set-volume",
        media.WP_SINK,
        "0.42",
    ]
    assert media._command("volume", 100, "pactl", False) == [
        media.PACTL,
        "set-sink-volume",
        media.PA_SINK,
        "100%",
    ]
    assert media._command("mute", None, "wpctl", False) == [
        media.WPCTL,
        "set-mute",
        media.WP_SINK,
        "toggle",
    ]
    assert media._command("mute", True, "pactl", False) == [
        media.PACTL,
        "set-sink-mute",
        media.PA_SINK,
        "1",
    ]


@pytest.mark.parametrize("value", [101, -1, True, "42", 4.5, None])
def test_volume_refuses_anything_not_a_whole_percent(value):
    with pytest.raises(media.MediaError) as info:
        media._command("volume", value, "wpctl", True)

    assert info.value.code == "invalid"


def test_playback_action_needs_playerctl():
    with pytest.raises(media.MediaError) as info:
        media._command("playpause", None, "wpctl", False)

    assert info.value.code == "unavailable"


def test_unknown_action_is_invalid():
    with pytest.raises(media.MediaError) as info:
        media._command("rm", "-rf", "wpctl", True)

    assert info.value.code == "invalid"


def test_apply_sends_one_command_and_reads_back(monkeypatch):
    run = fake_run({("play-pause",): (0, "", "")})
    monkeypatch.setattr(media, "_run", run)
    monkeypatch.setattr(media, "_mixer", lambda mixer=None: "wpctl")
    monkeypatch.setattr(media, "_playback_installed", lambda playerctl=None: True)
    monkeypatch.setattr(media, "status", lambda: {"read": "back"})

    result = media.apply("playpause")

    assert run.calls == [[media.PLAYERCTL, "play-pause"]]
    assert result == {"read": "back"}


def test_apply_passes_a_failed_command_as_a_media_error(monkeypatch):
    run = fake_run({("play-pause",): (1, "", "No player is running")})
    monkeypatch.setattr(media, "_run", run)
    monkeypatch.setattr(media, "_mixer", lambda mixer=None: "wpctl")
    monkeypatch.setattr(media, "_playback_installed", lambda playerctl=None: True)

    with pytest.raises(media.MediaError) as info:
        media.apply("playpause")

    assert info.value.code == "media"
    assert "No player is running" in str(info.value)
