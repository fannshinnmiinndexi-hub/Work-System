"""Keeping the system well: the doctor, and rolling back by day.

The doctor (`mem doctor`, `memtool doctor`) only reads. It looks at what has gone wrong
before without anyone seeing it: a broken log, a refused update, sessions whose records
can't be read, loose ends the updates named, skill copies out of date, failing tests.

A rollback (`memtool rollback <day>`, the user's alone) undoes every change to the memory
made after the end of that day, by the day's own rule (until 5:00 AM). It appends one
`revert` entry; the entries it undoes stay in the log, so nothing is deleted, and
`memtool rollback --undo` takes the latest one back. The user's settings, the marks of the
day's sessions, sealing, and the records of notes, scores and evaluations are kept. Dreams,
milestones and the profile are outside the log and stay as they are.
"""

from __future__ import annotations

import datetime as dt
import re
import subprocess
import sys
from pathlib import Path

from .store import CONTROL, UNDOABLE, Store, StoreError, in_force, reverts_in_force
from .textutil import day_of, is_date, today


class MaintainError(RuntimeError):
    pass


# rolling back ----------------------------------------------------------------------------


def describe_revert(r: dict) -> str:
    """A rollback entry in a few words: what it undid."""
    if r.get("what") == "update":
        return f"the undoing of the update of {r.get('day')}"
    if r.get("what") == "take-out":
        return f"the taking out of {r.get('id')}"
    return f"the rollback to the end of {r.get('day')}"


def _day(e: dict) -> str:
    return day_of(dt.datetime.fromisoformat(e["ts"]))


def _cut(entries: list[dict], day: str) -> int:
    """The last entry of `day` or before; everything after it must be later."""
    cut, later = 0, None
    for e in entries:
        if not e.get("ts"):
            raise MaintainError(f"log entry {e['seq']} has no time; a rollback can't tell its day")
        if _day(e) > day:
            later = later or e
        elif later is not None:
            raise MaintainError(f"log entry {e['seq']} is dated {_day(e)}, after entry {later['seq']} of "
                                f"{_day(later)}; the log's times are out of order, so no rollback")
        else:
            cut = e["seq"]
    return cut


def plan_rollback(store: Store, day: str, reason: str = "") -> dict:
    """What rolling back to the end of `day` would undo, without doing it."""
    if not is_date(day):
        raise MaintainError(f"{day!r} is not a day (YYYY-MM-DD)")
    if day >= today():
        raise MaintainError(f"{day} has not ended yet (today is {today()}, until 5:00 AM tomorrow)")
    entries = store.log.entries()
    if not entries:
        raise MaintainError("the log is empty")
    cut = _cut(entries, day)
    if cut == 0:
        raise MaintainError(f"the memory began after {day}; there is nothing to roll back to")
    live = in_force(entries)
    undone = [e for e in live if e["seq"] > cut and e["op"] in UNDOABLE]
    if not undone:
        raise MaintainError(f"nothing in the memory changed after {day}")
    revert = {"op": "revert", "actor": "user-tool", "to": cut, "day": day, "date": today(),
              "reason": reason or "the user rolled back"}
    before = store.state()
    try:
        after = store.simulate([revert])
    except StoreError as ex:
        raise MaintainError(f"rolling back to {day} would break the memory: {ex}") from ex
    from .checks import audit

    now_errors = set(audit(store, rendered=False).errors)
    new_errors = [x for x in audit(store, extra=[revert], rendered=False).errors if x not in now_errors]
    if new_errors:
        raise MaintainError(f"rolling back to {day} fails the checks:\n- " + "\n- ".join(new_errors[:20]))
    gone = sorted(set(before.mems) - set(after.mems))
    changed = sorted(bid for bid in after.mems if bid in before.mems and before.mems[bid].latest
                     and after.mems[bid].latest and (before.mems[bid].latest.obj != after.mems[bid].latest.obj
                                                     or before.mems[bid].latest.level != after.mems[bid].latest.level))
    sessions: dict[str, int] = {}
    for e in undone:
        if e["op"] == "wrapup":
            sessions[e["session"]] = sessions.get(e["session"], 0) + len(e["blocks"])
    return {
        "day": day, "to": cut, "revert": revert,
        "entries": len(undone),
        "nights": [f"{e['date']} (run {e['ts'][:16].replace('T', ' ')})" for e in undone
                   if e["op"] == "night" and e.get("status") == "applied"],
        "summaries": sessions,
        "skips": sum(1 for e in undone if e["op"] == "skip"),
        "gone": gone, "changed": changed,
        "level1_before": [i.id for i in before.level_insts(1)],
        "level1_after": [i.id for i in after.level_insts(1)],
        "waiting_after": len(after.pending_wrapups()),
        "outside": _mentions(store, gone),
    }


def _mentions(store: Store, ids: list[str]) -> list[str]:
    """Dreams and milestones that name a block the rollback takes out (they stay as they are)."""
    if not ids:
        return []
    pat = re.compile("|".join(re.escape(i) + r"(?![\d.])" for i in ids))
    out = []
    for folder in ("dreams", "milestones"):
        d = store.root.parent / folder
        if d.is_dir():
            for p in sorted(d.glob("*.md")):
                try:
                    if pat.search(p.read_text(encoding="utf-8")):
                        out.append(f"{folder}/{p.name}")
                except OSError:
                    pass
    return out


def format_rollback(info: dict) -> str:
    lines = [f"Rolling back to the end of {info['day']} (after log entry {info['to']}) undoes {info['entries']} "
             "changes to the memory. They stay in the log, and `memtool rollback --undo` brings them back."]
    if info["nights"]:
        lines.append(f"- updates undone: {', '.join(info['nights'])}")
    if info["summaries"]:
        lines.append("- summaries undone (their sessions wait for /summarize again): "
                     + ", ".join(f"{s} ({n} blocks)" for s, n in info["summaries"].items()))
    if info["skips"]:
        lines.append(f"- skips undone: {info['skips']} (those sessions come back to the day's list)")
    if info["gone"]:
        lines.append(f"- blocks that leave memory ({len(info['gone'])}): " + ", ".join(info["gone"][:30])
                     + (" …" if len(info["gone"]) > 30 else ""))
    if info["changed"]:
        lines.append(f"- blocks that go back to their earlier text or level: {len(info['changed'])}")
    if info["level1_before"] != info["level1_after"]:
        lines.append("- level 1 after: " + ", ".join(info["level1_after"]))
    if info["waiting_after"]:
        lines.append(f"- summaries waiting for the next wrap-up afterwards: {info['waiting_after']}")
    if info["outside"]:
        lines.append("- these name blocks that leave memory and are not changed: " + ", ".join(info["outside"]))
    return "\n".join(lines)


def rollback(store: Store, day: str, reason: str = "") -> dict:
    with store.lock():
        info = plan_rollback(store, day, reason)
        store.commit([info["revert"]])
        _drop_unsummarized_views(store, list(info["summaries"]))
    _refresh(store)
    return info


def plan_undo(store: Store) -> dict:
    entries = store.log.entries()
    live = reverts_in_force(entries)
    if not live:
        raise MaintainError("no rollback is in force")
    last = live[-1]
    later = [e for e in entries if e["seq"] > last["seq"] and (e["op"] in UNDOABLE or e["op"] in CONTROL)]
    if later:
        raise MaintainError(f"the memory has changed since {describe_revert(last)} (log entry {later[0]['seq']}, "
                            f"{later[0]['op']}); taking it back now could set two histories against each other")
    unrevert = {"op": "unrevert", "actor": "user-tool", "revert": last["seq"], "date": today()}
    try:
        store.simulate([unrevert])
    except StoreError as ex:
        raise MaintainError(f"taking back the rollback would break the memory: {ex}") from ex
    return {"revert": last, "unrevert": unrevert}


def undo_rollback(store: Store, reason: str = "") -> dict:
    with store.lock():
        info = plan_undo(store)
        info["unrevert"]["reason"] = reason or "the user took the rollback back"
        store.commit([info["unrevert"]])
    _refresh(store)
    return info


# undoing one update, or one block ------------------------------------------------------------

NIGHT_OPS = {"place", "move", "archive", "version", "use", "area"}
LINK_FIELDS = ("Replaces", "Replaced by", "Settles", "Settled by", "Links")
SUMMARY_SIDE = {"wrapup", "skip", "unskip"}  # written by /summarize, apart from any update


def _update_entries(live: list[dict], k: int) -> list[int]:
    """The entries an update (the night entry at position k of `live`) wrote with it."""
    night = live[k]
    if isinstance(night.get("changes"), int):
        seqs = [x["seq"] for x in live[k - night["changes"]:k]]
        if len(seqs) == night["changes"] and all(live[j]["op"] in NIGHT_OPS for j in range(k - night["changes"], k)):
            return seqs + [night["seq"]]
        raise MaintainError(f"the update of {night.get('date')} doesn't match its entries in the log")
    # before 0.4.5 a night didn't count them: they are the run of the update's kinds just before it,
    # written in the same moment
    t = dt.datetime.fromisoformat(night["ts"])
    seqs, j = [], k - 1
    while j >= 0 and live[j]["op"] in NIGHT_OPS and live[j].get("actor") in ("memory-session", "program") \
            and abs((dt.datetime.fromisoformat(live[j]["ts"]) - t).total_seconds()) <= 10:
        seqs.append(live[j]["seq"])
        j -= 1
    return sorted(seqs) + [night["seq"]]


def plan_undo_update(store: Store, reason: str = "", fix: str | None = None) -> dict:
    """Undo the last update that was applied: its placements, moves, links, status changes and uses.
    The summaries it imported wait for the next "wrap up" again; nothing is summarized again."""
    entries = store.log.entries()
    live = in_force(entries)
    k = next((j for j in range(len(live) - 1, -1, -1)
              if live[j]["op"] == "night" and live[j].get("status") == "applied"), None)
    if k is None:
        raise MaintainError("no update has been applied")
    night = live[k]
    later = [x for x in live[k + 1:] if x["op"] in UNDOABLE and x["op"] not in SUMMARY_SIDE
             and not (x["op"] == "night" and x.get("status") != "applied")]
    if later:
        raise MaintainError(f"the memory has changed since the last update (log entry {later[0]['seq']}, "
                            f"{later[0]['op']}); only the last change can be undone this way")
    seqs = _update_entries(live, k)
    revert = {"op": "revert", "actor": "user-tool", "undo": seqs, "what": "update", "night": night["seq"],
              "day": night.get("date"), "date": today(), "reason": reason or "the user undid the last update"}
    if fix:
        revert["fix"] = fix
    info = _check_revert(store, revert, f"undoing the update of {night.get('date')}")
    info.update(night=night, entries=len(seqs))
    return info


def plan_take_out(store: Store, bid: str, reason: str = "", fix: str | None = None) -> dict:
    """Take one block back out of memory: its placement and everything since on it are undone, and it
    waits, unchanged, for the next "wrap up" to place it again. Only a block nothing else depends on."""
    st = store.state()
    m = st.mems.get(bid)
    if m is None or m.sealed or not m.latest:
        raise MaintainError(f"no block {bid}")
    if len(m.insts) > 1:
        raise MaintainError(f"{bid} has been recalled; a recalled memory can't be taken out")
    if m.latest.level not in (1, 2, 3):
        raise MaintainError(f"{bid} is on level {m.latest.level}; only blocks on levels 1 to 3 can be taken out "
                            "(a deeper one would come back up). Correct it instead")
    blk = store.block(m.latest.obj)
    own = [f for f in LINK_FIELDS if blk.list_tag(f)]
    if own:
        raise MaintainError(f"{bid} links to other blocks ({', '.join(own)}); taking it out would leave them "
                            "half-linked. Correct it instead")
    for other in st.mems.values():
        if other.id == bid or other.sealed or not other.latest:
            continue
        try:
            ob = store.block(other.latest.obj)
        except Exception:  # noqa: BLE001
            continue
        if any(bid in ob.list_tag(f) for f in LINK_FIELDS):
            raise MaintainError(f"{other.id} links to {bid}; take that out or correct it first")
    live = in_force(store.log.entries())
    place = next((x for x in live if x["op"] == "place" and x["id"] == bid), None)
    if place is None:
        raise MaintainError(f"{bid} has no placement to undo")
    w = next((x for x in st.wrapups if x["seq"] == place.get("wrapup")), None)
    if w is None or bid not in {b["id"] for b in w["blocks"]}:
        raise MaintainError(f"{bid} didn't come from a summary in force, so it couldn't wait to be placed again")
    seqs = [x["seq"] for x in live if x["seq"] >= place["seq"] and x.get("id") == bid and x["op"] in UNDOABLE]
    seqs += [x["seq"] for x in live if x["op"] == "use" and x.get("by") == bid and x["seq"] not in seqs]
    revert = {"op": "revert", "actor": "user-tool", "undo": sorted(seqs), "what": "take-out", "id": bid,
              "date": today(), "reason": reason or f"the user took {bid} out"}
    if fix:
        revert["fix"] = fix
    info = _check_revert(store, revert, f"taking {bid} out")
    info.update(block=bid, level=m.latest.level, entries=len(seqs))
    return info


def _check_revert(store: Store, revert: dict, what: str) -> dict:
    from .checks import audit

    before = store.state()
    try:
        after = store.simulate([revert])
    except StoreError as ex:
        raise MaintainError(f"{what} would break the memory: {ex}") from ex
    now_errors = set(audit(store, rendered=False).errors)
    new_errors = [x for x in audit(store, extra=[revert], rendered=False).errors if x not in now_errors]
    if new_errors:
        raise MaintainError(f"{what} fails the checks:\n- " + "\n- ".join(new_errors[:20]))
    from .night import pending

    return {"revert": revert,
            "gone": sorted(set(before.mems) - set(after.mems)),
            "level1_before": [i.id for i in before.level_insts(1)],
            "level1_after": [i.id for i in after.level_insts(1)],
            "waiting_after": len(pending(after))}


def format_undo_update(info: dict) -> str:
    n = info["night"]
    lines = [f"This undoes the update of {n.get('date')} (run {n['ts'][:16].replace('T', ' ')}): {info['entries']} "
             "entries. The summaries it imported are kept and wait for the next \"wrap up\", which places them "
             "again; nothing needs summarizing again. The log keeps everything, and \"Undo the last rollback\" "
             "takes this back."]
    if info["gone"]:
        lines.append(f"- blocks that go back to waiting ({len(info['gone'])}): " + ", ".join(info["gone"][:30])
                     + (" …" if len(info["gone"]) > 30 else ""))
    if info["level1_before"] != info["level1_after"]:
        lines.append("- level 1 after: " + ", ".join(info["level1_after"]))
    lines.append(f"- blocks waiting for the next wrap-up afterwards: {info['waiting_after']}")
    return "\n".join(lines)


def format_take_out(info: dict) -> str:
    return (f"This takes {info['block']} (now on level {info['level']}) back out of memory: {info['entries']} "
            "entries are undone. The block itself is kept, unchanged, and waits for the next \"wrap up\" to place "
            "it again. The log keeps everything, and \"Undo the last rollback\" takes this back.")


def _apply_revert(store: Store, plan) -> dict:
    with store.lock():
        info = plan()
        store.commit([info["revert"]])
    _refresh(store)
    return info


def undo_update(store: Store, reason: str = "", fix: str | None = None) -> dict:
    return _apply_revert(store, lambda: plan_undo_update(store, reason, fix))


def take_out(store: Store, bid: str, reason: str = "", fix: str | None = None) -> dict:
    return _apply_revert(store, lambda: plan_take_out(store, bid, reason, fix))


def _drop_unsummarized_views(store: Store, sessions: list[str]) -> None:
    """A summary view whose every summary was undone is no longer true; the log still keeps it."""
    st = store.state()
    for sid in sessions:
        if not st.wrapups_of(sid):
            store.p("summaries", f"{sid}.md").unlink(missing_ok=True)


def _refresh(store: Store) -> None:
    try:
        from .search import refresh_index
        from .words import build_wordlog

        build_wordlog(store)
        refresh_index(store)
    except Exception:  # derived; `mem index` rebuilds them
        pass


# the doctor ------------------------------------------------------------------------------


def doctor(store: Store, *, quick: bool = False) -> list[tuple[str, str]]:
    """(kind, message): kind is 'problem' or 'note'. Reads only (it brings the session records
    up to date from their transcripts, as the day's list does)."""
    from .checks import audit

    out: list[tuple[str, str]] = []
    rep = audit(store)
    out += [("problem", f"check: {x}") for x in rep.errors]
    if not store.views_ready.exists():
        out.append(("problem", "the levels and summaries are not rendered: mem render"))
    st = store.state()
    applied = [n for n in st.nights if n.get("status") == "applied"]
    if st.nights and st.nights[-1].get("status") != "applied":
        out.append(("problem", f"the last update ({st.nights[-1].get('date')}) was refused; wrap up again"))
    if store.cfg["night"].get("dry_run"):
        out.append(("note", "dry run is on: updates are not applied (memtool config set night.dry_run false)"))
    for le in st.loose_ends.values():
        out.append(("problem", f"loose end {le['id']} (since {le.get('date')}): {le['text']}"))
    for r in reverts_in_force(store.log.entries()):
        out.append(("note", f"in force: {describe_revert(r)}, made {r.get('date')} (log entry {r['seq']})"))
    if st.pending_wrapups():
        out.append(("note", f"{len(st.pending_wrapups())} summaries wait for \"wrap up\""))
    from .night import pending

    taken = [p for p in pending(st) if p.wrapup in st.placed_wrapups]
    if taken:
        out.append(("note", f"{len(taken)} block(s) taken out wait for \"wrap up\" to place them again"))
    from . import fixes

    waiting = fixes.all_fixes(store, "open")
    if waiting:
        out.append(("note", f"{len(waiting)} suggested fix(es) wait for your decision (the app's Fixes tab)"))
    for f, why in fixes.stale(store):
        out.append(("note", f"fix {f['id']} can't be applied now: {why}; decline it, or ask for a new one"))
    if applied:
        last = applied[-1].get("date", "")
        if last and is_date(last) and (dt.date.fromisoformat(today()) - dt.date.fromisoformat(last)).days > 3:
            out.append(("note", f"the last update was {last}"))
    pend = store.p("state", "pending")
    for p in sorted(pend.glob("*.json")) if pend.is_dir() else []:
        try:
            import json

            json.loads(p.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as ex:
            out.append(("problem", f"pending recalls {p.name} can't be read: {ex}"))
    if not quick:
        from .day import open_sessions

        try:
            sessions = open_sessions(store)
        except Exception as ex:
            out.append(("problem", f"the sessions could not be listed: {ex}"))
            sessions = []
        bad = [s for s in sessions if s.get("error")]
        for s in bad:
            out.append(("problem", f"session {s['session']}: its record can't be read ({s['error']})"))
        waiting = len(sessions) - len(bad)
        if waiting:
            out.append(("note", f"{waiting} session(s) not yet summarized"))
        out += _install_check(store)
        out += _tests(store)
    return out


def _system_dir(store: Store) -> Path:
    return Path(__file__).resolve().parent.parent


def _install_check(store: Store) -> list[tuple[str, str]]:
    root = _system_dir(store)
    if not (root / "install.py").exists() or store.root != root / "store":
        return []
    try:
        res = subprocess.run([sys.executable, str(root / "install.py"), "--check"], cwd=root, capture_output=True,
                             text=True, encoding="utf-8", errors="replace", timeout=300)
    except (OSError, subprocess.TimeoutExpired) as ex:
        return [("problem", f"install check could not run: {ex}")]
    return [("problem", "install: " + ln[4:].strip()) for ln in res.stdout.splitlines() if ln.startswith("NO  ")]


def _tests(store: Store) -> list[tuple[str, str]]:
    root = _system_dir(store)
    if not (root / "tests").is_dir():
        return []
    try:
        # The system folder on the path by hand: Work System's Python (an embedded one) leaves the
        # current folder out of it.
        res = subprocess.run([sys.executable, "-c", "import sys, unittest; sys.path.insert(0, sys.argv[1]); "
                              "unittest.main(module=None, argv=['unittest', 'discover', '-s', 'tests', '-q'])",
                              str(root)], cwd=root,
                             capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
    except (OSError, subprocess.TimeoutExpired) as ex:
        return [("problem", f"the tests could not run: {ex}")]
    if res.returncode != 0:
        tail = [ln for ln in res.stderr.strip().splitlines() if ln.strip()][-3:]
        return [("problem", "tests fail: " + " / ".join(tail))]
    m = re.search(r"Ran (\d+) tests?", res.stderr)
    return [("note", f"tests pass ({m.group(1) if m else '?'})")]


def format_doctor(found: list[tuple[str, str]]) -> str:
    problems = [m for k, m in found if k == "problem"]
    notes = [m for k, m in found if k == "note"]
    lines = [f"{len(problems)} problem(s)." if problems else "No problems found."]
    lines += [f"NO  {m}" for m in problems]
    lines += [f"--  {m}" for m in notes]
    return "\n".join(lines)
