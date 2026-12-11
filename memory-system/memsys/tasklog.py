"""The task list beside the memory, as the update sees it (task-manager/DESIGN.md, "Closing, and memory").

The list is not memory and never writes the memory log. The update reads it for two things:
  closes    items closed (done or dropped) since the last update that link to an open plan on levels
            1 to 3 or waiting to be placed, so the memory session can close the plan too
  check     a `close` in the plan may cite the list's log (`tasks [n12]`) instead of a session record,
            and only a close: the entry must be the close of an item linked to that block, as it stands
  unlinked  after the update, the new open plans on levels 1 to 3 no item or waiting suggestion links
            to, so the wrap-up can suggest an item for each (only once the list is begun)

The list lives in the memory folder (`<.dreaming>/tasks/log.jsonl`), the store's parent. Without it, or
without taskman, there is nothing to read and a task cite is refused.
"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path

CITE_RE = re.compile(r"^\s*tasks\s*\[\s*n(\d+)\s*\]\s*$")
CLOSE_STATES = ("done", "dropped")
NAMES = {"user": "the user", "claude": "Claude Code", "codex": "Codex", "grok": "Grok", "agent": "an agent",
         "work": "Work"}


def is_cite(cite) -> bool:
    return isinstance(cite, str) and bool(CITE_RE.match(cite))


def available() -> bool:
    """taskman is installed beside memsys (it ships with it; a bare copy of memsys may lack it)."""
    from importlib.util import find_spec

    return find_spec("taskman") is not None


def has_list(store) -> bool:
    """The memory has a task list: taskman beside memsys, and the list begun (Work's window or `mem task`)."""
    return available() and _tasks(store) is not None


def _tasks(store):
    """The list of the store's memory folder, or None."""
    try:
        from taskman.store import Tasks
    except ImportError:
        return None
    t = Tasks(Path(store.root).parent)
    return t if t.path.exists() else None


def _closing(entries: list[dict], e: dict) -> tuple[str, str] | None:
    """(item ID, state) if the entry closed an item: a close, or her accepting a suggested close."""
    if e.get("op") == "close":
        return e.get("id"), e.get("state")
    if e.get("op") == "accept":
        s = next((x for x in entries if x.get("op") == "suggest" and x.get("sid") == e.get("sid")), None)
        ch = (s or {}).get("change") or {}
        if ch.get("op") == "close":
            return ch.get("id"), ch.get("state")
    return None


def _stands(item: dict, e: dict) -> bool:
    """The entry is the close the item is in now (not reopened since, nor closed again later)."""
    return item.get("state") in CLOSE_STATES and (item.get("closed") or {}).get("at") == e.get("at")


def _local(stamp: str) -> str:
    """A list time (local, with its offset) as the memory log keeps time: local, without one."""
    try:
        return datetime.fromisoformat(stamp).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
    except (TypeError, ValueError):
        return ""


def check_close(store, bid: str, status: str, cite: str) -> str | None:
    """Why a close of `bid` citing the list can't stand, or None if it can."""
    m = CITE_RE.match(cite or "")
    if not m:
        return f"{cite!r} is not understood (the task list's log is cited as tasks [n12])"
    if status not in CLOSE_STATES:
        return f"the task list closes a plan only as done or dropped, not {status}"
    tasks = _tasks(store)
    if tasks is None:
        return "there is no task list beside this memory"
    n = int(m.group(1))
    entries = tasks.entries()
    e = next((x for x in entries if x.get("n") == n), None)
    if e is None:
        return f"tasks [n{n}] does not exist"
    closing = _closing(entries, e)
    if closing is None:
        return f"tasks [n{n}] is not the close of an item (it is {e.get('op')!r})"
    item_id, state = closing
    item = tasks.state()["items"].get(item_id)
    if item is None:
        return f"tasks [n{n}] closes {item_id}, which is not on the list"
    if item.get("block") != bid:
        linked = f"links to {item['block']}" if item.get("block") else "links to no block"
        return f"tasks [n{n}] closes {item_id}, which {linked}, not {bid}"
    if not _stands(item, e):
        return (f"tasks [n{n}] no longer stands: {item_id} is {item.get('state')} now"
                + (", reopened since" if item.get("state") == "open" else ", closed again later"))
    if state != status:
        return f"tasks [n{n}] closed {item_id} as {state}; the plan closes the same way"
    return None


def closes(store, st, since: str | None, waiting: dict[str, object]) -> list[dict]:
    """Items closed after `since` (a memory log time) that link to an open plan on levels 1 to 3 or
    in `waiting` (ID -> block), each with the entry to cite. Each item once, by its close as it stands."""
    from . import config

    tasks = _tasks(store)
    if tasks is None:
        return []
    entries = tasks.entries()
    items = tasks.state()["items"]
    out, seen = [], set()
    for e in reversed(entries):
        closing = _closing(entries, e)
        if closing is None or closing[0] in seen:
            continue
        item = items.get(closing[0])
        if not item or not item.get("block") or not _stands(item, e):
            continue
        seen.add(closing[0])
        when = _local(e["at"])
        if since and when <= since:
            continue
        bid = item["block"]
        blk, level = waiting.get(bid), "waiting to be placed"
        if blk is None:
            inst = st.latest(bid) if bid in st.mems and not st.mems[bid].sealed else None
            if inst is None or inst.level not in config.JUDGED_LEVELS:
                continue
            try:
                blk = store.block(inst.obj)
            except Exception:
                continue
            level = f"level {inst.level}"
        if blk.kind != "plan" or blk.status != "open":
            continue
        by = NAMES.get(e.get("by"), e.get("by"))
        if e.get("op") == "accept":
            s = next((x for x in entries if x.get("op") == "suggest" and x.get("sid") == e.get("sid")), {})
            acceptor = "the user" if e.get("by") == "user" else NAMES.get(e.get("by"), e.get("by"))
            by = f"{NAMES.get(s.get('by'), s.get('by'))}, as {acceptor} accepted"
        elif e.get("session"):
            by += f" (session {e['session']})"
        out.append({"cite": f"tasks [n{e['n']}]", "item": item["id"], "what": item.get("what", ""),
                    "state": closing[1], "by": by, "at": when, "block": bid, "title": blk.title, "level": level})
    return list(reversed(out))


def unlinked(store, st, ids: list[str]) -> list[dict]:
    """Of the blocks `ids`, the open plans on levels 1 to 3 that no item and no waiting suggestion
    links to: what the wrap-up suggests an item for. With no list yet, every such plan."""
    from . import config

    linked: set[str] = set()
    tasks = _tasks(store)
    if tasks is not None:
        lst = tasks.state()
        linked |= {i.get("block") for i in lst["items"].values()}
        for s in lst["suggestions"].values():
            if s.get("state") == "open":
                ch = s.get("change") or {}
                linked.add((ch.get("item") or {}).get("block") or (ch.get("set") or {}).get("block"))
    out = []
    for bid in ids:
        if bid in linked or bid not in st.mems or st.mems[bid].sealed:
            continue
        inst = st.latest(bid)
        if inst is None or inst.level not in config.JUDGED_LEVELS:
            continue
        try:
            blk = store.block(inst.obj)
        except Exception:
            continue
        if blk.kind == "plan" and blk.status == "open":
            out.append({"id": bid, "title": blk.title, "due": blk.tag("Due"), "level": inst.level})
    return out
