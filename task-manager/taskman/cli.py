"""`mem task`: the agents' command for the list (DESIGN.md "Agents"). It acts as the agent that runs
it (Claude Code, Codex or Grok, told by its environment); the user changes the list in Work's window.
--suggest: the change waits for her to accept it. When she lets agents do all she can (Work's
Settings, the list's `settings`), an agent may also give a run its permissions, change a run she
gave them, accept or decline suggestions and skip a missed run."""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import checks, clock, note
from .checks import Refused
from .store import Tasks, now_local


def who() -> str:
    e = os.environ
    if e.get("GROK_SESSION_ID") or e.get("GROK_HOOK_EVENT"):
        return "grok"
    if any(k.startswith("CODEX_") for k in e):
        return "codex"
    if e.get("CLAUDECODE") or e.get("CLAUDE_CODE_ENTRYPOINT"):
        return "claude"
    return "agent"


def _moment(s: str) -> str:
    s = s.strip().replace(" ", "T")
    if not checks.moment(s):
        raise Refused(f"{s!r}: a date (2026-12-12) or a date and time (2026-12-12 09:00).")
    return s


def _fields(a, adding: bool) -> dict:
    f = {}
    if getattr(a, "what", None):
        f["what"] = a.what
    if a.owner:
        f["owner"] = a.owner
    if a.at:
        f.update(repeat="once", when=_moment(a.at))
    if a.habit is not None:
        f.update(repeat="weekdays", days=[d.strip().lower() for d in (a.days or ",".join(checks.DAYS)).split(",") if d.strip()],
                 when=a.habit or None)
    elif a.days:
        f["days"] = [d.strip().lower() for d in a.days.split(",") if d.strip()]
    if a.every:
        f.update(repeat="interval", every=a.every)
        if a.between:
            f["between"] = [t.strip() for t in a.between.split("-")]
    if getattr(a, "no_time", False):
        f["when"] = None
    if a.check_by:
        f["check_by"] = _moment(a.check_by)
    if getattr(a, "no_check_by", False):
        f["check_by"] = None
    for k in ("folder", "block", "group", "message", "note", "permissions"):
        v = getattr(a, k, None)
        if v is not None:
            f[k] = str(Path(v).resolve()) if k == "folder" else v
    if adding and f.get("repeat") == "weekdays" and f.get("when") is None:
        f.pop("when")
    return f


def _print_items(items, now, as_json):
    if as_json:
        print(json.dumps(items, ensure_ascii=False, indent=1))
        return
    for i in items:
        print(note.line(i, now))
    if not items:
        print("Nothing on the list.")


def run(argv, root) -> int:
    p = argparse.ArgumentParser(prog="mem task", description=__doc__)
    sub = p.add_subparsers(dest="cmd", required=True)

    def item_opts(sp, adding):
        sp.add_argument("--owner", choices=checks.OWNERS, help="who owes it (default: the user)")
        sp.add_argument("--at", help="once, at a date or a date and time: 2026-12-12 or '2026-12-12 09:00'")
        sp.add_argument("--habit", nargs="?", const="", metavar="HH:MM", help="a habit on --days, at a time of day if given")
        sp.add_argument("--days", help="for a habit: mon,tue,wed,thu,fri,sat,sun (default every day)")
        sp.add_argument("--every", type=int, metavar="MIN", help="an interval reminder, every so many minutes while it runs")
        sp.add_argument("--between", metavar="HH:MM-HH:MM", help="its hours")
        sp.add_argument("--check-by", help="when to look again at something waited on")
        sp.add_argument("--folder", help="its project folder (a run starts there)")
        sp.add_argument("--block", help="the memory block it came from")
        sp.add_argument("--group", help="a habit's group, such as Morning")
        sp.add_argument("--message", help="for an agent's item with a time: the first message its run starts with")
        sp.add_argument("--permissions", choices=checks.PERMISSIONS,
                        help="a run's permissions; anything but ask only when the user lets agents do all she can")
        sp.add_argument("--note", help="a note on it")
        sp.add_argument("--session", help="this session's memory ID")
        sp.add_argument("--suggest", action="store_true", help="don't make it: suggest it, for the user to accept")
        sp.add_argument("--why", help="with --suggest: why, in a line")
        if not adding:
            sp.add_argument("--no-time", action="store_true", help="clear its time")
            sp.add_argument("--no-check-by", action="store_true", help="clear its check-by")

    sp = sub.add_parser("list", help="the open items (--all: closed too)")
    sp.add_argument("--all", action="store_true")
    sp.add_argument("--json", action="store_true")
    sp = sub.add_parser("show", help="one item, with its log")
    sp.add_argument("id")
    sp.add_argument("--json", action="store_true")
    sp = sub.add_parser("add", help="add an item")
    sp.add_argument("what")
    item_opts(sp, True)
    sp = sub.add_parser("change", help="change an item")
    sp.add_argument("id")
    sp.add_argument("--what")
    item_opts(sp, False)
    for name, h in (("tick", "tick a habit for a day"), ("untick", "untick it")):
        sp = sub.add_parser(name, help=h)
        sp.add_argument("id")
        sp.add_argument("--day", help="default today")
        sp.add_argument("--session")
        sp.add_argument("--suggest", action="store_true")
        sp.add_argument("--why")
    sp = sub.add_parser("close", help="close an item: --done or --dropped")
    sp.add_argument("id")
    g = sp.add_mutually_exclusive_group(required=True)
    g.add_argument("--done", action="store_true")
    g.add_argument("--dropped", action="store_true")
    sp.add_argument("--session")
    sp.add_argument("--suggest", action="store_true")
    sp.add_argument("--why")
    sp = sub.add_parser("reopen", help="open a closed item again")
    sp.add_argument("id")
    sp.add_argument("--session")
    sp.add_argument("--suggest", action="store_true")
    sp.add_argument("--why")
    for name, h in (("start", "start an interval reminder"), ("stop", "stop it")):
        sp = sub.add_parser(name, help=h)
        sp.add_argument("id")
        sp.add_argument("--session")
    for name, h in (("accept", "accept a suggestion (only when the user lets agents do all she can)"),
                    ("decline", "decline a suggestion (likewise)")):
        sp = sub.add_parser(name, help=h)
        sp.add_argument("sid")
        sp.add_argument("--session")
    sp = sub.add_parser("skip", help="skip a missed run (only when the user lets agents do all she can)")
    sp.add_argument("id")
    sp.add_argument("--due", required=True, help="the run's time, as the list shows it: 2026-12-12T09:00")
    sp.add_argument("--session")
    sp = sub.add_parser("settings", help="what the user lets agents do in the list (she sets it in Work's Settings)")
    sp = sub.add_parser("log", help="the list's log (of one item if given)")
    sp.add_argument("id", nargs="?")
    sp.add_argument("--limit", type=int, default=30)

    a = p.parse_args(argv)
    tasks, by, now = Tasks(root), who(), now_local()
    try:
        if a.cmd == "list":
            st = tasks.state()
            items = [i for i in st["items"].values() if a.all or i["state"] == "open"]
            _print_items(items, now, a.json)
            if not a.json and st["suggestions"]:
                waiting = [s for s in st["suggestions"].values() if s["state"] == "open"]
                if waiting:
                    print(f"{len(waiting)} suggestion(s) wait for the user.")
            return 0
        if a.cmd == "show":
            item = tasks.item(a.id)
            if a.json:
                print(json.dumps({**item, "flags": clock.flags(item, now)}, ensure_ascii=False, indent=1))
            else:
                print(note.line(item, now))
                for k in ("message", "permissions", "note", "block", "group"):
                    if item.get(k):
                        print(f"{k}: {item[k]}")
                for e in tasks.history(a.id, 10):
                    print(f"  {e['at'][:16].replace('T', ' ')} {note.NAMES.get(e['by'], e['by'])}: {e['op']}")
            return 0
        if a.cmd == "settings":
            from .store import agents_all
            print("Agents may do all the user can in the list." if agents_all(tasks.state()) else
                  "Agents are limited: a run's permissions, changes to a run she gave them, accepting, declining "
                  "and skipping are hers (suggest instead). She can change this in Work's Settings.")
            return 0
        if a.cmd in ("start", "stop", "accept", "decline", "skip"):
            fields = {"sid": a.sid} if a.cmd in ("accept", "decline") else {"id": a.id}
            if a.cmd == "skip":
                fields["due"] = _moment(a.due)
            e = tasks.do(a.cmd, by, a.session, **fields)
            print(f"Done: {a.cmd} {fields.get('sid') or fields.get('id')}.")
            return 0
        if a.cmd == "log":
            for e in tasks.history(a.id, a.limit):
                print(json.dumps(e, ensure_ascii=False))
            return 0
        if a.cmd == "add":
            change = {"op": "add", "item": {"what": a.what, **_fields(a, True)}}
        elif a.cmd == "change":
            change = {"op": "change", "id": a.id, "set": _fields(a, False)}
        elif a.cmd in ("tick", "untick"):
            change = {"op": a.cmd, "id": a.id, "day": a.day or now.date().isoformat()}
        elif a.cmd == "close":
            change = {"op": "close", "id": a.id, "state": "done" if a.done else "dropped"}
        else:
            change = {"op": "reopen", "id": a.id}
        if a.suggest:
            e = tasks.do("suggest", by, a.session, change=change, why=a.why)
            print(f"Suggested ({e['sid']}); it waits for the user to accept it.")
            return 0
        op = change.pop("op")
        e = tasks.do(op, by, a.session, **change)
        item = tasks.item(e["id"])
        print(("Added: " if op == "add" else "Done: ") + note.line(item, now))
        return 0
    except Refused as err:
        print(f"Refused: {err}", file=sys.stderr)
        return 2


def main(argv=None, root=None) -> int:
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    root = Path(root) if root else Path(__file__).resolve().parent.parent
    return run(sys.argv[1:] if argv is None else argv, root)
