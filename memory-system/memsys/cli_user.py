"""memtool: the user's own tool. Search every level, read the log, correct and seal blocks.
Agents don't use it."""

from __future__ import annotations

import argparse
import getpass
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from . import config
from .cli_agent import _utf8


def _store(args, *, seal_repair=False):
    from .store import Store

    return Store(args.store, seal_repair=seal_repair)


def _passphrase(store, confirm_new=True):
    from . import seal

    env = os.environ.get("MEMSYS_PASSPHRASE")
    if not seal.is_set_up(store):
        if env:
            seal.set_up(store, env)
        else:
            print("Sealing needs a passphrase. Choose one now; without it, sealed blocks can't be read again.")
            p1 = getpass.getpass("New passphrase: ")
            p2 = getpass.getpass("Again: ")
            if p1 != p2:
                sys.exit("The two didn't match.")
            seal.set_up(store, p1)
            env = p1
    return seal.unlock(store, env or getpass.getpass("Passphrase: "))


def cmd_search(args):
    from .search import describe, hybrid_search, text_search

    store = _store(args)
    st = store.state()
    levels = [args.level] if args.level else list(range(1, 8))
    q = " ".join(args.query)
    filters = {k: v for k, v in {"kind": args.kind, "people": args.people, "topics": args.topics,
                                 "area": args.area, "since": args.since, "until": args.until}.items() if v}
    for lv in levels:
        hits, more, _ = hybrid_search(store, lv, q, filters, args.page)
        if hits:
            print(f"=== Level {lv}" + (" (more on the next page)" if more else ""))
            for h in hits:
                print(describe(store, st, h, lv))
                print()


def cmd_show(args):
    store = _store(args)
    st = store.state()
    m = st.mems.get(args.id)
    if not m:
        sys.exit(f"no block {args.id}")
    if m.sealed:
        sys.exit(f"{args.id} is sealed: memtool sealed show {args.id}")
    for i in m.insts:
        tag = "live" if i is m.latest else "older copy"
        print(f"[{tag} · level {i.level}]")
        print(store.text(i.obj))
        print()
    print("Uses:", ", ".join(f"{u['date']} {u['kind']}" for u in m.uses) or "none")


def cmd_log(args):
    from .usertool import log_lines

    store = _store(args)
    for ln in log_lines(store, args.id, args.since, args.tail):
        print(ln)


def cmd_correct(args):
    from .usertool import ToolError, correct

    store = _store(args)
    text = Path(args.file).read_text(encoding="utf-8")
    try:
        r = correct(store, args.id, text, args.reason)
    except ToolError as e:
        sys.exit(str(e))
    print(f"Corrected {args.id}.")
    for n in r.notices:
        print("Notice:", n)


def cmd_edit(args):
    from .usertool import ToolError, correct

    store = _store(args)
    st = store.state()
    m = st.mems.get(args.id)
    if not m or m.sealed:
        sys.exit(f"no block {args.id}")
    with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as f:
        f.write(store.text(m.latest.obj))
        path = f.name
    editor = os.environ.get("EDITOR") or ("notepad" if os.name == "nt" else "vi")
    subprocess.call([editor, path])
    text = Path(path).read_text(encoding="utf-8")
    os.unlink(path)
    reason = args.reason or input("Why (logged with the change): ")
    try:
        r = correct(store, args.id, text, reason)
    except ToolError as e:
        sys.exit(str(e))
    print(f"Corrected {args.id}.")
    for n in r.notices:
        print("Notice:", n)


def cmd_seal(args):
    from . import seal

    store = _store(args, seal_repair=True)
    f = _passphrase(store)
    try:
        seal.seal(store, args.id, f, args.reason or "")
    except seal.SealError as e:
        sys.exit(str(e))
    print(f"Sealed {args.id}. No agent or search will see it; the log keeps it, encrypted.")


def cmd_unseal(args):
    from . import seal

    store = _store(args, seal_repair=True)
    f = _passphrase(store)
    try:
        seal.unseal(store, args.id, f, args.reason or "")
    except seal.SealError as e:
        sys.exit(str(e))
    print(f"Unsealed {args.id}; it is on level 7, the archive.")


def cmd_sealed(args):
    from . import seal

    store = _store(args)
    st = store.state()
    if args.action == "list":
        for bid in seal.sealed_ids(st):
            print(bid)
    else:
        f = _passphrase(store)
        print(seal.read(store, args.id, f))


def cmd_public(args):
    from .usertool import ToolError, set_public

    store = _store(args)
    try:
        set_public(store, args.id, args.value == "on", args.reason or "")
    except ToolError as e:
        sys.exit(str(e))
    print(f"{args.id}: public {args.value}.")


def cmd_unskip(args):
    from .usertool import ToolError, skips, unskip

    store = _store(args)
    if not args.session:
        rows = skips(store)
        if not rows:
            print("No skips in force.")
        for s in rows:
            print(f"{s['session']} {s['reads_from']} to {s['reads_to']} (skipped {s.get('date', '?')}): {s.get('reason', '')}")
        return
    try:
        r = unskip(store, args.session, args.reason or "")
    except ToolError as e:
        sys.exit(str(e))
    print(f"{r['session']} {r['from']} to {r['to']} are unread again; the next /summarize of the day summarizes them.")


def cmd_fading(args):
    from .usertool import set_fading

    set_fading(_store(args), args.rule, args.reason)
    print(f"Fading on levels 4 to 6 now uses: {args.rule}.")


def cmd_check(args):
    from .cli_agent import cmd_check as c

    c(args)


def cmd_status(args):
    from .cli_agent import cmd_status as c

    c(args)


def cmd_doctor(args):
    from .cli_agent import cmd_doctor as c

    c(args)


def cmd_rollback(args):
    from . import maintain

    store = _store(args)
    try:
        if args.undo:
            info = maintain.plan_undo(store)
            r = info["revert"]
            print(f"This takes back {maintain.describe_revert(r)} (made {r.get('date')}): "
                  "everything it undid is in force again.")
            if not args.yes and input("Take it back? [y/N] ").strip().lower() != "y":
                sys.exit("Nothing changed.")
            maintain.undo_rollback(store, args.reason or "")
            print("Taken back. The memory is as it was before the rollback.")
            return
        if args.last_update or args.take_out:
            if args.last_update:
                info = maintain.plan_undo_update(store, args.reason or "")
                print(maintain.format_undo_update(info))
            else:
                info = maintain.plan_take_out(store, args.take_out, args.reason or "")
                print(maintain.format_take_out(info))
            if args.dry_run:
                return
            if not args.yes and input("Go ahead? [y/N] ").strip().lower() != "y":
                sys.exit("Nothing changed.")
            if args.last_update:
                maintain.undo_update(store, args.reason or "")
            else:
                maintain.take_out(store, args.take_out, args.reason or "")
            print("Done. memtool rollback --undo takes it back.")
            return
        if not args.day:
            sys.exit("rollback needs a day, YYYY-MM-DD: the memory goes back to how it was at its end "
                     "(or --last-update, --take-out <ID>, or --undo to take the last rollback back)")
        info = maintain.plan_rollback(store, args.day, args.reason or "")
        print(maintain.format_rollback(info))
        if args.dry_run:
            return
        if not args.yes and input(f"\nType the day ({args.day}) to roll back: ").strip() != args.day:
            sys.exit("Nothing changed.")
        maintain.rollback(store, args.day, args.reason or "")
        print(f"Rolled back to the end of {args.day}. memtool rollback --undo takes it back.")
    except maintain.MaintainError as e:
        sys.exit(str(e))


def cmd_fix(args):
    from . import fixes

    store = _store(args)
    try:
        if args.action == "list":
            rows = fixes.all_fixes(store, None if args.all else "open")
            for f in rows:
                print(f"{f['id']} {f['status']:<8} {f['kind']:<11} {f.get('block') or '':<22} by {f['by']}: "
                      f"{f['reason'][:80]}")
            if not rows:
                print("No fixes waiting.")
            return
        if not args.fix:
            sys.exit(f"{args.action} needs the fix's ID (memtool fix list)")
        f = fixes.get(store, args.fix)
        if args.action == "show":
            print(fixes.preview(store, f))
        elif args.action == "approve":
            print(fixes.preview(store, f))
            if not args.yes and input("\nApprove it? [y/N] ").strip().lower() != "y":
                sys.exit("Nothing changed.")
            fixes.approve(store, args.fix)
            print(f"Approved and applied fix {args.fix}.")
        else:
            fixes.decline(store, args.fix, args.reason or "")
            print(f"Declined fix {args.fix}; memory is unchanged.")
    except fixes.FixError as e:
        sys.exit(str(e))


def cmd_evaluate(args):
    from . import fit

    store = _store(args)
    if args.log:
        path = fit.eval_log_path(store)
        print(path.read_text(encoding="utf-8") if path.exists() else "No evaluation has run yet.")
        return
    res = fit.evaluate_now(store, note=args.note or "")
    print(res["evaluation"])
    if res.get("rules"):
        print(res["rules"])
    f = res["fit"]
    print("Fit: " + (f"waiting ({f['recalls']} of {f['needed']} recalls)" if f.get("status") == "waiting"
                     else str(f.get("status"))))
    print(f"Added to {res['log']}")


def cmd_dream(args):
    from . import dream

    store = _store(args)
    cfg = config.load_config(store.root)
    if args.action in ("on", "off"):
        cfg.setdefault("dream", {})["on"] = args.action == "on"
        config.save_config(store.root, cfg)
        print(f"Dreaming is {args.action}." + ("" if args.action == "on" else
              " No dream comes up by itself; \"have a good dream\" still works."))
    elif args.action == "budget":
        if args.value is None:
            sys.exit("budget needs a number of tokens, e.g. memtool dream budget 60")
        cfg.setdefault("dream", {})["budget"] = int(args.value)
        config.save_config(store.root, cfg)
        print(f"Dream budget: {int(args.value)} tokens a session on average." + (" (0: none come up)" if not int(args.value) else ""))
    elif args.action == "list":
        for d in reversed(dream.dreams(store)):
            print(f"{d['key']}: {d['tokens']} tokens, in mind {dream.strength(store, d['key']):.0%}")
        c = store.cfg["dream"]
        print(f"Dreaming is {'on' if c['on'] else 'off'}, budget {c['budget']} tokens.")
    elif args.action == "show":
        try:
            print(dream.show(store, args.value))
        except dream.DreamError as e:
            sys.exit(str(e))
    elif args.action == "delete":
        if not args.value:
            sys.exit("delete needs the dream's key, e.g. memtool dream delete 2026-11-02")
        if not args.yes and input(f"Delete dream {args.value} for good? It can't be undone. [y/N] ").strip().lower() != "y":
            sys.exit("Nothing deleted.")
        try:
            gone = dream.delete(store, args.value)
        except dream.DreamError as e:
            sys.exit(str(e))
        print(f"Deleted dream {args.value}: {', '.join(gone) or 'no files were left'}.")
    else:
        p = dream.dreams_dir(store) / f"{args.value}.sources.md"
        print(p.read_text(encoding="utf-8") if p.exists() else f"no sources for {args.value}")


def cmd_milestones(args):
    from . import milestones

    sys.exit(milestones.cli(_store(args), args.action, args.value, by="user", about=args.about or "",
                            milestone=args.milestone, yes=args.yes, reason=args.reason or ""))


def cmd_people(args):
    from . import people

    sys.exit(people.cli(_store(args), args.action, args.value, user=True))


def cmd_config(args):
    store = _store(args)
    cfg = config.load_config(store.root)
    if args.action == "show":
        print(json.dumps(cfg, ensure_ascii=False, indent=2))
        return
    node = cfg
    keys = args.key.split(".")
    for k in keys[:-1]:
        node = node.setdefault(k, {})
    try:
        value = json.loads(args.value)
    except json.JSONDecodeError:
        value = args.value
    node[keys[-1]] = value
    config.save_config(store.root, cfg)
    print(f"{args.key} = {json.dumps(value, ensure_ascii=False)}")


def build_parser():
    p = argparse.ArgumentParser(prog="memtool", description="The user's own tool for the memory.")
    p.add_argument("--store")
    sub = p.add_subparsers(dest="cmd", required=True)  # no command: the Dreaming app (main)

    s = sub.add_parser("search", help="search every level, or one")
    s.add_argument("query", nargs="+")
    s.add_argument("--level", type=int)
    s.add_argument("--kind")
    s.add_argument("--people", nargs="+")
    s.add_argument("--topics", nargs="+")
    s.add_argument("--area")
    s.add_argument("--since")
    s.add_argument("--until")
    s.add_argument("--page", type=int, default=1)
    s.set_defaults(fn=cmd_search)

    s = sub.add_parser("show", help="a block, its copies and its uses")
    s.add_argument("id")
    s.set_defaults(fn=cmd_show)

    s = sub.add_parser("log", help="read the log")
    s.add_argument("--id")
    s.add_argument("--since")
    s.add_argument("--tail", type=int)
    s.set_defaults(fn=cmd_log)

    s = sub.add_parser("correct", help="correct a block on any level from a file")
    s.add_argument("id")
    s.add_argument("--file", required=True)
    s.add_argument("--reason", required=True)
    s.set_defaults(fn=cmd_correct)

    s = sub.add_parser("edit", help="correct a block in your editor")
    s.add_argument("id")
    s.add_argument("--reason")
    s.set_defaults(fn=cmd_edit)

    s = sub.add_parser("seal", help="seal a block")
    s.add_argument("id")
    s.add_argument("--reason")
    s.set_defaults(fn=cmd_seal)

    s = sub.add_parser("unseal", help="unseal a block (it returns to level 7)")
    s.add_argument("id")
    s.add_argument("--reason")
    s.set_defaults(fn=cmd_unseal)

    s = sub.add_parser("sealed", help="list sealed blocks, or read one")
    s.add_argument("action", choices=["list", "show"])
    s.add_argument("id", nargs="?")
    s.set_defaults(fn=cmd_sealed)

    s = sub.add_parser("public", help="mark a block public or private")
    s.add_argument("id")
    s.add_argument("value", choices=["on", "off"])
    s.add_argument("--reason")
    s.set_defaults(fn=cmd_public)

    s = sub.add_parser("unskip", help="undo a session's skip, so the next /summarize of the day reads it; no session: list skips")
    s.add_argument("session", nargs="?")
    s.add_argument("--reason", help="why (kept in the log)")
    s.set_defaults(fn=cmd_unskip)

    s = sub.add_parser("fading", help="choose the fading rule for levels 4 to 6")
    s.add_argument("rule", choices=["last_use", "need"])
    s.add_argument("--reason", required=True)
    s.set_defaults(fn=cmd_fading)

    s = sub.add_parser("check", help="run every check")
    s.set_defaults(fn=cmd_check)

    s = sub.add_parser("status", help="sizes and counts")
    s.set_defaults(fn=cmd_status)

    s = sub.add_parser("doctor", help="look for problems: checks, refused updates, unreadable sessions, loose ends, "
                                      "install, tests (reads only)")
    s.add_argument("--quick", action="store_true", help="leave out the sessions, the install check and the tests")
    s.set_defaults(fn=cmd_doctor)

    s = sub.add_parser("rollback", help="put the memory back as it was at the end of a day (the log keeps "
                                        "everything; --undo takes it back)")
    s.add_argument("day", nargs="?", help="YYYY-MM-DD; a day runs until 5:00 AM")
    s.add_argument("--undo", action="store_true", help="take back the last rollback")
    s.add_argument("--last-update", action="store_true", help="undo only the last update; its summaries wait again")
    s.add_argument("--take-out", metavar="ID", help="take one block on levels 1 to 3 back out; it waits to be placed again")
    s.add_argument("--dry-run", action="store_true", help="only say what it would undo")
    s.add_argument("--reason", help="why, kept in the log")
    s.add_argument("--yes", action="store_true", help="don't ask")
    s.set_defaults(fn=cmd_rollback)

    s = sub.add_parser("fix", help="fixes agents suggested to old blocks: list, show, approve, decline <ID>")
    s.add_argument("action", choices=["list", "show", "approve", "decline"])
    s.add_argument("fix", nargs="?")
    s.add_argument("--all", action="store_true", help="list: decided ones too")
    s.add_argument("--reason", help="decline: why (optional)")
    s.add_argument("--yes", action="store_true", help="approve: don't ask")
    s.set_defaults(fn=cmd_fix)

    s = sub.add_parser("evaluate", help="evaluate the memory now, and add the result to eval/log.md")
    s.add_argument("--note", help="why you ran it, kept with the result (e.g. after changing the fading rule)")
    s.add_argument("--log", action="store_true", help="show every earlier run instead")
    s.set_defaults(fn=cmd_evaluate)

    s = sub.add_parser("dream", help="dreaming: on, off, budget <tokens>, list, show <key>, sources <key>, delete <key>")
    s.add_argument("action", choices=["on", "off", "budget", "list", "show", "sources", "delete"])
    s.add_argument("value", nargs="?")
    s.add_argument("--yes", action="store_true", help="delete: don't ask")
    s.set_defaults(fn=cmd_dream)

    s = sub.add_parser("milestones", help="your milestones: list, show <thread>, check, new <name>, log, "
                       "delete <thread> [--milestone 'YYYY-MM-DD — title']")
    s.add_argument("action", choices=["list", "show", "check", "new", "log", "delete"])
    s.add_argument("value", nargs="?")
    s.add_argument("--about")
    s.add_argument("--milestone", help="delete: only this milestone (its date, or 'date — title')")
    s.add_argument("--reason", help="delete: why, kept in the milestones log (optional)")
    s.add_argument("--yes", action="store_true", help="delete: don't ask")
    s.set_defaults(fn=cmd_milestones)

    s = sub.add_parser("people", help="your people (profile/people/): list, show <name>, check, new <name>, "
                                      "archive <name>, unarchive <name>")
    s.add_argument("action", choices=["list", "show", "check", "new", "archive", "unarchive"])
    s.add_argument("value", nargs="?")
    s.set_defaults(fn=cmd_people)

    s = sub.add_parser("config", help="show or set config (e.g. night.dry_run false)")
    s.add_argument("action", choices=["show", "set"])
    s.add_argument("key", nargs="?")
    s.add_argument("value", nargs="?")
    s.set_defaults(fn=cmd_config)
    return p


def _start_app(store: str | None) -> None:
    """The Dreaming app of Work System on this folder's memory; it closes this terminal once its
    window shows."""
    from . import config
    from .launch import start_app
    from .store import Store, StoreError

    try:
        Store(store)
    except StoreError as e:
        sys.exit(f"No memory here: {e}")
    if store is not None:
        sys.exit("Open another memory from Dreaming (its memory menu), or type `dreaming` in its folder.")
    if not start_app(config.REPO):
        sys.exit("Dreaming, the app, comes with Work System, which isn't installed. The commands still work: memtool --help.")
    print("Opening Dreaming…")


def main(argv=None):
    _utf8()
    argv = sys.argv[1:] if argv is None else argv
    # No command: the Dreaming app (Work System). --pipe: the app's way in.
    mode = next((a for a in argv if a == "--pipe"), None)
    rest = [a for a in argv if a != "--pipe"]
    if not rest or (len(rest) == 2 and rest[0] == "--store"):
        store = rest[1] if len(rest) == 2 else None
        if mode == "--pipe":  # the Dreaming app's way in (Work System); see memsys/pipe.py
            from .pipe import serve as pipe

            pipe(store)
        else:
            _start_app(store)
        return
    args = build_parser().parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
