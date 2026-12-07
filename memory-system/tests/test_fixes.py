"""Fixes agents suggest and the user approves; undoing the last update; taking a block out."""
import tempfile
import unittest
from pathlib import Path

from memsys import fixes, maintain
from memsys.checks import audit
from memsys.night import pending, run_night
from memsys.store import in_force

from tests.test_rollback_and_loose_ends import S1, S2, fixture, snap


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.s = fixture(Path(self.tmp.name) / "store")
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def text(self, bid):
        st = self.s.state()
        return self.s.text(st.mems[bid].latest.obj)


class UndoUpdate(Base):
    def test_undoes_only_the_update_and_its_summaries_wait(self):
        before = snap(self.s.state())
        info = maintain.undo_update(self.s, "test")
        st = self.s.state()
        self.assertNotIn(f"{S2}.1", st.mems)
        self.assertIn(f"{S1}.1", st.mems)  # the update before it stays
        self.assertEqual([p.id for p in pending(st)], [f"{S2}.1"])
        self.assertEqual(st.loose_ends, {})  # it was opened by that update
        self.assertEqual(len(st.wrapups), 2)  # no summary undone
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)
        self.assertEqual(info["revert"]["what"], "update")
        maintain.undo_rollback(self.s)
        self.assertEqual(snap(self.s.state()), before)

    def test_the_next_wrap_up_places_them_again(self):
        maintain.undo_update(self.s)
        res = run_night(self.s, "2026-11-25", dry_run=False, plan={"place": [{"id": f"{S2}.1", "level": 3}]})
        self.assertEqual(res["status"], "applied", res)
        self.assertEqual(self.s.state().level_of(f"{S2}.1"), 3)
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)

    def test_refused_once_memory_changed_after_it(self):
        fixes.approve(self.s, fixes.suggest(self.s, "correct", "t", "r", f"{S1}.2",
                                            self.text(f"{S1}.2").replace("likes tests", "likes tests a lot"))["id"])
        with self.assertRaises(maintain.MaintainError):
            maintain.plan_undo_update(self.s)

    def test_a_summary_written_after_it_doesnt_stop_it(self):
        from tests.test_rollback_and_loose_ends import _block, _record, _summarize

        _record(self.s, "20261122-cccc", "2026-11-22", ["Later."])
        _summarize(self.s, "20261122-cccc", "2026-11-22",
                   [_block("20261122-cccc", 1, "2026-11-22", "Later", "event", None, "Later.", 1)],
                   ts="2026-11-22T20:00:00")
        maintain.undo_update(self.s)
        self.assertEqual(sorted(p.id for p in pending(self.s.state())), [f"{S2}.1", "20261122-cccc.1"])

    def test_old_updates_without_a_count_are_found_the_same(self):
        live = in_force(self.s.log.entries())
        k = max(j for j, e in enumerate(live) if e["op"] == "night")
        counted = maintain._update_entries(live, k)
        live[k] = {x: y for x, y in live[k].items() if x != "changes"}
        self.assertEqual(maintain._update_entries(live, k), counted)


class TakeOut(Base):
    def test_waits_unchanged_and_is_placed_again(self):
        text = self.text(f"{S1}.2")
        maintain.take_out(self.s, f"{S1}.2", "placed wrongly")
        st = self.s.state()
        self.assertNotIn(f"{S1}.2", st.mems)
        self.assertEqual([(p.id, self.s.text(p.obj)) for p in pending(st)], [(f"{S1}.2", text)])
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)
        res = run_night(self.s, "2026-11-25", dry_run=False, plan={"place": [{"id": f"{S1}.2", "level": 3}]})
        self.assertEqual(res["status"], "applied", res)
        m = self.s.state().mems[f"{S1}.2"]
        self.assertEqual((m.latest.level, [u["kind"] for u in m.uses]), (3, ["enter"]))
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)

    def test_refused_for_linked_deep_or_unknown_blocks(self):
        fixes.approve(self.s, fixes.suggest(self.s, "correct", "t", "r", f"{S2}.1",
                                            self.text(f"{S2}.1").replace("Area: work", f"Area: work\nLinks: {S1}.2"))["id"])
        for bid, why in ((f"{S1}.2", "links to"), (f"{S2}.1", "links to other blocks"),
                         ("20261101-zzzz.1", "no block")):  # linked to, linking, unknown
            with self.assertRaisesRegex(maintain.MaintainError, why):
                maintain.plan_take_out(self.s, bid)

    def test_refused_below_level_three(self):
        res = run_night(self.s, "2026-11-25", dry_run=False, plan={
            "level1": [f"{S1}.1"], "moves": []})
        self.assertEqual(res["status"], "applied", res)
        st = self.s.state()
        st.mems[f"{S1}.2"].latest.level = 4  # as if it had sunk; the plan reads this state
        from unittest.mock import patch
        with patch.object(type(self.s), "state", return_value=st):
            with self.assertRaisesRegex(maintain.MaintainError, "on level 4"):
                maintain.plan_take_out(self.s, f"{S1}.2")


class Fixes(Base):
    def test_suggest_changes_nothing_and_approve_is_the_users(self):
        before = snap(self.s.state())
        new = self.text(f"{S1}.2").replace("Likes tests", "Likes tests very much")
        f = fixes.suggest(self.s, "correct", "Claude", "the title understates it", f"{S1}.2", new)
        self.assertEqual(f["status"], "open")
        self.assertEqual(snap(self.s.state()), before)
        self.assertIn("+### 2026-11-20 — Likes tests very much", fixes.preview(self.s, f))
        fixes.approve(self.s, f["id"])
        self.assertIn("Likes tests very much", self.text(f"{S1}.2"))
        last = self.s.log.entries()[-1]
        self.assertEqual((last["op"], last["actor"], last["change"]), ("version", "user-tool", "correct"))
        self.assertIn(f["id"], last["reason"])
        self.assertEqual(fixes.get(self.s, f["id"])["status"], "approved")
        with self.assertRaises(fixes.FixError):
            fixes.approve(self.s, f["id"])
        self.assertTrue(audit(self.s).ok)

    def test_checked_when_suggested(self):
        bad = self.text(f"{S1}.1").replace("She uses", "She uses 「I love it」 and")  # a quote she never said
        with self.assertRaises(fixes.FixError):
            fixes.suggest(self.s, "correct", "t", "r", f"{S1}.1", bad)
        with self.assertRaises(fixes.FixError):
            fixes.suggest(self.s, "correct", "t", "r", f"{S1}.1", self.text(f"{S1}.1"))  # nothing changed
        with self.assertRaises(fixes.FixError):
            fixes.suggest(self.s, "take-out", "t", "r", f"{S1}.1", loose_end="2026-11-01.9")
        with self.assertRaises(fixes.FixError):
            fixes.suggest(self.s, "take-out", "", "r", f"{S1}.1")
        fixes.suggest(self.s, "take-out", "t", "r", f"{S1}.1", loose_end="2026-11-21.1")
        with self.assertRaises(fixes.FixError):
            fixes.suggest(self.s, "take-out", "t", "again", f"{S1}.1")  # the same fix is waiting

    def test_a_block_changed_since_needs_a_new_fix(self):
        a = fixes.suggest(self.s, "correct", "t", "r", f"{S1}.2", self.text(f"{S1}.2").replace("tests", "the tests"))
        b = fixes.suggest(self.s, "correct", "t", "r", f"{S1}.2", self.text(f"{S1}.2").replace("Likes", "Loves"))
        fixes.approve(self.s, a["id"])
        with self.assertRaises(fixes.FixError):
            fixes.approve(self.s, b["id"])
        self.assertIn(b["id"], [f["id"] for f, _ in fixes.stale(self.s)])

    def test_decline_and_the_loose_end_shows_it(self):
        from memsys.night import build_input

        f = fixes.suggest(self.s, "take-out", "t", "r", f"{S1}.1", loose_end="2026-11-21.1")
        fixes.decline(self.s, f["id"], "no")
        self.assertEqual(fixes.get(self.s, f["id"])["status"], "declined")
        st = self.s.state()
        self.assertIn(f"fix {f['id']} (take-out) declined", build_input(self.s, st, "2026-11-25", pending(st)))

    def test_take_out_and_undo_update_through_fixes(self):
        f = fixes.suggest(self.s, "undo-update", "t", "that update went wrong")
        fixes.approve(self.s, f["id"])
        self.assertEqual(self.s.log.entries()[-1].get("fix"), f["id"])
        self.assertNotIn(f"{S2}.1", self.s.state().mems)
        g = fixes.suggest(self.s, "take-out", "t", "placed wrongly", f"{S1}.2")
        fixes.approve(self.s, g["id"])
        self.assertNotIn(f"{S1}.2", self.s.state().mems)
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)

    def test_the_doctor_counts_them(self):
        fixes.suggest(self.s, "take-out", "t", "r", f"{S1}.2")
        notes = [m for k, m in maintain.doctor(self.s, quick=True) if k == "note"]
        self.assertTrue(any("1 suggested fix" in m for m in notes), notes)


if __name__ == "__main__":
    unittest.main()
