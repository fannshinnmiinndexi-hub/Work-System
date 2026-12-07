"""`memtool --pipe`: the Dreaming app's way in. One JSON object per line on stdin,
{"id": 7, "call": "level", "args": {"n": "1"}}, answered by one line on stdout,
{"id": 7, "result": ...} or {"id": 7, "error": "...", "status": 400}. Add "post": true for the
POST side of a name both sides have (evaluate: GET reads the log, POST runs). The calls are api.py's.
Each runs on its own thread, so a long doctor run
doesn't hold up the rest; the functions take the store's lock as always. No port, no server:
only the process that started this one can talk to it. It ends when stdin closes."""

from __future__ import annotations

import json
import sys
import threading
import traceback
from dataclasses import dataclass
from pathlib import Path

from . import api, config

CALLS = sorted(set(api.GET) | set(api.POST))
# These use search/evaluation or refresh the index after a write.
NUMERIC_CALLS = {"search", "search/keywords", "evaluate", "fix/approve", "rollback/do", "update-undo/do", "rollback-undo/do"}


@dataclass
class Context:
    store_path: str | None
    repo: Path


def _text(v) -> str:
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def answer(ctx: Context, line: str) -> dict | None:
    """The reply to one line, or None for a blank one."""
    line = line.strip()
    if not line:
        return None
    try:
        msg = json.loads(line)
    except ValueError:
        return {"id": None, "error": "Not JSON.", "status": 400}
    if not isinstance(msg, dict):
        return {"id": None, "error": "Not a call.", "status": 400}
    rid = msg.get("id")
    name, args = msg.get("call"), msg.get("args") or {}
    tables = (api.POST, api.GET) if msg.get("post") is True else (api.GET, api.POST)
    fn = next((t[name] for t in tables if isinstance(name, str) and name in t), None)
    if not fn:
        return {"id": rid, "error": f"No {name}.", "status": 404}
    if not isinstance(args, dict):
        return {"id": rid, "error": "args must be an object.", "status": 400}
    # GET handlers read their query (strings), POST handlers their body: both get the args.
    q = {k: _text(v) for k, v in args.items() if v is not None}
    try:
        return {"id": rid, "result": fn(ctx, q, args)}
    except api.ApiError as e:
        return {"id": rid, "error": str(e), "status": e.status}
    except Exception as e:  # noqa: BLE001 - the app shows it rather than hanging
        traceback.print_exc(file=sys.stderr)
        return {"id": rid, "error": f"{type(e).__name__}: {e}", "status": 500}


def serve(store_path: str | None = None, repo: Path | None = None, stdin=None, stdout=None) -> None:
    ctx = Context(store_path, repo or config.REPO)
    if stdout is None:
        # The replies own stdout; anything a function prints goes to stderr instead.
        for s in (sys.stdin, sys.stdout, sys.stderr):
            try:
                s.reconfigure(encoding="utf-8", newline="\n")
            except (AttributeError, ValueError):
                pass
        stdout, sys.stdout = sys.stdout, sys.stderr
    stdin = stdin or sys.stdin
    # Keep the native import on the main thread (first use on Windows can hang when
    # started inside concurrent workers), but let the lightweight views run before it.
    numeric_ready = False
    out_lock = threading.Lock()
    threads = []

    def run(line: str) -> None:
        reply = answer(ctx, line)
        if reply is None:
            return
        text = json.dumps(reply, ensure_ascii=False, default=str)
        with out_lock:
            stdout.write(text + "\n")
            stdout.flush()

    with out_lock:  # the app waits for this before its first call
        stdout.write(json.dumps({"ready": True, "calls": CALLS}) + "\n")
        stdout.flush()
    for line in stdin:
        if not numeric_ready:
            try:
                msg = json.loads(line)
                needs_numeric = isinstance(msg, dict) and isinstance(msg.get("call"), str) and msg["call"] in NUMERIC_CALLS
            except ValueError:
                needs_numeric = False
            if needs_numeric:
                numeric_ready = True
                try:
                    from . import numeric  # noqa: F401 - initialize before starting its workers
                except Exception:
                    traceback.print_exc(file=sys.stderr)
        t = threading.Thread(target=run, args=(line,), daemon=True)
        t.start()
        threads.append(t)
        threads = [x for x in threads if x.is_alive()]
    for t in threads:  # stdin closed: let calls already running finish
        t.join(timeout=30)
