"""The day's session summarizes itself, and only itself: corrections the user makes while the day is
wrapped up can become memory. On a throwaway store; never a real one."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys import day, wrapup
from memsys.checks import audit
from memsys.night import pending, run_night
from memsys.store import Store
from tests.test_rollback_and_loose_ends import _block, _record

DAY, OTHER = "20261211-dddd", "20261211-eeee"


class DaySessionSelf(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="memsys-dayself-")
        self.store = Store.init(Path(self.tmp.name) / ".dreaming" / "store", "bytes4")
        rec = self.store.records
        rec.dir.mkdir(parents=True, exist_ok=True)
        # Registered with no transcript: the records below are all there is to read.
        (rec.dir / "sessions.json").write_text(json.dumps({
            DAY: {"started": "2026-12-11 21:00"}, OTHER: {"started": "2026-12-11 10:00"}}), encoding="utf-8")
        _record(self.store, OTHER, "2026-12-11", ["I sent my first application."])
        _record(self.store, DAY, "2026-12-11", ["/summarize", "No, I graduate in 2028, not 2027."])
        day.start(self.store, DAY)

    def tearDown(self):
        self.tmp.cleanup()

    def draft(self):
        text = _block(DAY, 1, "2026-12-11", "Graduates in 2028", "fact", "current",
                      "She corrected it: 「No, I graduate in 2028, not 2027.」", 2)
        wrapup.draft_path(self.store, DAY).write_text(text, encoding="utf-8")

    def test_no_list_names_it(self):
        listed = [s["session"] for s in day.open_sessions(self.store)]
        self.assertEqual(listed, [OTHER])

    def test_only_with_self(self):
        with self.assertRaisesRegex(wrapup.WrapupError, "only that session summarizes itself"):
            wrapup.prepare(self.store, DAY)
        self.draft()
        with self.assertRaises(wrapup.WrapupError):
            wrapup.commit(self.store, DAY, writer="test")
        self.assertEqual(self.store.state().wrapups_of(DAY), [])

    def test_summarizes_itself_and_waits_for_the_update(self):
        info = wrapup.prepare(self.store, DAY, own=True)
        self.assertTrue(info["day_self"])
        text = wrapup.prepare_text(self.store, info)
        self.assertIn("This is the day's session summarizing itself", text)
        self.assertIn(f"mem summary commit --session {DAY} --self", text)
        self.draft()
        res = wrapup.commit(self.store, DAY, writer="test", own=True)
        self.assertEqual(res["blocks"], [f"{DAY}.1"])
        st = self.store.state()
        self.assertIn(DAY, st.day_sessions)  # still the day's: on no list, and recalls still refused
        self.assertEqual([p.id for p in pending(st)], [f"{DAY}.1"])
        self.assertEqual([s["session"] for s in day.open_sessions(self.store)], [OTHER])
        with self.assertRaises(wrapup.WrapupError):
            wrapup.skip(self.store, DAY, "nothing")
        # The same session's update takes it in.
        res = run_night(self.store, "2026-12-11", dry_run=False,
                        plan={"place": [{"id": f"{DAY}.1", "level": 1}], "level1": [f"{DAY}.1"]})
        self.assertEqual(res["status"], "applied", res.get("errors"))
        self.assertEqual(self.store.state().latest(f"{DAY}.1").level, 1)
        self.assertEqual(audit(self.store).errors, [])

    def test_marking_it_again_keeps_its_summary(self):
        wrapup.prepare(self.store, DAY, own=True)
        self.draft()
        wrapup.commit(self.store, DAY, writer="test", own=True)
        day.start(self.store, DAY)  # a second "wrap up" in the same session
        self.assertEqual(len(self.store.state().wrapups_of(DAY)), 1)


if __name__ == "__main__":
    unittest.main()
