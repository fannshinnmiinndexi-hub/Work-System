"""A session registered with no transcript path (Codex's `codex exec` runs) is empty, never this
system's own folder; a path that names a folder is an error; a Windows extended-length prefix is
dropped when a path is stored."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys.config import from_portable, to_portable
from memsys.day import open_sessions
from memsys.records import RecordError
from memsys.store import Store


class EmptyTranscriptPath(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = Store.init(self.root / "store", "bytes4")

    def tearDown(self):
        self.tmp.cleanup()

    def test_no_path_is_empty(self):
        sid = self.store.records.register("dddd4444", "", "2026-11-24", fmt="codex")
        self.assertEqual(self.store.records.update(sid), [])
        self.assertEqual(open_sessions(self.store), [])

    def test_path_given_later_is_kept(self):
        sid = self.store.records.register("eeee5555", "", "2026-11-24", fmt="codex")
        t = self.root / "later.jsonl"
        self.assertEqual(self.store.records.register("eeee5555", str(t), "2026-11-24", fmt="codex"), sid)
        self.assertEqual(from_portable(self.store.records.sessions()[sid]["transcript"]), t.resolve())

    def test_folder_is_an_error(self):
        sid = self.store.records.register("ffff6666", str(self.root), "2026-11-24")
        with self.assertRaises(RecordError):
            self.store.records.update(sid)

    def test_no_path_after_reading_is_an_error(self):
        sid = self.store.records.register("abab7777", "", "2026-11-24")
        m = self.store.records.sessions()
        m[sid]["lines"], m[sid]["entries"] = 3, 1
        self.store.records._save_sessions(m)
        with self.assertRaises(RecordError):
            self.store.records.update(sid)

    def test_extended_prefix_is_dropped(self):
        home = Path.home().as_posix()
        self.assertEqual(to_portable("//?/" + home + "/x.jsonl"), "~/x.jsonl")
        self.assertEqual(to_portable("\\\\?\\" + str(Path.home()) + "\\x.jsonl"), "~/x.jsonl")


if __name__ == "__main__":
    unittest.main()
