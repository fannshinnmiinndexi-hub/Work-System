"""The store: an append-only, hash-chained log is the truth; levels and summaries are
rendered from it.

Every change is an entry in log/log.jsonl. Block texts live in objects/ by their
SHA-256, so the log stays small and a sealed block's text can be encrypted without
breaking the chain. State is rebuilt by replaying the log, and replay refuses any
entry that breaks the rules of movement.
"""

from __future__ import annotations

import contextlib
import copy
import json
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import config
from .blocks import Block, parse_block
from .records import Records
from .textutil import now_local, sha256, sha256_bytes
from .tokens import get as get_tokenizer
from . import fsutil

GENESIS = "0" * 64


class StoreError(RuntimeError):
    pass


class SealedError(StoreError):
    pass


# objects --------------------------------------------------------------------------


def atomic_bytes(path: Path, data: bytes) -> None:
    """Publish a complete file. Callers serialize writes to each destination."""
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    fsutil.replace(tmp, path)


class Objects:
    def __init__(self, root: Path):
        self.dir = root / "objects"
        self.dir.mkdir(parents=True, exist_ok=True)

    def _p(self, h: str, ext: str) -> Path:
        return self.dir / h[:2] / f"{h}{ext}"

    def put(self, text: str) -> str:
        h = sha256(text)
        p = self._p(h, ".md")
        if not p.exists() and not self._p(h, ".sealed").exists():
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8", newline="\n")
            fsutil.replace(tmp, p)
        return h

    def get(self, h: str) -> str:
        p = self._p(h, ".md")
        try:
            return p.read_text(encoding="utf-8")
        except FileNotFoundError:
            pass
        if self._p(h, ".sealed").exists():
            raise SealedError(f"object {h[:12]} is sealed")
        raise StoreError(f"object {h[:12]} is missing")

    def exists(self, h: str) -> bool:
        return self._p(h, ".md").exists() or self._p(h, ".sealed").exists()

    def is_sealed(self, h: str) -> bool:
        return self._p(h, ".sealed").exists() and not self._p(h, ".md").exists()

    def seal(self, h: str, cipher) -> None:
        plain = self._p(h, ".md")
        sealed = self._p(h, ".sealed")
        if plain.exists():
            data = plain.read_bytes()
            if sha256_bytes(data) != h:
                raise StoreError(f"object {h[:12]} does not match its hash")
            atomic_bytes(sealed, cipher.encrypt(data))
        if sha256_bytes(cipher.decrypt(sealed.read_bytes())) != h:
            raise StoreError(f"sealed object {h[:12]} does not match its hash")
        plain.unlink(missing_ok=True)

    def unseal(self, h: str, decrypt) -> None:
        sealed = self._p(h, ".sealed")
        plain = self._p(h, ".md")
        if sealed.exists():
            data = decrypt(sealed.read_bytes())
            if sha256_bytes(data) != h:
                raise StoreError(f"sealed object {h[:12]} does not match its hash")
            atomic_bytes(plain, data)
        if sha256_bytes(plain.read_bytes()) != h:
            raise StoreError(f"object {h[:12]} does not match its hash")
        sealed.unlink(missing_ok=True)

    def read_sealed(self, h: str, decrypt) -> str:
        sp = self._p(h, ".sealed")
        if sp.exists():
            return decrypt(sp.read_bytes()).decode("utf-8")
        return self.get(h)


@contextlib.contextmanager
def file_lock(path: Path, timeout: float = 120.0):
    # The OS releases the lock if the process exits during a write.
    deadline = time.monotonic() + timeout
    with path.open("a+b") as f:
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    f.seek(0)
                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise StoreError("the store is busy (another writer is running)")
                time.sleep(0.05)
        yield


# log ------------------------------------------------------------------------------


class Log:
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        self.journal = path.with_suffix(".pending")
        self.lock_path = path.with_suffix(".lock")

    def _restore_committed_end(self) -> None:
        if not self.journal.exists():
            return
        try:
            pending = json.loads(self.journal.read_bytes())
            offset, size = pending["offset"], pending["size"]
            if type(offset) is not int or type(size) is not int or offset < 0 or size <= 0:
                raise ValueError("invalid offsets")
            with self.path.open("r+b") as f:
                f.seek(0, os.SEEK_END)
                if not offset <= f.tell() <= offset + size:
                    raise ValueError("the log size is outside the pending append")
                f.seek(offset)
                tail = f.read()
                if len(tail) == size and sha256_bytes(tail) != pending["digest"]:
                    raise ValueError("the log has changed since the pending append")
                f.truncate(offset)
                f.flush()
                os.fsync(f.fileno())
        except (ValueError, KeyError, TypeError, OSError) as error:
            raise StoreError(f"could not recover the interrupted memory log append: {error}") from error
        self.journal.unlink()

    def raw_lines(self) -> list[bytes]:
        with file_lock(self.lock_path):
            self._restore_committed_end()
            return self._raw_lines()

    def _raw_lines(self) -> list[bytes]:
        if not self.path.exists():
            return []
        data = self.path.read_bytes()
        return [ln for ln in data.split(b"\n") if ln.strip()]

    def entries(self) -> list[dict]:
        return [json.loads(ln) for ln in self.raw_lines()]

    def verify(self) -> list[str]:
        errors = []
        prev = GENESIS
        for i, ln in enumerate(self.raw_lines(), start=1):
            try:
                e = json.loads(ln)
            except json.JSONDecodeError:
                errors.append(f"log line {i} is not JSON")
                continue
            if e.get("seq") != i:
                errors.append(f"log line {i} has seq {e.get('seq')}: an entry is missing or out of order")
            if e.get("prev") != prev:
                errors.append(f"log entry {i} does not chain to the one before: the log was edited")
            prev = sha256_bytes(ln)
        return errors

    def append(self, entries: list[dict]) -> list[dict]:
        with file_lock(self.lock_path):
            self._restore_committed_end()
            return self._append(entries)

    def _append(self, entries: list[dict]) -> list[dict]:
        lines = self._raw_lines()
        seq = len(lines)
        prev = sha256_bytes(lines[-1]) if lines else GENESIS
        out = []
        buf = []
        for e in entries:
            seq += 1
            e = dict(e)
            e["seq"] = seq
            e["prev"] = prev
            e.setdefault("ts", now_local())
            raw = json.dumps(e, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
            prev = sha256_bytes(raw)
            buf.append(raw)
            out.append(e)
        if buf:
            payload = b"".join(r + b"\n" for r in buf)
            with self.path.open("ab") as f:
                offset = f.tell()
                record = {"offset": offset, "size": len(payload), "digest": sha256_bytes(payload)}
                atomic_bytes(self.journal, json.dumps(record).encode("utf-8"))
                if f.write(payload) != len(payload):
                    raise OSError("short write to memory log")
                f.flush()
                os.fsync(f.fileno())
            self.journal.unlink()
        return out


# state ----------------------------------------------------------------------------


@dataclass
class Inst:
    id: str
    n: int
    level: int
    obj: str
    arrived: int


@dataclass
class Mem:
    id: str
    insts: list[Inst] = field(default_factory=list)
    uses: list[dict] = field(default_factory=list)
    sealed: bool = False

    @property
    def latest(self) -> Inst | None:
        return self.insts[-1] if self.insts else None

    def last_use(self) -> str | None:
        return max((u["date"] for u in self.uses), default=None)


class State:
    def __init__(self):
        self.tokenizer: str | None = None
        self.areas: dict[str, str] = {}
        self.settings: dict[str, float] = {}
        self.fading = "last_use"
        self.mems: dict[str, Mem] = {}
        self.wrapups: list[dict] = []
        self.placed_wrapups: set[int] = set()
        self.level1_order: list[str] = []
        self.nights: list[dict] = []
        self.day_sessions: set[str] = set()
        self.skips: dict[str, list[dict]] = {}
        self.loose_ends: dict[str, dict] = {}  # open problems a night named, until a night resolves them
        self.seq = 0

    def copy(self) -> "State":
        return copy.deepcopy(self)

    # queries
    def latest(self, bid: str) -> Inst | None:
        m = self.mems.get(bid)
        return m.latest if m else None

    def level_of(self, bid: str) -> int | None:
        inst = self.latest(bid)
        return inst.level if inst else None

    def live(self) -> list[Inst]:
        return [m.latest for m in self.mems.values() if m.latest and not m.sealed]

    def level_insts(self, level: int) -> list[Inst]:
        if level == config.ARCHIVE:
            out = [i for m in self.mems.values() if not m.sealed for i in m.insts if i.level == level]
        else:
            out = [m.latest for m in self.mems.values() if m.latest and not m.sealed and m.latest.level == level]
        if level == 1 and self.level1_order:
            order = {bid: k for k, bid in enumerate(self.level1_order)}
            return sorted(out, key=lambda i: (order.get(i.id, len(order)), -i.arrived))
        return sorted(out, key=lambda i: -i.arrived)

    def pending_wrapups(self) -> list[dict]:
        return [w for w in self.wrapups if w["seq"] not in self.placed_wrapups]

    def wrapups_of(self, sid: str) -> list[dict]:
        return [w for w in self.wrapups if w["session"] == sid]

    # replay
    def apply(self, e: dict) -> None:
        op = e["op"]
        self.seq = e.get("seq", self.seq + 1)
        fn = getattr(self, f"_op_{op}", None)
        if fn is None:
            raise StoreError(f"unknown log op {op!r}")
        fn(e)

    def _mem(self, bid: str) -> Mem:
        m = self.mems.get(bid)
        if m is None:
            raise StoreError(f"no block {bid}")
        return m

    def _op_init(self, e):
        self.tokenizer = e["tokenizer"]
        self.areas = dict(e["areas"])
        self.settings = dict(e["settings"])
        self.fading = e.get("fading", "last_use")

    def _op_wrapup(self, e):
        self.wrapups.append(e)

    def _op_place(self, e):
        bid, level = e["id"], e["level"]
        if level not in config.JUDGED_LEVELS:
            raise StoreError(f"{bid}: new blocks enter on levels 1 to 3, not {level}")
        m = self.mems.get(bid)
        if e.get("recalled"):
            if m is None or m.latest is None:
                raise StoreError(f"{bid}: a recalled copy needs its original")
            if m.latest.level != config.ARCHIVE:
                raise StoreError(f"{bid}: the original must go to level 7 before its copy is placed")
        elif m is not None:
            raise StoreError(f"{bid}: two blocks share an ID")
        if m is None:
            m = self.mems[bid] = Mem(bid)
        m.insts.append(Inst(bid, len(m.insts) + 1, level, e["obj"], self.seq))

    def _op_archive(self, e):
        inst = self._mem(e["id"]).latest
        if inst.level != e["from"] or inst.level == config.ARCHIVE:
            raise StoreError(f"{e['id']}: archive from level {e['from']} but it is on {inst.level}")
        inst.level = config.ARCHIVE
        inst.arrived = self.seq

    def _op_move(self, e):
        inst = self._mem(e["id"]).latest
        if inst.level != e["from"]:
            raise StoreError(f"{e['id']}: move from level {e['from']} but it is on {inst.level}")
        if e["to"] != e["from"] + 1 or e["to"] > config.ARCHIVE:
            raise StoreError(f"{e['id']}: moves go one level down, not {e['from']} to {e['to']}")
        inst.level = e["to"]
        inst.arrived = self.seq

    def _op_version(self, e):
        m = self._mem(e["id"])
        n = e.get("inst", len(m.insts))
        inst = m.insts[n - 1]
        if inst.obj != e["old"]:
            raise StoreError(f"{e['id']}: version change does not start from the current text")
        inst.obj = e["new"]

    def _op_use(self, e):
        self._mem(e["id"]).uses.append({"date": e["date"], "kind": e["kind"], "by": e.get("by", "")})

    def _op_area(self, e):
        if e["name"] in self.areas:
            raise StoreError(f"area {e['name']} already exists")
        self.areas[e["name"]] = e["description"]

    def _op_seal(self, e):
        self._mem(e["id"]).sealed = True

    def _op_unseal(self, e):
        self._mem(e["id"]).sealed = False

    def _op_night(self, e):
        self.placed_wrapups.update(e.get("wrapups", []))
        if e.get("level1") is not None:
            self.level1_order = list(e["level1"])
        self.nights.append({k: e[k] for k in ("date", "status") if k in e} | {"seq": self.seq})
        for r in e.get("resolved") or []:
            if self.loose_ends.pop(r["id"], None) is None:
                raise StoreError(f"loose end {r['id']} is not open")
        for le in e.get("loose_ends") or []:
            if le["id"] in self.loose_ends:
                raise StoreError(f"loose end {le['id']} is already open")
            self.loose_ends[le["id"]] = dict(le, date=e.get("date"))

    def _op_setting(self, e):
        key, value = e["key"], e["value"]
        if key == "fading":
            self.fading = value
        elif key == "tokenizer":
            self.tokenizer = value
        else:
            self.settings[key] = value

    def _op_score(self, e):
        pass

    def _op_note(self, e):
        pass

    def _op_eval(self, e):
        pass

    def _op_day(self, e):
        # the session that wraps up the day: it runs the update; only it may summarize itself (--self)
        self.day_sessions.add(e["session"])

    def _op_skip(self, e):
        # a session read and found to hold nothing worth keeping, up to this entry
        self.skips.setdefault(e["session"], []).append(e)

    def _op_unskip(self, e):
        # the user undoes a skip: those entries are unread again, for the next day's wrap-up
        skips = self.skips.get(e["session"], [])
        keep = [s for s in skips if s.get("seq") != e["skip"]]
        if len(keep) == len(skips):
            raise StoreError(f"no skip {e['skip']} of {e['session']} to undo")
        if keep:
            self.skips[e["session"]] = keep
        else:
            self.skips.pop(e["session"], None)


    def _op_revert(self, e):
        raise StoreError("a rollback is replayed from the whole log (store.replay), not entry by entry")

    _op_unrevert = _op_revert


# Rolling back (the user's alone, in memtool): a `revert` entry undoes the memory's changes
# after entry `to`, and an `unrevert` entry takes a revert back. The undone entries stay in
# the log, so nothing is deleted; replay leaves them out. The user's own settings, the marks
# of the day's sessions (marks, not memory), sealing and the records of notes, scores
# and evaluations are kept.
UNDOABLE = {"wrapup", "place", "move", "archive", "version", "use", "area", "night", "skip", "unskip"}
CONTROL = {"revert", "unrevert"}


def in_force(entries: list[dict]) -> list[dict]:
    """The entries replay applies: every entry, less what a rollback in force undid."""
    out: list[dict] = []
    undone: dict[int, list[dict]] = {}
    for e in entries:
        op = e.get("op")
        if op == "revert" and "undo" in e:
            # a chosen set: the entries of one update, or of one block (memtool fixes)
            want = e["undo"]
            if not isinstance(want, list) or not want or not all(isinstance(x, int) for x in want):
                raise StoreError(f"rollback at entry {e.get('seq')}: 'undo' must list entries")
            live = {x["seq"]: x for x in out}
            bad = [x for x in want if x not in live or live[x]["op"] not in UNDOABLE or x >= e.get("seq", 0)]
            if bad:
                raise StoreError(f"rollback at entry {e.get('seq')}: entries {bad[:5]} are not changes in force")
            want = set(want)
            undone[e["seq"]] = [x for x in out if x["seq"] in want]
            out = [x for x in out if x["seq"] not in want]
        elif op == "revert":
            to = e.get("to")
            if not isinstance(to, int) or to < 1 or to >= e.get("seq", 0):
                raise StoreError(f"rollback at entry {e.get('seq')}: 'to' must be an earlier entry")
            keep, gone = [], []
            for x in out:
                (gone if x["seq"] > to and x["op"] in UNDOABLE else keep).append(x)
            out = keep
            undone[e["seq"]] = gone
        elif op == "unrevert":
            gone = undone.pop(e.get("revert"), None)
            if gone is None:
                raise StoreError(f"entry {e.get('seq')} takes back rollback {e.get('revert')}, "
                                 "which is not in force")
            out = sorted(out + gone, key=lambda x: x["seq"])
        else:
            out.append(e)
    return out


def reverts_in_force(entries: list[dict]) -> list[dict]:
    """The rollbacks not taken back, oldest first."""
    live: dict[int, dict] = {}
    for e in entries:
        if e.get("op") == "revert":
            live[e["seq"]] = e
        elif e.get("op") == "unrevert":
            live.pop(e.get("revert"), None)
    return list(live.values())


def replay(entries: list[dict]) -> State:
    st = State()
    if any(e.get("op") in CONTROL for e in entries):
        for e in in_force(entries):
            st.apply(e)
        st.seq = entries[-1].get("seq", st.seq) if entries else 0
        return st
    for e in entries:
        st.apply(e)
    return st


# store ----------------------------------------------------------------------------


class Store:
    def __init__(self, root=None, *, seal_repair=False):
        self.root = config.store_root(root)
        if not (self.root / "log" / "log.jsonl").exists():
            raise StoreError(f"no memory store at {self.root} (run: mem init)")
        self.cfg = config.load_config(self.root)
        self.objects = Objects(self.root)
        self.log = Log(self.root / "log" / "log.jsonl")
        self.records = Records(self.root, self.cfg.get("agent_names"), self.cfg.get("user_names"))
        self._state: State | None = None
        self._state_key = None
        self._blocks: dict[str, Block] = {}
        self._tokens: dict[str, int] = {}

        self._locking = threading.local()
        self._seal_repair = seal_repair
        self.seal_pending = self.p("state", "seal-pending.json")
        self.views_ready = self.p("state", "views-ready")
        self.check_pending_seal()
        if not self.views_ready.exists() and not self.seal_pending.exists():
            with self.lock():
                if not self.views_ready.exists():
                    self.render()

    def check_pending_seal(self):
        if self.seal_pending.exists() and not self._seal_repair:
            pending = json.loads(self.seal_pending.read_bytes())
            raise StoreError(f"interrupted {pending['op']}: repeat {pending['op']} {pending['id']} "
                             "in the user's tool with the sealing passphrase")

    @classmethod
    def init(cls, root=None, tokenizer: str = "tiktoken:o200k_base") -> "Store":
        root = config.store_root(root)
        if (root / "log" / "log.jsonl").exists():
            raise StoreError(f"a store already exists at {root}")
        get_tokenizer(tokenizer)  # refuse a tokenizer that cannot run
        for d in ("records", "objects", "log", "levels", "summaries", "state", "index", "eval"):
            (root / d).mkdir(parents=True, exist_ok=True)
        if not (root / "config.json").exists():
            config.save_config(root, config.DEFAULT_CONFIG)
        Log(root / "log" / "log.jsonl").append(
            [{
                "op": "init",
                "actor": "program",
                "tokenizer": tokenizer,
                "areas": config.DEFAULT_AREAS,
                "settings": config.DEFAULT_SETTINGS,
                "fading": "last_use",
                "levels": {str(k): v for k, v in config.LEVEL_SIZES.items()},
            }]
        )
        return cls(root)

    # paths
    def p(self, *parts) -> Path:
        return self.root.joinpath(*parts)

    # state
    def state(self) -> State:
        stat = self.log.path.stat()
        key = (stat.st_size, stat.st_mtime_ns)
        if self._state is None or key != self._state_key:
            self._state = replay(self.log.entries())
            self._state_key = key
        return self._state

    def tokenizer(self):
        return get_tokenizer(self.state().tokenizer)

    # blocks
    def text(self, obj: str) -> str:
        return self.objects.get(obj)

    def block(self, obj: str, *, text: str | None = None) -> Block:
        b = self._blocks.get(obj)
        if b is None:
            b = parse_block(self.objects.get(obj) if text is None else text)
            self._blocks[obj] = b
        return b

    def tokens(self, obj: str, *, text: str | None = None) -> int:
        t = self._tokens.get(obj)
        if t is None:
            t = self.tokenizer().count(self.objects.get(obj) if text is None else text)
            self._tokens[obj] = t
        return t

    def level_size(self, state: State, level: int) -> int:
        return sum(self.tokens(i.obj) for i in state.level_insts(level))

    def live_block(self, bid: str, state: State | None = None) -> Block | None:
        state = state or self.state()
        m = state.mems.get(bid)
        if not m or m.sealed or not m.latest:
            return None
        return self.block(m.latest.obj)

    # writing
    @contextlib.contextmanager
    def lock(self, timeout: float = 120.0, *, index=False):
        name = "index" if index else "writer"
        if getattr(self._locking, name, False):
            yield
            return
        with file_lock(self.p("state", name + ".lock"), timeout):
            if not (index and getattr(self._locking, "writer", False)):
                self.check_pending_seal()
            setattr(self._locking, name, True)
            try:
                yield
            finally:
                setattr(self._locking, name, False)

    def simulate(self, entries: list[dict], state: State | None = None) -> State:
        if any(e.get("op") in CONTROL for e in entries):
            if state is not None:
                raise StoreError("a rollback is checked against the whole log, not a state")
            log = self.log.entries()
            n = log[-1]["seq"] if log else 0
            return replay(log + [dict(e, seq=n + k + 1) for k, e in enumerate(entries)])
        st = (state or self.state()).copy()
        for e in entries:
            st.apply(dict(e, seq=st.seq + 1))
        return st

    def commit(self, entries: list[dict]) -> list[dict]:
        """Apply entries to a copy of the state first; append only if all of them hold."""
        with self.lock():
            self.simulate(entries)
            ready = self.views_ready.exists()
            if ready and all(e["op"] in {"note", "day", "score", "eval", "skip", "unskip"}
                             for e in entries):
                return self.log.append(entries)
            self.views_ready.unlink(missing_ok=True)
            written = self.log.append(entries)
            sessions = None
            if ready and not any(e["op"] in ("seal", "unseal", *CONTROL) for e in written):
                sessions = {e["session"] for e in written if e["op"] == "wrapup"}
            if any(e["op"] == "setting" and e["key"] == "tokenizer" for e in written):
                self._tokens.clear()
            self.render(sessions=sessions)
            return written

    # rendering
    def render(self, sessions: set | None = None) -> None:
        with self.lock():
            self._render(sessions)
            atomic_bytes(self.views_ready, b"1")

    def _render(self, sessions: set | None) -> None:
        st = self.state()
        ldir = self.p("levels")
        ldir.mkdir(exist_ok=True)
        for level in range(1, 8):
            insts = st.level_insts(level)
            size = sum(self.tokens(i.obj) for i in insts)
            limit = config.LEVEL_SIZES[level]
            head = f"# Level {level}\n\nSize: {size:,} of {limit:,} tokens · Blocks: {len(insts)}" if limit else \
                f"# Level {level}\n\nSize: {size:,} tokens · Blocks: {len(insts)} · No limit (the archive)"
            parts = [head]
            for i in insts:
                m = st.mems[i.id]
                if level == config.ARCHIVE and i is not m.latest:
                    parts.append(f"Older copy of {i.id}; the live copy is on level {m.latest.level}.")
                parts.append(self.objects.get(i.obj))
            _write(ldir / f"{level}.md", "\n\n".join(parts) + "\n")
        sdir = self.p("summaries")
        sdir.mkdir(exist_ok=True)
        targets = {w["session"] for w in st.wrapups}
        if sessions is not None:
            targets &= {s for s in sessions if s}
        for sid in targets:
            _write(sdir / f"{sid}.md", self.render_summary(sid, st))

    def render_summary(self, sid: str, st: State | None = None) -> str:
        st = st or self.state()
        out = [f"# Summary {sid}"]
        for w in st.wrapups_of(sid):
            out.append(
                f"## Wrap-up {w['date']} {w.get('time', '')}".rstrip()
                + f" · Session: {sid} · Writer: {w['writer']} · Reads: {w['reads_from']}–{w['reads_to']}"
            )
            for b in w["blocks"]:
                m = st.mems.get(b["id"])
                if (m and m.sealed) or self.objects.is_sealed(b["obj"]):
                    out.append(f"### [sealed]\nID: {b['id']}")
                else:
                    out.append(self.objects.get(b["obj"]))
        return "\n\n".join(out) + "\n"


def _write(path: Path, text: str) -> None:
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    fsutil.replace(tmp, path)
