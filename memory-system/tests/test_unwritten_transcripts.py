"""A session the start hook registered but whose transcript was never written is not an error;
one whose transcript went missing after it was read still is."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys.day import open_sessions
from memsys.records import RecordError
from memsys.store import Store

LINE = json.dumps({"type": "user", "uuid": "u1", "timestamp": "2026-11-23T10:00:00Z",
                   "message": {"role": "user", "content": "hello"}})


class UnwrittenTranscripts(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store.init(self.root / "store", "bytes4")

    def tearDown(self):
        self.tmp.cleanup()

    def test_never_written_is_skipped(self):
        sid = self.store.records.register("aaaa1111", str(self.root / "never.jsonl"), "2026-11-23")
        self.assertEqual(self.store.records.update(sid), [])
        self.assertEqual(open_sessions(self.store), [])

    def test_written_later_is_read(self):
        t = self.root / "later.jsonl"
        sid = self.store.records.register("bbbb2222", str(t), "2026-11-23")
        self.assertEqual(self.store.records.update(sid), [])
        t.write_text(LINE + "\n", encoding="utf-8")
        self.assertEqual(len(self.store.records.update(sid)), 1)

    def test_lost_after_reading_still_errors(self):
        t = self.root / "lost.jsonl"
        t.write_text(LINE + "\n", encoding="utf-8")
        sid = self.store.records.register("cccc3333", str(t), "2026-11-23")
        self.store.records.update(sid)
        t.unlink()
        with self.assertRaises(RecordError):
            self.store.records.update(sid)
        self.assertTrue(any(s.get("error") for s in open_sessions(self.store)))


if __name__ == "__main__":
    unittest.main()
