"""Session records: a parser turns an agent's transcript into numbered entries.

Entries are written once and never edited. Re-parsing a transcript that has grown only
appends; earlier entries stay byte for byte, so citations never go stale.

Entry kinds:
  user     what the user typed (only this counts as the user's line)
  paste    text the user pasted; kept word for word, but not the user's own words
  command  a slash command or shell command the user ran
  agent    an agent's reply, with the agent named
  tool     one line per tool call
Tool results, system and hook text, thinking, and compaction summaries are left out.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import os
import re
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from .config import from_portable, to_portable
from .textutil import day_of, normalize_newlines, sha256_bytes, today as _today
from . import fsutil

KINDS = ("user", "paste", "command", "agent", "tool", "system")
QUOTABLE = ("user", "paste", "agent")

# Harness text that arrives inside the user's turn but was not typed by the user.
DROP_TAGS = (
    "system-reminder",
    "local-command-caveat",
    "local-command-stdout",
    "local-command-stderr",
    "command-message",
    "command-args",
    "command-contents",
    "bash-stdout",
    "bash-stderr",
    "ide_opened_file",
    "ide_selection",
    "ide_diagnostics",
    "user-prompt-submit-hook",
    "task-notification",
    "side-sessions-event",
    "ci-monitor-event",
    "user-memory-input",
    "tools-used-before-summary",
    "previous-conversation",
    "fork-boilerplate",
    # Messages to the agent from other agents, not from the user: a subagent's report, another
    # session's, a teammate's, a channel's. The agent's next reply says what it took from them.
    "agent-message",
    "cross-session-message",
    "teammate-message",
    "channel",
)
# Who wrote a turn, as newer Claude Code marks it (origin.kind): only "human" turns are the user's.
NOT_THE_USER = ("peer", "coordinator")
HARNESS_LINES = {
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
}

_TAG_RE = re.compile(r"<([A-Za-z][\w-]*)(?:\s[^<>]*)?>(.*?)</\1(?:\s[^<>]*)?>", re.S)


class RecordError(RuntimeError):
    pass


@dataclass
class Entry:
    n: int
    kind: str
    text: str
    ts: str
    date: str
    agent: str | None = None
    uuid: str = ""

    @property
    def eid(self) -> str:
        return f"e{self.n:03d}"


_PASTE_BLOCK = re.compile(r"<pasted_content[^>]*>.*?</pasted_content[^>]*>", re.S)


def typed_text(e: "Entry") -> str:
    """What the user typed in an entry: pasted blocks left out."""
    if e.kind != "user":
        return ""
    text = _PASTE_BLOCK.sub(" ", e.text)
    if re.search(r"<!--\s*reply(?:\s+\d+)?\s*-->", text):
        text = "\n".join(line for line in text.split("\n") if not line.lstrip().startswith(">"))
    return text


def eid_num(eid: str) -> int:
    m = re.fullmatch(r"e(\d+)", eid)
    if not m:
        raise RecordError(f"not an entry id: {eid!r}")
    return int(m.group(1))


def agent_name(model: str | None, overrides: dict | None = None) -> str:
    """A fixed name per agent, such as 'Claude (Opus 5.5)'."""
    overrides = overrides or {}
    if not model:
        return "Agent"
    if model in overrides:
        return overrides[model]
    m = re.fullmatch(r"claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?", model)
    if m:
        ver = m.group(2) + (f".{m.group(3)}" if m.group(3) else "")
        return f"Claude ({m.group(1).capitalize()} {ver})"
    m = re.fullmatch(r"claude-(\d)-(\d)-(opus|sonnet|haiku)(?:-\d{8})?", model)
    if m:
        return f"Claude ({m.group(3).capitalize()} {m.group(1)}.{m.group(2)})"
    if model.startswith("claude"):
        return f"Claude ({model})"
    return model


def _local(ts: str) -> tuple[str, str]:
    try:
        t = dt.datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if t.tzinfo is not None:
            t = t.astimezone()
        t = t.replace(microsecond=0, tzinfo=None)
        return t.isoformat(sep=" "), day_of(t)
    except (ValueError, AttributeError):
        today = _today()
        return today, today


def split_user_text(text: str) -> list[tuple[str, str]]:
    """Split a user turn's text into (kind, text) parts, in order."""
    text = normalize_newlines(text)
    parts: list[tuple[str, str]] = []
    typed: list[str] = []
    pos = 0

    def flush_typed():
        chunk = "".join(typed).strip()
        typed.clear()
        if not chunk:
            return
        lines = [ln for ln in chunk.split("\n") if ln.strip() not in HARNESS_LINES]
        chunk = "\n".join(lines).strip()
        if chunk:
            parts.append(("user", chunk))

    for m in _TAG_RE.finditer(text):
        tag, body = m.group(1), m.group(2)
        typed.append(text[pos : m.start()])
        pos = m.end()
        if tag.startswith("pasted_content"):
            flush_typed()
            if body.strip():
                parts.append(("paste", body.strip("\n")))
        elif tag == "command-name":
            flush_typed()
            args = re.search(r"<command-args>(.*?)</command-args>", text[m.end() :], re.S)
            cmd = body.strip() + (f" {args.group(1).strip()}" if args and args.group(1).strip() else "")
            parts.append(("command", cmd))
        elif tag == "bash-input":
            flush_typed()
            parts.append(("command", "! " + body.strip()))
        elif tag in DROP_TAGS:
            continue
        else:
            # An unknown tag stays as typed: the user may write markup themselves.
            typed.append(m.group(0))
    typed.append(text[pos:])
    flush_typed()
    return parts


def _tool_line(block: dict) -> str:
    name = block.get("name", "tool")
    inp = block.get("input") or {}
    summary = ""
    for key in ("description", "command", "cmd", "file_path", "path", "pattern", "url", "query", "prompt", "skill"):
        v = inp.get(key)
        if isinstance(v, str) and v.strip():
            summary = v
            break
    if not summary:
        for v in inp.values():
            if isinstance(v, str) and v.strip():
                summary = v
                break
    summary = re.sub(r"\s+", " ", summary).strip()
    if len(summary) > 160:
        summary = summary[:157] + "..."
    return f"{name}: {summary}" if summary else name


def parse_claude_lines(lines: list[bytes], names: dict | None = None) -> list[dict]:
    """Parse Claude Code transcript lines (JSONL) into entry dicts, in file order."""
    out: list[dict] = []
    for raw in lines:
        raw = raw.strip()
        if not raw:
            continue
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            continue
        typ = obj.get("type")
        if typ not in ("user", "assistant") or obj.get("isSidechain"):
            continue
        if obj.get("isMeta") or obj.get("isCompactSummary") or obj.get("isVisibleInTranscriptOnly"):
            continue
        msg = obj.get("message") or {}
        content = msg.get("content")
        ts, date = _local(obj.get("timestamp", ""))
        uuid = obj.get("uuid", "")
        if typ == "user":
            if obj.get("toolUseResult") is not None:
                continue
            origin = obj.get("origin")
            if isinstance(origin, dict) and origin.get("kind") in NOT_THE_USER:
                continue
            texts: list[str] = []
            if isinstance(content, str):
                texts.append(content)
            elif isinstance(content, list):
                for b in content:
                    if isinstance(b, dict) and b.get("type") == "text":
                        texts.append(b.get("text", ""))
            for t in texts:
                for kind, part in split_user_text(t):
                    out.append({"kind": kind, "text": part, "ts": ts, "date": date, "agent": None, "uuid": uuid})
        else:
            model = msg.get("model")
            if model == "<synthetic>":
                continue
            name = agent_name(model, names)
            blocks = content if isinstance(content, list) else [{"type": "text", "text": content or ""}]
            for b in blocks:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text" and (b.get("text") or "").strip():
                    out.append(
                        {"kind": "agent", "text": normalize_newlines(b["text"]).strip("\n"), "ts": ts,
                         "date": date, "agent": name, "uuid": uuid}
                    )
                elif b.get("type") == "tool_use":
                    out.append({"kind": "tool", "text": _tool_line(b), "ts": ts, "date": date,
                                "agent": name, "uuid": uuid})
    return out


class Records:
    """The records folder: one JSONL file per session (the truth) and a readable .md view."""

    def __init__(self, root: Path, names: dict | None = None, user_names=()):
        self.user_names = tuple(user_names or ())
        self.dir = root / "records"
        self.dir.mkdir(parents=True, exist_ok=True)
        self.names = names or {}
        self._cache: dict[str, tuple[int, list[Entry]]] = {}
        self._held = threading.local()

    # sessions map -----------------------------------------------------------
    # Several wrap-ups (threads or processes) may update records at once. Each change to
    # sessions.json is a read-modify-write, so it runs under a lock file; without it one
    # writer's progress is lost and that transcript's lines are read twice. On Windows a
    # rename onto a file someone has open fails for a moment, so reads and the rename retry.
    @property
    def _map_path(self) -> Path:
        return self.dir / "sessions.json"

    @contextlib.contextmanager
    def _map_lock(self, timeout: float = 60.0):
        if getattr(self._held, "depth", 0):
            self._held.depth += 1
            try:
                yield
            finally:
                self._held.depth -= 1
            return
        path = self.dir / "sessions.lock"
        start = time.time()
        while True:
            try:
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.close(fd)
                break
            except (FileExistsError, PermissionError):
                try:
                    if time.time() - path.stat().st_mtime > 600:  # left behind by a crash
                        path.unlink(missing_ok=True)
                        continue
                except FileNotFoundError:
                    continue
                if time.time() - start > timeout:
                    raise RecordError("the records are busy (another session is updating them)")
                time.sleep(0.01)
        self._held.depth = 1
        try:
            yield
        finally:
            self._held.depth = 0
            for _ in range(100):
                try:
                    path.unlink(missing_ok=True)
                    break
                except PermissionError:
                    time.sleep(0.02)

    def sessions(self) -> dict:
        for attempt in range(100):
            try:
                if not self._map_path.exists():
                    return {}
                return json.loads(self._map_path.read_text(encoding="utf-8"))
            except PermissionError:
                if attempt == 99:
                    raise
                time.sleep(0.02)
        return {}

    def _save_sessions(self, m: dict) -> None:
        tmp = self.dir / f"sessions.{os.getpid()}-{threading.get_ident()}.tmp"
        tmp.write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
        for attempt in range(100):
            try:
                fsutil.replace(tmp, self._map_path)
                return
            except PermissionError:
                if attempt == 99:
                    tmp.unlink(missing_ok=True)
                    raise
                time.sleep(0.02)

    def find(self, transcript_id: str) -> str | None:
        for sid, info in self.sessions().items():
            if info.get("transcript_id") == transcript_id:
                return sid
        return None

    def register(self, transcript_id: str, transcript_path: str, date: str | None = None,
                 fmt: str = "claude", sid: str | None = None) -> str:
        """The session ID for a transcript, made on first sight: date + short hex, or the memory
        ID `mem start` claimed for it (`sid`)."""
        with self._map_lock():
            return self._register(transcript_id, transcript_path, date, fmt, sid)

    # memory IDs `mem start` gave before the agent's transcript was known (see memsys/agents.py)
    def claims(self) -> dict:
        p = self.dir / "claims.json"
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}

    def claim(self, agent: str, cwd: str) -> str:
        with self._map_lock():
            claims, m = self.claims(), self.sessions()
            date = _today()
            while True:
                sid = f"{date.replace('-', '')}-{os.urandom(3).hex()}"
                if sid not in m and sid not in claims:
                    break
            claims[sid] = {"agent": agent, "cwd": cwd, "made": dt.datetime.now().isoformat(timespec="seconds")}
            (self.dir / "claims.json").write_text(json.dumps(claims, ensure_ascii=False, indent=1), encoding="utf-8")
            return sid

    def _register(self, transcript_id: str, transcript_path: str, date: str | None, fmt: str,
                  claimed: str | None = None) -> str:
        # kept relative (to this system's folder, or ~/ for the home folder) so the store can move
        transcript_path = to_portable(transcript_path) if transcript_path else transcript_path
        m = self.sessions()
        for sid, info in m.items():
            if info.get("transcript_id") == transcript_id:
                if transcript_path and info.get("transcript") != transcript_path:
                    info["transcript"] = transcript_path
                    self._save_sessions(m)
                return sid
        date = date or _today()
        claims = self.claims()
        if claimed and claimed in claims and not claims[claimed].get("transcript") and claimed not in m:
            claims[claimed]["transcript"] = transcript_id
            (self.dir / "claims.json").write_text(json.dumps(claims, ensure_ascii=False, indent=1), encoding="utf-8")
            m[claimed] = {"transcript_id": transcript_id, "transcript": transcript_path, "format": fmt, "lines": 0,
                          "last_hash": "", "entries": 0, "started": f"{claimed[:4]}-{claimed[4:6]}-{claimed[6:8]}"}
            self._save_sessions(m)
            return claimed
        hexpart = re.sub(r"[^0-9a-f]", "", transcript_id.lower()) or sha256_bytes(transcript_id.encode())
        for width in (4, 6, 8, 12, 32):
            sid = f"{date.replace('-', '')}-{hexpart[:width]}"
            if sid not in m:
                break
        else:
            raise RecordError("could not make a unique session id")
        m[sid] = {
            "transcript_id": transcript_id,
            "transcript": transcript_path,
            "format": fmt,
            "lines": 0,
            "last_hash": "",
            "entries": 0,
            "started": date,
        }
        self._save_sessions(m)
        return sid

    # entries ----------------------------------------------------------------
    def path(self, sid: str) -> Path:
        return self.dir / f"{sid}.jsonl"

    def md_path(self, sid: str) -> Path:
        return self.dir / f"{sid}.md"

    def exists(self, sid: str) -> bool:
        return self.path(sid).exists() or sid in self.sessions()

    def entries(self, sid: str) -> list[Entry]:
        p = self.path(sid)
        try:
            size = p.stat().st_size
        except FileNotFoundError:
            size = -1
        hit = self._cache.get(sid)
        if hit is not None and hit[0] == size:  # reread if another process appended
            return hit[1]
        out: list[Entry] = []
        if size >= 0:
            for line in p.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    out.append(Entry(**json.loads(line)))
        self._cache[sid] = (size, out)
        return out

    def entry(self, sid: str, eid: str) -> Entry | None:
        try:
            n = eid_num(eid)
        except RecordError:
            return None
        es = self.entries(sid)
        if 1 <= n <= len(es) and es[n - 1].n == n:
            return es[n - 1]
        for e in es:
            if e.n == n:
                return e
        return None

    def append(self, sid: str, parsed: list[dict]) -> list[Entry]:
        existing = self.entries(sid)
        start = len(existing)
        new = [Entry(n=start + i + 1, **d) for i, d in enumerate(parsed)]
        if not new:
            return []
        with self.path(sid).open("a", encoding="utf-8", newline="\n") as f:
            for e in new:
                f.write(json.dumps(asdict(e), ensure_ascii=False) + "\n")
        md = self.md_path(sid)
        with md.open("a", encoding="utf-8", newline="\n") as f:
            if start == 0:
                f.write(f"# Record {sid}\n\n")
            for e in new:
                f.write(render_entry(e) + "\n\n")
        self._cache[sid] = (self.path(sid).stat().st_size, existing + new)
        return new

    def update(self, sid: str) -> list[Entry]:
        """Read whatever the transcript gained since last time and append it."""
        with self._map_lock():
            return self._update(sid)

    def _update(self, sid: str) -> list[Entry]:
        m = self.sessions()
        info = m.get(sid)
        if not info:
            raise RecordError(f"unknown session {sid}")
        nothing_read = not info.get("lines") and not info.get("entries")
        if not info.get("transcript"):
            # Registered with no path (Codex gives none to `codex exec` runs, which keep no
            # rollout). An empty path would name this system's own folder; never read it.
            if nothing_read:
                return []
            raise RecordError("the session has no transcript path, but some of it was read")
        p = from_portable(info["transcript"])
        if p.is_dir():
            raise RecordError(f"the transcript path is a folder, not a file: {p}")
        if not p.exists():
            if not info.get("lines") and not info.get("entries"):
                # The start hook registers a session before the agent writes its transcript; one
                # closed with nothing said (or not yet written) never gets a file. Nothing to read.
                return []
            raise RecordError(f"transcript not found: {p}")
        data = p.read_bytes()
        lines = data.split(b"\n")
        complete = lines[:-1]  # the last piece is empty or still being written
        fmt = info.get("format", "claude")
        if fmt == "grok":
            from .agents import grok_complete

            complete = grok_complete(complete)
        consumed = info.get("lines", 0)
        if consumed > len(complete):
            raise RecordError("the transcript is shorter than what was already read; it was rewritten")
        if consumed and sha256_bytes(complete[consumed - 1]) != info.get("last_hash"):
            raise RecordError("the transcript changed in a part already read; refusing to re-read it")
        fresh = complete[consumed:]
        if fmt == "text":
            return self._update_text(sid, m, info, data)
        if fmt == "claude":
            parsed = parse_claude_lines(fresh, self.names)
        else:
            from .agents import PARSERS

            if fmt not in PARSERS:
                raise RecordError(f"{sid}: no reader for transcripts of format {fmt!r}")
            parsed = PARSERS[fmt](fresh, self.names)
        new = self.append(sid, parsed)
        before = dict(info)
        if fresh:
            info["lines"] = len(complete)
            info["last_hash"] = sha256_bytes(complete[-1])
        info["entries"] = len(self.entries(sid))
        if info != before:  # most calls find nothing new; leave the file alone then
            m[sid] = info
            self._save_sessions(m)
        return new

    def _update_text(self, sid: str, m: dict, info: dict, data: bytes) -> list[Entry]:
        """A record already written by another parser, in the text format. It may only
        have been extended since; earlier entries must match what was read."""
        parsed = parse_text_record(data.decode("utf-8"), self.names, self.user_names)
        have = self.entries(sid)
        for old, new in zip(have, parsed):
            if old.text != new["text"] or old.kind != new["kind"]:
                raise RecordError(f"{sid} [{old.eid}] changed in the source record; refusing to re-read it")
        for i, d in enumerate(parsed):
            if d.pop("n") != i + 1:
                raise RecordError(f"{sid}: entry numbers in the source record are not consecutive")
        new = self.append(sid, parsed[len(have):])
        if info.get("entries") != len(self.entries(sid)):
            info["entries"] = len(self.entries(sid))
            m[sid] = info
            self._save_sessions(m)
        return new

    def import_text(self, path: str, date: str | None = None) -> str:
        """Register and read a text-format record (one file per session)."""
        text = Path(path).read_text(encoding="utf-8")
        sm = re.search(r"^Session: (\S+)", text, re.M)
        tid = sm.group(1) if sm else Path(path).stem
        first = TEXT_LINE.search(text)
        date = date or (first.group(1) if first else None)
        sid = self.register(tid, str(Path(path).resolve()), date=date, fmt="text")
        self.update(sid)
        return sid

    def user_lines(self, sid: str) -> list[Entry]:
        return [e for e in self.entries(sid) if e.kind == "user"]

    def all_sids(self) -> list[str]:
        return sorted(p.stem for p in self.dir.glob("*.jsonl"))


TEXT_LINE = re.compile(r"^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::\d{2})? ([+-]\d{2}:\d{2}) \[e(\d+)\] — (.+?): ?(.*)$", re.M)
_PASTE_ONLY = re.compile(r"^\s*<pasted_content[^>]*>\n?(.*?)\n?</pasted_content[^>]*>\s*$", re.S)


HARNESS_USER_LINES = HARNESS_LINES | {"[image]"}


def _speaker_kind(speaker: str, user_names=()) -> tuple[str, str | None]:
    agentish = speaker.split(" [")[0]
    if re.fullmatch(r".+ \[[^\]]+\]", speaker) and agentish.startswith(("Claude", "Codex", "Gemini", "Grok")):
        return "tool", speaker.split(" [", 1)[1][:-1]
    if speaker.startswith("Claude Code (") or speaker.endswith("(system-generated)"):
        return "system", None
    if speaker in ("Claude", "Codex", "Gemini", "Grok") or re.fullmatch(r"Claude \([^)]*\)", speaker):
        return "agent", None
    if speaker in user_names:
        return "user", None
    return "system", None


def guess_user_names(texts: list[str]) -> list[str]:
    """The user is the speaker, other than agents and system, with the most lines."""
    from collections import Counter

    c = Counter()
    for t in texts:
        for m in TEXT_LINE.finditer(t):
            sp = m.group(5)
            if _speaker_kind(sp, (sp,))[0] == "user" and "(" not in sp:
                c[sp] += 1
    return [c.most_common(1)[0][0]] if c else []


def parse_text_record(text: str, names: dict | None = None, user_names=()) -> list[dict]:
    """The text format: a header, then entries like
    '2026-11-02 16:29 +09:00 [e001] — Fangxin: Take a look', continued on lines indented by 4."""
    text = normalize_newlines(text)
    am = re.search(r"^Author: .*?\(([^)]*)\)", text, re.M)
    agent = agent_name(am.group(1), names) if am and am.group(1) != "unknown model" else "Claude"
    out: list[dict] = []
    cur = None
    for line in text.split("\n"):
        m = TEXT_LINE.match(line)
        if m:
            if cur:
                out.append(cur)
            date, hm, _, n, speaker, body = m.groups()
            kind, tool = _speaker_kind(speaker, user_names)
            cur = {"n": int(n), "kind": kind, "lines": [body], "ts": f"{date} {hm}", "date": date,
                   "agent": agent if kind in ("agent", "tool") else None, "uuid": "", "tool": tool}
        elif cur is not None:
            cur["lines"].append(line[4:] if line.startswith("    ") else line)
    if cur:
        out.append(cur)
    result = []
    for c in out:
        body = "\n".join(c.pop("lines")).rstrip("\n").rstrip()
        tool = c.pop("tool")
        if c["kind"] == "tool":
            body = f"{tool}: {body}"
        if c["kind"] == "user" and body.strip() in HARNESS_USER_LINES:
            c["kind"] = "system"
        if c["kind"] == "user":
            pm = _PASTE_ONLY.match(body)
            if pm:
                c["kind"], body = "paste", pm.group(1)
        c["text"] = body
        result.append(c)
    return result


def render_entry(e: Entry) -> str:
    who = e.agent if e.kind in ("agent", "tool") else e.kind
    if e.kind == "tool":
        who = f"tool · {e.agent}"
    return f"[{e.eid}] {who} · {e.ts}\n{e.text}"


def render_entries(entries: list[Entry], *, fold_tools: bool = False) -> str:
    if fold_tools:
        from itertools import groupby

        lines = []
        for is_tool, items in groupby(entries, key=lambda entry: entry.kind == "tool"):
            run = list(items)
            if is_tool:
                lines.append(f"[{run[0].eid}–{run[-1].eid}] {len(run)} tool calls. Expand range for details.")
            else:
                lines.extend(render_entry(entry) for entry in run)
        return "\n\n".join(lines)
    return "\n\n".join(render_entry(e) for e in entries)
