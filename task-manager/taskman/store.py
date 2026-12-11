"""The list's log, and the list drawn from it (DESIGN.md: "The log is the truth").

`<.dreaming>/tasks/log.jsonl`: one change per line, {"n", "at", "by", "session"?, "op", ...}. The list
is the log replayed, each time it's read. A change is checked against the list as it stands before
it's written; replaying skips a line it can't use rather than lose the rest.

Ops: add {id, item} · change {id, set} · tick / untick {id, day} · close {id, state} · reopen {id} ·
start / stop {id} (an interval reminder runs) · suggest {sid, change, why} · accept / decline {sid} ·
ran {id, due, conversation?} (a run started for the item's time `due`, its Work Chat conversation) · skip {id, due}.
"""

from __future__ import annotations

import json
import os
import secrets
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from . import checks
from .checks import Refused

OPS = ("add", "change", "tick", "untick", "close", "reopen", "start", "stop", "suggest", "accept", "decline", "ran", "skip",
       "settings")
# The user's switch (Work's Settings): agents limited (the rules below), or able to do all she can.
AGENTS_MODES = ("limited", "all")
# What an agent may suggest: a change of the list, as it would make it.
SUGGESTABLE = ("add", "change", "close", "reopen", "tick")
# A run the user gave permissions ahead: an agent doesn't change what it runs or where (it suggests).
RUN_FIELDS = ("message", "folder", "owner", "when", "days", "repeat")


def now_local() -> datetime:
    return datetime.now().replace(microsecond=0)


def stamp(t: datetime | None = None) -> str:
    """A log time: local, with its offset."""
    return (t or datetime.now()).astimezone().isoformat(timespec="seconds")


def new_id(prefix: str) -> str:
    return f"{prefix}{datetime.now():%y%m%d}-{secrets.token_hex(2)}"


@contextmanager
def _locked(path: Path):
    """One writer at a time: the window's pipe and agents' commands share the log."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        end = time.monotonic() + 10
        while True:
            try:
                if os.name == "nt":
                    import msvcrt

                    os.lseek(fd, 0, os.SEEK_SET)
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() > end:
                    raise Refused("The task list is busy; try again in a moment.")
                time.sleep(0.05)
        yield
    finally:
        if os.name == "nt":
            try:
                import msvcrt

                os.lseek(fd, 0, os.SEEK_SET)
                msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
        os.close(fd)


def empty() -> dict:
    return {"items": {}, "suggestions": {}, "n": 0, "settings": {"agents": "limited"}}


def agents_all(st: dict) -> bool:
    """Her switch is on: an agent may do all she can in the list (give a run permissions, change a
    run she gave them, accept or decline suggestions, skip a missed run)."""
    return st.get("settings", {}).get("agents") == "all"


def _limited(st: dict, by: str, strict: bool) -> bool:
    """An agent's limits apply: checking a new change by an agent, and her switch is off."""
    return strict and checks.is_agent(by) and not agents_all(st)


def _item(id_: str, fields: dict, entry: dict) -> dict:
    item = {"id": id_, "what": "", "owner": "user", "repeat": "once", "state": "open", "ticks": [], "running": None,
            "ran": {}, "skipped": [], "set_by": {}, "made": {"at": entry["at"], "by": entry["by"]}}
    if entry.get("session"):
        item["made"]["session"] = entry["session"]
    for k, v in fields.items():
        if v is not None:
            item[k] = v
    if item["owner"] != "user" and "permissions" not in item:
        item["permissions"] = "ask"
    return item


def _set(item: dict, fields: dict, by: str) -> None:
    for k, v in fields.items():
        if v is None:
            item.pop(k, None)
        else:
            item[k] = v
        if k in ("when", "check_by"):
            if v is None:
                item["set_by"].pop(k, None)
            else:
                item["set_by"][k] = by
    if item["owner"] == "user":
        item.pop("message", None)
        item.pop("permissions", None)
    elif "permissions" not in item:
        item["permissions"] = "ask"
    if item.get("repeat") != "interval":
        item["running"] = None


def _open(st: dict, id_) -> dict:
    item = st["items"].get(id_) if isinstance(id_, str) else None
    if not item:
        raise Refused(f"No item {id_}.")
    return item


def _day(d) -> str:
    if not isinstance(d, str) or not checks.DATE.match(d) or not checks.moment(d):
        raise Refused("A day: 2026-12-12.")
    return d


def step(st: dict, e: dict, strict: bool = True, vouch: str | None = None) -> None:
    """Apply one log entry to the list. strict: check it as a new change (raise Refused). vouch: who
    lets a suggested change through (the one accepting it); an agent's limits are checked as theirs."""
    op, by = e.get("op"), e.get("by")
    gate = vouch or by
    if op not in OPS:
        raise Refused(f"No change {op!r}.")
    if op == "add":
        fields = checks.clean(e.get("item") or {})
        if _limited(st, gate, strict):
            checks.allowed(gate, fields)
        if not fields.get("what"):
            raise Refused("What it is can't be empty.")
        item = _item(e["id"], fields, e)
        for k in ("when", "check_by"):
            if k in fields:
                item["set_by"][k] = by
        checks.whole(item)
        if e["id"] in st["items"]:
            raise Refused(f"{e['id']} is taken.")
        st["items"][e["id"]] = item
    elif op == "change":
        item = _open(st, e.get("id"))
        fields = checks.clean(e.get("set") or {})
        if not fields:
            raise Refused("Nothing to change.")
        if _limited(st, gate, strict):
            checks.allowed(gate, fields)
            if item.get("permissions", "ask") != "ask" and any(k in fields for k in RUN_FIELDS):
                raise Refused("The user gave this run its permissions: suggest a change to what it runs, where or when (--suggest).")
        trial = json.loads(json.dumps(item))
        _set(trial, fields, by)
        checks.whole(trial)
        st["items"][item["id"]] = trial
        trial["changed"] = e["at"]
    elif op in ("tick", "untick"):
        item = _open(st, e.get("id"))
        day = _day(e.get("day"))
        if strict and item["repeat"] != "weekdays":
            raise Refused("Only a habit is ticked; close anything else as done.")
        ticks = set(item["ticks"])
        (ticks.add if op == "tick" else ticks.discard)(day)
        item["ticks"] = sorted(ticks)[-400:]
    elif op == "close":
        item = _open(st, e.get("id"))
        state = e.get("state")
        if state not in ("done", "dropped"):
            raise Refused("Close as done or dropped.")
        if strict and item["state"] != "open":
            raise Refused(f"{item['id']} is closed already ({item['state']}).")
        item["state"] = state
        item["running"] = None
        item["closed"] = {"at": e["at"], "by": by, **({"session": e["session"]} if e.get("session") else {})}
    elif op == "reopen":
        item = _open(st, e.get("id"))
        if strict and item["state"] == "open":
            raise Refused(f"{item['id']} is open.")
        item["state"] = "open"
        item.pop("closed", None)
    elif op in ("start", "stop"):
        item = _open(st, e.get("id"))
        if item["repeat"] != "interval":
            raise Refused("Only an interval reminder starts and stops.")
        if strict and item["state"] != "open":
            raise Refused(f"{item['id']} is closed.")
        item["running"] = e["at"][:19] if op == "start" else None
    elif op == "suggest":
        change = e.get("change")
        if strict and not checks.is_agent(by):
            raise Refused("Suggestions are an agent's; the user changes the list herself.")
        if not isinstance(change, dict) or change.get("op") not in SUGGESTABLE:
            raise Refused(f"A suggestion is one of: {', '.join(SUGGESTABLE)}.")
        # Checked as if made now, on a copy: it must still apply when she accepts it.
        trial = json.loads(json.dumps(st))
        step(trial, {**change, "at": e["at"], "by": by, "session": e.get("session")}, strict, vouch="user")
        st["suggestions"][e["sid"]] = {"sid": e["sid"], "change": change, "why": e.get("why") or "", "state": "open",
                                       "at": e["at"], "by": by, **({"session": e["session"]} if e.get("session") else {})}
    elif op in ("accept", "decline"):
        if _limited(st, by, strict):
            raise Refused("Only the user accepts or declines a suggestion (unless she lets agents do all she can, in Work's Settings).")
        s = st["suggestions"].get(e.get("sid"))
        if not s or s["state"] != "open":
            raise Refused(f"No open suggestion {e.get('sid')}.")
        if op == "accept":
            # Made as the agent suggested it: a time it gave stays its guess. Checked as the user's
            # change: her accepting is what lets it through.
            step(st, {**s["change"], "at": e["at"], "by": s["by"], "session": s.get("session")}, strict, vouch=by)
        s["state"] = "accepted" if op == "accept" else "declined"
        s["decided"] = {"at": e["at"], "by": by}
    elif op in ("ran", "skip"):
        item = _open(st, e.get("id"))
        due = e.get("due")
        if not checks.moment(due):
            raise Refused("A run's time: 2026-12-12T09:00.")
        if item["owner"] == "user":
            raise Refused("A run is for an item an agent owes.")
        if op == "skip" and _limited(st, by, strict):
            raise Refused("Only the user skips a missed run (unless she lets agents do all she can, in Work's Settings).")
        if op == "ran":
            run = item["ran"].setdefault(due, {"at": e["at"], "by": by})
            if e.get("conversation"):
                run["conversation"] = e["conversation"]
            if len(item["ran"]) > 60:
                for k in sorted(item["ran"])[:-60]:
                    del item["ran"][k]
        elif due not in item["skipped"]:
            item["skipped"] = sorted(item["skipped"] + [due])[-60:]
    elif op == "settings":
        if strict and by != "user":
            raise Refused("The list's settings are the user's, in Work's Settings.")
        agents = e.get("agents")
        if agents not in AGENTS_MODES:
            raise Refused(f"agents: one of {', '.join(AGENTS_MODES)}.")
        st.setdefault("settings", {})["agents"] = agents
    st["n"] = max(st["n"], int(e.get("n") or 0))


class Tasks:
    """The task list of one .dreaming folder."""

    def __init__(self, root: str | os.PathLike):
        self.root = Path(root)
        self.dir = self.root / "tasks"
        self.path = self.dir / "log.jsonl"
        self.lock = self.dir / ".lock"

    def entries(self) -> list[dict]:
        if not self.path.exists():
            return []
        out = []
        with open(self.path, "rb") as f:
            for raw in f:
                try:
                    e = json.loads(raw.decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    continue
                if isinstance(e, dict) and isinstance(e.get("op"), str) and isinstance(e.get("at"), str) and isinstance(e.get("by"), str):
                    out.append(e)
        return out

    def state(self) -> dict:
        st = empty()
        for e in self.entries():
            try:
                trial = json.loads(json.dumps(st))
                step(trial, e, strict=False)
                st = trial
            except (Refused, KeyError, TypeError, ValueError):
                continue
        return st

    def do(self, op: str, by: str, session: str | None = None, **fields) -> dict:
        """Make one change: checked against the list as it stands, then written. Returns the entry."""
        if by not in checks.OWNERS + checks.AGENTS + ("work",):
            raise Refused(f"Unknown author {by!r}.")
        if session is not None and (not isinstance(session, str) or len(session) > 80):
            raise Refused("A session ID is a short text.")
        with _locked(self.lock):
            st = self.state()
            e = {"n": st["n"] + 1, "at": stamp(), "by": by, "op": op, **({"session": session} if session else {})}
            e.update({k: v for k, v in fields.items() if v is not None})
            if op == "add" and "id" not in e:
                e["id"] = new_id("t")
            if op == "suggest":
                e.setdefault("sid", new_id("s"))
                if isinstance(e.get("change"), dict) and e["change"].get("op") == "add" and "id" not in e["change"]:
                    e["change"] = {**e["change"], "id": new_id("t")}  # the item it makes, if she accepts
            step(json.loads(json.dumps(st)), e, strict=True)
            self.dir.mkdir(parents=True, exist_ok=True)
            with open(self.path, "ab") as f:
                f.write((json.dumps(e, ensure_ascii=False) + "\n").encode("utf-8"))
                f.flush()
                os.fsync(f.fileno())
            return e

    def item(self, id_: str) -> dict:
        return _open(self.state(), id_)

    def history(self, id_: str | None = None, limit: int = 50) -> list[dict]:
        es = self.entries()
        if id_:
            sids = {e.get("sid") for e in es if e.get("op") == "suggest" and (e.get("change") or {}).get("id") == id_}
            es = [e for e in es if e.get("id") == id_ or (e.get("sid") in sids)]
        return es[-limit:]
