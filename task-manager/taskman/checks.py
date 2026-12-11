"""What an item may hold, and who may change what.

Times are local, as she reads them: a date "2026-12-12", a date and time "2026-12-12T09:00", a time of
day "07:30". Who: "user" (in the window), an agent ("claude", "codex", "grok", or "agent" when it can't
tell), or "work" (the clock, logging a run it started).
"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import PureWindowsPath, PurePosixPath

OWNERS = ("user", "claude", "codex", "grok")
AGENTS = ("claude", "codex", "grok", "agent")
REPEATS = ("once", "weekdays", "interval")
DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
# A run's permissions: asked while it runs, or given when it was scheduled (Work Chat's modes).
PERMISSIONS = ("ask", "acceptEdits", "auto", "bypass")
STATES = ("open", "done", "dropped")
AUDIO_TYPES = ("mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "webm")
AUDIO = re.compile(r"\.(" + "|".join(AUDIO_TYPES) + r")$", re.I)
FIELDS = ("what", "owner", "repeat", "when", "days", "every", "between", "check_by", "folder", "block",
          "group", "sound", "message", "permissions", "note")

DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
DATETIME = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$")
TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
BLOCK = re.compile(r"^\d{8}-[0-9a-f]{4}\.\d+$")


class Refused(ValueError):
    """A change the list doesn't take; the message says why, in words for whoever asked."""


def is_agent(by: str) -> bool:
    return by in AGENTS


def _date(s: str) -> bool:
    try:
        datetime.strptime(s, "%Y-%m-%d")
        return True
    except ValueError:
        return False


def moment(s) -> bool:
    """A date, or a date and time."""
    if not isinstance(s, str):
        return False
    if DATE.match(s):
        return _date(s)
    if DATETIME.match(s):
        return _date(s[:10]) and bool(TIME.match(s[11:]))
    return False


def _text(v, name: str, most: int, empty: bool = False) -> str:
    if not isinstance(v, str):
        raise Refused(f"{name} must be text.")
    v = v.strip()
    if not v and not empty:
        raise Refused(f"{name} can't be empty.")
    if len(v) > most:
        raise Refused(f"{name} is too long (at most {most} characters).")
    return v


def clean(fields: dict) -> dict:
    """Each field given, checked and tidied; None clears a field (but not what, owner or repeat)."""
    out = {}
    for k, v in fields.items():
        if k not in FIELDS:
            raise Refused(f"An item has no field {k!r}.")
        if v is None:
            if k in ("what", "owner", "repeat"):
                raise Refused(f"{k} can't be cleared.")
            out[k] = None
            continue
        if k == "what":
            out[k] = _text(v, "What it is", 500)
        elif k == "note":
            out[k] = _text(v, "The note", 2000, empty=True)
        elif k == "owner":
            if v not in OWNERS:
                raise Refused(f"Who owes it: one of {', '.join(OWNERS)}.")
            out[k] = v
        elif k == "repeat":
            if v not in REPEATS:
                raise Refused(f"How it repeats: one of {', '.join(REPEATS)}.")
            out[k] = v
        elif k == "when":
            if not isinstance(v, str) or not (moment(v) or TIME.match(v)):
                raise Refused("When: a date (2026-12-12), a date and time (2026-12-12T09:00) or a time of day (07:30).")
            out[k] = v
        elif k == "days":
            if not isinstance(v, list) or not v or any(d not in DAYS for d in v):
                raise Refused(f"Days: some of {', '.join(DAYS)}.")
            out[k] = [d for d in DAYS if d in v]
        elif k == "every":
            if not isinstance(v, int) or isinstance(v, bool) or not 1 <= v <= 1440:
                raise Refused("Every: a number of minutes, 1 to 1440.")
            out[k] = v
        elif k == "between":
            if (not isinstance(v, list) or len(v) != 2 or not all(isinstance(t, str) and TIME.match(t) for t in v)
                    or v[0] == v[1]):
                raise Refused("Between: two times of day, such as [\"09:00\", \"18:00\"].")
            out[k] = list(v)
        elif k == "check_by":
            if not moment(v):
                raise Refused("Check by: a date (2026-12-12) or a date and time (2026-12-12T09:00).")
            out[k] = v
        elif k == "folder":
            if not isinstance(v, str) or len(v) > 1000 or not (PureWindowsPath(v).is_absolute() or PurePosixPath(v).is_absolute()):
                raise Refused("The folder must be a full path.")
            out[k] = v
        elif k == "block":
            if not isinstance(v, str) or not BLOCK.match(v):
                raise Refused("The memory block: an ID such as 20261210-4241.11.")
            out[k] = v
        elif k == "group":
            out[k] = _text(v, "The group", 40)
        elif k == "sound":
            # Off, Work's chime (True), or an audio file of hers, played until she answers.
            if isinstance(v, str):
                full = PureWindowsPath(v).is_absolute() or PurePosixPath(v).is_absolute()
                if len(v) > 1000 or not full or not AUDIO.search(v):
                    raise Refused("Sound: an audio file's full path (" + ", ".join(AUDIO_TYPES) + ").")
            elif not isinstance(v, bool):
                raise Refused("Sound: on, off, or an audio file.")
            out[k] = v
        elif k == "message":
            out[k] = _text(v, "The first message", 8000)
        elif k == "permissions":
            if v not in PERMISSIONS:
                raise Refused(f"Permissions: one of {', '.join(PERMISSIONS)}.")
            out[k] = v
    return out


def whole(item: dict) -> None:
    """An item as a whole: its time fits how it repeats; a run's fields only on an agent's item."""
    r, when = item.get("repeat", "once"), item.get("when")
    if r == "once" and when is not None and not moment(when):
        raise Refused("An item that happens once takes a date, or a date and time.")
    if r == "weekdays":
        if when is not None and not TIME.match(when):
            raise Refused("A habit takes a time of day, such as 07:30.")
        if not item.get("days"):
            raise Refused("A habit needs its days (mon … sun).")
    if r == "interval":
        if not item.get("every"):
            raise Refused("An interval reminder needs its interval in minutes.")
        if item.get("owner", "user") != "user":
            raise Refused("An interval reminder is yours: it pops up, it starts no agent.")
    if r != "interval" and item.get("between"):
        raise Refused("Between is for interval reminders.")
    if item.get("owner", "user") == "user" and (item.get("message") or item.get("permissions") not in (None, "ask")):
        raise Refused("A first message and permissions are for an item an agent owes.")


def allowed(by: str, fields: dict) -> None:
    """Nothing is approved for the user: only she gives a run permissions ahead."""
    if is_agent(by) and fields.get("permissions") not in (None, "ask"):
        raise Refused("Only the user gives a run its permissions; an agent's run asks while it runs.")
