"""The day's session: one the user opens to summarize the day's sessions ("/summarize"), or to
import the summaries into memory ("wrap up"), or both, maybe with different models. A day's
session is on no list and no other session summarizes it; the user sometimes corrects memory
there, so it may summarize itself (`mem summary prepare --session <ME> --self`), keeping only what
the user said or decided in it. Otherwise it stays out of memory.

  start   mark this session as the day's; list the sessions not yet summarized
  status  the sessions still to summarize
  add     bring in sessions opened outside the project, in a folder the user names, on a day

`start` first looks through every agent's sessions (memsys/agents.py) for ones opened in the
project that no hook registered, so a session of any agent is kept.

Sessions opened in the project are registered by the start hook. Sessions opened elsewhere are
not, so when the user asks ("summarize the sessions in .sandbox today"), `add` finds their
transcripts by the folder they were opened in and registers them here. A folder another memory
system serves is left to that system.

A long day is split into batches by the size of the records to read, so that no batch asks
one context to hold more than it reads well. Each batch is summarized by its own subagent.
"""

from __future__ import annotations

from .records import render_entries
from .store import Store
from .textutil import today
from .wrapup import WrapupError, fork_of, pending_recalls, read_to

BATCH_TOKENS = 60000  # record tokens one context summarizes well; more than this, and the day goes in batches


def _first_line(entries) -> str:
    for e in entries:
        if e.kind == "user" and e.text.strip():
            line = " ".join(e.text.split())
            return line[:70] + ("…" if len(line) > 70 else "")
    return ""


def _local_time(ts: str) -> str:
    """HH:MM in local time, from a transcript's UTC timestamp."""
    import datetime as dt

    try:
        return dt.datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone().strftime("%H:%M")
    except (ValueError, AttributeError):
        return ""


def open_sessions(store: Store) -> list[dict]:
    """Every session with entries no summary or skip has read yet, oldest first.
    The day's own sessions are left out: only each one itself summarizes it (--self)."""
    st = store.state()
    tok = store.tokenizer()
    out = []
    for sid, info in sorted(store.records.sessions().items(), key=lambda kv: (kv[1].get("started", ""), kv[0])):
        if sid in st.day_sessions:
            continue
        try:
            store.records.update(sid)
        except Exception as ex:  # a transcript gone or unreadable: say so, never stop the day
            out.append({"session": sid, "error": str(ex)[:200]})
            continue
        entries = store.records.entries(sid)
        start = read_to(store, st, sid) + 1
        origin, shared = fork_of(store, sid)
        recalls = pending_recalls(store, sid)
        if len(entries) >= start or recalls:
            new = [e for e in entries if e.n >= start]
            out.append({"session": sid, "started": info.get("started", ""), "from": f"e{start:03d}",
                        "to": f"e{len(entries):03d}", "new_entries": len(new), "recalled": sorted(recalls),
                        "tokens": tok.count(render_entries(new)) if new else 0,
                        "first": _first_line(new), "first_time": _local_time(new[0].ts) if new else "",
                        "fork_of": origin, "shared": shared})
    return out


def batches(sessions: list[dict], limit: int = BATCH_TOKENS) -> list[list[dict]]:
    """The sessions in order, cut where a batch would pass `limit` record tokens.
    A session bigger than the limit is a batch of its own."""
    out, cur, size = [], [], 0
    for s in sessions:
        t = s.get("tokens", 0)
        if cur and size + t > limit:
            out.append(cur)
            cur, size = [], 0
        cur.append(s)
        size += t
    if cur:
        out.append(cur)
    return out


def start(store: Store, sid: str) -> list[dict]:
    from .agents import discover

    discover(store)  # sessions of any agent that no hook registered
    with store.lock():
        if sid not in store.records.sessions() and sid not in store.records.claims():
            raise WrapupError(f"unknown session {sid}; its start note (the hook, or mem start) gives its memory ID")
        st = store.state()
        if sid not in st.day_sessions:
            if st.wrapups_of(sid) or st.skips.get(sid):
                raise WrapupError(f"{sid} is already in memory; open a new session for the day's work")
            store.commit([{"op": "day", "actor": "session", "session": sid, "date": today()}])
    return open_sessions(store)


def format_sessions(sessions: list[dict], me: str, limit: int = BATCH_TOKENS) -> str:
    if not sessions:
        return "Every session is summarized. At \"wrap up\": mem night prepare"
    total = sum(s.get("tokens", 0) for s in sessions)
    groups = batches([s for s in sessions if not s.get("error")], limit)
    lines = [f"{len(sessions)} session(s) not yet summarized, {total:,} record tokens "
             f"(this one, {me}, is the day's: it stays out of memory unless it summarizes itself, "
             f"mem summary prepare --session {me} --self, for what the user said or corrected here):"]
    for s in sessions:
        if s.get("error"):
            lines.append(f"- {s['session']}: its record could not be read ({s['error']})")
            continue
        rec = f"; recalled {', '.join(s['recalled'])}" if s["recalled"] else ""
        when = f" {s['first_time']}" if s.get("first_time") else ""
        lines.append(f"- {s['session']} (started {s['started']}{when}): {s['from']} to {s['to']}, "
                     f"{s['new_entries']} {'entry' if s['new_entries'] == 1 else 'entries'}, {s['tokens']:,} tokens{rec}"
                     + (f"\n    fork of {s['fork_of']}: its first {s['shared']} entries are {s['fork_of']}'s, "
                        f"written there once; this one is read from {s['from']}" if s.get("fork_of") else "")
                     + (f"\n    first line: {s['first']}" if s.get("first") else ""))
    if len(groups) > 1:
        lines.append(f"\nToo long for one context: summarize in {len(groups)} batches, one subagent each:")
        for k, g in enumerate(groups, 1):
            lines.append(f"- batch {k}: " + ", ".join(s["session"] for s in g)
                         + f" ({sum(s['tokens'] for s in g):,} tokens)")
    return "\n".join(lines)


def _within(path, folder) -> bool:
    import os
    from pathlib import Path

    a, b = os.path.normcase(str(Path(path).resolve())), os.path.normcase(str(Path(folder).resolve()))
    return a == b or a.startswith(b.rstrip("\\/") + os.sep)


def add_folder(store: Store, folder: str, date: str | None = None) -> dict:
    """Register the sessions of any agent opened in `folder` (or below it) that have entries on
    `date` (today by default), so the day can summarize them. Returns what was added and what was
    left out."""
    import datetime as dt
    from pathlib import Path

    from . import agents, system

    date = date or today()
    root = Path(folder).expanduser().resolve()
    if not root.is_dir():
        raise WrapupError(f"no folder {root}")
    st = store.state()
    out = {"folder": str(root), "date": date, "added": [], "already": [], "other_system": []}
    for t in agents.transcripts(dt.datetime.fromisoformat(date).timestamp()):
        cwd = t["cwd"]
        if not cwd or not _within(cwd, root) or date not in t["dates"]():
            continue
        owner = system.owner(cwd)
        if owner is not None and not system.serves(cwd):
            out["other_system"].append({"transcript": t["id"], "cwd": cwd, "system": str(owner)})
            continue
        if store.records.find(t["id"]) in st.day_sessions:
            continue
        sid, new = agents.register_found(store, t, date)
        store.records.update(sid)
        (out["added"] if new else out["already"]).append({"session": sid, "cwd": cwd, "agent": t["agent"]})
    return out


def format_added(res: dict) -> str:
    lines = [f"Sessions opened in {res['folder']} on {res['date']}:"]
    for s in res["added"]:
        lines.append(f"  added {s['session']}  ({s['agent']}, {s['cwd']})")
    for s in res["already"]:
        lines.append(f"  already here {s['session']}  ({s['agent']}, {s['cwd']})")
    others: dict = {}
    for s in res["other_system"]:
        others[s["system"]] = others.get(s["system"], 0) + 1
    for sysdir, n in sorted(others.items()):
        lines.append(f"  left out {n} session(s) served by the memory at {sysdir}")
    if not (res["added"] or res["already"] or others):
        lines.append("  none found")
    if res["added"] or res["already"]:
        lines.append("They are on the list now: mem day status --session <ME>")
    return "\n".join(lines)
