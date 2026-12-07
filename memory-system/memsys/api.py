"""The Dreaming app's JSON API: one handler per thing the app does, each calling the same function
as memtool's commands, so every check, lock and log entry stays the same. The page holds no memory logic."""

from __future__ import annotations

import datetime as dt
import threading
from pathlib import Path

from . import config


class ApiError(Exception):
    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.status = status


_stores: dict = {}
_stores_lock = threading.Lock()


def _store(ctx):
    """The store, kept between calls: opening it afresh for each one replayed the whole log every
    time (the state is cached per Store), which made each view slow on a long history. A kept store
    replays only when the log changes, and is opened again when config.json does. When the log has
    changed, its parsed blocks are dropped too, so a block sealed since is not read from memory."""
    from . import config
    from .store import Store

    root = config.store_root(ctx.store_path)
    try:
        c = (root / "config.json").stat()
        ckey = (c.st_size, c.st_mtime_ns)
    except OSError:
        ckey = None
    key = (str(root), ckey)
    with _stores_lock:
        kept = _stores.get(key)
    if kept is not None:
        s, seen = kept
        try:
            st = s.log.path.stat()
            now = (st.st_size, st.st_mtime_ns)
            if now != seen:
                s._blocks.clear()
                s._tokens.clear()
                with _stores_lock:
                    _stores[key] = (s, now)
            s.check_pending_seal()
            if s.views_ready.exists():
                return s
        except OSError:
            pass
    s = Store(ctx.store_path)
    st = s.log.path.stat()
    with _stores_lock:
        _stores.clear()
        _stores[key] = (s, (st.st_size, st.st_mtime_ns))
    return s


def _need(body: dict, key: str, what: str | None = None) -> str:
    v = str(body.get(key) or "").strip()
    if not v:
        raise ApiError(what or f"{key} is needed")
    return v


def _row(store, inst) -> dict:
    try:
        text = store.text(inst.obj)
        b = store.block(inst.obj, text=text)
        return {"id": inst.id, "date": b.date, "title": b.title, "kind": b.kind, "status": b.status or "",
                "area": b.area or "", "tokens": store.tokens(inst.obj, text=text), "level": inst.level}
    except Exception:  # noqa: BLE001 - an unreadable block still shows, so it can be found and fixed
        return {"id": inst.id, "date": "", "title": inst.id, "kind": "?", "status": "", "area": "", "tokens": 0,
                "level": inst.level}


# status and levels ---------------------------------------------------------------------------

def _storage_bar(store, level, insts):
    return {"level": level, "size": sum(store.tokens(i.obj) for i in insts),
            "limit": config.LEVEL_SIZES[level], "count": len({i.id for i in insts})}


def status(ctx, q, body):
    from .fixes import all_fixes

    store = _store(ctx)
    st = store.state()
    last = st.nights[-1] if st.nights else None
    summary = {"name": ctx.repo.parent.name, "waiting": len(st.pending_wrapups()),
               "last": {"date": last["date"], "status": last["status"]} if last else None,
               "dry_run": bool(store.cfg["night"]["dry_run"]), "loose_ends": len(st.loose_ends),
               "fixes": len(all_fixes(store, "open"))}
    if q.get("summary") == "1":
        return summary

    from .maintain import describe_revert
    from .store import reverts_in_force

    rolled = reverts_in_force(store.log.entries())
    bars = [_storage_bar(store, lv, st.level_insts(lv)) for lv in range(1, 8)]
    return {**summary, "rolled": describe_revert(rolled[-1]) if rolled else None, "bars": bars}


def _recall_chance(st, bid: str, on: str) -> float | None:
    """R today (formula 1, with the block's S from its uses), as the night uses it; None without uses."""
    from .model import need

    m = st.mems.get(bid)
    if not m or not m.uses:
        return None
    try:
        return round(need(m.uses, on, st.settings)["R"], 4)
    except Exception:  # noqa: BLE001 - a block whose history can't be read still lists, without R
        return None


def level(ctx, q, body):
    from .textutil import today

    store = _store(ctx)
    n = int(q.get("n", "1"))
    if n not in range(1, 8):
        raise ApiError("levels are 1 to 7")
    st, on = store.state(), today()
    seen, rows = set(), []
    insts = st.level_insts(n)
    for inst in insts:
        if inst.id in seen:  # the archive keeps older copies under one ID; show the newest
            continue
        seen.add(inst.id)
        rows.append({**_row(store, inst), "R": _recall_chance(st, inst.id, on)})
    result = {"rows": rows}
    if q.get("storage") == "1":
        # Level 7 also counts older copies; its list shows only the newest per ID.
        result["bar"] = _storage_bar(store, n, insts)
    return result


def fading(ctx, q, body):
    """Tonight needs five titles, not every block's content or token count."""
    from .textutil import today

    store = _store(ctx)
    st, on = store.state(), today()
    candidates = []
    for n in (1, 2, 3):
        seen = set()
        for inst in st.level_insts(n):
            if inst.id in seen:
                continue
            seen.add(inst.id)
            r = _recall_chance(st, inst.id, on)
            if r is not None:
                candidates.append((r, inst))
    rows = []
    for r, inst in sorted(candidates, key=lambda x: x[0])[:5]:
        try:
            title = store.block(inst.obj).title
        except Exception:  # unopenable blocks still appear by ID, as on Levels
            title = inst.id
        rows.append({"id": inst.id, "title": title, "level": inst.level, "R": r})
    return {"rows": rows}


# blocks ----------------------------------------------------------------------------------------


def block(ctx, q, body):
    from .blocks import parse_block

    store = _store(ctx)
    bid = _need(q, "id")
    m = store.state().mems.get(bid)
    if not m:
        raise ApiError(f"No block {bid}.", 404)
    if m.sealed:
        return {"id": bid, "sealed": True, "level": m.latest.level if m.latest else None}
    copies = []
    for i in reversed(m.insts):
        text = store.text(i.obj)
        try:
            b = parse_block(text)
            parsed = {"date": b.date, "title": b.title, "tags": [[k, v] for k, v in b.tags()], "text": b.text,
                      "source": b.source}
        except Exception:  # noqa: BLE001
            parsed = None
        copies.append({"live": i is m.latest, "level": i.level, "raw": text, "block": parsed})
    live = copies[0]["block"] if copies else None
    public = bool(live) and any(k == "Public" and v.lower() == "yes" for k, v in live["tags"])
    return {"id": bid, "sealed": False, "level": m.latest.level, "copies": copies, "public": public,
            "uses": [{"date": u["date"], "kind": u["kind"]} for u in m.uses]}


def block_history(ctx, q, body):
    from .usertool import log_lines

    return {"lines": log_lines(_store(ctx), _need(q, "id"))}


def block_correct(ctx, q, body):
    from .usertool import ToolError, correct

    reason = _need(body, "reason", "Say why; the reason is kept in the log.")
    try:
        r = correct(_store(ctx), _need(body, "id"), body.get("text", ""), reason)
    except ToolError as e:
        raise ApiError(str(e))
    return {"notices": r.notices}


def block_public(ctx, q, body):
    from .usertool import ToolError, set_public

    try:
        set_public(_store(ctx), _need(body, "id"), bool(body.get("public")), body.get("reason", ""))
    except ToolError as e:
        raise ApiError(str(e))
    return {}


def block_seal(ctx, q, body):
    from . import seal

    store = _store(ctx)
    bid = _need(body, "id")
    p1, p2 = body.get("p1") or "", body.get("p2")
    try:
        if not seal.is_set_up(store):
            if not p1 or p1 != p2:
                raise ApiError("The two passphrases didn't match.")
            seal.set_up(store, p1)
        f = seal.unlock(store, p1)
        seal.seal(store, bid, f, body.get("reason", ""))
    except ApiError:
        raise
    except Exception as e:  # noqa: BLE001 - a wrong passphrase, or a block that can't be sealed yet
        raise ApiError(f"Not sealed: {e}")
    return {}


def seal_state(ctx, q, body):
    from . import seal

    return {"set_up": seal.is_set_up(_store(ctx))}


# search and log ----------------------------------------------------------------------------------


def search(ctx, q, body):
    return _search(ctx, q)


def search_keywords(ctx, q, body):
    """A first pass for the UI that neither loads a model nor writes the shared index."""
    return _search(ctx, q, keywords=True)


def _search(ctx, q, *, keywords=False):
    from .search import Index, hybrid_search

    store = _store(ctx)
    listv = lambda k: [x.strip() for x in (q.get(k) or "").split(",") if x.strip()]  # noqa: E731
    filters = {k: v for k, v in {"kind": q.get("kind"), "people": listv("people"), "topics": listv("topics"),
                                 "area": q.get("area"), "since": q.get("since"), "until": q.get("until")}.items() if v}
    lv = int(q.get("level") or 0)
    seen, rows = set(), []
    index = Index(store, meaning=not keywords)
    st = store.state()
    for level_ in ([lv] if lv else range(1, 8)):
        hits, _, _ = hybrid_search(store, level_, q.get("q", ""), filters, 1, index, st, save=False)
        for h in hits:
            if keywords and q.get("q") and not h.score:
                continue
            if h.doc.inst.id in seen:
                continue
            seen.add(h.doc.inst.id)
            rows.append(_row(store, h.doc.inst))
    if keywords:
        index.validate()
    else:
        index.save()  # also checks that sealing didn't invalidate this query's index
    return {"rows": rows}


def log(ctx, q, body):
    from .usertool import log_lines

    bid, since = q.get("id") or None, q.get("since") or None
    return {"lines": log_lines(_store(ctx), bid, since, None if (bid or since) else 300)}


# dreams --------------------------------------------------------------------------------------------


def _dream_opening(d, key):
    try:
        return (d / f"{key}.md").read_text(encoding="utf-8").strip()[:300]
    except OSError:
        return ""


def _dream_order(key):
    # A night's -10 follows -9; the unsuffixed key comes first.
    suffix = key[11:]
    return key[:10], int(suffix) if suffix.isdigit() else 1


def dreams(ctx, q, body):
    from . import dream

    store = _store(ctx)
    c = store.cfg["dream"]
    entries = dream.log_entries(store)
    rows = dream.dreams(store, entries)
    strengths = dream.strengths(store, (d["key"] for d in rows), entries=entries)
    directory = dream.dreams_dir(store)
    rows = [{"key": d["key"], "tokens": d["tokens"], "strength": strengths[d["key"]], "opening": _dream_opening(directory, d["key"])}
            for d in reversed(rows)]
    return {"on": bool(c["on"]), "budget": c["budget"], "rows": rows}


def dream_show(ctx, q, body):
    from . import dream

    store = _store(ctx)
    key = _need(q, "key")
    entries = dream.log_entries(store)
    rows = dream.dreams(store, entries)
    try:
        text = dream.show(store, key, rows=rows)
    except dream.DreamError as e:
        raise ApiError(str(e), 404)
    p = dream.dreams_dir(store) / f"{key}.sources.md"
    result = {"text": text, "sources": p.read_text(encoding="utf-8") if p.exists() else ""}
    if q.get("navigation") == "1":
        keys = sorted((d["key"] for d in rows), key=_dream_order)
        i = keys.index(key)
        result["navigation"] = {"strength": dream.strengths(store, [key], entries=entries)[key],
                                "prev": keys[i - 1] if i else None,
                                "next": keys[i + 1] if i + 1 < len(keys) else None}
    return result


def dream_delete(ctx, q, body):
    from . import dream

    try:
        dream.delete(_store(ctx), _need(body, "key"))
    except dream.DreamError as e:
        raise ApiError(str(e))
    return {}


def _set_cfg(ctx, section: str, key: str, value) -> None:
    store = _store(ctx)
    cfg = config.load_config(store.root)
    cfg.setdefault(section, {})[key] = value
    config.save_config(store.root, cfg)


def dream_settings(ctx, q, body):
    if "on" in body:
        _set_cfg(ctx, "dream", "on", bool(body["on"]))
    if "budget" in body:
        try:
            b = int(body["budget"])
        except (TypeError, ValueError):
            raise ApiError("The budget is a number of tokens.")
        _set_cfg(ctx, "dream", "budget", max(0, b))
    return dreams(ctx, q, {})


# profile and diary (read-only) --------------------------------------------------------------------


def _area_dir(ctx, area: str) -> Path:
    if area == "profile":
        return ctx.repo / "profile"
    if area == "diary":
        return ctx.repo / "diary"
    raise ApiError("no such folder")


def files(ctx, q, body):
    area = q.get("area", "")
    d = _area_dir(ctx, area)
    if not d.is_dir():
        return {"files": [], "missing": True}
    if area == "profile":
        from .suggestions import waiting_files

        waiting = waiting_files(ctx.repo)
        # A suggestions file stays in the list only while something in it waits for her.
        fs = [p for p in d.rglob("*.md") if "people" not in p.relative_to(d).parts[:1]
              and ".history" not in p.relative_to(d).parts
              and (p.parent != d / "suggestions" or f"profile/{p.name}" in waiting)]
        fs.sort(key=lambda p: (p.parent.name == "suggestions", p.name != "personal.md", len(p.relative_to(d).parts),
                               str(p.relative_to(d))))
        return {"files": [{"path": p.relative_to(d).as_posix(), "label": p.relative_to(d).as_posix()} for p in fs]}
    entries = sorted(d.glob("[0-9]*.md"), reverse=True)
    readme = d / "README.md"
    fs = ([readme] if readme.is_file() else []) + entries
    return {"files": [{"path": p.name, "label": p.stem} for p in fs]}


def file(ctx, q, body):
    d = _area_dir(ctx, q.get("area", "")).resolve()
    p = (d / _need(q, "path")).resolve()
    if d not in p.parents or p.suffix != ".md" or not p.is_file():
        raise ApiError("no such file", 404)
    return {"text": p.read_text(encoding="utf-8")}


# milestones ---------------------------------------------------------------------------------------


def _ms_path(store, rel: str) -> Path:
    from . import milestones

    h = milestones.home(store).resolve()
    p = (h / rel).resolve()
    if h not in p.parents or not p.is_file():
        raise ApiError("no such thread", 404)
    return p


def _milestone_rows(store, dates=None):
    from . import milestones

    h = milestones.home(store).resolve()
    # Each thread's milestones (date, title) come with it, as read, unchecked: enough for a list,
    # without showing (checking and measuring) every thread.
    return [{"path": r["file"].resolve().relative_to(h).as_posix(), "name": r["name"], "count": r["count"],
             "last": r["last"], "milestones": r.get("milestones", [])}
            for r in milestones.listing(store, dates)]


def ms_list(ctx, q, body):
    from . import milestones
    from . import suggestions as sg

    store = _store(ctx)
    h = milestones.home(store).resolve()
    rows = _milestone_rows(store)
    pending = {x["file"] for x in sg.milestone_pending(store)}
    sugg = [{"path": p.resolve().relative_to(h).as_posix(), "name": f"suggestions {p.stem}", "count": None}
            for p in reversed(milestones.suggestion_files(store))
            if p.name in pending]
    return {"rows": rows + sugg}


def tonight(ctx, q, body):
    """A small first screen: today's diary, one dream opening and the latest milestones."""
    from . import dream

    store = _store(ctx)
    # The diary follows the civil date shown in the app; recall chances use the memory day.
    date = dt.date.today().isoformat()
    diary = sorted((ctx.repo / "diary").glob(f"{date}*.md"), reverse=True)
    entries = dream.log_entries(store)
    newest = max(dream.dreams(store, entries), key=lambda d: _dream_order(d["key"]), default=None)
    last_dream = None
    if newest:
        key = newest["key"]
        last_dream = {"key": key, "opening": _dream_opening(dream.dreams_dir(store), key),
                      "strength": dream.strengths(store, [key], entries=entries)[key]}
    threads = _milestone_rows(store)
    latest = max((t["last"] for t in threads), default="")
    return {"date": date, "diary": [{"path": p.name} for p in diary], "dream": last_dream,
            "threads": [t["path"] for t in threads],
            "milestones": [{"path": t["path"], "name": t["name"], **m}
                           for t in threads for m in t["milestones"] if latest and m["date"] == latest]}


def life_links(ctx, q, body):
    """Cross-links for the dates on a page. Don't open texts for other nights or the source view."""
    from . import dream, milestones
    from .textutil import is_date

    dates = body.get("dates")
    if not isinstance(dates, list) or len(dates) > 100 or not all(is_date(d) for d in dates):
        raise ApiError("Provide up to 100 dates as YYYY-MM-DD.")
    days = {date: {"diary": [], "milestones": [], "dreams": []} for date in dates}
    skip = q.get("skip")
    threads = None
    store = _store(ctx)
    if skip != "diary":
        directory = ctx.repo / "diary"
        for date, day in days.items():
            day["diary"] = [{"path": p.name} for p in sorted(directory.glob(f"{date}*.md"), reverse=True)]
    if skip != "milestones":
        threads = [p.name for p in milestones.thread_files(store)]
        for t in _milestone_rows(store, set(days)):
            for m in t["milestones"]:
                days[m["date"]]["milestones"].append({"path": t["path"], "name": t["name"], "title": m["title"]})
    if skip != "dreams":
        entries = dream.log_entries(store)
        keys = [d["key"] for d in dream.dreams(store, entries) if d["key"][:10] in days]
        if keys:
            strengths = dream.strengths(store, keys, entries=entries)
            directory = dream.dreams_dir(store)
            for key in sorted(keys, key=_dream_order, reverse=True):
                days[key[:10]]["dreams"].append({"key": key, "opening": _dream_opening(directory, key), "strength": strengths[key]})
    return {"days": days, "threads": threads}


_prepared_threads: tuple = ()


def _stamp(path):
    st = path.stat()
    return st.st_mtime_ns, st.st_size, st.st_ctime_ns


def _thread_revision(store, words_key):
    return (words_key, _stamp(store.log.path), _stamp(store.root / "config.json") if (store.root / "config.json").exists() else None)


def _thread_page(store, path, words):
    from . import milestones

    raw = path.read_text(encoding="utf-8")
    suggestions = path.parent.name == "suggestions"
    text, th = milestones.render_thread(store, raw, suggestions, words)
    return {"text": text, "raw": raw, "suggestions": suggestions,
            "milestones": [{"date": m.date, "title": m.title} for m in th.milestones] if th else []}


def ms_prepare(ctx, q, body):
    """Prepare the pages before showing the UI. Keep the data in the pipe, not on disk."""
    from . import milestones

    global _prepared_threads
    store = _store(ctx)
    rows = ms_list(ctx, {}, {})["rows"]
    if not rows:
        return {"count": 0}
    key = milestones.word_stats_key(store)
    revision = _thread_revision(store, key)
    words = milestones.word_stats(store, key)
    pages = {}
    for r in rows:
        try:
            p = _ms_path(store, r["path"])
            stamp = _stamp(p)
            page = _thread_page(store, p, words)
            if _stamp(p) == stamp:
                pages[p] = (stamp, page)
        except (OSError, ApiError, ValueError):
            continue  # A broken thread remains openable separately with its own error.
    _prepared_threads = (revision, pages)
    return {"count": len(pages)}


def ms_show(ctx, q, body):
    from . import milestones

    store = _store(ctx)
    p = _ms_path(store, _need(q, "path"))
    try:
        key = milestones.word_stats_key(store)
        prepared = _prepared_threads
        if prepared and prepared[0] == _thread_revision(store, key):
            found = prepared[1].get(p)
            if found and found[0] == _stamp(p):
                store.check_pending_seal()
                return found[1]
    except OSError:
        key = None
    return _thread_page(store, p, milestones.word_stats(store, key))


def ms_save(ctx, q, body):
    from . import milestones

    store = _store(ctx)
    try:
        notes = milestones.save(store, _ms_path(store, _need(body, "path")), body.get("text", ""), "user",
                                (body.get("reason") or "").strip())
    except milestones.MilestoneError as e:
        raise ApiError(str(e))
    return {"notes": notes}


def ms_new(ctx, q, body):
    from . import milestones

    store = _store(ctx)
    try:
        p = milestones.new_thread(store, _need(body, "name", "Type the thread's name first."))
    except milestones.MilestoneError as e:
        raise ApiError(str(e))
    return {"path": p.resolve().relative_to(milestones.home(store).resolve()).as_posix()}


def ms_history(ctx, q, body):
    from . import milestones

    store = _store(ctx)
    rel = _ms_path(store, _need(q, "path")).relative_to(milestones.home(store).resolve()).as_posix()
    out = []
    for e in milestones.log_entries(store):
        if e.get("file") != rel:
            continue
        line = f"{e['time'].replace('T', ' ')} · {e['op']} by {e['by']}"
        if e.get("reason"):
            line += f": {e['reason']}"
        if e.get("before"):
            line += f" · the version before is history/{e['before'][:12]}….md"
        out.append(line)
    return {"lines": list(reversed(out))}


def ms_delete(ctx, q, body):
    from . import milestones

    store = _store(ctx)
    p = _ms_path(store, _need(body, "path"))
    reason = (body.get("reason") or "").strip()
    try:
        if body.get("what") == "all":
            milestones.delete_thread(store, p, reason)
        else:
            w = body.get("what") or {}
            milestones.delete_milestone(store, p, w.get("date", ""), w.get("title", ""), reason)
    except milestones.MilestoneError as e:
        raise ApiError(str(e))
    return {}


# skipped, fixes ------------------------------------------------------------------------------------


def skips(ctx, q, body):
    from .usertool import skips as all_skips

    return {"rows": [{"session": s["session"], "seq": s["seq"], "from": s["reads_from"], "to": s["reads_to"],
                      "date": s.get("date", ""), "reason": s.get("reason", "")}
                     for s in reversed(all_skips(_store(ctx)))]}


def unskip(ctx, q, body):
    from .usertool import ToolError, skips as all_skips, unskip as do_unskip

    store = _store(ctx)
    sid = _need(body, "session")
    mine = [s for s in all_skips(store) if s["session"] == sid]
    if not mine or str(mine[-1]["seq"]) != str(body.get("seq")):
        raise ApiError(f"Undo the later skip of {sid} first; only the latest one can be undone.")
    try:
        r = do_unskip(store, sid, _need(body, "reason", "Say why; the reason is kept in the log."))
    except ToolError as e:
        raise ApiError(str(e))
    return {"from": r["from"], "to": r["to"]}


def fixes(ctx, q, body):
    from .fixes import all_fixes

    rows = all_fixes(_store(ctx), None if q.get("all") == "1" else "open")
    rows.sort(key=lambda f: (f.get("status") != "open", f.get("made", "")))
    return {"rows": [{"id": f["id"], "status": f["status"], "kind": f["kind"], "block": f.get("block") or "",
                      "by": f["by"], "reason": f["reason"]} for f in rows]}


def fix_show(ctx, q, body):
    from . import fixes as fx

    store = _store(ctx)
    try:
        f = fx.get(store, _need(q, "id"))
        return {"text": fx.preview(store, f), "open": f.get("status") == "open", "status": f.get("status")}
    except Exception as e:  # noqa: BLE001
        return {"text": f"This fix can't be read: {e}", "open": False}


def fix_approve(ctx, q, body):
    from . import fixes as fx

    try:
        fx.approve(_store(ctx), _need(body, "id"))
    except Exception as e:  # noqa: BLE001
        raise ApiError(f"Nothing changed: {e}")
    return {}


def fix_decline(ctx, q, body):
    from . import fixes as fx

    try:
        fx.decline(_store(ctx), _need(body, "id"), body.get("reason", ""))
    except fx.FixError as e:
        raise ApiError(str(e))
    return {}


# doctor, evaluate, settings ------------------------------------------------------------------------


def doctor(ctx, q, body):
    from .maintain import doctor as run

    found = run(_store(ctx), quick=bool(body.get("quick")))
    return {"problems": [m for k, m in found if k == "problem"], "notes": [m for k, m in found if k == "note"]}


def evaluate_log(ctx, q, body):
    from .fit import eval_log_path

    p = eval_log_path(_store(ctx))
    return {"text": p.read_text(encoding="utf-8") if p.exists() else ""}


def evaluate_run(ctx, q, body):
    from .fit import evaluate_now

    try:
        res = evaluate_now(_store(ctx), note=(body.get("note") or "").strip())
    except Exception as e:  # noqa: BLE001
        raise ApiError(f"The evaluation failed: {e}")
    return {"message": res["evaluation"]}


def settings(ctx, q, body):
    store = _store(ctx)
    return {"dry_run": bool(store.cfg["night"]["dry_run"]), "fading": store.state().fading}


def set_dry_run(ctx, q, body):
    _set_cfg(ctx, "night", "dry_run", bool(body.get("on")))
    return settings(ctx, q, {})


def set_fading(ctx, q, body):
    from .usertool import ToolError, set_fading as do

    store = _store(ctx)
    rule = _need(body, "rule")
    if rule == store.state().fading:
        raise ApiError(f"Fading already uses {rule}.")
    try:
        do(store, rule, _need(body, "reason", "Say why; the reason is kept in the log."))
    except ToolError as e:
        raise ApiError(str(e))
    return settings(ctx, q, {})


def check(ctx, q, body):
    from .checks import audit

    r = audit(_store(ctx))
    return {"ok": r.ok, "errors": r.errors}


def rollback_plan(ctx, q, body):
    from .maintain import MaintainError, format_rollback, plan_rollback

    day = _need(body, "day", "Type the day to roll back to, YYYY-MM-DD.")
    try:
        return {"text": format_rollback(plan_rollback(_store(ctx), day, body.get("reason", ""))), "day": day}
    except MaintainError as e:
        raise ApiError(str(e))


def rollback_do(ctx, q, body):
    from .maintain import rollback

    day = _need(body, "day")
    if (body.get("word") or "").strip() != day:
        raise ApiError(f"Type {day} exactly to go on.")
    try:
        rollback(_store(ctx), day, body.get("reason", ""))
    except Exception as e:  # noqa: BLE001
        raise ApiError(f"Nothing changed: {e}")
    return {"message": f"Rolled back to the end of {day}. Nothing was deleted: \"Undo the last rollback\" brings "
                       "it all back while the memory hasn't changed since."}


def update_undo_plan(ctx, q, body):
    from .maintain import MaintainError, format_undo_update, plan_undo_update

    try:
        info = plan_undo_update(_store(ctx), body.get("reason", ""))
    except MaintainError as e:
        raise ApiError(str(e))
    return {"text": format_undo_update(info), "day": info["night"].get("date")}


def update_undo_do(ctx, q, body):
    from .maintain import undo_update

    try:
        undo_update(_store(ctx), body.get("reason", ""))
    except Exception as e:  # noqa: BLE001
        raise ApiError(f"Nothing changed: {e}")
    return {"message": "The last update is undone. Its summaries wait for the next \"wrap up\"; "
                       "\"Undo the last rollback\" takes this back."}


def rollback_undo_plan(ctx, q, body):
    from .maintain import MaintainError, describe_revert, plan_undo

    try:
        r = plan_undo(_store(ctx))["revert"]
    except MaintainError as e:
        raise ApiError(str(e))
    d = describe_revert(r)
    return {"text": f"{d[0].upper() + d[1:]}, made {r.get('date', '')}" + (f" ({r['reason']})" if r.get("reason") else "")
                    + ", is taken back: everything it undid is in force again, as it was before."}


def rollback_undo_do(ctx, q, body):
    from .maintain import undo_rollback

    try:
        undo_rollback(_store(ctx))
    except Exception as e:  # noqa: BLE001
        raise ApiError(f"Nothing changed: {e}")
    return {"message": "Taken back. The memory is as it was before the rollback."}


# people ------------------------------------------------------------------------------------------------


def people_net(ctx, q, body):
    from . import people

    people.ensure_me(ctx.repo)
    out = people.net(_store(ctx), ctx.repo)
    ss, errs = people.all_suggestions(ctx.repo)
    out["suggestions"] = [s.as_json(ctx.repo) for s in ss]
    out["problems"] += errs
    return out


def person(ctx, q, body):
    from . import people

    try:
        return people.person_detail(_store(ctx), _need(q, "slug"), ctx.repo)
    except (people.PeopleError, OSError) as e:
        raise ApiError(str(e), 404)


def person_raw(ctx, q, body):
    from . import people

    try:
        return {"text": people.raw(_need(q, "slug"), ctx.repo)}
    except (people.PeopleError, OSError) as e:
        raise ApiError(str(e), 404)


def person_save(ctx, q, body):
    from . import people

    try:
        if "text" in body:
            p = people.save_text(_need(body, "slug"), body["text"], ctx.repo)
        else:
            p = people.save_fields(_need(body, "slug"), body.get("name", ""), body.get("fields") or {},
                                   body.get("notes", ""), ctx.repo)
    except people.PeopleError as e:
        raise ApiError(str(e))
    return {"slug": p.slug}


def person_new(ctx, q, body):
    from . import people

    try:
        return {"slug": people.new(body.get("name", ""), body.get("fields") or {}, ctx.repo).slug}
    except people.PeopleError as e:
        raise ApiError(str(e))


def person_archive(ctx, q, body):
    from . import people

    try:
        people.set_archived(_need(body, "slug"), bool(body.get("archived")), ctx.repo)
    except (people.PeopleError, OSError) as e:
        raise ApiError(str(e))
    return {}


def suggestion_add(ctx, q, body):
    from . import people

    try:
        return {"slug": people.apply_suggestion(_need(body, "file"), int(body.get("line", -1)), ctx.repo)}
    except people.PeopleError as e:
        raise ApiError(str(e))


def suggestion_decline(ctx, q, body):
    from . import people

    try:
        people.decline_suggestion(_need(body, "file"), int(body.get("line", -1)), ctx.repo)
    except people.PeopleError as e:
        raise ApiError(str(e))
    return {}


def suggestions_waiting(ctx, q, body):
    """What waits for her yes or no, for the pop-ups: people, profile lines, milestones (area: one of them or all)."""
    from . import people
    from . import suggestions as sg

    area = q.get("area", "all")
    out = []
    if area in ("all", "people", "profile"):  # people's suggestions are in the profile's files too
        ss, _ = people.all_suggestions(ctx.repo)
        out += [{"kind": "people", **s.as_json(ctx.repo)} for s in ss]
    if area in ("all", "profile"):
        out += [s.as_json(ctx.repo) for s in sg.profile_pending(ctx.repo)]
    if area in ("all", "milestones"):
        try:
            out += sg.milestone_pending(_store(ctx))
        except ApiError:
            pass
    return {"suggestions": out}


def suggestion_decide(ctx, q, body):
    """Add or decline one suggestion: kind people|profile|milestone, its file and line, add true or false."""
    from . import people
    from . import suggestions as sg
    from .milestones import MilestoneError

    kind, add = _need(body, "kind"), bool(body.get("add"))
    file, line = _need(body, "file"), int(body.get("line", -1))
    try:
        if kind == "people":
            if add:
                return {"slug": people.apply_suggestion(file, line, ctx.repo)}
            people.decline_suggestion(file, line, ctx.repo)
        elif kind == "profile":
            if add:
                return {"file": sg.add_profile(file, line, ctx.repo)}
            sg.decline_profile(file, line, ctx.repo)
        elif kind == "milestone":
            if add:
                return {"thread": sg.add_milestone(_store(ctx), file, line)}
            sg.decline_milestone(_store(ctx), file, line)
        else:
            raise ApiError(f"no suggestions of kind {kind}")
    except (people.PeopleError, sg.SuggestionError, MilestoneError) as e:
        raise ApiError(str(e))
    return {}


GET = {
    "status": status, "level": level, "block": block, "block/history": block_history, "seal": seal_state,
    "tonight": tonight, "fading": fading, "life/links": life_links,
    "search": search, "search/keywords": search_keywords, "log": log, "dreams": dreams, "dream": dream_show, "files": files, "file": file,
    "milestones": ms_list, "milestones/prepare": ms_prepare, "milestones/show": ms_show, "milestones/history": ms_history, "skips": skips,
    "fixes": fixes, "fix": fix_show, "evaluate": evaluate_log, "settings": settings, "people": people_net,
    "person": person, "person/raw": person_raw, "suggestions": suggestions_waiting,
}
POST = {
    "block/correct": block_correct, "block/public": block_public, "block/seal": block_seal,
    "dream/delete": dream_delete, "dreams/settings": dream_settings, "milestones/save": ms_save,
    "milestones/new": ms_new, "milestones/delete": ms_delete, "unskip": unskip, "fix/approve": fix_approve,
    "fix/decline": fix_decline, "doctor": doctor, "evaluate": evaluate_run, "settings/dry-run": set_dry_run,
    "settings/fading": set_fading, "check": check, "rollback/plan": rollback_plan, "rollback/do": rollback_do,
    "update-undo/plan": update_undo_plan, "update-undo/do": update_undo_do,
    "rollback-undo/plan": rollback_undo_plan, "rollback-undo/do": rollback_undo_do,
    "person/save": person_save, "person/new": person_new, "person/archive": person_archive,
    "suggestion/add": suggestion_add, "suggestion/decline": suggestion_decline, "suggestion/decide": suggestion_decide,
}
