"""mem: the command line agents use. Agents don't use memtool. Nothing here is scheduled."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from . import config


def _utf8():
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass


def mem_command() -> str:
    from .system import python_command

    return f'{python_command()} "{(config.REPO / "bin" / "mem.py").as_posix()}"'


def _store(args):
    from .store import Store

    return Store(args.store)


def _filters(args) -> dict:
    return {k: v for k, v in {"kind": args.kind, "people": args.people, "topics": args.topics, "area": args.area,
                              "since": args.since, "until": args.until}.items() if v}


def cmd_init(args):
    from .store import Store

    st = Store.init(args.store, tokenizer=args.tokenizer)
    print(f"Made a memory store at {st.root} (tokenizer {args.tokenizer}).")


def compact_level_one(store):
    lines = ["# Level 1"]
    for item in store.state().level_insts(1):
        block = store.block(item.obj)
        lines.append(block.card())
        lines.append(block.text)
        lines.extend(f"{key}: {value}" for key, value in block.tags()
                     if key not in {"Kind", "Status", "Area"})  # Topics stay: they suggest search filters
    return "\n".join(lines)


def start_note(store, sid: str) -> str:
    """What a session starts with: level 1, its memory ID, and how to use the memory."""
    level1 = compact_level_one(store)
    mem = mem_command()
    text = (
        f"{level1.strip()}\n\n"
        f"This is your long-term memory's level 1 (the memory of {config.REPO.parent.name or config.REPO.name}). "
        f"This session's memory ID: {sid}. mem = {mem}\n"
        f"- Go deeper only when the task needs it, one level at a time: mem read 2 · mem read 3 · "
        f"mem grep <1-3> <text> · mem search <4-6> <query> [--kind --people --topics --area --since --until] "
        f"[--page 2]. Open promising titles with mem show <ID>. Level 7, the archive, only when the user asks (--user-asked).\n"
        f"- When you use a memory from levels 2 to 7: mem recall <ID> --session {sid} (add --quiet if already read)\n"
        f"- A paused block may be out of date; prefer newer blocks.\n"
        f"- When the user says \"/summarize\" or \"summarize\": use the summarize skill. It writes the "
        f"summaries (this session's, or the day's sessions' from a session opened for it) and nothing more.\n"
        f"- When the user says \"wrap up\" or \"wrap up the day\": use the wrap-up skill. It imports the "
        f"summaries already written into memory (the update); it writes none.\n"
        f"- When the user says \"wake me up\": use the wake-up skill.\n"
        f"- Don't run memtool; it is the user's. Run mem night only while wrapping up."
    )
    try:  # the task list beside the memory (taskman, from task-manager/): agents' items and anything overdue
        from taskman import note

        tasks = note.start_lines(config.REPO, mem)
        if tasks:
            text += "\n\n" + tasks
    except Exception:
        pass  # the task list never breaks a session
    try:
        from . import dream

        cfg = dream.settings(store)
        text += ("\n- When the user says \"have a good dream\": use the dream skill. A dream is not memory and "
                 "never changes it.")
        if cfg["on"] and cfg["budget"] > 0:
            text += (f"\n- Dreams you had: mem dream search <words> · mem dream list. When you use one: "
                     f"mem dream recall <key> --session {sid}. A dream is not memory: never take what it says "
                     "as something that happened.")
            got = dream.surface(store, sid)
            if got:
                text += (f"\n\nA dream came to mind (dream {got['key']}). It is a dream, not memory; mention it "
                         f"only where it fits, and if you do: mem dream recall {got['key']} --session {sid}\n\n"
                         f"{got['text']}")
    except Exception:
        pass  # dreaming never breaks a session
    return text


def _grok_running(data: dict) -> bool:
    """Grok runs Claude Code's hooks too, but shows their output to the user, not to the model;
    a Grok session gets its level 1 from `mem start`, which its rule tells it to run."""
    import os

    return bool(os.environ.get("GROK_HOOK_EVENT") or os.environ.get("GROK_SESSION_ID") or "hookEventName" in data)


def cmd_hook(args):
    """SessionStart (Claude Code, Codex): register the session and put level 1 into its context,
    if this system serves the folder the session was opened in (see memsys/system.py)."""
    import os

    from . import system

    try:
        data = json.loads(sys.stdin.read() or "{}")
    except json.JSONDecodeError:
        data = {}
    if os.environ.get(system.AGENT_ENV) or _grok_running(data):
        return  # a session a memory system started (the night), or Grok's: see above
    if not args.store and not system.serves(data.get("cwd") or os.getcwd()):
        return  # another folder's session: its own .dreaming, if any, answers it
    from .store import Store, StoreError

    try:
        store = Store(args.store)
    except StoreError:
        return  # no store yet: never break a session
    tid = data.get("session_id") or ""
    tpath = data.get("transcript_path") or ""
    if not tid:
        return
    sid = store.records.register(tid, tpath, fmt=args.agent)
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "SessionStart",
                                             "additionalContext": start_note(store, sid)}}, ensure_ascii=False))


def cmd_start(args):
    """For an agent with no start hook that passes context to the model (Grok, or any other that
    reads instructions and runs commands): level 1 and a memory ID for this session. The
    transcript is found later by the folder it was opened in, and registered under that ID."""
    import os

    from . import system

    cwd = os.getcwd()
    if not args.store and not system.serves(cwd):
        owner = system.owner(cwd)
        print(f"This memory doesn't serve {cwd}" + (f"; the one at {owner} does: run its mem start." if owner else "."))
        return
    store = _store(args)
    print(start_note(store, store.records.claim(args.agent, cwd)))


def cmd_register(args):
    store = _store(args)
    sid = store.records.register(args.id or Path(args.transcript).stem, str(Path(args.transcript).resolve()),
                                 date=args.date)
    new = store.records.update(sid)
    print(f"{sid}: {len(new)} new entries")


def cmd_import(args):
    """Read records already written in the text format (one .txt file per session)."""
    store = _store(args)
    paths = []
    for p in args.paths:
        p = Path(p)
        paths += sorted(p.rglob("*.txt")) if p.is_dir() else [p]
    if not store.records.user_names:
        from .records import guess_user_names

        names = guess_user_names([p.read_text(encoding="utf-8") for p in paths[:50]])
        cfg = config.load_config(store.root)
        cfg["user_names"] = names
        config.save_config(store.root, cfg)
        store.records.user_names = tuple(names)
        print(f"The user is named {', '.join(names) or '(nobody found)'} in these records (saved as user_names).")
    n = 0
    for p in paths:
        head = p.read_text(encoding="utf-8")[:400]
        if not head.startswith("Author:"):
            continue
        sid = store.records.import_text(str(p))
        n += 1
        print(f"{sid}: {len(store.records.entries(sid))} entries ({p.name})")
    print(f"Imported {n} records.")


def cmd_read(args):
    store = _store(args)
    if args.level not in (1, 2, 3):
        sys.exit("levels 4 to 7 are searched, not read: mem search <level> <query>")
    print(store.p("levels", f"{args.level}.md").read_text(encoding="utf-8"))


def cmd_grep(args):
    from .search import text_search

    store = _store(args)
    if args.level not in (1, 2, 3):
        sys.exit("grep is for levels 1 to 3; use mem search on levels 4 to 7")
    hits, more = text_search(store, args.level, args.text, args.page)
    _print_hits(store, hits, more, args.level, args.page)


def cmd_search(args):
    from .search import hybrid_search

    store = _store(args)
    if args.level not in (4, 5, 6, 7):
        sys.exit("hybrid search covers levels 4 to 7; read levels 1 to 3 (mem read N) or grep them")
    if args.level == 7 and not args.user_asked:
        sys.exit("level 7 is the archive: search it only when the user asks (--user-asked)")
    hits, more, info = hybrid_search(store, args.level, " ".join(args.query), _filters(args), args.page,
                                     cards=not args.full)
    if not info["meaning"]:
        print("(meaning search is off; keyword search only)")
    if args.full:
        _print_hits(store, hits, more, args.level, args.page)
    else:
        st = store.state()
        for hit in hits:
            block = store.live_block(hit.doc.inst.id, st)
            if block:
                print(block.card())
        if not hits:
            print("Nothing found.")
        if more:
            print(f"More matches: --page {args.page + 1}")


def _print_hits(store, hits, more, level, page):
    from .search import describe

    st = store.state()
    tokens = sum(h.doc.tokens for h in hits)
    print(f"Level {level} · page {page} · {len(hits)} blocks · {tokens:,} of {config.SEARCH_BUDGET[level]:,} tokens"
          + (" · more on the next page" if more else ""))
    for h in hits:
        print()
        print(describe(store, st, h, level))
    if not hits:
        print("Nothing found.")


def cmd_reach(args):
    from .reach import reach

    try:
        print(reach(_store(args), " ".join(args.query), args.level, args.page))
    except ValueError as e:
        sys.exit(str(e))


def cmd_show(args):
    store = _store(args)
    st = store.state()
    m = st.mems.get(args.id)
    if not m or m.sealed or not m.latest:
        sys.exit(f"no block {args.id}")
    if m.latest.level == 7 and not args.user_asked:
        sys.exit(f"{args.id} is on level 7, the archive; show it only when the user asks (--user-asked)")
    print(f"[level {m.latest.level}]")
    print(store.text(m.latest.obj))


def cmd_recall(args):
    from .wrapup import WrapupError, recall

    store = _store(args)
    try:
        print(recall(store, args.session, args.id, user_asked=args.user_asked, quiet=args.quiet))
    except WrapupError as e:
        sys.exit(str(e))


def cmd_record(args):
    from .records import eid_num, render_entries

    store = _store(args)
    if args.session in store.records.sessions():
        store.records.update(args.session)
    es = store.records.entries(args.session)
    lo = eid_num(args.frm) if args.frm else 1
    hi = eid_num(args.to) if args.to else len(es)
    print(render_entries([e for e in es if lo <= e.n <= hi], fold_tools=args.fold_tools))


def cmd_wrapup(args):
    from . import wrapup

    store = _store(args)
    try:
        if args.step == "prepare":
            info = wrapup.prepare(store, args.session, own=args.own)
            print(wrapup.prepare_text(store, info))
        elif args.step == "check":
            r, blocks = wrapup.check_draft(store, args.session)
            for n in r.notices:
                print("Notice:", n)
            if r.ok:
                print(f"The draft passes: {len(blocks)} blocks. Commit it: mem summary commit --session {args.session}")
            else:
                print("Refused:")
                for e in r.errors:
                    print("-", e)
                sys.exit(1)
        else:
            res = wrapup.commit(store, args.session, writer=args.writer, own=args.own)
            print(f"Wrapped up {len(res['blocks'])} blocks into {res['summary']}: {', '.join(res['blocks'])}")
            for n in res["notices"]:
                print("Notice:", n)
    except wrapup.WrapupError as e:
        sys.exit(str(e))


def cmd_areas(args):
    store = _store(args)
    for k, v in store.state().areas.items():
        print(f"{k}: {v}")


def cmd_day(args):
    from . import day, wrapup

    store = _store(args)
    try:
        if args.step == "start":
            if not args.session:
                sys.exit("start needs --session <this session's memory ID>")
            print(day.format_sessions(day.start(store, args.session), args.session))
        elif args.step == "status":
            print(day.format_sessions(day.open_sessions(store), args.session or "-"))
        elif args.step == "add":
            if not args.dir:
                sys.exit("add needs --dir <the folder the sessions were opened in>")
            print(day.format_added(day.add_folder(store, args.dir, args.date)))
        else:
            if not args.of:
                sys.exit("skip needs --of <the session to skip>")
            res = wrapup.skip(store, args.of, args.reason or "nothing worth keeping")
            print(f"Skipped {res['session']} {res['from']} to {res['to']}: read, nothing kept.")
    except wrapup.WrapupError as e:
        sys.exit(str(e))


def cmd_night(args):
    from .night import prepare_night, run_night

    store = _store(args)
    if args.step == "prepare":
        info = prepare_night(store, args.date, preview=args.preview)
        print(f"Update of {info['date']}: {info['new_blocks']} new blocks"
              + ("" if info["needed"] else " (nothing to judge; write {} as the plan)") + ".\n"
              f"Read the input in full: {info['input']}\n"
              f"Write the plan to: {info['plan']}\n"
              f"Then: mem night --plan \"{info['plan']}\"  (fix what it refuses, and run it again)\n"
              + ("Dry run is on: nothing is applied; the report says what would change."
                 if info["dry_run"] else "Dry run is off: a plan that passes is applied."))
        return
    if not args.plan:
        sys.exit("the update runs from the day's session: mem night prepare, write the plan, "
                 "then mem night --plan <file>")
    dry = True if args.dry_run else (False if args.apply else None)
    res = run_night(store, args.date, dry_run=dry, plan_file=args.plan)
    print(json.dumps(res, ensure_ascii=False, indent=1, default=str))
    if res["status"] in ("refused",) or res.get("audit"):
        sys.exit(1)


def cmd_dream(args):
    from . import dream

    store = _store(args)
    try:
        if args.step == "draw":
            print(dream.sample_text(store, dream.draw(store, width=args.width)))
        elif args.step == "commit":
            res = dream.commit(store, args.key)
            print(f"Filed dream {res['key']} ({res['tokens']} tokens): {res['dream']}\nIts sources: {res['sources']}")
        elif args.step == "recall":
            print(dream.recall(store, args.key, args.session))
        elif args.step == "search":
            hits = dream.search(store, [w for w in [args.key, *args.words] if w])
            for h in hits:
                print(f"{h['key']} (in mind {h['R']:.0%}): {h['start']}…")
            if not hits:
                print("No dream holds those words.")
        else:
            ds = dream.dreams(store)
            for d in reversed(ds):
                print(f"{d['key']}: {d['tokens']} tokens, in mind {dream.strength(store, d['key']):.0%}")
            if not ds:
                print("No dreams yet.")
    except dream.DreamError as e:
        sys.exit(str(e))


def cmd_milestones(args):
    from . import milestones

    sys.exit(milestones.cli(_store(args), args.action, args.value, by=args.by or "agent", about=args.about or ""))


def cmd_people(args):
    from . import people

    sys.exit(people.cli(_store(args), args.action, args.value))


def cmd_index(args):
    from .search import refresh_index
    from .words import build_wordlog

    store = _store(args)
    wl = build_wordlog(store)
    res = refresh_index(store)
    print(f"Word log: {len(wl)} words. Index: {res['indexed']} blocks, meaning search {'on' if res['meaning'] else 'off'}.")


def cmd_check(args):
    from .checks import audit

    store = _store(args)
    r = audit(store)
    if r.ok:
        print("All checks pass.")
    else:
        for e in r.errors:
            print("-", e)
        sys.exit(1)


def cmd_today(args):
    import datetime as dt

    from .textutil import day_of, today

    if args.at:
        try:
            print(day_of(dt.datetime.fromisoformat(args.at)))
        except ValueError:
            sys.exit(f"{args.at!r} is not a time (YYYY-MM-DD HH:MM)")
    else:
        print(today())


def cmd_doctor(args):
    from .maintain import doctor, format_doctor

    found = doctor(_store(args), quick=args.quick)
    print(format_doctor(found))
    if any(k == "problem" for k, _ in found):
        sys.exit(1)


def cmd_fix(args):
    from pathlib import Path

    from . import fixes

    store = _store(args)
    try:
        if args.step == "suggest":
            text = Path(args.file).read_text(encoding="utf-8") if args.file else None
            f = fixes.suggest(store, args.kind, args.by or "", args.reason or "", args.id, text, args.loose_end)
            print(f"Suggested fix {f['id']} ({f['kind']}" + (f", {f['block']}" if f.get("block") else "")
                  + "). It passed every check; nothing has changed. The user approves or declines it in the app "
                  "(Fixes).")
        elif args.step == "show":
            print(fixes.preview(store, fixes.get(store, args.fix)))
        else:
            rows = fixes.all_fixes(store, None if args.all else "open")
            for f in rows:
                print(f"{f['id']} {f['status']:<8} {f['kind']:<11} {f.get('block') or '':<22} by {f['by']}: "
                      f"{f['reason'][:80]}")
            if not rows:
                print("No fixes waiting." if not args.all else "No fixes yet.")
    except fixes.FixError as e:
        sys.exit(str(e))


def cmd_render(args):
    _store(args).render()
    print("Rendered levels and summaries from the log.")


def cmd_status(args):
    store = _store(args)
    st = store.state()
    for lv in range(1, 8):
        lim = config.LEVEL_SIZES[lv]
        n = len(st.level_insts(lv))
        print(f"Level {lv}: {store.level_size(st, lv):,}" + (f" of {lim:,}" if lim else "") + f" tokens, {n} blocks")
    recalls = sum(1 for m in st.mems.values() for u in m.uses if u["kind"] == "recall")
    waiting = 0
    for p in store.p("state", "pending").glob("*.json") if store.p("state", "pending").is_dir() else []:
        try:
            waiting += len(json.loads(p.read_text(encoding="utf-8-sig")).get("recalls", {}))
        except (OSError, ValueError):
            pass
    from .night import pending

    taken = sum(1 for p in pending(st) if p.wrapup in st.placed_wrapups)
    print(f"Waiting for the next wrap-up: {len(st.pending_wrapups())} summaries"
          + (f" and {taken} block(s) taken out" if taken else "") + f". Recalls logged: {recalls}"
          + (f" ({waiting} waiting for a summary)" if waiting else "") + ". "
          f"Fading rule: {st.fading}. Tokenizer: {st.tokenizer}.")
    if st.nights:
        print(f"Last update: {st.nights[-1].get('date')} ({st.nights[-1].get('status')})")


def cmd_eval(args):
    from . import evaluate

    store = _store(args)
    if args.step == "draw":
        print(evaluate.draw(store, n=args.n, use_agent=args.agent))
    elif args.step == "add":
        print(evaluate.add_questions(store, args.file))
    elif args.step == "run":
        print(evaluate.format_run(evaluate.run(store, using=args.using)))
    else:
        print(evaluate.format_run(evaluate.last_run(store)))


def cmd_model(args):
    from . import fit

    store = _store(args)
    if args.step == "status":
        print(fit.status_text(store))
    elif args.step == "compare":
        print(fit.format_compare(fit.compare_rules(store)))
    else:
        print(json.dumps(fit.fit_and_maybe_adopt(store, force=args.force), ensure_ascii=False, indent=1, default=str))


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="mem", description="Long-term memory: the agents' command line.")
    p.add_argument("--store", help="the memory store folder (default: ./store in this system's folder)")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="make a new store")
    s.add_argument("--tokenizer", default="tiktoken:o200k_base")
    s.set_defaults(fn=cmd_init)

    s = sub.add_parser("hook", help="session-start hook (reads the hook's JSON on stdin)")
    s.add_argument("event", choices=["session-start"])
    s.add_argument("--system", help="this system's ID; marks its hook in the settings so each folder's stays apart")
    s.add_argument("--agent", default="claude", choices=["claude", "codex"], help="the agent whose hook this is")
    s.set_defaults(fn=cmd_hook)

    s = sub.add_parser("start", help="level 1 and this session's memory ID, for an agent without a start hook")
    s.add_argument("--agent", default="other", help="the agent running this (grok, or another)")
    s.set_defaults(fn=cmd_start)

    s = sub.add_parser("register", help="register a transcript by hand and read it into a record")
    s.add_argument("--transcript", required=True)
    s.add_argument("--id")
    s.add_argument("--date")
    s.set_defaults(fn=cmd_register)

    s = sub.add_parser("import", help="import text-format records (files or folders)")
    s.add_argument("paths", nargs="+")
    s.set_defaults(fn=cmd_import)

    s = sub.add_parser("read", help="print level 1, 2 or 3")
    s.add_argument("level", type=int)
    s.set_defaults(fn=cmd_read)

    s = sub.add_parser("grep", help="text search on level 1, 2 or 3")
    s.add_argument("level", type=int)
    s.add_argument("text")
    s.add_argument("--page", type=int, default=1)
    s.set_defaults(fn=cmd_grep)

    s = sub.add_parser("search", help="hybrid search on level 4 to 7")
    s.add_argument("level", type=int)
    s.add_argument("query", nargs="+")
    s.add_argument("--kind")
    s.add_argument("--people", nargs="+")
    s.add_argument("--topics", nargs="+")
    s.add_argument("--area")
    s.add_argument("--since")
    s.add_argument("--until")
    s.add_argument("--page", type=int, default=1)
    s.add_argument("--user-asked", action="store_true")
    s.add_argument("--full", action="store_true", help="return full blocks with token-budget pagination")
    s.set_defaults(fn=cmd_search)

    s = sub.add_parser("reach", help="suggest a level from a short cue, or open one lead (experimental)")
    s.add_argument("query", nargs="+")
    s.add_argument("--level", type=int, choices=range(2, 7))
    s.add_argument("--page", type=int, default=1)
    s.set_defaults(fn=cmd_reach)

    s = sub.add_parser("show", help="show one block by ID")
    s.add_argument("id")
    s.add_argument("--user-asked", action="store_true")
    s.set_defaults(fn=cmd_show)

    s = sub.add_parser("recall", help="use a memory from levels 2 to 7; the summary copies it in")
    s.add_argument("id")
    s.add_argument("--session", required=True)
    s.add_argument("--user-asked", action="store_true")
    s.add_argument("--quiet", action="store_true", help="acknowledge without repeating the block")
    s.set_defaults(fn=cmd_recall)

    s = sub.add_parser("record", help="print a session's record entries")
    s.add_argument("session")
    s.add_argument("--from", dest="frm")
    s.add_argument("--to")
    s.add_argument("--fold-tools", action="store_true", help="replace tool runs with expandable entry ranges")
    s.set_defaults(fn=cmd_record)

    s = sub.add_parser("summary", aliases=["wrapup"], help="a session's summary (/summarize): prepare, check, commit")
    s.add_argument("step", choices=["prepare", "check", "commit"])
    s.add_argument("--session", required=True)
    s.add_argument("--writer")
    s.add_argument("--self", dest="own", action="store_true",
                   help="the day's session summarizing itself: only that session, with its own ID")
    s.set_defaults(fn=cmd_wrapup)

    s = sub.add_parser("areas", help="list the areas")
    s.set_defaults(fn=cmd_areas)

    s = sub.add_parser("day", help="the day's session: start, status, skip a session, add sessions from another folder")
    s.add_argument("step", choices=["start", "status", "skip", "add"])
    s.add_argument("--dir", help="add: the folder the sessions were opened in (outside the project)")
    s.add_argument("--date", help="add: the day, YYYY-MM-DD (today by default)")
    s.add_argument("--session", help="this session's memory ID (the day's session)")
    s.add_argument("--of", help="skip: the session read and found to hold nothing worth keeping")
    s.add_argument("--reason")
    s.set_defaults(fn=cmd_day)

    s = sub.add_parser("night", help="the update of memory (\"wrap up\"): prepare, then --plan")
    s.add_argument("step", nargs="?", choices=["prepare"])
    s.add_argument("--date")
    g = s.add_mutually_exclusive_group()
    g.add_argument("--apply", action="store_true")
    g.add_argument("--dry-run", action="store_true")
    s.add_argument("--plan", help="use this plan file instead of asking the memory session")
    s.add_argument("--preview", action="store_true", help="prepare with expandable level-3 titles")
    s.set_defaults(fn=cmd_night)

    s = sub.add_parser("dream", help="dreams: draw a sample, commit a dream, recall, search, list")
    s.add_argument("step", choices=["draw", "commit", "recall", "search", "list"])
    s.add_argument("key", nargs="?", help="commit, recall: the dream's key (its date, or date-2 …)")
    s.add_argument("words", nargs="*", help="search: the words to look for")
    s.add_argument("--session")
    s.add_argument("--width", type=float, help="draw: the dream's width ω, 0 (narrow) to 1 (wide)")
    s.set_defaults(fn=cmd_dream)

    s = sub.add_parser("milestones", help="milestones (only when the user asks): list, show <thread>, check, new <name>, log")
    s.add_argument("action", choices=["list", "show", "check", "new", "log"])
    s.add_argument("value", nargs="?", help="show: the thread; new: its name")
    s.add_argument("--about", help="new: a line on what the thread is about")
    s.add_argument("--by", help="who made the change, for the log (the agent's name)")
    s.set_defaults(fn=cmd_milestones)

    s = sub.add_parser("people", help="the user's people (profile/people/, only when the task needs them): list, show <name>, check")
    s.add_argument("action", choices=["list", "show", "check"])
    s.add_argument("value", nargs="?", help="show: the person")
    s.set_defaults(fn=cmd_people)

    s = sub.add_parser("index", help="rebuild the word log and the search index")
    s.set_defaults(fn=cmd_index)

    s = sub.add_parser("check", help="run every check on the whole store")
    s.set_defaults(fn=cmd_check)

    s = sub.add_parser("today", help="the day it is by the system's rule (a day runs until 5:00 AM)")
    s.add_argument("--at", help="the day of this local time instead, YYYY-MM-DD HH:MM")
    s.set_defaults(fn=cmd_today)

    s = sub.add_parser("doctor", help="look for problems: checks, refused updates, unreadable sessions, loose ends, "
                                      "install, tests (reads only)")
    s.add_argument("--quick", action="store_true", help="leave out the sessions, the install check and the tests")
    s.set_defaults(fn=cmd_doctor)

    s = sub.add_parser("fix", help="suggest a fix to an old block for the user to approve: suggest, list, show")
    s.add_argument("step", choices=["suggest", "list", "show"])
    s.add_argument("fix", nargs="?", help="show: the fix's ID")
    s.add_argument("--kind", choices=["correct", "take-out", "undo-update"])
    s.add_argument("--id", help="the block (correct, take-out)")
    s.add_argument("--file", help="correct: a file holding the whole corrected block")
    s.add_argument("--reason", help="what is wrong, and why this fixes it")
    s.add_argument("--by", help="who suggests it (your model's name)")
    s.add_argument("--loose-end", help="the loose end it fixes, if any")
    s.add_argument("--all", action="store_true", help="list: decided ones too")
    s.set_defaults(fn=cmd_fix)

    s = sub.add_parser("render", help="re-render levels and summaries from the log")
    s.set_defaults(fn=cmd_render)

    s = sub.add_parser("status", help="sizes and counts")
    s.set_defaults(fn=cmd_status)

    s = sub.add_parser("eval", help="evaluation: draw questions, add them, run, report")
    s.add_argument("step", choices=["draw", "add", "run", "report"])
    s.add_argument("--n", type=int)
    s.add_argument("--agent", action="store_true", help="ask the agent command to write the questions")
    s.add_argument("--file")
    s.add_argument("--using", action="store_true", help="also ask an agent to answer and judge")
    s.set_defaults(fn=cmd_eval)

    s = sub.add_parser("model", help="the stability model: status, compare rules, fit settings")
    s.add_argument("step", choices=["status", "compare", "fit"])
    s.add_argument("--force", action="store_true", help="fit even before there are enough recalls")
    s.set_defaults(fn=cmd_model)

    return p


def main(argv=None):
    _utf8()
    args = build_parser().parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
