"""Rolling back by day (memtool rollback), loose ends carried from night to night, and the doctor."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys import maintain
from memsys.checks import audit
from memsys.night import build_input, pending, prepare_night, run_night
from memsys.store import Store, StoreError, replay

S1, S2 = "20261120-aaaa", "20261121-bbbb"


def _record(store, sid, date, lines):
    store.records.path(sid).write_text(
        "\n".join(json.dumps(dict(n=k, kind="user", text=t, ts=date, date=date)) for k, t in enumerate(lines, 1)),
        encoding="utf-8")


def _block(sid, n, date, title, kind, status, text, entry):
    st = f"\nStatus: {status}" if status else ""
    return (f"### {date} — {title}\nID: {sid}.{n}\nKind: {kind}{st}\nTopics: testing\nArea: work\n"
            f"{text}\nSource: {sid} [e{entry:03d}]")


def _summarize(store, sid, date, blocks, ts):
    objs = [store.objects.put(b) for b in blocks]
    store.commit([dict(op="wrapup", session=sid, date=date, writer="test", reads_from=1, reads_to=len(blocks),
                       blocks=[dict(id=f"{sid}.{k}", obj=o) for k, o in enumerate(objs, 1)], ts=ts)])


def fixture(root: Path) -> Store:
    """Day 11-20: a summary and its night. Day 11-21: another summary and its night."""
    s = Store.init(root, "bytes4")
    _retime(s, "2026-11-20T09:00:00", 0)
    _record(s, S1, "2026-11-20", ["I use the minimal mode.", "I like tests."])
    _record(s, S2, "2026-11-21", ["I switched to lite mode."])
    _summarize(s, S1, "2026-11-20", [
        _block(S1, 1, "2026-11-20", "Uses minimal mode", "fact", "current", "She uses the minimal mode.", 1),
        _block(S1, 2, "2026-11-20", "Likes tests", "event", None, "She likes tests.", 2)],
        ts="2026-11-20T20:00:00")
    run_night(s, "2026-11-20", dry_run=False, plan={"place": [{"id": f"{S1}.1", "level": 1},
                                                              {"id": f"{S1}.2", "level": 2}],
                                                    "level1": [f"{S1}.1"]})
    _retime(s, "2026-11-20T21:00:00", _last_wrapup(s))
    _summarize(s, S2, "2026-11-21", [
        _block(S2, 1, "2026-11-21", "Switched to lite", "event", None, "She switched to lite mode.", 1)],
        ts="2026-11-21T20:00:00")
    run_night(s, "2026-11-21", dry_run=False, plan={
        "place": [{"id": f"{S2}.1", "level": 2}],
        "loose_ends": [{"text": "the minimal-mode fact is contradicted; no new fact", "about": [f"{S1}.1"]}],
        "notes": "one loose end"})
    _retime(s, "2026-11-22T01:30:00", _last_wrapup(s))  # after midnight: still the 21st
    return s


def _last_wrapup(store: Store) -> int:
    return max(e["seq"] for e in store.log.entries() if e["op"] == "wrapup")


def _retime(store: Store, ts: str, after: int) -> None:
    """Give the entries after `after` a chosen time (tests only), rebuilding the chain."""
    from memsys.store import GENESIS
    from memsys.textutil import sha256_bytes

    entries = store.log.entries()
    prev, out = GENESIS, []
    for e in entries:
        if e["seq"] > after:
            e["ts"] = ts
        e["prev"] = prev
        raw = json.dumps(e, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        prev = sha256_bytes(raw)
        out.append(raw)
    store.log.path.write_bytes(b"".join(r + b"\n" for r in out))


def snap(st):
    return ([(b, m.sealed, [(i.level, i.obj) for i in m.insts], m.uses) for b, m in sorted(st.mems.items())],
            st.level1_order, [w["seq"] for w in st.wrapups], sorted(st.placed_wrapups), st.loose_ends,
            [n["date"] for n in st.nights])


class Rollback(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.s = fixture(Path(self.tmp.name) / "store")
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)

    def tearDown(self):
        self.tmp.cleanup()

    def test_rolls_back_to_the_end_of_a_day(self):
        before = snap(self.s.state())
        info = maintain.plan_rollback(self.s, "2026-11-20")
        self.assertEqual(info["gone"], [f"{S2}.1"])
        self.assertEqual(list(info["summaries"]), [S2])
        self.assertEqual(snap(self.s.state()), before)  # a plan changes nothing
        maintain.rollback(self.s, "2026-11-20", "test")
        st = self.s.state()
        self.assertNotIn(f"{S2}.1", st.mems)
        self.assertEqual(st.loose_ends, {})
        self.assertFalse(st.wrapups_of(S2))
        self.assertFalse(self.s.p("summaries", f"{S2}.md").exists())
        self.assertTrue(self.s.p("summaries", f"{S1}.md").exists())
        entries = self.s.log.entries()
        cut = info["to"]
        self.assertEqual(snap(st), snap(replay(entries[:cut])))
        self.assertTrue(audit(self.s).ok, audit(self.s).errors)
        self.assertEqual(entries[-1]["op"], "revert")  # the undone entries stay in the log
        self.assertGreater(len(entries), cut + 1)

    def test_undo_brings_everything_back(self):
        before = snap(self.s.state())
        level1 = self.s.p("levels", "1.md").read_text(encoding="utf-8")
        maintain.rollback(self.s, "2026-11-20")
        maintain.undo_rollback(self.s)
        self.assertEqual(snap(self.s.state()), before)
        self.assertEqual(self.s.p("levels", "1.md").read_text(encoding="utf-8"), level1)
        self.assertTrue(self.s.p("summaries", f"{S2}.md").exists())
        self.assertTrue(audit(self.s).ok)
        with self.assertRaises(maintain.MaintainError):
            maintain.plan_undo(self.s)

    def test_undo_refused_once_memory_changed_again(self):
        maintain.rollback(self.s, "2026-11-20")
        _summarize(self.s, S2, "2026-11-21", [
            _block(S2, 1, "2026-11-21", "Switched to lite", "event", None, "She switched to lite mode.", 1)],
            ts="2026-11-25T20:00:00")
        with self.assertRaises(maintain.MaintainError):
            maintain.plan_undo(self.s)

    def test_a_day_runs_until_five(self):
        # the 11-21 night ran at 01:30 on the 22nd, so rolling back to the 21st undoes nothing
        with self.assertRaises(maintain.MaintainError):
            maintain.plan_rollback(self.s, "2026-11-21")

    def test_refusals(self):
        from memsys.textutil import today
        for day in (today(), "2026-11-19", "2026-13-01"):
            with self.assertRaises(maintain.MaintainError):
                maintain.plan_rollback(self.s, day)

    def test_day_marks_and_settings_are_kept(self):
        self.s.commit([{"op": "day", "actor": "session", "session": "20261121-dddd", "date": "2026-11-21",
                        "ts": "2026-11-21T22:00:00"}])
        maintain.rollback(self.s, "2026-11-20")
        self.assertIn("20261121-dddd", self.s.state().day_sessions)

    def test_refused_when_a_kept_seal_names_an_undone_block(self):
        self.s.commit([{"op": "seal", "id": f"{S2}.1", "actor": "user-tool"}])
        with self.assertRaises(maintain.MaintainError):
            maintain.plan_rollback(self.s, "2026-11-20")

    def test_per_entry_apply_refuses_a_rollback(self):
        with self.assertRaises(StoreError):
            self.s.state().copy().apply({"op": "revert", "to": 1, "seq": 99})

    def test_next_night_keeps_the_undone_nights_folder(self):
        folder = self.s.p("state", "night", "2026-11-21")
        self.assertTrue((folder / "report.md").exists())
        report = (folder / "report.md").read_text(encoding="utf-8")
        maintain.rollback(self.s, "2026-11-20")
        info = prepare_night(self.s, "2026-11-21")
        self.assertNotEqual(Path(info["input"]).parent, folder)
        self.assertEqual((folder / "report.md").read_text(encoding="utf-8"), report)


class LooseEnds(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.s = fixture(Path(self.tmp.name) / "store")

    def tearDown(self):
        self.tmp.cleanup()

    def test_opened_reported_and_shown_to_the_next_night(self):
        st = self.s.state()
        self.assertEqual(list(st.loose_ends), ["2026-11-21.1"])
        report = self.s.p("state", "night", "2026-11-21", "report.md").read_text(encoding="utf-8")
        self.assertIn("## Notes", report)
        self.assertIn("## Loose ends still open", report)
        self.assertIn("2026-11-21.1", report)
        text = build_input(self.s, st, "2026-11-22", pending(st))
        self.assertIn("2026-11-21.1, since 2026-11-21 (about 20261120-aaaa.1)", text)
        self.assertIn("## Notes from the last update (2026-11-21)", text)

    def test_resolved_only_with_a_reason_and_only_once(self):
        bad = run_night(self.s, "2026-11-22", dry_run=False, plan={"resolved": [{"id": "2026-11-21.1"}]})
        self.assertEqual(bad["status"], "refused")
        bad = run_night(self.s, "2026-11-22", dry_run=False, plan={"resolved": [{"id": "2026-11-09.4", "reason": "x"}]})
        self.assertEqual(bad["status"], "refused")
        ok = run_night(self.s, "2026-11-22", dry_run=False,
                       plan={"resolved": [{"id": "2026-11-21.1", "reason": "she stated her modes"}]})
        self.assertEqual(ok["status"], "applied", ok)
        self.assertEqual(self.s.state().loose_ends, {})
        self.assertEqual(ok["loose_ends"]["open"], [])
        self.assertTrue(audit(self.s).ok)

    def test_ids_never_given_twice_even_after_a_rollback(self):
        maintain.rollback(self.s, "2026-11-20")
        res = run_night(self.s, "2026-11-21", dry_run=False,
                        plan={"loose_ends": [{"text": "again"}]})  # the rollback undid S2's summary too
        self.assertEqual(res["status"], "applied", res)
        self.assertEqual(list(self.s.state().loose_ends), ["2026-11-21.2"])

    def test_a_loose_end_names_real_blocks(self):
        res = run_night(self.s, "2026-11-22", dry_run=False,
                        plan={"loose_ends": [{"text": "x", "about": ["20261101-zzzz.9"]}]})
        self.assertEqual(res["status"], "refused")

    def test_the_doctor_names_it(self):
        found = maintain.doctor(self.s, quick=True)
        self.assertIn(("problem", "loose end 2026-11-21.1 (since 2026-11-21): the minimal-mode fact is "
                                  "contradicted; no new fact"), found)


if __name__ == "__main__":
    unittest.main()
