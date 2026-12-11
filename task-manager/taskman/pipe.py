"""`tasktool --pipe`: Work's way in (its window and its clock), as Dreaming's is `memtool --pipe`. One
JSON object per line on stdin, {"id": 7, "call": "board", "args": {...}}, answered by one line on
stdout, {"id": 7, "result": ...} or {"id": 7, "error": "...", "status": 400}. A change through it is
the user's, made in the window; `ran` is the clock's (by "work"). It ends when stdin closes."""

from __future__ import annotations

import json
import sys
from datetime import datetime

from . import __version__, clock
from .checks import Refused
from .store import Tasks, now_local


def _now(args: dict) -> datetime:
    t = clock.parse(args.get("now")) if isinstance(args.get("now"), str) else None
    return t or now_local()


def calls(tasks: Tasks):
    def change(op, keys):
        def fn(a):
            fields = {k: a.get(k) for k in keys if k in a}
            e = tasks.do(op, "user", None, **fields)
            return {"entry": e, "board": clock.board(tasks.state(), _now(a))}
        return fn

    def due(a):
        since, now = clock.parse(a.get("since")), _now(a)
        if not since:
            raise Refused("since: a date and time.")
        return clock.due(tasks.state(), since, now)

    def ran(a):
        e = tasks.do("ran", "work" if a.get("by") != "user" else "user", None, id=a.get("id"), due=a.get("due"), conversation=a.get("conversation"))
        return {"entry": e}

    return {
        "hello": lambda a: {"version": __version__, "folder": str(tasks.root), "list": str(tasks.path)},
        "board": lambda a: clock.board(tasks.state(), _now(a)),
        "item": lambda a: {**tasks.item(a.get("id")), "flags": clock.flags(tasks.item(a.get("id")), _now(a))},
        "log": lambda a: tasks.history(a.get("id"), int(a.get("limit") or 50)),
        "due": due,
        "add": change("add", ("item",)),
        "change": change("change", ("id", "set")),
        "tick": change("tick", ("id", "day")),
        "untick": change("untick", ("id", "day")),
        "close": change("close", ("id", "state")),
        "reopen": change("reopen", ("id",)),
        "start": change("start", ("id",)),
        "stop": change("stop", ("id",)),
        "accept": change("accept", ("sid",)),
        "decline": change("decline", ("sid",)),
        "skip": change("skip", ("id", "due")),
        # Her switch in Work's Settings: "limited" or "all" (agents may do all she can).
        "settings": lambda a: ({"settings": tasks.state()["settings"]} if "agents" not in a
                               else (tasks.do("settings", "user", None, agents=a.get("agents")), {"settings": tasks.state()["settings"]})[1]),
        "ran": ran,
    }


def answer(table: dict, line: str) -> dict | None:
    line = line.strip()
    if not line:
        return None
    try:
        msg = json.loads(line)
    except ValueError:
        return {"id": None, "error": "Not JSON.", "status": 400}
    if not isinstance(msg, dict):
        return {"id": None, "error": "Not a call.", "status": 400}
    rid, name, args = msg.get("id"), msg.get("call"), msg.get("args") or {}
    fn = table.get(name) if isinstance(name, str) else None
    if not fn:
        return {"id": rid, "error": f"No {name}.", "status": 404}
    if not isinstance(args, dict):
        return {"id": rid, "error": "args must be an object.", "status": 400}
    try:
        return {"id": rid, "result": fn(args)}
    except Refused as e:
        return {"id": rid, "error": str(e), "status": 400}
    except Exception as e:  # noqa: BLE001 - one bad call never ends the pipe
        return {"id": rid, "error": f"{type(e).__name__}: {e}", "status": 500}


def serve(root, stdin=None, stdout=None) -> None:
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    table = calls(Tasks(root))
    for line in stdin:
        out = answer(table, line)
        if out is not None:
            stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
            stdout.flush()
