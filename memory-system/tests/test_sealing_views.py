"""Regression checks for interrupted sealing and metadata-only commits."""
import base64
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from memsys import seal
from memsys.checks import audit
from memsys.search import Index, hybrid_search
from memsys.store import Log, Store, StoreError
from memsys.textutil import sha256_bytes


class InterruptedLogTests(unittest.TestCase):
    def test_recovery_hides_and_removes_a_partial_append(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            log = Log(Path(directory) / 'log.jsonl')
            log.append([{'op': 'init'}])
            original = log.path.read_bytes()
            tail = b'{"op":"note"}\n{"op":"night"}\n'
            log.journal.write_text(json.dumps({
                'offset': len(original), 'size': len(tail), 'digest': sha256_bytes(tail),
            }), encoding='utf-8')
            log.path.write_bytes(original + tail[:14])
            reopened = Log(log.path)
            self.assertEqual([entry['op'] for entry in reopened.entries()], ['init'])
            self.assertEqual(reopened.path.read_bytes(), original)
            self.assertFalse(reopened.journal.exists())
            self.assertEqual(reopened.append([{'op': 'note'}])[0]['seq'], 2)
            self.assertEqual(reopened.verify(), [])

SID = "20261122-abcd"
BID = SID + ".1"
TERM = "bluequartzfixture"


class TestCipher:
    """Reversible fixture for interruption tests when Fernet is unavailable."""
    encrypt = staticmethod(base64.b64encode)
    decrypt = staticmethod(base64.b64decode)


try:
    from cryptography.fernet import Fernet
except ImportError:
    cipher = TestCipher
else:
    cipher = Fernet(Fernet.generate_key())


def fixture(root):
    s = Store.init(root, "bytes4")
    s.records.path(SID).write_text(json.dumps(dict(n=1, kind="user", text="Fixture.",
        ts="2026-11-22", date="2026-11-22")), encoding="utf-8")
    h = s.objects.put(f"### 2026-11-22 \u2014 Fixture\nID: {BID}\nKind: fact\nStatus: current\n"
                      f"Topics: testing\nArea: work\n{TERM}\nSource: {SID} [e001]")
    s.commit([dict(op="wrapup", session=SID, date="2026-11-22", writer="test", reads_from=1,
                   reads_to=1, blocks=[dict(id=BID, obj=h)]),
              dict(op="place", id=BID, level=2, obj=h, wrapup=2, actor="memory-session"),
              dict(op="use", id=BID, kind="enter", date="2026-11-22")])
    for folder, name, content in [("pending", SID + ".json", json.dumps({"recalls": {BID: "today"}})),
                                  ("night", "plan.txt", BID + " " + TERM)]:
        d = s.p("state", folder)
        d.mkdir(exist_ok=True)
        (d / name).write_text(content, encoding="utf-8")
    for name in ("words.json", "wordlog.jsonl", "vectors-old.npz"):
        s.p("index", name).write_text(TERM)
    return s


def views(s):
    return {p: p.read_bytes() for folder in ("levels", "summaries") for p in s.p(folder).glob("*.md")}


class RecoveryTests(unittest.TestCase):
    def verify(self, s, sealed):
        self.assertEqual(s.log.verify(), [])
        report = audit(s)
        self.assertEqual(report.errors, [])
        m = s.state().mems[BID]
        self.assertEqual(m.sealed, sealed)
        snapshot = views(s)
        s.render()
        self.assertEqual(snapshot, views(s))
        if sealed:
            self.assertFalse(any(TERM.encode() in v for v in snapshot.values()))
            self.assertFalse(any(TERM.encode() in p.read_bytes() for p in s.p("index").iterdir()))
            self.assertEqual(hybrid_search(s, 7, TERM)[0], [])
            self.assertNotIn(BID, s.p("state", "pending", SID + ".json").read_text())
            self.assertFalse(s.p("state", "night", "plan.txt").exists())
        else:
            self.assertEqual(m.latest.level, 7)
            self.assertEqual(s.block(m.latest.obj).status, "paused")
            self.assertEqual(s.block(m.latest.obj).text, TERM)

    def interrupt_each_step(self, op):
        class Interrupted(Exception):
            pass
        for stop in range(1, 100):
            with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
                s = fixture(root)
                if op == "unseal":
                    seal.seal(s, BID, cipher)
                steps = []
                def instrument(fn):
                    def wrapped(*args, **kwargs):
                        result = fn(*args, **kwargs)
                        steps.append(fn.__name__)
                        if len(steps) == stop:
                            raise Interrupted
                        return result
                    return wrapped
                with ExitStack() as hooks:
                    for cls, method in [(Path, "replace"), (Path, "unlink"), (Log, "append")]:
                        hooks.enter_context(patch.object(cls, method, instrument(getattr(cls, method))))
                    try:
                        getattr(seal, op)(s, BID, cipher)
                    except Interrupted:
                        pass
                if s.seal_pending.exists():
                    with self.assertRaisesRegex(StoreError, "repeat"):
                        Store(root)
                    getattr(seal, op)(Store(root, seal_repair=True), BID, cipher)
                self.verify(Store(root), op == "seal")
                if len(steps) < stop:
                    return
        self.fail("operation exceeded interruption test bound")

    def test_interrupt_seal(self):
        self.interrupt_each_step("seal")

    def test_interrupt_unseal(self):
        self.interrupt_each_step("unseal")

    @unittest.skipIf(cipher is TestCipher, "requires the cryptography package")
    def test_fernet_passphrase_round_trip(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            s = fixture(root)
            obj = s.state().latest(BID).obj
            original = s.text(obj)
            seal.set_up(s, "fixture correct passphrase")
            seal.seal(s, BID, seal.unlock(s, "fixture correct passphrase"))
            reopened = Store(root)
            with self.assertRaisesRegex(seal.SealError, "wrong passphrase"):
                seal.unlock(reopened, "fixture incorrect passphrase")
            self.verify(reopened, True)
            key = seal.unlock(reopened, "fixture correct passphrase")
            self.assertEqual(seal.read(reopened, BID, key), original)
            seal.unseal(reopened, BID, key)
            self.assertEqual(reopened.text(obj), original)
            self.verify(reopened, False)

    def test_process_exit_during_unseal_append(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            s = fixture(root)
            seal.seal(s, BID, TestCipher)
            worker = """
import os, sys
from pathlib import Path
sys.path[:0] = [str(Path.cwd()), str(Path.cwd() / 'tests')]
from test_sealing_views import BID, TestCipher
from memsys import seal
from memsys.store import Log, Store
append = Log.append
def interrupt(log, entries):
    append(log, entries[:1])
    with log.path.open('ab') as f:
        f.write(b'{"op":')
        f.flush()
        os.fsync(f.fileno())
    os._exit(77)
Log.append = interrupt
seal.unseal(Store(sys.argv[1]), BID, TestCipher)
"""
            proc = subprocess.run([sys.executable, "-B", "-c", worker, root], timeout=20)
            self.assertEqual(proc.returncode, 77)
            with self.assertRaisesRegex(StoreError, "repeat unseal"):
                Store(root)
            seal.unseal(Store(root, seal_repair=True), BID, TestCipher)
            self.verify(Store(root), False)

    def test_stale_index(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            s = fixture(root)
            for name in ("words.json", "wordlog.jsonl"):
                s.p("index", name).unlink()
            s.commit([{"op": "archive", "id": BID, "from": 2, "actor": "user-tool"}])
            hybrid_search(s, 7, TERM, {"topics": ["testing"]})
            idx = Index(s)
            self.assertIn(s.state().latest(BID).obj, idx.archive_metadata)
            idx.words["old"] = [TERM]
            idx._dirty = True
            seal.seal(s, BID, cipher)
            self.assertFalse(s.p("index", "words.json").exists())
            with self.assertRaisesRegex(StoreError, "fresh index"):
                idx.save()
            self.verify(s, True)

    def test_note_and_interrupted_render(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as root:
            s = fixture(root)
            before = views(s)
            with patch.object(s.objects, "get", side_effect=AssertionError("unexpected object read")):
                s.commit([dict(op="note", about="fixture")])
            self.assertEqual(before, views(s))
            with patch.object(s, "render", side_effect=OSError("interrupt")), self.assertRaises(OSError):
                s.commit([{"op": "move", "id": BID, "from": 2, "to": 3}])
            reopened = Store(root)
            self.assertIn(TERM, reopened.p("levels", "3.md").read_text(encoding="utf-8"))
            self.assertNotIn(TERM, reopened.p("levels", "2.md").read_text(encoding="utf-8"))
            self.assertEqual(reopened.log.verify(), [])
