"""Wrap-up and recall: how a session's words become summary blocks.

  prepare  parse the record so far; say which entries are new and the next block ID
  check    run the checker on the session's draft
  commit   append the checked blocks, plus copies of what the session recalled, to its summary
  recall   show a block from levels 2 to 7 and note it, so the summary copies it in
"""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

from . import config
from .blocks import Block, BlockError, parse_blocks
from .checks import Report, check_citations, check_tags
from .records import eid_num
from .store import SealedError, State, Store, StoreError
from .textutil import today

PROMPTS = Path(__file__).resolve().parent / "prompts"


class WrapupError(RuntimeError):
    pass


def draft_path(store: Store, sid: str) -> Path:
    p = store.p("state", "drafts", f"{sid}.md")
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _pending_path(store: Store, sid: str) -> Path:
    p = store.p("state", "pending", f"{sid}.json")
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def pending_recalls(store: Store, sid: str) -> dict[str, str]:
    p = _pending_path(store, sid)
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8-sig")).get("recalls", {})
    return {}


def reads_end(state: State, sid: str) -> int:
    """How far the session's record has been read: by its wrap-ups, or by skips that found
    nothing worth keeping."""
    ends = [eid_num(w["reads_to"]) for w in state.wrapups_of(sid)]
    ends += [eid_num(s["reads_to"]) for s in state.skips.get(sid, [])]
    return max(ends, default=0)


_FORK_CACHE: dict = {}


def fork_of(store: Store, sid: str) -> tuple[str | None, int]:
    """(the session this one was forked from, how many entries they share at the start).

    A forked or resumed session starts with a copy of the conversation it came from: the same
    lines at the same times. That shared part is memory once, under the session it came from;
    the fork is read only from where it splits off. The origin is the session sharing the longest
    start with this one among those started no later (ties go to the smaller ID). (None, 0) if none."""
    sessions = store.records.sessions()
    own = store.records.entries(sid)
    key = (str(store.root), sid, len(own), len(sessions))
    if key in _FORK_CACHE:
        return _FORK_CACHE[key]
    best: tuple[str | None, int] = (None, 0)
    me = (sessions.get(sid, {}).get("started", ""), sid)
    if own:
        sig = lambda e: (e.kind, e.text, e.ts)
        mine = [sig(e) for e in own]
        day = store.state().day_sessions
        for other, info in sessions.items():
            if other == sid or other in day or (info.get("started", ""), other) > me:
                continue
            theirs = store.records.entries(other)
            if not theirs or sig(theirs[0]) != mine[0]:
                continue
            n = 0
            for a, b in zip(mine, (sig(e) for e in theirs)):
                if a != b:
                    break
                n += 1
            if n >= 2 and n > best[1]:
                best = (other, n)
    _FORK_CACHE[key] = best
    return best


def read_to(store: Store, st: State, sid: str) -> int:
    """How far this session's record is already read: by its wrap-ups and skips, or, for a fork,
    up to where it splits off (that part belongs to the session it was forked from)."""
    return max(reads_end(st, sid), fork_of(store, sid)[1])


def skip(store: Store, sid: str, reason: str) -> dict:
    """Mark a session's new entries as read, with nothing in them worth keeping, so the next
    day's wrap-up starts after them."""
    with store.lock():
        if sid not in store.records.sessions():
            raise WrapupError(f"unknown session {sid}")
        if sid in store.state().day_sessions:
            raise WrapupError(f"{sid} is a day's session (it summarized or wrapped up others); no other session reads "
                              "it, and it is never skipped: it summarizes itself (--self) or stays out of memory")
        store.records.update(sid)
        st = store.state()
        n = len(store.records.entries(sid))
        start = read_to(store, st, sid) + 1
        if n < start:
            raise WrapupError(f"{sid} has nothing new since e{start - 1:03d}")
        if pending_recalls(store, sid):
            raise WrapupError(f"{sid} recalled memories this session; summarize it instead, so the recalls are kept")
        store.commit([{"op": "skip", "actor": "session", "session": sid, "date": today(),
                       "reads_from": f"e{start:03d}", "reads_to": f"e{n:03d}", "reason": reason}])
        return {"session": sid, "from": f"e{start:03d}", "to": f"e{n:03d}"}


def next_number(state: State, sid: str) -> int:
    nums = [int(b["id"].rsplit(".", 1)[1]) for w in state.wrapups_of(sid) for b in w["blocks"]
            if b["id"].startswith(sid + ".") and not b.get("recalled")]
    return max(nums, default=0) + 1


DAY_SELF = ("This is the day's session summarizing itself. Keep only what the user said or decided here: corrections "
            "to what memory holds, and anything new about their life. Leave out the summarizing and the wrapping "
            "up, and what came from other sessions' records or from memory: that is memory already. An update "
            "takes in what is committed before its `mem night prepare`; what is said after waits for the next.")


def prepare(store: Store, sid: str, *, own: bool = False) -> dict:
    """The range and next ID for a session's summary. A day's session is summarized only by
    itself (`own`, `mem summary … --self`): no list ever names it to another session."""
    if sid not in store.records.sessions():
        from .agents import discover

        discover(store)  # a session `mem start` gave this ID to: find its transcript now
    if sid not in store.records.sessions():
        raise WrapupError(f"unknown session {sid}; its start note (the hook, or mem start) gives its memory ID")
    day = sid in store.state().day_sessions
    if day and not own:
        raise WrapupError(f"{sid} is a day's session (it summarized or wrapped up others); only that session "
                          "summarizes itself, with --self, and no other session summarizes it")
    store.records.update(sid)
    st = store.state()
    entries = store.records.entries(sid)
    start = read_to(store, st, sid) + 1
    origin, shared = fork_of(store, sid)
    # remember how far this wrap-up reads, so lines added while the draft is written
    # are left for the next wrap-up instead of being marked read
    draft_path(store, sid).with_suffix(".range").write_text(str(len(entries)), encoding="utf-8")
    return {
        "session": sid,
        "record": str(store.records.md_path(sid)),
        "from": f"e{start:03d}",
        "to": f"e{len(entries):03d}",
        "new_entries": max(0, len(entries) - start + 1),
        "next_id": f"{sid}.{next_number(st, sid)}",
        "draft": str(draft_path(store, sid)),
        "recalled": pending_recalls(store, sid),
        "fork_of": origin,
        "shared": shared,
        "day_self": day,
    }


def prepare_text(store: Store, info: dict) -> str:
    rules = (PROMPTS / "wrapup.md").read_text(encoding="utf-8")
    rec = ", ".join(info["recalled"]) or "none"
    own = " --self" if info.get("day_self") else ""
    lines = [
        f"Summary of session {info['session']}.",
        f"New entries: {info['from']} to {info['to']} ({info['new_entries']}). "
        f"Read them with: mem record {info['session']} --from {info['from']} --to {info['to']} --fold-tools",
        f"Next block ID: {info['next_id']}",
        *([f"This session is a fork of {info['fork_of']}: its first {info['shared']} entries are the same as "
           f"{info['fork_of']}'s and are memory there, once. Write only what comes after them."]
          if info.get("fork_of") else []),
        *([DAY_SELF] if info.get("day_self") else []),
        f"Recalled this session (the program copies these in; don't write them): {rec}",
        f"Write the draft to: {info['draft']}",
        f"Then: mem summary check --session {info['session']}  (fix what it refuses)",
        f"Then: mem summary commit --session {info['session']}{own}",
        "",
        rules,
    ]
    return "\n".join(lines)


def _known_blocks(store: Store, st: State) -> dict[str, Block]:
    """Blocks a new block may refer to, besides its own draft: live non-sealed blocks,
    and blocks waiting in summaries for the next update."""
    out: dict[str, Block] = {}
    for inst in st.live():
        try:
            out[inst.id] = store.block(inst.obj)
        except (SealedError, StoreError):
            pass
    for w in st.pending_wrapups():
        for b in w["blocks"]:
            try:
                out.setdefault(b["id"], store.block(b["obj"]))
            except (SealedError, StoreError):
                pass
    return out


def check_draft(store: Store, sid: str, text: str | None = None) -> tuple[Report, list[Block]]:
    r = Report()
    if sid in store.records.sessions():
        store.records.update(sid)
    if text is None:
        p = draft_path(store, sid)
        text = p.read_text(encoding="utf-8") if p.exists() else ""
    try:
        blocks = parse_blocks(text)
    except BlockError as e:
        r.errors.append(str(e))
        return r, []
    st = store.state()
    recalls = pending_recalls(store, sid)
    if not blocks and not recalls:
        r.errors.append("the draft holds no blocks and nothing was recalled; there is nothing to summarize")
        return r, blocks
    expected = next_number(st, sid)
    already = read_to(store, st, sid)
    if already and not recalls and len(store.records.entries(sid)) <= already:
        r.errors.append(f"nothing new since the last summary (it read up to e{already:03d}); there is nothing to summarize")
        return r, blocks
    known = _known_blocks(store, st)
    draft = {b.id: b for b in blocks}
    linkable = {bid for bid, inst in ((i.id, i) for i in st.live()) if inst.level in config.JUDGED_LEVELS}
    linkable |= {b["id"] for w in st.pending_wrapups() for b in w["blocks"]}
    linkable |= set(recalls) | set(draft)
    persons = {p for b in list(known.values()) + blocks if b.kind == "person" for p in b.list_tag("People")}
    seen = set()
    for b in blocks:
        r.extend(check_tags(b, st.areas, allow_new_area=True))
        if b.session != sid:
            r.errors.append(f"{b.id}: new blocks take this session's ID ({sid}.N); recalled copies are added by the program")
            continue
        if b.id in seen:
            r.errors.append(f"{b.id}: two blocks share an ID")
        seen.add(b.id)
        if b.number != expected:
            r.errors.append(f"{b.id}: expected ID {sid}.{expected} here (numbers run on across summaries)")
        expected = (b.number or expected) + 1
        for key in ("Recalled", "Replaced by", "Settled by"):
            if b.tag(key):
                r.errors.append(f"{b.id}: {key} is not written in a summary; "
                                + ("recalls are copied in by the program" if key == "Recalled" else
                                   "the memory session sets it at the update"))
        if b.status == "paused":
            r.errors.append(f"{b.id}: only the program pauses blocks")
        r.extend(check_citations(b, store.records, own_session=sid))
        try:
            if already and not any(int(e[1:]) > already for s_, e in b.citations() if s_ == sid):
                r.errors.append(f"{b.id}: cites only entries an earlier summary already read (up to e{already:03d}); "
                                "a later summary goes on from where the last one stopped")
        except BlockError:
            pass
        for key in ("Replaces", "Settles", "Links"):
            for t in b.list_tag(key):
                if t not in linkable:
                    lvl = st.level_of(t)
                    where = f"it is on level {lvl}" if lvl else "it does not exist"
                    r.errors.append(f"{b.id}: {key} {t}, but links are made only to blocks on levels 1 to 3 "
                                    f"({where}); recall it first")
                    continue
                target = draft.get(t) or known.get(t)
                if target is None and t in recalls:
                    target = store.live_block(t)
                if target is None:
                    continue
                if key == "Replaces" and target.kind != b.kind:
                    r.errors.append(f"{b.id}: Replaces {t}, a {target.kind}; a {b.kind} replaces only a {b.kind}")
                if key == "Settles" and target.kind != "question":
                    r.errors.append(f"{b.id}: Settles {t}, which is not a question")
        for p in b.list_tag("People"):
            if p not in persons:
                r.errors.append(f"{b.id}: {p} is under People but has no person block; write one (Kind: person)")
    return r, blocks


def commit(store: Store, sid: str, writer: str | None = None, date: str | None = None,
           text: str | None = None, *, own: bool = False) -> dict:
    with store.lock():
        rp = draft_path(store, sid).with_suffix(".range")
        prepared_to = int(rp.read_text()) if rp.exists() and text is None else None
        info = prepare(store, sid, own=own)
        report, blocks = check_draft(store, sid, text)
        if not report.ok:
            raise WrapupError("the draft was refused:\n- " + "\n- ".join(report.errors))
        st = store.state()
        date = date or today()
        out_blocks = []
        for b in blocks:
            out_blocks.append({"id": b.id, "obj": store.objects.put(b.render()), "recalled": False})
        for bid, rdate in pending_recalls(store, sid).items():
            m = st.mems.get(bid)
            if not m or m.sealed or not m.latest:
                continue
            live = store.block(m.latest.obj)
            copy = live.with_tag("Recalled", rdate)
            out_blocks.append({"id": bid, "obj": store.objects.put(copy.render()), "recalled": True,
                               "recall_date": rdate})
        entries = store.records.entries(sid)
        if writer is None:
            writer = next((e.agent for e in reversed(entries) if e.kind == "agent" and e.agent), "Agent")
        last = len(entries) if prepared_to is None else min(prepared_to, len(entries))
        for b in blocks:
            for csid, eid in b.citations():
                if csid == sid and int(eid[1:]) > last:
                    last = int(eid[1:])
        start = min(read_to(store, st, sid) + 1, max(last, 1))
        entry = {
            "op": "wrapup",
            "actor": "session",
            "session": sid,
            "writer": writer,
            "date": date,
            "time": dt.datetime.now().strftime("%H:%M"),
            "reads_from": f"e{start:03d}",
            "reads_to": f"e{max(last, start):03d}",
            "blocks": out_blocks,
            "notices": report.notices,
        }
        store.commit([entry])
        # The draft was scratch: its blocks now live in the summary, so no second copy is kept.
        draft_path(store, sid).unlink(missing_ok=True)
        draft_path(store, sid).with_suffix(".range").unlink(missing_ok=True)
        pp = _pending_path(store, sid)
        if pp.exists():
            pp.unlink()
        return {"session": sid, "blocks": [b["id"] for b in out_blocks], "summary": str(store.p("summaries", f"{sid}.md")),
                "notices": report.notices}


def recall(store: Store, sid: str, bid: str, date: str | None = None, *, user_asked: bool = False, quiet: bool = False) -> str:
    with store.lock():
        st = store.state()
        m = st.mems.get(bid)
        if not m or not m.latest or m.sealed:
            raise WrapupError(f"no block {bid}")
        level = m.latest.level
        if sid in st.day_sessions:
            raise WrapupError(f"{sid} is the day's session: its recalls are never kept (its own summary keeps only "
                              "what the user says here); read the block with mem show instead")
        if level == 1:
            raise WrapupError(f"{bid} is on level 1, which every session already reads; link it instead of recalling it")
        if level == config.ARCHIVE and not user_asked:
            raise WrapupError(f"{bid} is on level 7, the archive; recall it only when the user asks (--user-asked)")
        p = _pending_path(store, sid)
        data = json.loads(p.read_text(encoding="utf-8-sig")) if p.exists() else {"recalls": {}}
        data["recalls"].setdefault(bid, date or today())
        p.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    if quiet:
        return f"Recorded recall of {bid}."
    text = store.text(m.latest.obj)
    return f"(recalled from level {level}; it will be copied into this session's summary)\n\n{text}"
