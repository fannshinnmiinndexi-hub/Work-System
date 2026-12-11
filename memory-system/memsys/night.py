"""The update of memory: the memory session judges levels 1 to 3, the program fades levels 4 to 6.

It runs when the user wraps up the day. The day's session is the memory session: `mem night
prepare` gives it the input, it writes a plan file, and `mem night --plan <file>` checks the
whole plan and applies all of it or none, then pauses, archives and fades. Nothing is scheduled.
(`ask` still lets a program supply the plan, as the tests do.)
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from . import config, tasklog
from .blocks import Block, BlockError, parse_block, parse_source
from .checks import (CLOSED, OPEN, STATUSES, AREA_RE, Report, audit, check_citations, check_tags, cited_entries,
                     correction_errors, is_open)
from .model import need as need_score
from .store import SealedError, State, Store, StoreError, in_force
from .textutil import extract_json, sha256, today

PROMPTS = Path(__file__).resolve().parent / "prompts"
PLAN_KEYS = {"place", "level1", "moves", "close", "links", "corrections", "public", "areas", "reassign", "notes", "date",
             "loose_ends", "resolved"}


class NightError(RuntimeError):
    pass


@dataclass
class Pending:
    wrapup: int
    session: str
    date: str
    id: str
    obj: str
    recalled: bool
    recall_date: str | None = None


def pending(st: State) -> list[Pending]:
    """The blocks waiting to be placed: every block of a summary not yet imported, and a block of
    an imported summary whose placement was undone (taken out by a fix), so it is placed again."""
    out = []
    for w in st.pending_wrapups():
        for b in w["blocks"]:
            out.append(Pending(w["seq"], w["session"], w["date"], b["id"], b["obj"], bool(b.get("recalled")),
                               b.get("recall_date")))
    waiting = {p.id for p in out}
    for w in st.wrapups:
        if w["seq"] not in st.placed_wrapups:
            continue
        for b in w["blocks"]:
            if not b.get("recalled") and b["id"] not in st.mems and b["id"] not in waiting:
                out.append(Pending(w["seq"], w["session"], w["date"], b["id"], b["obj"], False, None))
                waiting.add(b["id"])
    return out


# the memory session's input ------------------------------------------------------------


def _meta(store: Store, st: State, inst=None, bid: str | None = None, obj: str | None = None) -> str:
    bid = bid or inst.id
    m = st.mems.get(bid)
    uses = m.uses if m else []
    last = max((u["date"] for u in uses), default="never")
    parts = []
    if inst is not None:
        parts.append(f"level {inst.level}")
    try:
        blk = store.block(obj or inst.obj)
        parts.append(f"{blk.kind}, {blk.status}" if blk.status else f"{blk.kind}, no status")
    except (BlockError, StoreError):
        pass
    parts.append(f"{store.tokens(obj or inst.obj)} tokens")
    parts.append(f"last used {last}")
    parts.append(f"used {len(uses)} time{'s' if len(uses) != 1 else ''}")
    return "[" + " · ".join(parts) + "]"


def build_input(store: Store, st: State, night: str, pend: list[Pending], refusal: list[str] | None = None,
                last_plan: dict | None = None, *, preview: bool = False) -> str:
    tmpl = (PROMPTS / "night.md").read_text(encoding="utf-8")
    sizes = {lv: store.level_size(st, lv) for lv in config.JUDGED_LEVELS}
    out = [tmpl.replace("{date}", night)]
    out.append("\n## Sizes now\n")
    for lv in config.JUDGED_LEVELS:
        closed = [i.id for i in st.level_insts(lv) if (store.block(i.obj).status or "") in CLOSED]
        out.append(f"- Level {lv}: {sizes[lv]:,} of {config.LEVEL_SIZES[lv]:,} tokens"
                   + (f"; closed blocks here (these move first): {', '.join(closed)}" if closed else ""))
    new_tokens = sum(store.tokens(p.obj) for p in pend)
    out.append(f"- Today's new blocks: {new_tokens:,} tokens in all. Move blocks down only from a level that "
               "would be over its size after your placements, and only until it fits.")
    out.append("\n## Areas\n")
    out += [f"- {k}: {v}" for k, v in st.areas.items()]
    proposed = sorted({store.block(p.obj).area for p in pend if not p.recalled} - set(st.areas) - {None})
    if proposed:
        out.append("\nProposed by today's summaries (add each with `areas`, or move its blocks with `reassign`): "
                   + ", ".join(proposed))
    for lv in config.JUDGED_LEVELS:
        insts = st.level_insts(lv)
        out.append(f"\n## Level {lv} ({len(insts)} blocks)\n")
        if preview and lv == 3:
            out.append("Open relevant IDs with mem show before judging them. Read mem read 3 if wider context is needed.")
            for i in insts:
                block = store.block(i.obj)
                out.append(f"{block.card()} | {block.tag('Topics')} | {store.tokens(i.obj)} tokens")
            continue
        for i in insts:
            out.append(_meta(store, st, i))
            out.append(store.text(i.obj) + "\n")
    out.append(f"\n## New blocks from today's summaries ({len(pend)})\n")
    for p in pend:
        tag = f"recalled copy, original now on level {st.level_of(p.id)}" if p.recalled else f"new, from {p.session}"
        out.append(_meta(store, st, None, bid=p.id, obj=p.obj)[:-1] + f" · {tag}]")
        out.append(store.text(p.obj) + "\n")
    out += _task_closes(store, st, pend)
    out.append("\n## Loose ends still open\n")
    if st.loose_ends:
        out.append("Problems earlier updates named, open until a plan resolves them (`resolved`, with the reason).\n")
        from .fixes import all_fixes

        by_end: dict[str, list[str]] = {}
        for f in all_fixes(store):
            if f.get("loose_end"):
                by_end.setdefault(f["loose_end"], []).append(f"fix {f['id']} ({f['kind']}) {f['status']}")
        for le in st.loose_ends.values():
            about = f" (about {', '.join(le['about'])})" if le.get("about") else ""
            fx = f" [{'; '.join(by_end[le['id']])}]" if le["id"] in by_end else ""
            out.append(f"- {le['id']}, since {le.get('date', '?')}{about}: {le['text']}{fx}")
    else:
        out.append("None.")
    notes = last_notes(store)
    if notes:
        out.append(f"\n## Notes from the last update ({notes[0]})\n")
        out.append(notes[1])
        out.append("\nIf a problem in them is still open and is not a loose end yet, add it to `loose_ends`.")
    if refusal:
        out.append("\n## Your earlier plans today were refused\n")
        out.append("Every reason below still applies; a new plan must avoid all of them, not only the latest.\n")
        out += [f"- {r}" for r in refusal]
        if last_plan is not None:
            out.append("\nYour last plan:\n\n```json\n" + json.dumps(last_plan, ensure_ascii=False, indent=1) + "\n```")
        out.append("\nWrite the whole plan again, fixed.")
    return "\n".join(out)


def _last_update_time(store: Store) -> str | None:
    for e in reversed(in_force(store.log.entries())):
        if e.get("op") == "night" and e.get("status") == "applied":
            return e.get("ts")
    return None


def _task_closes(store: Store, st: State, pend: list[Pending]) -> list[str]:
    """The task list's items closed since the last update that link to an open plan (tasklog.closes)."""
    waiting = {}
    for p in pend:
        try:
            waiting[p.id] = store.block(p.obj)
        except (SealedError, StoreError, BlockError):
            pass
    try:
        found = tasklog.closes(store, st, _last_update_time(store), waiting)
    except Exception as ex:  # the list never stops an update
        return [f"\n## The task list\n\nThe task list could not be read ({ex}); no plan closes from it today."]
    if not found:
        return []
    out = ["\n## The task list\n",
           "Items on the user's task list closed since the last update, each linked to an open plan. Close "
           "the plan the same way (done or dropped), citing the list's entry instead of a record: "
           '`{"id": "<plan>", "status": "done", "reason": "its task-list item was done", "cite": "tasks [n12]"}`. '
           "If you aren't sure the user wants the plan closed (an item dropped from the list may still be a plan "
           "in their life), don't close it: add a loose end about the plan saying why, with the entry to cite. "
           "The entry stays citable at a later update, once they say.\n"]
    for c in found:
        out.append(f"- {c['cite']}, {c['at'][:16].replace('T', ' ')}: “{c['what']}” ({c['item']}) closed as "
                   f"{c['state']} by {c['by']}. Its plan: {c['block']} {c['title']} ({c['level']}).")
    return out


def last_notes(store: Store) -> tuple[str, str] | None:
    """The date and notes of the last applied update, from its plan in the log."""
    for e in reversed(in_force(store.log.entries())):
        if e.get("op") != "night" or e.get("status") != "applied":
            continue
        if not e.get("plan"):
            return None
        try:
            notes = json.loads(store.objects.get(e["plan"])).get("notes")
        except (StoreError, ValueError, AttributeError):
            return None
        return (e.get("date", "?"), notes.strip()) if isinstance(notes, str) and notes.strip() else None
    return None


def ask_agent(store: Store, prompt: str, timeout: int = 1800) -> str:
    cmd = list(store.cfg["agent_command"])
    exe = shutil.which(cmd[0])
    if exe is None:
        raise NightError(f"agent command not found: {cmd[0]}")
    from .system import agent_env

    res = subprocess.run([exe] + cmd[1:], input=prompt, capture_output=True, text=True, encoding="utf-8",
                         timeout=timeout, env=agent_env(),  # its session stays out of every memory,
                         cwd=tempfile.gettempdir())  # and outside every project
    if res.returncode != 0:
        raise NightError(f"agent command failed ({res.returncode}): {res.stderr.strip()[:500]}")
    return res.stdout


# building the night's entries ----------------------------------------------------------


@dataclass
class Builder:
    store: Store
    st: State
    night: str
    entries: list[dict] = field(default_factory=list)
    report: Report = field(default_factory=Report)
    lines: list[str] = field(default_factory=list)
    loose_ends: list[dict] = field(default_factory=list)
    resolved: list[dict] = field(default_factory=list)

    def emit(self, e: dict) -> None:
        self.st.apply(dict(e, seq=self.st.seq + 1))
        self.entries.append(e)

    def block(self, bid: str) -> Block:
        return self.store.block(self.st.latest(bid).obj)

    def level(self, bid: str) -> int | None:
        return self.st.level_of(bid)

    def err(self, msg: str) -> None:
        self.report.errors.append(msg)

    def change(self, bid: str, new: Block, change: str, actor: str, reason: str, cite: str | None = None,
               inst: int | None = None) -> None:
        m = self.st.mems[bid]
        target = m.insts[(inst or len(m.insts)) - 1]
        new_obj = self.store.objects.put(new.render())
        if new_obj == target.obj:
            return
        e = {"op": "version", "id": bid, "inst": target.n, "old": target.obj, "new": new_obj, "change": change,
             "actor": actor, "reason": reason}
        if cite:
            e["cite"] = cite
        self.emit(e)

    def on_judged(self, bid: str, what: str) -> bool:
        lv = self.level(bid)
        m = self.st.mems.get(bid)
        if lv is None or (m and m.sealed):
            self.err(f"{what}: {bid} does not exist")
            return False
        if lv not in config.JUDGED_LEVELS:
            self.err(f"{what}: {bid} is on level {lv}; only blocks on levels 1 to 3 change")
            return False
        return True

    def use(self, bid: str, date: str, kind: str, by: str) -> None:
        m = self.st.mems.get(bid)
        if m is None or m.sealed:
            return
        self.emit({"op": "use", "id": bid, "date": date, "kind": kind, "by": by, "actor": "program"})


def _user_cite_ok(store: Store, cite: str | None) -> bool:
    """A cite like a Source line, every entry real, at least one of them the user's."""
    if not cite:
        return False
    entries, why = cited_entries(store.records, cite)
    return why is None and any(e.kind == "user" for e in entries)


def apply_plan(b: Builder, plan: dict, pend: list[Pending]) -> None:
    store, night = b.store, b.night
    if not isinstance(plan, dict):
        b.err("the plan must be one JSON object")
        return
    for key in PLAN_KEYS - {"notes", "date"}:
        v = plan.get(key)
        if v is None:
            continue
        if key == "level1":
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                b.err("level1 must be a list of block IDs")
        elif not isinstance(v, list) or not all(isinstance(x, dict) for x in v):
            b.err(f"{key} must be a list of objects")
    if b.report.errors:
        return
    unknown = set(plan) - PLAN_KEYS
    if unknown:
        b.err(f"unknown plan keys: {', '.join(sorted(unknown))}")
    if plan.get("notes") is not None and not isinstance(plan["notes"], str):
        b.err("notes must be text")
    new_ids = {p.id for p in pend}
    for le in plan.get("loose_ends") or []:
        text, about = le.get("text"), le.get("about") or []
        if not isinstance(text, str) or not text.strip():
            b.err("loose_ends: each needs a text saying what is still wrong")
            continue
        if not isinstance(about, list) or not all(isinstance(x, str) for x in about):
            b.err("loose_ends: about is a list of block IDs")
            continue
        missing = [x for x in about if x not in b.st.mems and x not in new_ids]
        if missing:
            b.err(f"loose_ends: no block {', '.join(missing)}")
            continue
        b.loose_ends.append({"text": " ".join(text.split()), "about": about})
    seen = set()
    for r in plan.get("resolved") or []:
        rid, reason = r.get("id"), r.get("reason")
        if rid not in b.st.loose_ends or rid in seen:
            b.err(f"resolved: {rid!r} is not an open loose end")
            continue
        if not isinstance(reason, str) or not reason.strip():
            b.err(f"resolved: {rid} needs a reason")
            continue
        seen.add(rid)
        b.resolved.append({"id": rid, "reason": reason.strip()})
    place = plan.get("place") or []
    where: dict[str, int] = {}
    for p in place:
        bid, lv = p.get("id"), p.get("level")
        if bid in where:
            b.err(f"place: {bid} is placed twice")
        if lv not in config.JUDGED_LEVELS:
            b.err(f"place: {bid} must go to level 1, 2 or 3, not {lv}")
        where[bid] = lv
    by_id: dict[str, list[Pending]] = {}
    for p in pend:
        by_id.setdefault(p.id, []).append(p)
    for bid in by_id:
        if bid not in where:
            b.err(f"place: new block {bid} has no level; every new block goes to level 1, 2 or 3")
    for bid in where:
        if bid not in by_id:
            b.err(f"place: {bid} is not one of today's new blocks")
    if b.report.errors:
        return

    placed_on_1 = set()
    # recalled copies: the original goes straight to level 7, the copy comes in open
    for bid, items in by_id.items():
        lv = where[bid]
        copy = items[-1]
        m = b.st.mems.get(bid)
        if not items[0].recalled:
            continue
        if m is None or m.sealed:
            b.report.notices.append(f"{bid}: sealed or gone since it was recalled; its copy is not placed")
            continue
        orig = m.latest
        if orig.level != config.ARCHIVE:
            b.emit({"op": "archive", "id": bid, "from": orig.level, "actor": "program",
                    "reason": "recalled: the original goes to level 7"})
        ob = b.store.block(orig.obj)
        if is_open(ob):
            b.change(bid, ob.with_tag("Status", "paused"), "pause", "program", "older copy of a recalled memory",
                     inst=orig.n)
        b.emit({"op": "place", "id": bid, "obj": copy.obj, "level": lv, "wrapup": copy.wrapup, "recalled": True,
                "actor": "memory-session"})
        # A recall records use. The latest original supplies its meaning and status.
        cb = b.block(bid)
        synced = ob.with_tag("Recalled", cb.tag("Recalled"))
        if synced.render() != cb.render():
            b.change(bid, synced, "sync", "program", "the original changed after it was recalled")
        for it in items:
            b.use(bid, it.recall_date or it.date, "recall", it.session)
        b.lines.append(f"- recalled {bid} to level {lv}")
        if lv == 1:
            placed_on_1.add(bid)
    # new blocks
    for bid, items in by_id.items():
        if items[0].recalled:
            continue
        if len(items) > 1:
            b.err(f"{bid}: two summaries hold a new block with this ID")
            continue
        it = items[0]
        if bid in b.st.mems:
            b.err(f"{bid}: a block with this ID is already in memory")
            continue
        b.emit({"op": "place", "id": bid, "obj": it.obj, "level": where[bid], "wrapup": it.wrapup,
                "recalled": False, "actor": "memory-session"})
        b.use(bid, it.date, "enter", it.session)
        b.lines.append(f"- placed {bid} on level {where[bid]}")
        if where[bid] == 1:
            placed_on_1.add(bid)
    # links written in the summaries: complete each pair, and count each as a use
    for bid, items in by_id.items():
        if items[0].recalled or bid not in b.st.mems:
            continue
        nb = b.block(bid)
        for x in nb.list_tag("Replaces"):
            _pair_replace(b, bid, x, f"{nb.kind} {bid} replaces it")
        for x in nb.list_tag("Settles"):
            _pair_settle(b, bid, x, f"settled by {bid}")
        for x in nb.all_link_targets():
            b.use(x, items[0].date, "link", bid)
    # links the memory session adds
    for ln in plan.get("links") or []:
        y, field_, x = ln.get("from"), ln.get("field"), ln.get("to")
        if field_ not in ("Replaces", "Settles"):
            b.err(f"links: field must be Replaces or Settles, not {field_!r}")
            continue
        if y == x:
            b.err(f"links: {y} cannot link to itself")
            continue
        if not (b.on_judged(y, "links") and b.on_judged(x, "links")):
            continue
        yb, xb = b.block(y), b.block(x)
        if field_ == "Replaces" and (yb.kind != xb.kind or yb.kind not in ("fact", "person")):
            b.err(f"links: {y} cannot replace {x}; a fact replaces a fact, a person a person")
            continue
        if field_ == "Settles" and (xb.kind != "question" or yb.kind == "question"):
            b.err(f"links: {y} cannot settle {x}; a decision settles a question")
            continue
        b.change(y, yb.with_list_add(field_, x), "link", "memory-session", ln.get("reason", ""))
        if field_ == "Replaces":
            _pair_replace(b, y, x, ln.get("reason", ""))
        else:
            _pair_settle(b, y, x, ln.get("reason", ""))
        b.use(x, night, "link", y)
    # statuses that closed (or were wrong)
    for c in plan.get("close") or []:
        bid, status = c.get("id"), (c.get("status") or "").lower()
        if not b.on_judged(bid, "close"):
            continue
        blk = b.block(bid)
        allowed = [s for s in STATUSES.get(blk.kind, ()) if s != "paused"]
        if status not in allowed:
            if not allowed:
                b.err(f"close: {bid} is an {blk.kind}; {blk.kind}s have no status and never close")
            elif blk.kind == "question":
                b.err(f"close: {bid} is a question; it closes only as settled, by a decision linked to it "
                      "with Settles (never done or dropped)")
            else:
                b.err(f"close: {bid} is a {blk.kind}; its status is one of {', '.join(allowed)}")
            continue
        if status == "replaced" and not blk.tag("Replaced by"):
            b.err(f"close: {bid} replaced by what? Add a links entry with field Replaces")
            continue
        if status == "settled" and not blk.tag("Settled by"):
            b.err(f"close: {bid} settled by what? Add a links entry with field Settles")
            continue
        if not c.get("reason"):
            b.err(f"close: {bid} needs a reason")
            continue
        if blk.status == "paused" and status in OPEN:
            evidence, why = cited_entries(store.records, c.get("cite"))
            original = set(blk.citations())
            if why or not any(entry.kind == "user" and entry.date >= blk.date
                              and pair not in original
                              for pair, entry in zip(parse_source(c["cite"]), evidence)):
                b.err(f"close: reactivating {bid} requires new user evidence confirming it still applies")
                continue
        if tasklog.is_cite(c.get("cite")):
            why = tasklog.check_close(store, bid, status, c["cite"])
            if why:
                b.err(f"close: {bid} cites the task list, but {why}")
                continue
        elif c.get("cite"):
            _, why = cited_entries(store.records, c["cite"])
            if why:
                b.err(f"close: {bid} cites {c['cite']}: {why}")
                continue
        b.change(bid, blk.with_tag("Status", status), "status", "memory-session", c["reason"], c.get("cite"))
        b.lines.append(f"- {bid}: {status}")
    # corrections the user asked for in a wrapped-up session
    for c in plan.get("corrections") or []:
        bid = c.get("id")
        if not b.on_judged(bid, "corrections"):
            continue
        if not _user_cite_ok(store, c.get("cite")):
            b.err(f"corrections: {bid} must cite the user's line asking for it, as '<session> [eNNN]'")
            continue
        try:
            nb = parse_block(c.get("block", ""))
        except BlockError as ex:
            b.err(f"corrections: {bid}: {ex}")
            continue
        if nb.id != bid:
            b.err(f"corrections: {bid}: the corrected block keeps its ID")
            continue
        rep = check_tags(nb, b.st.areas)
        rep.extend(check_citations(nb, store.records))
        rep.errors += correction_errors(b.block(bid), nb)
        if not rep.ok:
            b.report.errors += [f"corrections: {x}" for x in rep.errors]
            continue
        b.change(bid, nb, "correct", "memory-session", c.get("reason", ""), c.get("cite"))
        b.lines.append(f"- corrected {bid}")
    # public, only when the user said so
    for c in plan.get("public") or []:
        bid = c.get("id")
        if not b.on_judged(bid, "public"):
            continue
        if not _user_cite_ok(store, c.get("cite")):
            b.err(f"public: {bid} must cite the user's line saying others may see it")
            continue
        blk = b.block(bid)
        b.change(bid, blk.with_tag("Public", "yes" if c.get("public", True) else None), "public",
                 "memory-session", c.get("reason", ""), c.get("cite"))
    # areas
    for a in plan.get("areas") or []:
        name = (a.get("name") or "").lower()
        if not AREA_RE.match(name) or name in b.st.areas:
            b.err(f"areas: {name!r} is not a new area name (lowercase English)")
            continue
        bid = a.get("block")
        m_ = b.st.mems.get(bid) if bid else None
        if not bid or not m_ or m_.sealed or b.level(bid) not in config.JUDGED_LEVELS or b.block(bid).area != name:
            b.err(f"areas: {name} must be logged with a block on levels 1 to 3 that has Area: {name}")
            continue
        if not a.get("description"):
            b.err(f"areas: {name} needs a description, like the others")
            continue
        b.emit({"op": "area", "name": name, "description": a["description"], "block": bid,
                "actor": "memory-session"})
        b.lines.append(f"- new area {name}, for {bid}")
    for a in plan.get("reassign") or []:
        bid, area = a.get("id"), (a.get("area") or "").lower()
        if not b.on_judged(bid, "reassign"):
            continue
        if area not in b.st.areas:
            b.err(f"reassign: {area!r} is not an area")
            continue
        b.change(bid, b.block(bid).with_tag("Area", area), "area", "memory-session", a.get("reason", ""))
    for lv in config.JUDGED_LEVELS:
        for i in b.st.level_insts(lv):
            ar = b.store.block(i.obj).area
            if ar not in b.st.areas:
                b.err(f"{i.id} has area {ar!r}, which is not on the list: add it (areas) or reassign the block")
    # level 1, chosen anew
    members = [i.id for i in b.st.level_insts(1)]
    l1 = plan.get("level1")
    if l1 is None:
        l1 = members if not placed_on_1 else None
        if l1 is None:
            b.err("level1: list what level 1 holds now")
            return
    l1 = list(dict.fromkeys(l1))
    for bid in l1:
        if bid not in members:
            lv = b.level(bid)
            b.err(f"level1: {bid} is on level {lv}; level 1 is chosen from new blocks placed there and what it "
                  "already holds (nothing moves up)")
    for bid in placed_on_1 - set(l1):
        b.err(f"level1: {bid} was placed on level 1 but is not in level1; place it on level 2 instead")
    if b.report.errors:
        return
    for bid in members:
        if bid not in l1:
            b.emit({"op": "move", "id": bid, "from": 1, "to": 2, "actor": "memory-session",
                    "reason": "dropped from level 1"})
            b.lines.append(f"- {bid}: level 1 to 2")
    b.st.level1_order = l1
    b.l1 = l1
    # moves from levels 2 and 3, only while a level is over its size. Whether a move is
    # needed depends on the others, so they are taken in an order that doesn't depend on
    # how the plan lists them: 2 to 3 before 3 to 4, and closed blocks first on each level.
    def _move_order(mv):
        frm, bid = mv.get("from"), mv.get("id")
        m_ = b.st.mems.get(bid) if isinstance(bid, str) else None
        closed = bool(m_ and not m_.sealed and m_.latest and (b.block(bid).status or "") in CLOSED)
        return (frm if isinstance(frm, int) else 99, 0 if closed else 1)

    for mv in sorted(plan.get("moves") or [], key=_move_order):
        bid, frm, to = mv.get("id"), mv.get("from"), mv.get("to")
        if frm not in (2, 3) or to != frm + 1:
            b.err(f"moves: {bid}: the memory session moves blocks from level 2 to 3 or 3 to 4, one level at a time")
            continue
        m_ = b.st.mems.get(bid)
        if not m_ or m_.sealed:
            b.err(f"moves: {bid} does not exist")
            continue
        if b.level(bid) != frm:
            b.err(f"moves: {bid} is on level {b.level(bid)}, not {frm}")
            continue
        size = b.store.level_size(b.st, frm)
        if size <= config.LEVEL_SIZES[frm]:
            b.err(f"moves: level {frm} is within its size ({size:,} of {config.LEVEL_SIZES[frm]:,}); "
                  f"{bid} need not move")
            continue
        blk = b.block(bid)
        if is_open(blk):
            closed_left = [i.id for i in b.st.level_insts(frm)
                           if i.id != bid and (b.store.block(i.obj).status or "") in CLOSED]
            if closed_left:
                b.err(f"moves: {bid} is {blk.status}, but closed blocks go first ({', '.join(closed_left[:5])})")
                continue
        b.emit({"op": "move", "id": bid, "from": frm, "to": to, "actor": "memory-session",
                "reason": mv.get("reason", "least alive")})
        b.lines.append(f"- {bid}: level {frm} to {to}")
    for lv in config.JUDGED_LEVELS:
        size = b.store.level_size(b.st, lv)
        if size > config.LEVEL_SIZES[lv]:
            b.err(f"level {lv} would hold {size:,} tokens, over its {config.LEVEL_SIZES[lv]:,}; "
                  + ("choose a smaller level1" if lv == 1 else f"move more from level {lv} to {lv + 1}"))


def _pair_replace(b: Builder, y: str, x: str, reason: str) -> None:
    if b.st.mems.get(x) is None:
        b.err(f"{y} replaces {x}, which does not exist")
        return
    if b.st.mems[x].sealed:
        return
    if b.level(x) not in config.JUDGED_LEVELS:
        b.err(f"{y} replaces {x}, which is on level {b.level(x)}; links are made only to levels 1 to 3")
        return
    xb = b.block(x)
    nb = xb.with_list_add("Replaced by", y).with_tag("Status", "replaced")
    b.change(x, nb, "link", "memory-session", reason or f"replaced by {y}")
    b.lines.append(f"- {x}: replaced by {y}")


def _pair_settle(b: Builder, y: str, x: str, reason: str) -> None:
    if b.st.mems.get(x) is None:
        b.err(f"{y} settles {x}, which does not exist")
        return
    if b.st.mems[x].sealed:
        return
    if b.level(x) not in config.JUDGED_LEVELS:
        b.err(f"{y} settles {x}, which is on level {b.level(x)}; links are made only to levels 1 to 3")
        return
    xb = b.block(x)
    if xb.kind != "question":
        b.err(f"{y} settles {x}, which is not a question")
        return
    nb = xb.with_list_add("Settled by", y).with_tag("Status", "settled")
    b.change(x, nb, "link", "memory-session", reason or f"settled by {y}")
    b.lines.append(f"- {x}: settled by {y}")


# the program's part ----------------------------------------------------------------------


def program_part(b: Builder, rule: str | None = None) -> None:
    """Pause what reached level 4, then fade levels 4 to 6 one level at a time."""
    st, store = b.st, b.store
    for i in st.level_insts(4):
        blk = store.block(i.obj)
        if is_open(blk):
            b.change(i.id, blk.with_tag("Status", "paused"), "pause", "program", "moved to level 4")
            b.lines.append(f"- {i.id}: paused on level 4")
    rule = rule or st.fading
    stats = None
    for lv in config.FADED_LEVELS:
        limit = config.LEVEL_SIZES[lv]
        while store.level_size(st, lv) > limit:
            cands = st.level_insts(lv)
            if not cands:
                break
            if rule == "need":
                if stats is None:
                    from .words import WordStats

                    stats = WordStats(store, b.night)
                scored = []
                for i in cands:
                    blk = store.block(i.obj)
                    sc = need_score(st.mems[i.id].uses, b.night, st.settings, stats.C(blk),
                                    (blk.status or "") in CLOSED)
                    scored.append((sc["need"], i.id, sc))
                scored.sort(key=lambda x: (x[0], x[1]))
                _, victim, sc = scored[0]
                e = {"op": "move", "id": victim, "from": lv, "to": lv + 1, "actor": "program",
                     "reason": "lowest need", "score": {k: (round(v, 6) if isinstance(v, float) else v)
                                                        for k, v in sc.items()}}
            else:
                def key(i):
                    m = st.mems[i.id]
                    return (m.last_use() or "0000-00-00", store.block(i.obj).date, i.id)

                victim = min(cands, key=key).id
                e = {"op": "move", "id": victim, "from": lv, "to": lv + 1, "actor": "program",
                     "reason": "used longest ago", "last_use": st.mems[victim].last_use()}
            b.emit(e)
            b.lines.append(f"- {victim}: level {lv} to {lv + 1} ({e['reason']})")


# running a night -----------------------------------------------------------------------------


def night_dir(store: Store, night: str, st: State | None = None) -> Path:
    """Where a run's input, plans and report go: state/night/<date>, or <date>-2 and on when
    the day was already wrapped up once (an update can run more than once a day)."""
    st = st or store.state()
    done = sum(1 for n in st.nights if n.get("date") == night and n.get("status") == "applied")
    k = done + 1
    p = store.p("state", "night", night if k == 1 else f"{night}-{k}")
    # a night undone by a rollback keeps its folder: the next run of that day goes beside it
    while _applied_report(p, night):
        k += 1
        p = store.p("state", "night", f"{night}-{k}")
    p.mkdir(parents=True, exist_ok=True)
    return p


def _applied_report(folder: Path, night: str) -> bool:
    rp = folder / "report.md"
    try:
        return rp.read_text(encoding="utf-8").startswith(f"# Night of {night}\n\nStatus: applied")
    except OSError:
        return False


def prepare_night(store: Store, night: str | None = None, *, preview: bool = False) -> dict:
    """Write the memory session's input to a file and say where its plan goes."""
    night = night or today()
    st = store.state()
    out_dir = night_dir(store, night, st)
    pend = pending(st)
    inp = out_dir / "input.md"
    inp.write_text(build_input(store, st, night, pend, preview=preview), encoding="utf-8")
    return {"date": night, "input": str(inp), "plan": str(out_dir / "plan.json"), "new_blocks": len(pend),
            "needed": needs_session(store, st), "dry_run": store.cfg["night"]["dry_run"]}


def build_night(store: Store, plan: dict | None, night: str, st: State | None = None) -> Builder:
    st = (st or store.state()).copy()
    pend = pending(st)
    b = Builder(store, st, night)
    b.l1 = None
    if plan is not None:
        apply_plan(b, plan, pend)
    elif pend:
        b.err("there are new blocks but no plan")
    if b.report.ok:
        program_part(b)
    return b


def needs_session(store: Store, st: State) -> bool:
    if pending(st):
        return True
    return any(store.level_size(st, lv) > config.LEVEL_SIZES[lv] for lv in config.JUDGED_LEVELS)


def run_night(store: Store, night: str | None = None, *, dry_run: bool | None = None,
              plan: dict | None = None, plan_file: str | None = None, ask=None) -> dict:
    """One night. `ask(prompt) -> reply` is the memory session (default: the agent command)."""
    night = night or today()
    dry_run = store.cfg["night"]["dry_run"] if dry_run is None else dry_run
    ask = ask or (lambda prompt: ask_agent(store, prompt))
    with store.lock(timeout=600):
        st = store.state()
        out_dir = night_dir(store, night, st)
        pend = pending(st)
        attempts = 0
        refusal = None
        all_refusals: list[str] = []
        last_plan = None
        builder = None
        if plan_file:
            plan = json.loads(Path(plan_file).read_text(encoding="utf-8"))
        if needs_session(store, st) or plan is not None:
            max_attempts = 1 if plan is not None else store.cfg["night"]["attempts"]
            while attempts < max_attempts:
                attempts += 1
                if plan is None or attempts > 1:
                    prompt = build_input(store, st, night, pend, all_refusals or None, last_plan)
                    try:
                        reply = ask(prompt)
                        plan = extract_json(reply)
                    except Exception as ex:  # a failed or unreadable reply counts as a refused attempt
                        refusal = [f"the reply could not be used: {ex}"]
                        all_refusals += [x for x in refusal if x not in all_refusals]
                        (out_dir / f"reply-{attempts}.txt").write_text(str(ex), encoding="utf-8")
                        plan = None
                        continue
                (out_dir / f"plan-{attempts}.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1),
                                                               encoding="utf-8")
                builder = build_night(store, plan, night, st)
                if builder.report.ok:
                    break
                refusal = builder.report.errors
                all_refusals += [x for x in refusal if x not in all_refusals]
                last_plan = plan
                (out_dir / f"refused-{attempts}.txt").write_text("\n".join(refusal), encoding="utf-8")
            if builder is None or not builder.report.ok:
                result = {"status": "refused", "date": night, "attempts": attempts, "errors": refusal or []}
                if not dry_run:
                    store.commit([{"op": "night", "actor": "program", "date": night, "status": "refused",
                                   "wrapups": [], "level1": None, "attempts": attempts,
                                   "errors": (refusal or [])[:50]}])
                _write_report(out_dir, night, result, None, dry_run)
                return result
        else:
            builder = build_night(store, None, night, st)
        plan_obj = store.objects.put(json.dumps(plan, ensure_ascii=False, sort_keys=True, indent=1)) if plan else None
        night_entry = {"op": "night", "actor": "program", "date": night, "status": "applied",
                       "wrapups": sorted({p.wrapup for p in pend}) if plan is not None else [],
                       "level1": getattr(builder, "l1", None), "attempts": attempts, "plan": plan_obj,
                       "changes": len(builder.entries)}
        new_ends = _number_loose_ends(store, night, builder.loose_ends)
        if new_ends:
            night_entry["loose_ends"] = new_ends
        if builder.resolved:
            night_entry["resolved"] = builder.resolved
        done_ids = {r["id"] for r in builder.resolved}
        still_open = [{"id": le["id"], "since": le.get("date"), "text": le["text"]}
                      for le in st.loose_ends.values() if le["id"] not in done_ids]
        still_open += [{"id": le["id"], "since": night, "text": le["text"]} for le in new_ends]
        result = {"status": "dry-run" if dry_run else "applied", "date": night, "attempts": attempts,
                  "changes": builder.lines, "notices": builder.report.notices,
                  "notes": (plan or {}).get("notes") or "",
                  "loose_ends": {"new": new_ends, "resolved": builder.resolved, "open": still_open},
                  "sizes": {lv: store.level_size(builder.st, lv) for lv in range(1, 8)}}
        if dry_run:
            _write_report(out_dir, night, result, builder, dry_run)
            return result
        # check the whole night as if it were applied; apply it only if every check holds
        pre = audit(store, extra=builder.entries + [night_entry], rendered=False)
        new_errors = [x for x in pre.errors if x not in set(audit(store, rendered=False).errors)] if not pre.ok else []
        if new_errors:
            result = {"status": "refused", "date": night, "attempts": attempts,
                      "errors": ["the night failed the checks: " + x for x in new_errors]}
            store.commit([{"op": "night", "actor": "program", "date": night, "status": "refused",
                           "wrapups": [], "level1": None, "attempts": attempts, "errors": result["errors"][:50]}])
            _write_report(out_dir, night, result, builder, dry_run)
            return result
        store.commit(builder.entries + [night_entry])
        rep = audit(store)
        result["audit"] = rep.errors
        if tasklog.has_list(store):  # the wrap-up suggests an item for each new open plan (tasklog.unlinked)
            try:
                result["new_open_plans"] = tasklog.unlinked(store, store.state(),
                                                            [p.id for p in pend if not p.recalled])
            except Exception as ex:
                result.setdefault("notices", []).append(f"the task list could not be read: {ex}")
        if not rep.ok:
            store.commit([{"op": "note", "actor": "program", "about": "audit after night",
                           "errors": rep.errors[:50]}])
        _write_report(out_dir, night, result, builder, dry_run)
    try:
        from .search import refresh_index
        from .words import build_wordlog

        build_wordlog(store)
        refresh_index(store)
    except Exception as ex:  # the index is derived; a failure here never undoes the night
        result.setdefault("notices", []).append(f"index refresh failed: {ex}")
    return result


def _number_loose_ends(store: Store, night: str, ends: list[dict]) -> list[dict]:
    """IDs <date>.<n>, counted over the whole log, so none is given twice (not even after a rollback)."""
    used = {le["id"] for e in store.log.entries() if e.get("op") == "night" for le in e.get("loose_ends") or []}
    out, k = [], 0
    for le in ends:
        k += 1
        while f"{night}.{k}" in used:
            k += 1
        out.append(dict(le, id=f"{night}.{k}"))
    return out


def _write_report(out_dir: Path, night: str, result: dict, b: Builder | None, dry_run: bool) -> None:
    lines = [f"# Night of {night}", "", f"Status: {result['status']}" + (" (nothing was applied)" if dry_run else "")]
    if result.get("attempts"):
        lines.append(f"Plans asked for: {result['attempts']}")
    if result.get("errors"):
        lines += ["", "## Refused", ""] + [f"- {e}" for e in result["errors"]]
    if b is not None:
        lines += ["", "## Changes", ""] + (b.lines or ["- none"])
        if b.report.notices:
            lines += ["", "## Notices", ""] + [f"- {n}" for n in b.report.notices]
    if result.get("notes"):
        lines += ["", "## Notes", "", result["notes"].strip()]
    ends = result.get("loose_ends") or {}
    if ends.get("resolved"):
        lines += ["", "## Loose ends resolved", ""] + [f"- {r['id']}: {r['reason']}" for r in ends["resolved"]]
    if ends.get("open"):
        lines += ["", "## Loose ends still open", ""] + [f"- {le['id']} (since {le['since']}): {le['text']}"
                                                          for le in ends["open"]]
    if result.get("sizes"):
        lines += ["", "## Sizes after", ""]
        for lv, size in result["sizes"].items():
            lim = config.LEVEL_SIZES[int(lv)]
            lines.append(f"- Level {lv}: {size:,}" + (f" of {lim:,}" if lim else ""))
    if result.get("audit"):
        lines += ["", "## Audit found problems", ""] + [f"- {e}" for e in result["audit"]]
    (out_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
