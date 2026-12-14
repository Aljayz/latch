"""Volume and media playback on the desktop session.

Playback goes through `playerctl`, which speaks MPRIS over the session bus. The
output volume goes through `wpctl` on PipeWire, or `pactl` when only the
PulseAudio tools are there. Every command is a fixed argv list, never a shell,
and each value is checked before it is used.
"""

from __future__ import annotations

import base64
import io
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
XDOTOOL = os.environ.get("LATCH_XDOTOOL_BIN", "xdotool")
TIMEOUT = float(os.environ.get("LATCH_MEDIA_TIMEOUT", "4"))
# Players update MPRIS a moment after the command, so the read-back waits a bit.
SETTLE = float(os.environ.get("LATCH_MEDIA_SETTLE", "0.25"))

# A cover art file from a browser is small. Anything larger is not a thumbnail,
# and it must not turn one poll into a download.
ART_MAX_BYTES = int(os.environ.get("LATCH_ART_MAX_BYTES", str(400 * 1024)))
# The phone shows the art in a card, so a large picture only costs bandwidth.
ART_SIDE = int(os.environ.get("LATCH_ART_SIDE", "320"))

WP_SINK = "@DEFAULT_AUDIO_SINK@"
PA_SINK = "@DEFAULT_SINK@"
# A unit separator keeps the fields apart, even when a title has a tab in it.
FIELD_SEP = "\x1f"
METADATA_FORMAT = FIELD_SEP.join(
    [
        "{{playerName}}",
        "{{status}}",
        "{{artist}}",
        "{{title}}",
        "{{album}}",
        # The position and the length are in microseconds. They let the phone
        # draw a progress bar that is true.
        "{{position}}",
        "{{mpris:length}}",
        "{{mpris:artUrl}}",
    ]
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
# Players that sit in a browser tab often say they cannot go to the next track,
# and playerctl then refuses the command for every player. The media keys go to
# whichever window has the keyboard focus, which is the player the person sees.
MEDIA_KEYS = {"next": "XF86AudioNext", "previous": "XF86AudioPrev"}

log = logging.getLogger("latchd.media")


class MediaError(RuntimeError):
    """Raised when a media value is refused or a tool does not answer."""

    def __init__(self, message: str, code: str = "media") -> None:
        super().__init__(message)
        self.code = code


def _run(argv: list[str], env: dict | None = None) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
            check=False,
            env=env,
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


def _players() -> list[str]:
    """Every MPRIS player on the session bus, by bus name."""
    proc = _run([PLAYERCTL, "-l"])
    if proc.returncode != 0:
        return []
    return [line.strip() for line in (proc.stdout or "").splitlines() if line.strip()]


def _active_player() -> str | None:
    """The player that is playing, else a paused one, else the first named.

    One browser can leave several players open, and `playerctl` alone may pick
    a tab that has no next track. The state is read for every player, so the
    command goes to the one the person is listening to.
    """
    players = _players()
    if not players:
        return None
    paused = None
    for name in players:
        proc = _run([PLAYERCTL, "-p", name, "status"])
        state = (proc.stdout or "").strip()
        if state == "Playing":
            return name
        if state == "Paused" and paused is None:
            paused = name
    return paused or players[0]


IMAGE_TYPES = (
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpeg"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
)


def _file_path(url: str) -> str | None:
    """The local path behind a file:// URL, or None when it is not one."""
    from urllib.parse import unquote, urlparse

    try:
        parsed = urlparse(url)
    except ValueError:
        return None
    if parsed.scheme != "file":
        return None
    return unquote(parsed.path) or None


def _image_type(blob: bytes) -> str | None:
    """The picture type from its own bytes. A browser writes a nameless file."""
    for magic, kind in IMAGE_TYPES:
        if blob.startswith(magic):
            return kind
    if blob[:4] == b"RIFF" and blob[8:12] == b"WEBP":
        return "webp"
    return None


def _read_image(path: str) -> tuple[bytes, str] | None:
    """The bytes and type of a small local picture, or None."""
    try:
        if os.path.getsize(path) > ART_MAX_BYTES:
            return None
        with open(path, "rb") as handle:
            blob = handle.read(ART_MAX_BYTES + 1)
    except OSError:
        return None
    if len(blob) > ART_MAX_BYTES:
        return None
    kind = _image_type(blob)
    if kind is None:
        return None
    return blob, kind


def _small_image(blob: bytes, kind: str) -> tuple[bytes, str]:
    """A copy that fits a phone card. Without Pillow the picture goes as it is."""
    try:
        from PIL import Image
    except Exception:  # pragma: no cover - only when Pillow is missing
        return blob, kind
    try:
        image = Image.open(io.BytesIO(blob))
        image.thumbnail((ART_SIDE, ART_SIDE))
        if image.mode not in ("RGB", "RGBA"):
            image = image.convert("RGBA" if kind in ("png", "webp") else "RGB")
        buffer = io.BytesIO()
        image.save(buffer, format="WEBP", quality=82)
        return buffer.getvalue(), "webp"
    except Exception:  # pragma: no cover - a broken picture is not fatal
        return blob, kind


def _art_ref(value: str) -> str | None:
    """What the phone should ask for: a web URL, or the word "local"."""
    text = value.strip()
    if not text:
        return None
    lower = text.lower()
    if lower.startswith(("https://", "http://")):
        return text[:2000]
    if lower.startswith("file://"):
        path = _file_path(text)
        if path and _read_image(path):
            return "local"
        return None
    return None


def _seconds(value: str) -> int | None:
    """Playerctl sends microseconds. The phone wants whole seconds."""
    text = value.strip()
    if not text:
        return None
    try:
        return max(0, int(float(text) // 1_000_000))
    except ValueError:
        return None


def _read_playback(player: str | None = None) -> dict:
    """What the active player shows, or why there is nothing to show."""
    empty = {
        "player": None,
        "status": None,
        "artist": None,
        "title": None,
        "album": None,
        "position": None,
        "length": None,
        "art": None,
    }
    target = ["-p", player] if player else []
    proc = _run([PLAYERCTL, *target, "metadata", "--format", METADATA_FORMAT])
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
    fields += [""] * (8 - len(fields))
    player, state, artist, title, album, position, length, art = fields[:8]
    return {
        "available": True,
        "reason": None,
        "player": _limit(player, 80),
        "status": _limit(state, 20),
        "artist": _limit(artist),
        "title": _limit(title),
        "album": _limit(album),
        "position": _seconds(position),
        "length": _seconds(length),
        "art": _art_ref(art),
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
                         "artist": None, "title": None, "album": None, "position": None,
                         "length": None, "art": None},
            "volume": {"available": False, "reason": None, "level": None, "muted": None},
        }

    chosen = _mixer(mixer)
    playback_on = _playback_installed(playerctl)
    playback = (
        _read_playback(_active_player())
        if playback_on
        else {
            "available": False,
            "reason": "playerctl is not installed on this host.",
            "player": None,
            "status": None,
            "artist": None,
            "title": None,
            "album": None,
            "position": None,
            "length": None,
            "art": None,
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


def artwork() -> str | None:
    """The active player's cover art as a data URI, or None.

    The phone cannot read a file on the laptop, and it cannot reach the web on
    the tailnet either, so the bytes travel in the reply.
    """
    player = _active_player()
    target = ["-p", player] if player else []
    proc = _run([PLAYERCTL, *target, "metadata", "--format", "{{mpris:artUrl}}"])
    if proc.returncode != 0:
        return None
    url = (proc.stdout or "").strip()
    path = _file_path(url) if url.lower().startswith("file://") else None
    if path is None:
        return None
    found = _read_image(path)
    if found is None:
        return None
    blob, kind = _small_image(*found)
    return f"data:image/{kind};base64," + base64.b64encode(blob).decode("ascii")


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


def _command(
    action: str,
    value,
    mixer: str | None,
    playback_on: bool,
    player: str | None = None,
) -> list[str]:
    if action in PLAY_ACTIONS:
        if not playback_on:
            raise MediaError("playerctl is not installed on this host.", "unavailable")
        target = ["-p", player] if player else []
        return [PLAYERCTL, *target, PLAYERCTL_COMMAND[action]]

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


def _media_key(action: str) -> subprocess.CompletedProcess:
    """Send the media key the desktop already listens for."""
    key = MEDIA_KEYS[action]
    env = dict(os.environ)
    env.setdefault("DISPLAY", ":0")
    return _run([XDOTOOL, "key", "--clearmodifiers", key], env=env)


def apply(action: str, value=None) -> dict:
    """Send one allowlisted command, then read the state back."""
    mixer = _mixer()
    playback_on = _playback_installed()
    player = _active_player() if playback_on and action in PLAY_ACTIONS else None
    argv = _command(action, value, mixer, playback_on, player)
    proc = _run(argv)
    if proc.returncode != 0 and action in MEDIA_KEYS:
        # "No player could handle this command" means the player says it has no
        # next track: a browser tab with one video, for one. The media key still
        # moves the player the person sees, so try that before giving up.
        key_proc = _media_key(action)
        if key_proc.returncode == 0:
            log.info("media command: %s failed, sent %s", " ".join(argv), MEDIA_KEYS[action])
            proc = key_proc
        else:
            detail = _first_line(proc) or "the player cannot do this"
            raise MediaError(
                f"{detail}. The {action} key did not reach a player either.",
                "media",
            )
        if SETTLE > 0:
            time.sleep(SETTLE)
        return status()
    if proc.returncode != 0:
        detail = _first_line(proc)
        raise MediaError(detail or f"{' '.join(argv)} failed", "media")
    log.info("media command: %s", " ".join(argv))
    if SETTLE > 0:
        time.sleep(SETTLE)
    return status()
