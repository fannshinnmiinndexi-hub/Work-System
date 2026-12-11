"""When items are due. Work keeps the clock (DESIGN.md "When an item's time comes"); what is due when
is worked out here, so the window, the clock and a session's start note agree.

- An item that happens once at a date and time is due then; at a date alone, all that day, with no pop-up.
- A habit with a time of day is due at it on its days, unless ticked that day; one without, all its days.
- An interval reminder, while it runs, every so many minutes from its start, within its hours if it has them.
- A run (an agent's item) at its time; one whose time passed while Work wasn't running waits for her go.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

from .checks import DAYS, TIME

GRACE = timedelta(minutes=2)  # a time this late when the clock sees it still fires; older is missed
# Whose items Work starts at their time: Work Chat runs Claude Code. Codex's and Grok's are listed, not started.
RUNNABLE = ("claude",)


def parse(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s[:19]) if "T" in s else datetime.fromisoformat(s + "T00:00")
    except ValueError:
        return None


def fmt(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M")


def _hm(s: str) -> tuple[int, int]:
    h, m = s.split(":")
    return int(h), int(m)


def _within(item: dict, t: datetime) -> bool:
    b = item.get("between")
    if not b:
        return True
    lo, hi, x = _hm(b[0]), _hm(b[1]), (t.hour, t.minute)
    return lo <= x <= hi if lo < hi else (x >= lo or x <= hi)  # hours over midnight


def timed(item: dict) -> bool:
    """Whether it has a moment to fire at (a pop-up or a run)."""
    r, when = item.get("repeat"), item.get("when")
    if r == "once":
        return bool(when) and "T" in when
    if r == "weekdays":
        return bool(when) and bool(TIME.match(when))
    return r == "interval"


def occurrences(item: dict, start: datetime, end: datetime, limit: int = 500) -> list[datetime]:
    """Its moments in (start, end], oldest first."""
    if item.get("state") != "open" or end <= start or not timed(item):
        return []
    r, out = item.get("repeat"), []
    if r == "once":
        t = parse(item["when"])
        return [t] if t and start < t <= end else []
    if r == "weekdays":
        h, m = _hm(item["when"])
        days, ticks = item.get("days") or [], set(item.get("ticks") or [])
        d = start.date()
        while d <= end.date() and len(out) < limit:
            t = datetime(d.year, d.month, d.day, h, m)
            if DAYS[d.weekday()] in days and start < t <= end and d.isoformat() not in ticks:
                out.append(t)
            d += timedelta(days=1)
        return out
    # interval: from when it was started
    run = parse(item.get("running"))
    every = timedelta(minutes=int(item.get("every") or 0))
    if not run or every.total_seconds() <= 0:
        return []
    k = max(1, int((start - run) / every) + 1) if start > run else 1
    t = run + k * every
    while t <= end and len(out) < limit:
        if t > start and _within(item, t):
            out.append(t)
        t += every
    return out


def due(st: dict, since: datetime, now: datetime) -> list[dict]:
    """What fires in (since, now]: her pop-ups (an interval reminder only its latest) and runs not yet
    started or skipped. late: older than GRACE (the clock wasn't running then)."""
    out = []
    for item in st["items"].values():
        times = occurrences(item, since, now)
        if not times:
            continue
        if item["owner"] == "user":
            if item["repeat"] == "interval":
                times = times[-1:]
            for t in times:
                out.append({"id": item["id"], "at": fmt(t), "kind": "popup", "late": now - t > GRACE})
        elif item["owner"] in RUNNABLE:
            for t in times:
                if fmt(t) not in item.get("ran", {}) and fmt(t) not in item.get("skipped", []):
                    out.append({"id": item["id"], "at": fmt(t), "kind": "run", "late": now - t > GRACE})
    return sorted(out, key=lambda x: x["at"])


def missed_runs(st: dict, now: datetime) -> list[dict]:
    """Runs whose time passed with no run and no skip: each item's latest, after it was made and after
    its last run or skip. They wait for her Start or Skip."""
    out = []
    for item in st["items"].values():
        if item["owner"] not in RUNNABLE or item.get("state") != "open" or not timed(item):
            continue
        made = parse(item["made"]["at"]) or now
        done = [parse(k) for k in list(item.get("ran", {})) + list(item.get("skipped", []))]
        after = max([made] + [d for d in done if d])
        times = occurrences(item, max(after, now - timedelta(days=8)), now - GRACE)
        if times:
            out.append({"id": item["id"], "at": fmt(times[-1])})
    return sorted(out, key=lambda x: x["at"])


def next_at(item: dict, now: datetime) -> str | None:
    times = occurrences(item, now, now + timedelta(days=8), limit=1)
    return fmt(times[0]) if times else None


def flags(item: dict, now: datetime) -> dict:
    """What the window marks on an item today."""
    today = now.date()
    r, when, f = item.get("repeat"), item.get("when"), {}
    if item.get("state") != "open":
        return f
    if r == "once" and when:
        t = parse(when)
        f["today"] = t.date() == today
        run = item.get("ran", {}).get(when) if "T" in when else None
        if run:
            f["ran"] = run.get("conversation") or True  # its run started (the conversation, to open)
        elif "T" in when and t < now - GRACE:
            f["late"] = True  # its time passed and it's still open
        elif "T" not in when and t.date() < today:
            f["late"] = True
    elif r == "weekdays":
        f["today"] = DAYS[today.weekday()] in (item.get("days") or [])
        f["ticked"] = today.isoformat() in (item.get("ticks") or [])
    elif r == "interval":
        f["today"] = bool(item.get("running"))
    cb = item.get("check_by")
    if cb:
        t = parse(cb)
        f["overdue"] = t < now if "T" in cb else t.date() < today
    n = next_at(item, now)
    if n:
        f["next"] = n
    return f


def board(st: dict, now: datetime) -> dict:
    """The window's list: every item with its flags, open suggestions, runs waiting for her go."""
    items = [{**item, "flags": flags(item, now)} for item in st["items"].values()]
    return {
        "now": fmt(now),
        "today": date.isoformat(now.date()),
        "items": items,
        "suggestions": [s for s in st["suggestions"].values() if s["state"] == "open"],
        "missed_runs": missed_runs(st, now),
        "settings": st.get("settings", {"agents": "limited"}),
    }
