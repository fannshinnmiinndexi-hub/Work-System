"""Milestones: the turning points on the threads of the user's life, built from memory blocks
(see docs/MILESTONES.md). They read memory and never change it.

Thread files live in milestones/ beside the store: <thread>.md, suggestions/<date>.md from
"wrap up", log.jsonl (every saved change) and history/<hash>.md (every version ever logged).
Pointing at a block is not a use; nothing here writes to the memory log.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from .blocks import BLOCK_ID_RE, split_list
from .store import Store
from .textutil import QuoteError, days_between, extract_quotes, is_date, normalize_newlines, sha256, today
from . import fsutil

HEAD_RE = re.compile(r"^## (\S+) — (.+?)\s*$")
FIELD_RE = re.compile(r"^(Steps|Thread|Why|Status): ?(.*)$")
SUGGESTION_STATUS = ("suggested", "added", "declined")


class MilestoneError(RuntimeError):
    pass


@dataclass
class Milestone:
    date: str
    title: str
    steps: list[str]
    text: str
    line: int
    fields: dict[str, str] = field(default_factory=dict)
    statuses: int = 0  # how many Status lines it has: the first counts, and more than one is a mistake


@dataclass
class Thread:
    name: str
    about: str
    milestones: list[Milestone]


# where they are ---------------------------------------------------------------------------


def home(store: Store) -> Path:
    return store.root.parent / "milestones"


def thread_files(store: Store) -> list[Path]:
    d = home(store)
    return sorted(d.glob("*.md")) if d.is_dir() else []


def suggestion_files(store: Store) -> list[Path]:
    d = home(store) / "suggestions"
    return sorted(d.glob("*.md")) if d.is_dir() else []


def slug(name: str) -> str:
    s = re.sub(r"[^\w]+", "-", name.strip().lower(), flags=re.UNICODE).strip("-_")
    if not s:
        raise MilestoneError("a thread needs a name")
    return s


def resolve(store: Store, which: str) -> Path:
    """A thread file by its name, its slug or a path (a suggestions file too)."""
    p = Path(which)
    if p.suffix == ".md" and p.exists():
        return p
    d = home(store)
    for cand in (d / f"{which}.md", d / f"{slug(which)}.md", d / "suggestions" / f"{which}.md"):
        if cand.exists():
            return cand
    for f in thread_files(store):
        try:
            if parse(f.read_text(encoding="utf-8")).name.lower() == which.strip().lower():
                return f
        except MilestoneError:
            continue
    raise MilestoneError(f"no thread {which!r} (mem milestones list shows them)")


# the form --------------------------------------------------------------------------------


def parse(text: str, suggestions: bool = False) -> Thread:
    lines = normalize_newlines(text).split("\n")
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    if i >= len(lines) or not lines[i].startswith("# "):
        raise MilestoneError("line 1: a thread file starts with '# <thread name>'")
    name = lines[i][2:].strip()
    i += 1
    about: list[str] = []
    while i < len(lines) and not lines[i].startswith("## "):
        about.append(lines[i])
        i += 1
    out: list[Milestone] = []
    while i < len(lines):
        h = HEAD_RE.match(lines[i])
        if not h:
            raise MilestoneError(f"line {i + 1}: a milestone starts with '## YYYY-MM-DD — <title>'")
        start = i + 1
        i += 1
        fields: dict[str, str] = {}
        body: list[str] = []
        statuses = 0
        while i < len(lines) and not lines[i].startswith("## "):
            f = FIELD_RE.match(lines[i])
            if f and (not body or (suggestions and f.group(1) in ("Why", "Status"))):
                if f.group(1) == "Status":
                    statuses += 1
                if f.group(1) != "Status" or statuses == 1:
                    fields[f.group(1)] = f.group(2).strip()
            else:
                body.append(lines[i])
            i += 1
        out.append(Milestone(h.group(1), h.group(2), split_list(fields.get("Steps", "")),
                             "\n".join(body).strip(), start, fields, statuses))
    return Thread(name, "\n".join(about).strip(), out)


def check(store: Store, text: str, suggestions: bool = False) -> tuple[Thread | None, list[str], list[str]]:
    """(thread, errors, notices). Errors refuse a save; notices are said and let it through."""
    try:
        th = parse(text, suggestions)
    except MilestoneError as e:
        return None, [str(e)], []
    errors, notices = [], []
    if not th.name:
        errors.append("the thread has no name")
    st = store.state()
    for m in th.milestones:
        where = f"line {m.line} ({m.title})"
        if not is_date(m.date):
            errors.append(f"{where}: {m.date!r} is not a date (YYYY-MM-DD)")
        if not m.steps:
            errors.append(f"{where}: a milestone needs at least one step (Steps: <block IDs>)")
        if suggestions:
            if not m.fields.get("Thread"):
                errors.append(f"{where}: a suggestion names its thread (Thread: …)")
            if m.fields.get("Status", "suggested").lower() not in SUGGESTION_STATUS:
                errors.append(f"{where}: Status is suggested, added or declined")
            if m.statuses > 1:
                errors.append(f"{where}: {m.statuses} Status: lines; a suggestion has one")
        step_quotes: list[str] = []
        sealed = False
        for sid in m.steps:
            if not BLOCK_ID_RE.match(sid):
                errors.append(f"{where}: {sid!r} is not a block ID")
                continue
            mem = st.mems.get(sid)
            if mem is None:
                errors.append(f"{where}: there is no block {sid}")
                continue
            if mem.sealed:
                sealed = True
                continue
            b = store.live_block(sid, st)
            try:
                step_quotes += b.quotes() + b.terms()
            except QuoteError:
                pass
        try:
            quotes = extract_quotes(m.text)
        except QuoteError as e:
            errors.append(f"{where}: {e}")
            quotes = []
        for q in quotes:
            if not any(q in sq for sq in step_quotes):
                msg = f"{where}: 「{q}」 is not found word for word in any of its steps"
                (notices if sealed else errors).append(msg + (" (a sealed step can't be checked)" if sealed else ""))
        if m.date and is_date(m.date) and m.date > today():
            notices.append(f"{where}: its date is in the future")
    dates = [m.date for m in th.milestones if is_date(m.date)]
    if not suggestions and dates != sorted(dates):
        notices.append("the milestones are not in date order; the chain follows their dates")
    return th, errors, notices


# saving and the log ----------------------------------------------------------------------


def _log_path(store: Store) -> Path:
    return home(store) / "log.jsonl"


def log_entries(store: Store) -> list[dict]:
    p = _log_path(store)
    if not p.exists():
        return []
    return [json.loads(ln) for ln in p.read_text(encoding="utf-8").splitlines() if ln.strip()]


def _keep(store: Store, text: str) -> str:
    h = sha256(text)
    p = home(store) / "history" / f"{h}.md"
    if not p.exists():
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8", newline="\n")
    return h


def _last_hash(store: Store, rel: str) -> str | None:
    last = None
    for e in log_entries(store):
        if e.get("file") == rel:
            last = e.get("after")
    return last


def _log(store: Store, rel: str, before: str | None, after: str | None, by: str, reason: str, op: str) -> None:
    entry = {"time": dt.datetime.now().isoformat(timespec="seconds"), "op": op, "file": rel,
             "by": by, "reason": reason, "before": before, "after": after}
    p = _log_path(store)
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def _rel(store: Store, path: Path) -> str:
    return path.resolve().relative_to(home(store).resolve()).as_posix()


def save(store: Store, path: Path, text: str, by: str, reason: str = "") -> list[str]:
    """Check, keep the old version, write, log. Returns the notices; raises on errors."""
    text = normalize_newlines(text).rstrip("\n") + "\n"
    sugg = path.parent.name == "suggestions"
    _, errors, notices = check(store, text, suggestions=sugg)
    if errors:
        raise MilestoneError("not saved:\n- " + "\n- ".join(errors))
    path.parent.mkdir(parents=True, exist_ok=True)
    rel = _rel(store, path)
    old = path.read_text(encoding="utf-8") if path.exists() else None
    if old == text:
        return notices + ["nothing changed"]
    before = _keep(store, old) if old is not None else None
    if old is not None and _last_hash(store, rel) != before:
        _log(store, rel, _last_hash(store, rel), before, "outside the program", "found changed before this save", "found")
    path.write_text(text, encoding="utf-8", newline="\n")
    _log(store, rel, before, _keep(store, text), by, reason, "new" if old is None else "edit")
    return notices


def new_thread(store: Store, name: str, about: str = "", by: str = "user") -> Path:
    path = home(store) / f"{slug(name)}.md"
    if path.exists():
        raise MilestoneError(f"there is already a thread file {path.name}")
    save(store, path, f"# {name.strip()}\n" + (f"\n{about.strip()}\n" if about.strip() else ""), by, "new thread")
    return path


def sync(store: Store, by: str = "outside the program") -> list[str]:
    """Log thread and suggestion files changed outside the program (an agent's edit, say), keeping the new version."""
    out = []
    for p in thread_files(store) + suggestion_files(store):
        rel = _rel(store, p)
        text = p.read_text(encoding="utf-8")
        h = sha256(text)
        last = _last_hash(store, rel)
        if h != last:
            _keep(store, text)
            _log(store, rel, last, h, by, "changed outside the program", "found" if last else "new")
            out.append(rel)
    return out


def check_all(store: Store) -> list[str]:
    """Every thread and suggestion file checked; problems as lines."""
    out = []
    for p in thread_files(store) + suggestion_files(store):
        _, errors, notices = check(store, p.read_text(encoding="utf-8"), p.parent.name == "suggestions")
        out += [f"{_rel(store, p)}: {e}" for e in errors] + [f"{_rel(store, p)} (notice): {n}" for n in notices]
    return out


# deleting (the user's alone) ------------------------------------------------------------------


def _without(text: str, date: str, title: str) -> str:
    """The text with one milestone's section taken out, from its heading to the next one."""
    lines = normalize_newlines(text).split("\n")
    out, skipping = [], False
    for ln in lines:
        h = HEAD_RE.match(ln)
        if h:
            skipping = (h.group(1), h.group(2)) == (date, title)
        if not skipping:
            out.append(ln)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).rstrip("\n") + "\n"


def _rewrite_log(store: Store, entries: list[dict]) -> None:
    p = _log_path(store)
    tmp = p.with_suffix(".tmp")
    tmp.write_text("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in entries), encoding="utf-8", newline="\n")
    fsutil.replace(tmp, p)


def _unlink_unused(store: Store, hashes: set[str], entries: list[dict]) -> int:
    used = {h for e in entries for h in (e.get("before"), e.get("after")) if h}
    n = 0
    for h in hashes - used:
        f = home(store) / "history" / f"{h}.md"
        if f.exists():
            f.unlink()
            n += 1
    return n


def delete_milestone(store: Store, path: Path, date: str, title: str, reason: str = "") -> int:
    """Take one milestone out of its thread for good: out of the file and out of every kept
    version of it, so it never comes back. The log keeps only that a milestone of that date was
    deleted. Returns how many earlier versions were rewritten."""
    path = Path(path)
    text = path.read_text(encoding="utf-8")
    th = parse(text, path.parent.name == "suggestions")
    if not any((m.date, m.title) == (date, title) for m in th.milestones):
        raise MilestoneError(f"no milestone {date} — {title} in {path.name}")
    rel = _rel(store, path)
    sync(store)
    entries = log_entries(store)
    mapping: dict[str, str] = {}
    for e in entries:
        if e.get("file") != rel:
            continue
        for h in (e.get("before"), e.get("after")):
            if not h or h in mapping:
                continue
            f = home(store) / "history" / f"{h}.md"
            if not f.exists():
                continue
            old = f.read_text(encoding="utf-8")
            new = _without(old, date, title)
            mapping[h] = _keep(store, new) if new != old else h
    changed = {h for h, n in mapping.items() if n != h}
    for e in entries:
        if e.get("file") == rel:
            for k in ("before", "after"):
                if e.get(k) in mapping:
                    e[k] = mapping[e[k]]
    new_text = _without(text, date, title)
    path.write_text(new_text, encoding="utf-8", newline="\n")
    last = next((e["after"] for e in reversed(entries) if e.get("file") == rel and e.get("after")), None)
    entries.append({"time": dt.datetime.now().isoformat(timespec="seconds"), "op": "delete", "file": rel,
                    "by": "user", "reason": reason, "what": f"a milestone of {date}", "before": last,
                    "after": _keep(store, new_text)})
    _rewrite_log(store, entries)
    _unlink_unused(store, changed, entries)
    return len(changed)


def delete_thread(store: Store, path: Path, reason: str = "") -> int:
    """Remove a whole thread file (or a suggestions file) for good, with every kept version of it.
    The log keeps that the file was deleted, and no text. Returns how many versions were removed."""
    path = Path(path)
    if not path.exists():
        raise MilestoneError(f"no file {path.name}")
    rel = _rel(store, path)
    entries = log_entries(store)
    hashes = {h for e in entries if e.get("file") == rel for h in (e.get("before"), e.get("after")) if h}
    for e in entries:
        if e.get("file") == rel:
            e["before"] = e["after"] = None
            e["reason"] = ""
    entries.append({"time": dt.datetime.now().isoformat(timespec="seconds"), "op": "delete", "file": rel,
                    "by": "user", "reason": reason, "what": "the whole file", "before": None, "after": None})
    path.unlink()
    _rewrite_log(store, entries)
    return _unlink_unused(store, hashes, entries)


# measures --------------------------------------------------------------------------------


def measures(store: Store, th: Thread, words=None) -> list[dict]:
    """For each milestone: recalls, recall days, road, afterlife, words still in use, depth, pace."""
    st = store.state()
    out = []
    prev = None
    for m in th.milestones:
        recalls: list[str] = []
        levels: list[str] = []
        first = None
        blocks = []
        sealed = 0
        for sid in m.steps:
            mem = st.mems.get(sid)
            if mem is None or mem.latest is None:
                levels.append("?")
                continue
            if mem.sealed:
                sealed += 1
                levels.append("sealed")
                continue
            levels.append(str(mem.latest.level))
            recalls += [u["date"] for u in mem.uses if u["kind"] == "recall"]
            b = store.live_block(sid, st)
            blocks.append(b)
            if is_date(b.date or "") and (first is None or b.date < first):
                first = b.date
        ok = is_date(m.date)
        after = [d for d in recalls if ok and d >= m.date]
        r = {
            "recalls": len(recalls),
            "recall_days": len(set(recalls)),
            "road": days_between(first, m.date) if first and ok else None,
            "road_from": first,
            "afterlife": days_between(m.date, max(after)) if after else None,
            "last_recall": max(recalls) if recalls else None,
            "depth": levels,
            "pace": days_between(prev, m.date) if prev and ok else None,
            "sealed": sealed,
            "words": None,
        }
        if words is not None and blocks:
            ws: set[str] = set()
            for b in blocks:
                ws |= words.user_words(b)
            total = sum(max(0.0, words.weight(w)) for w in ws)
            if total > 0:
                r["words"] = sum(max(0.0, words.weight(w)) for w in ws if w in words.recent) / total
        out.append(r)
        if ok:
            prev = m.date
    return out


_word_stats: dict = {}


def word_stats_key(store: Store):
    files = tuple((p.name, s.st_mtime_ns, s.st_size) for p in sorted(store.records.dir.glob("*.jsonl")) for s in [p.stat()])
    return (str(store.root), today(), json.dumps(store.cfg, sort_keys=True, default=str), files)


def word_stats(store: Store, key=None):
    """The user's words for the measures, kept while nothing they come from changes (the session
    records, the day, the settings): reading every record again for each thread shown was slow."""
    try:
        from .words import WordStats

        key = word_stats_key(store) if key is None else key
        hit = _word_stats.get("last")
        if hit and hit[0] == key:
            return hit[1]
        ws = WordStats(store, key[1])
        _word_stats["last"] = (key, ws)
        return ws
    except Exception:  # no records, or no segmenter: the measure is left out
        return None


def _days(n: int | None) -> str:
    return "—" if n is None else (f"{n} day" if n == 1 else f"{n} days")


def measure_line(r: dict) -> str:
    parts = [f"recalls {r['recalls']} on {r['recall_days']} day{'s' if r['recall_days'] != 1 else ''}",
             f"road {_days(r['road'])}" + (f" (from {r['road_from']})" if r["road_from"] else ""),
             f"afterlife {_days(r['afterlife'])}" + (f" (to {r['last_recall']})" if r["afterlife"] is not None else ""),
             "words still in use " + ("—" if r["words"] is None else f"{r['words']:.0%}"),
             "depth " + ", ".join(f"L{x}" if x.isdigit() else x for x in r["depth"]),
             f"pace {_days(r['pace'])}" if r["pace"] is not None else "pace — (first on the thread)"]
    return " · ".join(parts)


def show(store: Store, path: Path, with_words: bool = True) -> str:
    """The thread as Markdown, each milestone with its measures under it."""
    text = path.read_text(encoding="utf-8")
    return render_thread(store, text, path.parent.name == "suggestions", word_stats(store) if with_words else None)[0]


def render_thread(store: Store, text: str, suggestions: bool, words):
    th, errors, _ = check(store, text, suggestions)
    if th is None:
        return text + "\n\n---\n**This file doesn't read as a thread:** " + "; ".join(errors), None
    ms = measures(store, th, words)
    out = [f"# {th.name}"] + ([th.about] if th.about else [])
    for m, r in zip(th.milestones, ms):
        head = f"## {m.date} — {m.title}"
        extra = [f"{k}: {v}" for k, v in m.fields.items() if k != "Steps"]
        out += [head, f"Steps: {', '.join(m.steps)}", *extra, m.text, f"*{measure_line(r)}*"]
    if not th.milestones:
        out.append("*No milestones on this thread yet.*")
    if errors:
        out.append("---\n**Problems:** " + "; ".join(errors))
    return "\n\n".join(x for x in out if x) + "\n", th


def listing(store: Store, dates: set[str] | None = None) -> list[dict]:
    rows = []
    for p in thread_files(store):
        try:
            text = p.read_text(encoding="utf-8")
            if dates is not None and not any(line.startswith("## ") and line[3:13] in dates for line in text.splitlines()):
                continue
            th = parse(text)
            rows.append({"file": p, "name": th.name, "count": len(th.milestones),
                         "last": max((m.date for m in th.milestones), default=""),
                         "milestones": [{"date": m.date, "title": m.title} for m in th.milestones
                                        if dates is None or m.date in dates]})
        except MilestoneError as e:
            rows.append({"file": p, "name": p.stem, "count": 0, "last": "", "error": str(e)})
    return rows


# the command line (mem and memtool share it) -------------------------------------------------


def cli(store: Store, action: str, value: str | None, by: str, about: str = "", milestone: str | None = None,
        yes: bool = False, reason: str = "") -> int:
    """list · show <thread> · check · new <name> · log · delete <thread> [--milestone D]. Returns an exit code."""
    try:
        if action == "delete":
            if by != "user":
                raise MilestoneError("deleting is the user's alone (memtool milestones delete, or the app)")
            if not value:
                raise MilestoneError("delete needs a thread, e.g. memtool milestones delete learning-the-guzheng")
            path = resolve(store, value)
            if milestone:
                th = parse(path.read_text(encoding="utf-8"), path.parent.name == "suggestions")
                hits = [m for m in th.milestones if milestone in (m.date, f"{m.date} — {m.title}", m.title)]
                if len(hits) != 1:
                    raise MilestoneError(f"{len(hits)} milestones match {milestone!r}; give its date and title "
                                         "as 'YYYY-MM-DD — title'")
                m = hits[0]
                what = f"the milestone {m.date} — {m.title} from {path.name}"
            else:
                what = f"the whole thread {path.name}, with all its milestones"
            if not yes and input(f"Delete {what} for good? Every kept version loses it too; it can't be undone. [y/N] "
                                 ).strip().lower() != "y":
                print("Nothing deleted.")
                return 1
            n = delete_milestone(store, path, m.date, m.title, reason) if milestone else delete_thread(store, path, reason)
            print(f"Deleted {what}" + (f"; {n} earlier version{'s' if n != 1 else ''} rewritten." if milestone
                                         else f"; {n} kept version{'s' if n != 1 else ''} removed."))
            return 0
        if action == "list":
            rows = listing(store)
            for r in rows:
                print(f"{r['file'].stem}: {r['name']}, {r['count']} milestone{'s' if r['count'] != 1 else ''}"
                      + (f", latest {r['last']}" if r["last"] else "") + (f" (doesn't read: {r['error']})" if r.get("error") else ""))
            for p in suggestion_files(store):
                print(f"suggestions/{p.name}")
            if not rows:
                print("No threads yet.")
        elif action == "show":
            if not value:
                raise MilestoneError("show needs a thread, e.g. mem milestones show learning-the-guzheng")
            print(show(store, resolve(store, value)))
        elif action == "new":
            if not value:
                raise MilestoneError("new needs the thread's name")
            print(f"Made {new_thread(store, value, about, by).name}.")
        elif action == "log":
            for e in log_entries(store):
                print(f"{e['time']} {e['op']:<6} {e['file']} by {e['by']}" + (f" ({e['what']})" if e.get("what") else "")
                      + (f": {e['reason']}" if e.get("reason") else ""))
        else:
            found = sync(store, by if by != "agent" else "outside the program")
            for f in found:
                print(f"logged a change made outside the program: {f}")
            problems = check_all(store)
            for line in problems:
                print("-", line)
            if not problems:
                print("All milestone files hold.")
            return 1 if any("(notice)" not in x for x in problems) else 0
    except MilestoneError as e:
        print(str(e), file=__import__("sys").stderr)
        return 1
    return 0
