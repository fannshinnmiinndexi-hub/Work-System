"""What the user's tool does that agents can't: correct any level, set Public, change
the fading rule, read the log. Sealing is in seal.py."""

from __future__ import annotations

from . import config
from .blocks import BlockError, parse_block
from .checks import Report, check_citations, check_tags, correction_errors, is_open
from .store import SealedError, Store


class ToolError(RuntimeError):
    pass


def check_correction(store: Store, bid: str, new_text: str):
    """Every check a correction must pass, without making it: (report, new block, its instance)."""
    st = store.state()
    m = st.mems.get(bid)
    if m is None or m.sealed:
        raise ToolError(f"no block {bid}")
    try:
        new = parse_block(new_text)
    except BlockError as e:
        raise ToolError(str(e)) from e
    if new.id != bid:
        raise ToolError("a correction keeps the block's ID")
    r = check_tags(new, st.areas)
    r.extend(check_citations(new, store.records))
    inst = m.latest
    r.errors += correction_errors(store.block(inst.obj), new)
    if inst.level >= 4 and is_open(new):
        r.errors.append(f"{bid} is on level {inst.level}, where nothing is open or current; keep it paused")
    if not r.ok:
        raise ToolError("the correction was refused:\n- " + "\n- ".join(r.errors))
    if new.render() == store.text(inst.obj):
        raise ToolError("nothing changed")
    return r, new, inst


def correct(store: Store, bid: str, new_text: str, reason: str) -> Report:
    if not reason.strip():
        raise ToolError("say why (--reason); every change is logged with its reason")
    with store.lock():
        r, new, inst = check_correction(store, bid, new_text)
        new_obj = store.objects.put(new.render())
        if new_obj == inst.obj:
            raise ToolError("nothing changed")
        store.commit([{"op": "version", "id": bid, "inst": inst.n, "old": inst.obj, "new": new_obj,
                       "change": "correct", "actor": "user-tool", "reason": reason}])
        st = store.state()
        if inst.level <= 6:
            size = store.level_size(st, inst.level)
            limit = config.LEVEL_SIZES[inst.level]
            if size > limit:
                r.notices.append(f"level {inst.level} is now {size:,} of {limit:,} tokens; the next update brings it back")
        return r


def set_public(store: Store, bid: str, public: bool, reason: str) -> None:
    with store.lock():
        st = store.state()
        m = st.mems.get(bid)
        if m is None or m.sealed:
            raise ToolError(f"no block {bid}")
        blk = store.block(m.latest.obj)
        new = blk.with_tag("Public", "yes" if public else None)
        new_obj = store.objects.put(new.render())
        if new_obj == m.latest.obj:
            return
        store.commit([{"op": "version", "id": bid, "inst": m.latest.n, "old": m.latest.obj, "new": new_obj,
                       "change": "public", "actor": "user-tool", "reason": reason or "the user said so"}])


def set_fading(store: Store, rule: str, reason: str) -> None:
    if rule not in ("last_use", "need"):
        raise ToolError("the fading rule is last_use or need")
    store.commit([{"op": "setting", "key": "fading", "value": rule, "actor": "user-tool", "reason": reason}])


def log_lines(store: Store, bid: str | None = None, since: str | None = None, tail: int | None = None) -> list[str]:
    from .store import in_force

    out = []
    entries = store.log.entries()
    live = {e["seq"] for e in in_force(entries)} | {e["seq"] for e in entries if e["op"] in ("revert", "unrevert")}
    for e in entries:
        if bid and e.get("id") != bid and not (e.get("op") == "wrapup" and any(b["id"] == bid for b in e["blocks"])):
            continue
        if since and e.get("ts", "") < since:
            continue
        out.append(_describe(store, e) + ("" if e["seq"] in live else "  [undone by a rollback]"))
    return out[-tail:] if tail else out


def _describe(store: Store, e: dict) -> str:
    op = e["op"]
    head = f"{e['seq']:>6} {e.get('ts', '')[:16]} {e.get('actor', ''):<14} {op:<8}"
    if op == "wrapup":
        return f"{head} {e['session']} by {e['writer']}, {e['reads_from']}–{e['reads_to']}: " + \
            ", ".join(b["id"] + (" (recalled)" if b.get("recalled") else "") for b in e["blocks"])
    if op == "place":
        return f"{head} {e['id']} onto level {e['level']}" + (" (recalled copy)" if e.get("recalled") else "")
    if op in ("move", "archive"):
        return f"{head} {e['id']} level {e['from']} to {e.get('to', 7)}: {e.get('reason', '')}"
    if op == "version":
        what = e.get("change")
        detail = ""
        try:
            old, new = store.block(e["old"]), store.block(e["new"])
            from .checks import diff_fields

            detail = ", ".join(sorted(diff_fields(old, new)))
        except (SealedError, BlockError, Exception):
            detail = "sealed"
        return f"{head} {e['id']} {what} ({detail}): {e.get('reason', '')}" + (f" [{e['cite']}]" if e.get("cite") else "")
    if op == "use":
        return f"{head} {e['id']} {e['kind']} on {e['date']} by {e.get('by', '')}"
    if op == "night":
        return f"{head} {e['date']} {e.get('status')}" + (f": {len(e.get('errors', []))} refusals" if e.get("errors") else "")
    if op == "area":
        return f"{head} {e['name']} ({e['description']}), for {e['block']}"
    if op == "setting":
        return f"{head} {e['key']} = {e['value']}: {e.get('reason', '')}"
    if op in ("seal", "unseal"):
        return f"{head} {e['id']}"
    if op == "revert" and e.get("what") == "update":
        return f"{head} undid the update of {e.get('day')} ({len(e['undo'])} entries): {e.get('reason', '')}"
    if op == "revert" and e.get("what") == "take-out":
        return f"{head} took {e.get('id')} out ({len(e['undo'])} entries): {e.get('reason', '')}"
    if op == "revert":
        return f"{head} back to the end of {e['day']} (after entry {e['to']}): {e.get('reason', '')}"
    if op == "unrevert":
        return f"{head} took back the rollback at entry {e['revert']}: {e.get('reason', '')}"
    return f"{head} " + ", ".join(f"{k}={v}" for k, v in e.items() if k not in ("seq", "prev", "ts", "op", "actor"))[:200]


def skips(store: Store) -> list[dict]:
    """Every skip still in force: sessions read and found to hold nothing worth keeping."""
    st = store.state()
    return [dict(s, session=sid) for sid, ss in sorted(st.skips.items()) for s in ss]


def unskip(store: Store, sid: str, reason: str) -> dict:
    """Undo the latest skip of a session: its entries are unread again, and the next /summarize of the day
    wraps them up. Only the user's tool does this; the log keeps both the skip and its undoing."""
    from .records import eid_num
    from .textutil import today

    if not reason.strip():
        raise ToolError("say why (--reason); every change is logged with its reason")
    with store.lock():
        st = store.state()
        ss = st.skips.get(sid)
        if not ss:
            raise ToolError(f"{sid} has no skip to undo (memtool unskip, with no session, lists them)")
        last = ss[-1]
        start = eid_num(last["reads_from"])
        later = [w for w in st.wrapups_of(sid) if eid_num(w["reads_to"]) >= start]
        if later:
            raise ToolError(f"a summary of {sid} has already read past e{start:03d}; undoing the skip would not reopen it")
        store.commit([{"op": "unskip", "actor": "user-tool", "session": sid, "skip": last["seq"],
                       "date": today(), "reason": reason}])
        return {"session": sid, "from": last["reads_from"], "to": last["reads_to"]}
