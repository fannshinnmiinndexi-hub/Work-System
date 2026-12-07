"""The agents a memory serves: where each keeps its sessions, and how to read them.

Claude Code, Codex (with any model it runs, DeepSeek included) and Grok. For each, an adapter
knows where its transcripts are, which folder a session was opened in, and how its transcript
turns into entries.

How a session gets its level 1 differs by agent:
  claude  the SessionStart hook in ~/.claude/settings.json
  codex   the SessionStart hook in ~/.codex/hooks.json (the user approves it once, in /hooks)
  grok    a rule in ~/.grok/rules tells it to run `mem start` first; Grok shows hooks' output
          to the user only, not to the model
`mem start` serves any other agent that reads instructions and runs commands, the same way.

A hook registers its session at once. `mem start` can't know the agent's own session ID, so it
makes a memory ID and claims it; the transcript, found later by the folder it was opened in,
holds that ID in `mem start`'s output, and is registered under it. At wrap-up the day looks
through every agent's sessions this way, so a session no hook saw is kept too.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
from pathlib import Path

from .records import _local, _tool_line, agent_name, split_user_text
from .textutil import day_of, normalize_newlines

CLAIM_RE = re.compile(rb"This session's memory ID: (\d{8}-[0-9a-f]{4,32})")


def _home(env: str, name: str) -> Path:
    return Path(os.environ.get(env) or Path.home() / name)


def claude_home() -> Path:
    return _home("CLAUDE_CONFIG_DIR", ".claude")


def codex_home() -> Path:
    return _home("CODEX_HOME", ".codex")


def grok_home() -> Path:
    return _home("GROK_HOME", ".grok")


def _iso(ts) -> str:
    if isinstance(ts, (int, float)):
        return dt.datetime.fromtimestamp(ts, dt.timezone.utc).isoformat()
    return ts if isinstance(ts, str) else ""


def _date(ts) -> str | None:
    try:
        return day_of(dt.datetime.fromisoformat(_iso(ts).replace("Z", "+00:00")).astimezone().replace(tzinfo=None))
    except ValueError:
        return None


# parsers: transcript lines -> entry dicts, as records.parse_claude_lines makes them -----------

CODEX_HARNESS = ("# AGENTS.md instructions", "<environment_context>", "<user_instructions>", "<turn_aborted>",
                 "<user_shell_command>", "<INSTRUCTIONS>")


def parse_codex_lines(lines: list[bytes], names: dict | None = None) -> list[dict]:
    """Codex rollout files (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl): one item per line."""
    out: list[dict] = []
    model = None
    for raw in lines:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        typ, p = obj.get("type"), obj.get("payload") or {}
        if not isinstance(p, dict):
            continue
        if typ == "turn_context":
            model = p.get("model") or model
            continue
        if typ != "response_item":
            continue
        ts, date = _local(_iso(obj.get("timestamp")))
        name = (names or {}).get(model) or f"Codex ({model})" if model else "Codex"
        pt = p.get("type")
        if pt == "message" and p.get("role") == "user":
            for c in p.get("content") or []:
                t = c.get("text") if isinstance(c, dict) and c.get("type") == "input_text" else None
                if not t or t.lstrip().startswith(CODEX_HARNESS):
                    continue
                for kind, part in split_user_text(t):
                    out.append({"kind": kind, "text": part, "ts": ts, "date": date, "agent": None, "uuid": ""})
        elif pt == "message" and p.get("role") == "assistant":
            for c in p.get("content") or []:
                t = c.get("text") if isinstance(c, dict) and c.get("type") == "output_text" else None
                if t and t.strip():
                    out.append({"kind": "agent", "text": normalize_newlines(t).strip("\n"), "ts": ts, "date": date,
                                "agent": name, "uuid": ""})
        elif pt in ("function_call", "custom_tool_call", "local_shell_call"):
            args = p.get("arguments") if "arguments" in p else p.get("input") or p.get("action")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {"input": args}
            out.append({"kind": "tool", "text": _tool_line({"name": p.get("name") or pt,
                                                            "input": args if isinstance(args, dict) else {}}),
                        "ts": ts, "date": date, "agent": name, "uuid": ""})
    return out


def parse_grok_lines(lines: list[bytes], names: dict | None = None) -> list[dict]:
    """Grok's updates.jsonl (~/.grok/sessions/<folder>/<session>/): messages arrive in chunks,
    joined here into one entry each. Only whole turns are passed in (see grok_complete)."""
    out: list[dict] = []
    cur: dict | None = None
    model = None

    def flush():
        nonlocal cur
        if cur and cur["text"].strip():
            if cur["kind"] == "user":
                for kind, part in split_user_text(cur["text"]):
                    out.append(dict(cur, kind=kind, text=part, agent=None))
            else:
                out.append(dict(cur, text=normalize_newlines(cur["text"]).strip("\n")))
        cur = None

    for raw in lines:
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        u = (obj.get("params") or {}).get("update") or {}
        k = u.get("sessionUpdate")
        model = ((u.get("_meta") or {}).get("modelId")) or model
        name = (names or {}).get(model) or (f"Grok ({model})" if model else "Grok")
        ts, date = _local(_iso(obj.get("timestamp")))
        if k in ("user_message_chunk", "agent_message_chunk"):
            kind = "user" if k == "user_message_chunk" else "agent"
            c = u.get("content") or {}
            text = c.get("text", "") if isinstance(c, dict) and c.get("type") == "text" else ""
            if cur and cur["kind"] == kind:
                cur["text"] += text
            else:
                flush()
                cur = {"kind": kind, "text": text, "ts": ts, "date": date, "agent": name, "uuid": ""}
        elif k == "tool_call":
            flush()
            raw_in = u.get("rawInput") if isinstance(u.get("rawInput"), dict) else {}
            out.append({"kind": "tool", "text": _tool_line({"name": u.get("title") or u.get("kind") or "tool",
                                                            "input": raw_in}),
                        "ts": ts, "date": date, "agent": name, "uuid": ""})
        elif k == "turn_completed":
            flush()
    flush()
    return out


def grok_complete(lines: list[bytes]) -> list[bytes]:
    """The lines up to the last finished turn, so a message is never read half written."""
    for i in range(len(lines) - 1, -1, -1):
        if b'"turn_completed"' in lines[i]:
            return lines[: i + 1]
    return []


PARSERS = {"codex": parse_codex_lines, "grok": parse_grok_lines}


# finding sessions ------------------------------------------------------------------------------

def _scan_dates(path: Path, stamp) -> set:
    dates = set()
    with open(path, "rb") as f:
        for line in f:
            try:
                d = _date(stamp(json.loads(line)))
            except (json.JSONDecodeError, AttributeError, TypeError):
                continue
            if d:
                dates.add(d)
    return dates


def _first_json(path: Path, n: int = 40):
    with open(path, "rb") as f:
        for i, line in enumerate(f):
            if i >= n:
                return
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def transcripts(since: float):
    """Every agent session touched since `since` (a timestamp): dicts with agent, id, path,
    format, cwd and a function giving the local dates it has entries on."""
    base = claude_home() / "projects"
    for t in sorted(base.glob("*/*.jsonl")) if base.is_dir() else []:
        if t.stat().st_mtime < since:
            continue
        cwd = next((d.get("cwd") for d in _first_json(t) if isinstance(d, dict) and d.get("cwd")), None)
        yield {"agent": "claude", "id": t.stem, "path": t, "format": "claude", "cwd": cwd,
               "dates": lambda t=t: _scan_dates(t, lambda d: d.get("timestamp"))}
    base = codex_home() / "sessions"
    for t in sorted(base.glob("*/*/*/rollout-*.jsonl")) if base.is_dir() else []:
        if t.stat().st_mtime < since:
            continue
        meta = next((d.get("payload") for d in _first_json(t, 5) if d.get("type") == "session_meta"), None) or {}
        if meta.get("source") == "exec" or meta.get("thread_source") not in (None, "user"):
            continue  # run by another program or agent, or a subagent: not a session the user held
        yield {"agent": "codex", "id": meta.get("id") or t.stem, "path": t, "format": "codex", "cwd": meta.get("cwd"),
               "dates": lambda t=t: _scan_dates(t, lambda d: d.get("timestamp"))}
    base = grok_home() / "sessions"
    for t in sorted(base.glob("*/*/updates.jsonl")) if base.is_dir() else []:
        if t.stat().st_mtime < since:
            continue
        try:
            cwd = json.loads((t.parent / "summary.json").read_text(encoding="utf-8")).get("info", {}).get("cwd")
        except (OSError, json.JSONDecodeError):
            cwd = None
        yield {"agent": "grok", "id": t.parent.name, "path": t, "format": "grok", "cwd": cwd,
               "dates": lambda t=t: _scan_dates(t, lambda d: d.get("timestamp"))}


def claimed_id(path: Path, claims: dict) -> str | None:
    """The memory ID `mem start` gave this session, if its transcript holds one still unbound."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    for m in CLAIM_RE.finditer(data):
        sid = m.group(1).decode()
        if sid in claims and not claims[sid].get("transcript"):
            return sid
    return None


def installed_at(store) -> float:
    """When this store was made: sessions before it were never this memory's."""
    try:
        with open(store.p("log", "log.jsonl"), encoding="utf-8") as f:
            return dt.datetime.fromisoformat(json.loads(f.readline())["ts"]).timestamp()
    except (OSError, ValueError, KeyError):
        return 0.0


def register_found(store, t: dict, date: str | None = None) -> tuple[str, bool]:
    """Register a found transcript (under its claimed memory ID, if it has one); (ID, was it new)."""
    known = store.records.find(t["id"])
    if known:
        return known, False
    claims = store.records.claims()
    sid = claimed_id(t["path"], claims)
    dates = t["dates"]()
    sid = store.records.register(t["id"], str(t["path"]), date or (min(dates) if dates else None),
                                 fmt=t["format"], sid=sid)
    return sid, True


def discover(store) -> list[str]:
    """Register the sessions this system serves that no hook registered, since it was installed.
    Returns the IDs added."""
    from . import config, system

    if not system._same(store.root.resolve(), (config.REPO / "store").resolve()):
        return []  # a store named by hand (--store): only the system's own store serves its folder
    since = installed_at(store)
    day0 = day_of(dt.datetime.fromtimestamp(since)) if since else "0000"
    added = []
    for t in transcripts(since):
        if not t["cwd"] or not system.serves(t["cwd"]) or store.records.find(t["id"]):
            continue
        if not any(d >= day0 for d in t["dates"]()):
            continue
        sid, new = register_found(store, t)
        if new:
            added.append(sid)
    return added
