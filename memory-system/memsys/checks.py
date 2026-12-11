"""The checker: the rules the program guards, as one library.

It is run on every summary at wrap-up, on every night plan, on every correction from
the user's tool, and on the whole store after each night.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from . import config
from .blocks import BLOCK_ID_RE, Block, BlockError, parse_block, parse_source
from .records import QUOTABLE, Records, typed_text
from .store import SealedError, State, Store, StoreError, in_force
from .tasklog import is_cite as is_task_cite
from .textutil import QuoteError, extract_quotes, is_date, strip_quotes

KINDS = ("event", "fact", "person", "plan", "question", "idea")
STATUSES = {
    "fact": ("current", "replaced", "paused"),
    "person": ("current", "replaced", "paused"),
    "plan": ("open", "done", "dropped", "paused"),
    "question": ("open", "settled", "paused"),
}
OPEN = ("open", "current")
CLOSED = ("replaced", "done", "dropped", "settled")
ENGLISH_RE = re.compile(r"^[A-Za-z0-9À-ɏ][A-Za-z0-9À-ɏ .,'&/()+\-]*$")
AREA_RE = re.compile(r"^[a-z][a-z \-]{1,30}$")


def is_closed(b: Block) -> bool:
    return (b.status or "") in CLOSED


def is_open(b: Block) -> bool:
    return (b.status or "") in OPEN


@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    notices: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors

    def extend(self, other: "Report") -> None:
        self.errors += other.errors
        self.notices += other.notices


# one block ----------------------------------------------------------------------------


def check_tags(b: Block, areas: dict | set, *, allow_new_area: bool = False) -> Report:
    r = Report()
    who = b.id
    if not BLOCK_ID_RE.match(b.id):
        r.errors.append(f"{who}: ID must be '<session>.<number>'")
    if not is_date(b.date):
        r.errors.append(f"{who}: heading date {b.date!r} is not YYYY-MM-DD")
    for key in ("Kind", "Status", "Due", "Topics", "Area", "People", "Public", "Replaces", "Replaced by",
                "Settles", "Settled by", "Links", "Recalled", "Terms"):
        if b.tag_count(key) > 1:
            r.errors.append(f"{who}: tag {key} appears more than once")
    kind = b.kind
    if b.tag_count("Kind") != 1 or kind not in KINDS:
        r.errors.append(f"{who}: needs exactly one Kind: {', '.join(KINDS)}")
        return r
    status = b.status
    if kind in STATUSES:
        if status not in STATUSES[kind]:
            r.errors.append(f"{who}: a {kind} needs a Status: {', '.join(STATUSES[kind])}")
    elif status is not None:
        r.errors.append(f"{who}: {kind}s have no status; write the line as 'Kind: {kind}', with no Status tag")
    due = b.tag("Due")
    if due is not None and (kind != "plan" or not is_date(due)):
        r.errors.append(f"{who}: Due is a YYYY-MM-DD date, on plans only")
    topics = b.list_tag("Topics")
    if not topics:
        r.errors.append(f"{who}: needs one or more Topics")
    for t in topics:
        if not ENGLISH_RE.match(t):
            r.errors.append(f"{who}: topic {t!r} must be in English")
    area = b.area
    if area is None:
        r.errors.append(f"{who}: needs one Area")
    elif area not in areas:
        if allow_new_area and AREA_RE.match(area):
            r.notices.append(f"{who}: area {area!r} is not on the list; the day's memory session will add it or pick another")
        else:
            r.errors.append(f"{who}: area {area!r} is not one of: {', '.join(sorted(areas))}")
    people = b.list_tag("People")
    for p in people:
        if not ENGLISH_RE.match(p):
            r.errors.append(f"{who}: person {p!r} must be written by their canonical name in English letters")
    if kind == "person" and len(people) != 1:
        r.errors.append(f"{who}: a person block names exactly one person under People (their canonical name)")
    pub = b.tag("Public")
    if pub is not None and pub.lower() != "yes":
        r.errors.append(f"{who}: Public is 'yes' or absent")
    for key in ("Replaces", "Replaced by", "Settles", "Settled by", "Links"):
        for t in b.list_tag(key):
            if not BLOCK_ID_RE.match(t):
                r.errors.append(f"{who}: {key} names {t!r}, which is not a block ID")
            if t == b.id:
                r.errors.append(f"{who}: links to itself")
    if (b.tag("Replaces") or b.tag("Replaced by")) and kind not in ("fact", "person"):
        r.errors.append(f"{who}: Replaces and Replaced by link facts or persons only")
    if b.tag("Settled by") and kind != "question":
        r.errors.append(f"{who}: only a question is Settled by")
    if b.tag("Settles") and kind == "question":
        r.errors.append(f"{who}: a question cannot settle a question")
    if status == "replaced" and not b.tag("Replaced by"):
        r.errors.append(f"{who}: a replaced {kind} needs Replaced by")
    if status == "settled" and not b.tag("Settled by"):
        r.errors.append(f"{who}: a settled question needs Settled by")
    rec = b.tag("Recalled")
    if rec is not None and not is_date(rec):
        r.errors.append(f"{who}: Recalled is a YYYY-MM-DD date")
    terms = b.tag("Terms")
    if terms is not None:
        if kind != "idea":
            r.errors.append(f"{who}: Terms are for ideas only")
        try:
            if not extract_quotes(terms) or strip_quotes(terms).replace("「」", "").strip(" ,"):
                r.errors.append(f"{who}: Terms are the coined words, each in 「…」")
        except QuoteError as e:
            r.errors.append(f"{who}: Terms: {e}")
    try:
        b.quotes()
    except QuoteError as e:
        r.errors.append(f"{who}: {e}")
    return r


def quote_owner(q: str, cited, ) -> str | None:
    """'user', 'paste', or an agent name: who said the quote among the cited entries."""
    found_agents = []
    pasted = False
    for e in cited:
        if e.kind in QUOTABLE and q in e.text:
            if e.kind == "user":
                if q in typed_text(e):
                    return "user"
                pasted = True
            elif e.kind == "paste":
                pasted = True
            else:
                found_agents.append(e.agent or "Agent")
    if pasted:
        return "paste"
    return found_agents[0] if found_agents else None


def check_citations(b: Block, records: Records, *, own_session: str | None = None) -> Report:
    """Every quote word for word in a cited line; agent quotes name the agent; facts and
    persons cite a user line; a summary cites only its own record."""
    r = Report()
    who = b.id
    try:
        cites = b.citations()
    except BlockError as e:
        r.errors.append(f"{who}: {e}")
        return r
    entries = []
    for sid, eid in cites:
        if own_session and sid != own_session:
            r.errors.append(f"{who}: cites {sid}; a summary cites only its own record ({own_session})")
            continue
        e = records.entry(sid, eid)
        if e is None:
            r.errors.append(f"{who}: cites {sid} [{eid}], which does not exist")
        else:
            entries.append(e)
    try:
        quotes = b.quotes() + b.terms()
    except QuoteError:
        quotes = []
    outside = strip_quotes(b.text)
    for q in quotes:
        if not q:
            r.errors.append(f"{who}: an empty quote")
            continue
        owner = quote_owner(q, entries)
        if owner is None:
            r.errors.append(f"{who}: 「{_short(q)}」 is not word for word in any line it cites"
                            + _quote_hint(q, entries, records, {s for s, _ in cites}))
        elif owner not in ("user", "paste"):
            base = owner.split(" (")[0]
            if owner not in outside and base not in outside:
                r.errors.append(f"{who}: 「{_short(q)}」 is {owner}'s line; name the agent ({owner}) in the text")
    if b.kind in ("fact", "person") and entries and not any(e.kind == "user" for e in entries):
        r.errors.append(f"{who}: a {b.kind} must cite one of the user's own lines")
    if b.kind in ("fact", "person"):
        for q in quotes:
            owner = quote_owner(q, entries) if q else None
            if owner not in (None, "user"):
                r.errors.append(f"{who}: a {b.kind} rests on the user's own words; 「{_short(q)}」 is "
                                + ("a paste" if owner == "paste" else f"{owner}'s") + " (write it as an event)")
    return r


_MARKS = str.maketrans({"“": '"', "”": '"', "„": '"', "″": '"', "‘": "'", "’": "'", "‚": "'", "′": "'"})
_EDGE = " \n,.;:!?…。，、；：！？"


def _quote_hint(q: str, cited, records: Records, sids: set[str]) -> str:
    """Why a quote missed, when it's a near miss a writer can fix: the line it is in isn't
    cited, or it differs from a cited line only in edge punctuation or quote marks."""
    for sid in sorted(sids):
        for e in records.entries(sid):
            if e.kind in QUOTABLE and q in e.text and e not in cited:
                return f"; it is in {sid} [{e.eid}], which the block doesn't cite: add that entry to Source"
    core = q.translate(_MARKS).strip(_EDGE)
    if not core:
        return ""
    for e in cited:
        if e.kind not in QUOTABLE:
            continue
        i = e.text.translate(_MARKS).find(core)  # same length, so positions carry over
        if i >= 0:
            exact = e.text[i:i + len(core)]
            return (f"; [{e.eid}] has 「{_short(exact, 80)}」. Copy the characters exactly, quote marks too, "
                    "and put your own commas and full stops outside 」")
    # the quote starts like a cited line and then leaves it: words dropped or changed inside
    best, where = 0, None
    for e in cited:
        if e.kind not in QUOTABLE:
            continue
        lo, hi = 0, len(q)
        while lo < hi:  # the longest start of q found in this line
            mid = (lo + hi + 1) // 2
            if q[:mid] in e.text:
                lo = mid
            else:
                hi = mid - 1
        if lo > best:
            best, where = lo, e
    if where is not None and best >= 12:
        tail = q[:best].rstrip()[-30:]
        return (f"; it follows [{where.eid}] up to 「…{tail}」 and then leaves it. A quote is one unbroken "
                "stretch of the line: to leave words out, close the quote and open a new one")
    return ""


def _short(q: str, n: int = 40) -> str:
    q = q.replace("\n", " ")
    return q if len(q) <= n else q[: n - 1] + "…"


def diff_fields(old: Block, new: Block) -> set[str]:
    out = set()
    for f in ("date", "title", "id", "text", "source"):
        if getattr(old, f) != getattr(new, f):
            out.add(f)
    keys = {k for k, _ in old.tags()} | {k for k, _ in new.tags()}
    for k in keys:
        if (old.tag(k) or None) != (new.tag(k) or None):
            out.add(k)
    return out


def correction_errors(old: Block, new: Block) -> list[str]:
    """A correction keeps every quote word for word and its ID, and leaves the fields
    that change in other ways alone."""
    errs = []
    diff = diff_fields(old, new)
    for k in ("id", "Public", "Replaced by", "Settled by", "Recalled"):
        if k in diff:
            errs.append(f"{old.id}: a correction may not change {k}")
    if new.status == "paused" and old.status != "paused":
        errs.append(f"{old.id}: only the program pauses blocks")
    try:
        missing = [q for q in old.quotes() if q not in new.quotes()]
    except QuoteError:
        missing = []
    for q in missing:
        errs.append(f"{old.id}: a correction keeps every quote word for word; 「{_short(q)}」 is gone or changed")
    return errs


# what each kind of change may touch
ALLOWED_CHANGES = {
    "pause": {"Status"},
    "reopen": {"Status"},
    "status": {"Status"},
    "link": {"Replaces", "Replaced by", "Settles", "Settled by", "Status"},
    "public": {"Public"},
    "area": {"Area"},
    "recall": {"Recalled", "Status"},
    "sync": {"date", "title", "text", "source", "Kind", "Status", "Due", "Topics", "Area", "People", "Public",
             "Replaces", "Replaced by", "Settles", "Settled by", "Links", "Terms"},
}


# the whole store -------------------------------------------------------------------------


def audit(store: Store, *, deep: bool = True, extra: list[dict] | None = None, rendered: bool = True) -> Report:
    """Every rule in 'What the program checks', over the whole log and every level.
    With `extra`, the entries are checked as if appended (before they are)."""
    r = Report()
    if extra is None:
        r.errors += store.log.verify()
    entries = store.log.entries()
    if extra:
        n = entries[-1]["seq"] if entries else 0
        entries = entries + [dict(x, seq=n + i + 1) for i, x in enumerate(extra)]
    try:
        entries = in_force(entries)  # what a rollback undid stays in the log, but out of the state
    except StoreError as ex:
        r.errors.append(f"a rollback in the log does not hold: {ex}")
        return r
    st = State()
    wrapup_blocks: dict[int, dict[str, str]] = {}
    for e in entries:
        op = e.get("op")
        try:
            _audit_entry(store, st, e, wrapup_blocks, r)
        except (StoreError, BlockError, KeyError) as ex:
            r.errors.append(f"log entry {e.get('seq')} ({op}): {ex}")
        try:
            st.apply(e)
        except StoreError as ex:
            r.errors.append(f"log entry {e.get('seq')} ({op}) breaks a rule of movement: {ex}")
    if r.errors and not deep:
        return r
    # every referenced object exists (plain or sealed)
    for m in st.mems.values():
        for i in m.insts:
            if not store.objects.exists(i.obj):
                r.errors.append(f"{m.id}: its text (object {i.obj[:12]}) is missing; something was deleted")
    for w in st.wrapups:
        for b in w["blocks"]:
            if not store.objects.exists(b["obj"]):
                r.errors.append(f"summary {w['session']}: block {b['id']} is missing; something was deleted")
    # every use is logged: each memory entered memory once, and each recalled copy is a recall
    for m in st.mems.values():
        kinds = [u["kind"] for u in m.uses]
        if kinds.count("enter") != 1:
            r.errors.append(f"{m.id}: its entry into memory is logged {kinds.count('enter')} times, not once")
        if kinds.count("recall") < len(m.insts) - 1:
            r.errors.append(f"{m.id}: has {len(m.insts) - 1} recalled copies but {kinds.count('recall')} recalls logged")
    # level sizes
    for level in range(1, 7):
        size = store.level_size(st, level)
        if size > config.LEVEL_SIZES[level]:
            r.errors.append(f"level {level} holds {size:,} tokens, over its {config.LEVEL_SIZES[level]:,}")
    # every block on every level
    person_names = set()
    sealed_people = set()
    for m in st.mems.values():
        if not m.latest:
            continue
        try:
            b = store.block(m.latest.obj)
        except SealedError:
            continue
        if b.kind == "person":
            (sealed_people if m.sealed else person_names).update(b.list_tag("People"))
    checked = set()
    for m in st.mems.values():
        if m.sealed:
            continue
        for inst in m.insts:
            if inst.obj in checked:
                continue
            checked.add(inst.obj)
            try:
                b = store.block(inst.obj)
            except SealedError:
                r.errors.append(f"{m.id}: text is sealed but the block is not")
                continue
            except (StoreError, BlockError) as ex:
                r.errors.append(f"{m.id}: {ex}")
                continue
            if b.id != m.id:
                r.errors.append(f"{m.id}: its text carries ID {b.id}")
            r.extend(check_tags(b, st.areas))
            r.extend(check_citations(b, store.records))
            if inst.level >= 4 and is_open(b):
                r.errors.append(f"{m.id}: is {b.status} on level {inst.level}; nothing on levels 4 to 7 is open or current")
            for p in b.list_tag("People"):
                if p not in person_names and p not in sealed_people:
                    r.errors.append(f"{m.id}: {p} is under People but has no person block")
    # pairs
    for inst in st.live():
        try:
            b = store.block(inst.obj)
        except SealedError:
            continue
        for fwd, back in (("Replaces", "Replaced by"), ("Settles", "Settled by"), ("Replaced by", "Replaces"),
                          ("Settled by", "Settles")):
            for t in b.list_tag(fwd):
                other = st.mems.get(t)
                if other is None:
                    r.errors.append(f"{b.id}: {fwd} {t}, which does not exist")
                    continue
                if other.sealed:
                    continue
                ob = store.block(other.latest.obj)
                if b.id not in ob.list_tag(back):
                    r.errors.append(f"{b.id}: {fwd} {t}, but {t} has no {back} {b.id}; links come in pairs")
        for t in b.list_tag("Links"):
            if t not in st.mems:
                r.errors.append(f"{b.id}: Links {t}, which does not exist")
    # older copies of a recalled memory sit on level 7
    for m in st.mems.values():
        for old in m.insts[:-1]:
            if old.level != config.ARCHIVE:
                r.errors.append(f"{m.id}: an older copy is on level {old.level}; it belongs on level 7")
    # sealed blocks never shown
    for m in st.mems.values():
        if m.sealed:
            for i in m.insts:
                if not store.objects.is_sealed(i.obj):
                    r.errors.append(f"{m.id}: sealed, but its text is still readable")
    # rendered files match the log
    for level in (range(1, 8) if rendered else ()):
        p = store.p("levels", f"{level}.md")
        if p.exists():
            text = p.read_text(encoding="utf-8")
            for i in st.level_insts(level):
                try:
                    if store.objects.get(i.obj) not in text:
                        r.errors.append(f"levels/{level}.md does not show {i.id}; re-render it (mem render)")
                        break
                except SealedError:
                    pass
            for m in st.mems.values():
                if m.sealed and f"ID: {m.id}\n" in text:
                    r.errors.append(f"levels/{level}.md shows sealed block {m.id}")
    return r


def _audit_entry(store: Store, st: State, e: dict, wrapup_blocks: dict, r: Report) -> None:
    op = e["op"]
    actor = e.get("actor", "")
    seq = e.get("seq")
    if op == "wrapup":
        wrapup_blocks[seq] = {b["id"]: b["obj"] for b in e["blocks"]}
    elif op == "place":
        src = wrapup_blocks.get(e.get("wrapup"), {}) if isinstance(e.get("wrapup"), int) else {}
        if e["id"] not in src:
            r.errors.append(f"log {seq}: {e['id']} placed without coming from a summary")
        elif src[e["id"]] != e["obj"]:
            r.errors.append(f"log {seq}: {e['id']} was changed on its way from the summary")
        if actor != "memory-session":
            r.errors.append(f"log {seq}: only the memory session places new blocks")
        if e.get("recalled"):
            wrapup_blocks.get("_archived", {}).pop(e["id"], None)
            wrapup_blocks.setdefault("_recalled", {})[e["id"]] = seq
    elif op == "move":
        frm = e["from"]
        want = "memory-session" if frm in config.JUDGED_LEVELS else "program"
        if actor != want:
            r.errors.append(f"log {seq}: a move from level {frm} is made by the {want}, not {actor}")
    elif op == "archive":
        if actor not in ("program", "user-tool"):
            r.errors.append(f"log {seq}: archive by {actor}")
        if actor == "program":
            wrapup_blocks.setdefault("_archived", {})[e["id"]] = seq
    elif op == "night":
        for bid, aseq in wrapup_blocks.pop("_archived", {}).items():
            r.errors.append(f"log {aseq}: {bid} went to level 7 with no recalled copy placed that night")
        for bid in wrapup_blocks.pop("_recalled", {}):
            m = st.mems.get(bid)
            if m and not m.sealed and len(m.insts) > 1:
                try:
                    live, old = store.block(m.latest.obj), store.block(m.insts[-2].obj)
                except SealedError:
                    continue
                if (live.text, live.source) != (old.text, old.source):
                    r.errors.append(f"{bid}: the recalled copy placed on {e.get('date')} does not match its "
                                    "original's text and citations")
    elif op == "version":
        m = st.mems.get(e["id"])
        if m is None:
            raise StoreError(f"version of unknown block {e['id']}")
        n = e.get("inst", len(m.insts))
        inst = m.insts[n - 1]
        change = e.get("change")
        try:
            old, new = store.block(e["old"]), store.block(e["new"])
        except SealedError:
            return
        diff = diff_fields(old, new)
        if "id" in diff:
            r.errors.append(f"log {seq}: {e['id']} changed its ID")
        if change in ("correct", "public") and is_task_cite(e.get("cite")):
            r.errors.append(f"log {seq}: the task list is cited only to close a plan as done or dropped")
        if change == "correct":
            r.errors += [f"log {seq}: {x}" for x in correction_errors(old, new)]
            if actor == "memory-session":
                if inst.level not in config.JUDGED_LEVELS:
                    r.errors.append(f"log {seq}: the memory session corrects only on levels 1 to 3")
                _need_user_cite(store, e, r, "a correction")
            elif actor != "user-tool":
                r.errors.append(f"log {seq}: corrections come from the memory session or the user's tool")
            return
        allowed = ALLOWED_CHANGES.get(change)
        if allowed is None:
            r.errors.append(f"log {seq}: unknown change {change!r}")
            return
        if diff - allowed:
            r.errors.append(f"log {seq}: a {change} change may not touch {', '.join(sorted(diff - allowed))}")
        if change == "pause":
            if actor != "program" or (inst.level < 4):
                r.errors.append(f"log {seq}: only the program pauses, and only from level 4 down")
            if new.status != "paused":
                r.errors.append(f"log {seq}: a pause sets Status to paused")
        elif change == "sync":
            if actor != "program" or inst.level not in config.JUDGED_LEVELS:
                r.errors.append(f"log {seq}: a recalled copy is synced by the program on levels 1 to 3")
            older = m.insts[-2] if len(m.insts) > 1 else None
            if older is None:
                r.errors.append(f"log {seq}: sync on a block that was never recalled")
            else:
                ob = store.block(older.obj)
                if (new.text, new.source) != (ob.text, ob.source):
                    r.errors.append(f"log {seq}: sync must take the original's text and citations")
        elif change in ("reopen", "recall"):
            if actor != "program" or inst.level not in config.JUDGED_LEVELS:
                r.errors.append(f"log {seq}: a recalled copy is reopened by the program on levels 1 to 3")
        elif change == "public":
            if actor == "memory-session":
                _need_user_cite(store, e, r, "a change to Public")
            elif actor != "user-tool":
                r.errors.append(f"log {seq}: Public changes only when the user says so")
        else:
            if actor != "memory-session":
                r.errors.append(f"log {seq}: {change} changes are made by the memory session")
            if is_task_cite(e.get("cite")) and (change != "status" or new.kind != "plan"
                                               or new.status not in ("done", "dropped")):
                r.errors.append(f"log {seq}: the task list is cited only to close a plan as done or dropped")
            if inst.level not in config.JUDGED_LEVELS:
                r.errors.append(f"log {seq}: status and links change only on levels 1 to 3")
    elif op in ("seal", "unseal"):
        if actor != "user-tool":
            r.errors.append(f"log {seq}: only the user's tool seals or unseals")
    elif op == "unskip":
        if actor != "user-tool":
            r.errors.append(f"log {seq}: only the user's tool undoes a skip")
        if not str(e.get("reason", "")).strip():
            r.errors.append(f"log {seq}: an undone skip is logged with its reason")
    elif op == "area":
        if actor not in ("memory-session", "user-tool"):
            r.errors.append(f"log {seq}: only the memory session adds an area")
        if not e.get("block"):
            r.errors.append(f"log {seq}: a new area is logged with the block that called for it")


def cited_entries(records: Records, cite: str | None) -> tuple[list, str | None]:
    """The entries a night plan's cite names, written like a Source line
    ('<session> [e012, e015-e016]'), and why not if it can't be used."""
    try:
        pairs = parse_source(cite or "")
    except BlockError:
        return [], f"{cite!r} is not understood (write it like a Source line: <session> [e012, e015-e016])"
    out = []
    for sid, eid in pairs:
        entry = records.entry(sid, eid)
        if entry is None:
            return [], f"{sid} [{eid}] does not exist"
        out.append(entry)
    return out, None


def _need_user_cite(store: Store, e: dict, r: Report, what: str) -> None:
    cite = e.get("cite") or ""
    if not cite.strip():
        r.errors.append(f"log {e.get('seq')}: {what} by the memory session must cite the user's line asking for it")
        return
    entries, why = cited_entries(store.records, cite)
    if why or not any(x.kind == "user" for x in entries):
        r.errors.append(f"log {e.get('seq')}: {what} cites {cite}, which is not one of the user's lines")
