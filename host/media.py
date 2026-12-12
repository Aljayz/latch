"""Volume and media playback on the desktop session.

Playback goes through `playerctl`, which speaks MPRIS over the session bus. The
output volume goes through `wpctl` on PipeWire, or `pactl` when only the
PulseAudio tools are there. Every command is a fixed argv list, never a shell,
and each value is checked before it is used.
"""

from __future__ import annotations

import logging
import os
import platform
import re
import shutil
import subprocess
import time

PLAYERCTL = os.environ.get("LATCH_PLAYERCTL_BIN", "playerctl")
WPCTL = os.environ.get("LATCH_WPCTL_BIN", "wpctl")
PACTL = os.environ.get("LATCH_PACTL_BIN", "pactl")
TIMEOUT = float(os.environ.get("LATCH_MEDIA_TIMEOUT", "4"))
# Players update MPRIS a moment after the command, so the read-back waits a bit.
SETTLE = float(os.environ.get("LATCH_MEDIA_SETTLE", "0.25"))

WP_SINK = "@DEFAULT_AUDIO_SINK@"
PA_SINK = "@DEFAULT_SINK@"
# A unit separator keeps the fields apart, even when a title has a tab in it.
FIELD_SEP = "\x1f"
METADATA_FORMAT = FIELD_SEP.join(
    ["{{playerName}}", "{{status}}", "{{artist}}", "{{title}}", "{{album}}"]
)

PLAY_ACTIONS = ("playpause", "play", "pause", "next", "previous", "stop")
PLAYERCTL_COMMAND = {
    "playpause": "play-pause",
    "play": "play",
    "pause": "pause",
    "next": "next",
    "previous": "previous",
    "stop": "stop",
}

log = logging.getLogger("latchd.media")


class MediaError(RuntimeError):
    """Raised when a media value is refused or a tool does not answer."""

    def __init__(self, message: str, code: str = "media") -> None:
        super().__init__(message)
        self.code = code


def _run(argv: list[str]) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
            check=False,
        )
    except FileNotFoundError as exc:
        raise MediaError(f"{argv[0]} is not installed", "unavailable") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaError(f"{argv[0]} did not answer in time", "unavailable") from exc


def _first_line(proc: subprocess.CompletedProcess) -> str:
    text = (proc.stderr or proc.stdout).strip()
    return text.splitlines()[0] if text else ""


def _mixer(mixer: str | None = None) -> str | None:
    """Which volume tool this host has: "wpctl", "pactl" or None."""
    if mixer is not None:
        return mixer or None
    if shutil.which(WPCTL):
        return "wpctl"
    if shutil.which(PACTL):
        return "pactl"
    return None


def _playback_installed(playerctl: str | None = None) -> bool:
    command = playerctl if playerctl is not None else shutil.which(PLAYERCTL)
    return bool(command)


def _limit(value, size: int = 200) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    return text[:size] if text else None


def _read_playback() -> dict:
    """What the active player shows, or why there is nothing to show."""
    empty = {"player": None, "status": None, "artist": None, "title": None, "album": None}
    proc = _run([PLAYERCTL, "metadata", "--format", METADATA_FORMAT])
    if proc.returncode != 0:
        detail = _first_line(proc)
        if "no players" in detail.lower():
            return {
                "available": True,
                "reason": "No media player is open on the laptop.",
                **empty,
            }
        return {
            "available": False,
            "reason": detail or "playerctl did not give the player state.",
            **empty,
        }

    fields = proc.stdout.rstrip("\n").split(FIELD_SEP)
    fields += [""] * (5 - len(fields))
    player, state, artist, title, album = fields[:5]
    return {
        "available": True,
        "reason": None,
        "player": _limit(player, 80),
        "status": _limit(state, 20),
        "artist": _limit(artist),
        "title": _limit(title),
        "album": _limit(album),
    }


def _read_volume(mixer: str | None) -> dict:
    """The output volume in percent, and whether it is muted."""
    empty = {"level": None, "muted": None}
    if mixer is None:
        return {"available": False, "reason": "Neither wpctl nor pactl is installed.", **empty}

    if mixer == "wpctl":
        proc = _run([WPCTL, "get-volume", WP_SINK])
        if proc.returncode != 0:
            return {"available": False, "reason": _first_line(proc), **empty}
        match = re.search(r"Volume:\s*([0-9]*\.?[0-9]+)", proc.stdout)
        if not match:
            return {"available": False, "reason": "wpctl sent a level that cannot be read.", **empty}
        level = round(float(match.group(1)) * 100)
        muted = "[MUTED]" in proc.stdout
        return {"available": True, "reason": None, "level": max(0, min(level, 100)), "muted": muted}

    proc = _run([PACTL, "get-sink-volume", PA_SINK])
    if proc.returncode != 0:
        return {"available": False, "reason": _first_line(proc), **empty}
    match = re.search(r"(\d+)%", proc.stdout)
    if not match:
        return {"available": False, "reason": "pactl sent a level that cannot be read.", **empty}
    muted = None
    mute = _run([PACTL, "get-sink-mute", PA_SINK])
    if mute.returncode == 0:
        muted = mute.stdout.strip().lower().endswith("yes")
    return {
        "available": True,
        "reason": None,
        "level": max(0, min(int(match.group(1)), 100)),
        "muted": muted,
    }


def _probe(
    system: str | None = None,
    mixer: str | None = None,
    playerctl: str | None = None,
) -> dict:
    """Linux, with at least one of playback and volume answering right now."""
    if system is None:
        system = platform.system()
    if system != "Linux":
        return {
            "supported": False,
            "installed": False,
            "available": False,
            "reason": "This host does not run Linux.",
            "capabilities": {"playback": False, "volume": False},
            "playback": {"available": False, "reason": None, "player": None, "status": None,
                         "artist": None, "title": None, "album": None},
            "volume": {"available": False, "reason": None, "level": None, "muted": None},
        }

    chosen = _mixer(mixer)
    playback_on = _playback_installed(playerctl)
    playback = (
        _read_playback()
        if playback_on
        else {
            "available": False,
            "reason": "playerctl is not installed on this host.",
            "player": None,
            "status": None,
            "artist": None,
            "title": None,
            "album": None,
        }
    )
    volume = _read_volume(chosen)

    installed = playback_on or chosen is not None
    available = playback["available"] or volume["available"]
    if available:
        reason = None
    elif not installed:
        reason = "No media tools are installed on this host."
    else:
        reason = playback["reason"] or volume["reason"]

    return {
        "supported": True,
        "installed": installed,
        "available": available,
        "reason": reason,
        "capabilities": {
            "playback": playback["available"],
            "volume": volume["available"],
        },
        "playback": playback,
        "volume": volume,
    }


def capabilities(
    system: str | None = None,
    mixer: str | None = None,
    playerctl: str | None = None,
) -> dict:
    """The four-field object /health shows, without the full state."""
    state = _probe(system=system, mixer=mixer, playerctl=playerctl)
    return {
        "supported": state["supported"],
        "installed": state["installed"],
        "available": state["available"],
        "reason": state["reason"],
    }


def status() -> dict:
    """The player and the output volume, as the laptop reports them now."""
    return _probe()


def _command(action: str, value, mixer: str | None, playback_on: bool) -> list[str]:
    if action in PLAY_ACTIONS:
        if not playback_on:
            raise MediaError("playerctl is not installed on this host.", "unavailable")
        return [PLAYERCTL, PLAYERCTL_COMMAND[action]]

    if action == "volume":
        if mixer is None:
            raise MediaError("No volume tool is installed on this host.", "unavailable")
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 100:
            raise MediaError("the volume must be a whole number from 0 to 100", "invalid")
        if mixer == "wpctl":
            return [WPCTL, "set-volume", WP_SINK, f"{value / 100:.2f}"]
        return [PACTL, "set-sink-volume", PA_SINK, f"{value}%"]

    if action == "mute":
        if mixer is None:
            raise MediaError("No volume tool is installed on this host.", "unavailable")
        if value is None or value == "toggle":
            state = "toggle"
        elif isinstance(value, bool):
            state = "1" if value else "0"
        else:
            raise MediaError("mute must be true, false or toggle", "invalid")
        if mixer == "wpctl":
            return [WPCTL, "set-mute", WP_SINK, state]
        if state == "toggle":
            return [PACTL, "set-sink-mute", PA_SINK, "toggle"]
        return [PACTL, "set-sink-mute", PA_SINK, state]

    raise MediaError(f"unknown media action {action!r}", "invalid")


def apply(action: str, value=None) -> dict:
    """Send one allowlisted command, then read the state back."""
    mixer = _mixer()
    playback_on = _playback_installed()
    argv = _command(action, value, mixer, playback_on)
    proc = _run(argv)
    if proc.returncode != 0:
        detail = _first_line(proc)
        raise MediaError(detail or f"{' '.join(argv)} failed", "media")
    log.info("media command: %s", " ".join(argv))
    if SETTLE > 0:
        time.sleep(SETTLE)
    return status()
