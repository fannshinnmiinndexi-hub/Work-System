"""The task list as the update sees it (task-manager/DESIGN.md, "Closing, and memory"): a closed item
closes its linked plan, citing the list's log and only for that; new open plans come back for the wrap-up
to suggest items for. On a throwaway folder standing for a .dreaming; never a real one."""
import sys
import tempfile
import unittest
from pathlib import Path

TASK_MANAGER = Path(__file__).resolve().parents[2] / "task-manager"
if TASK_MANAGER.exists():  # in the repository; in a .dreaming, taskman sits beside memsys
    sys.path.insert(0, str(TASK_MANAGER))

from taskman.store import Tasks  # noqa: E402

from memsys.checks import audit  # noqa: E402
from memsys.night import build_input, pending, run_night  # noqa: E402
from memsys.store import Store  # noqa: E402
from tests.test_rollback_and_loose_ends import _block, _record, _retime, _summarize  # noqa: E402

S1, S2 = "20261120-aaaa", "20261121-bbbb"


class TaskList(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="memsys-tasks-")
        self.root = Path(self.tmp.name) / ".dreaming"
        self.store = Store.init(self.root / "store", "bytes4")
        self.tasks = Tasks(self.root)
        _record(self.store, S1, "2026-11-20", ["I'll send one application a day.", "I might learn the guzheng.",
                                               "I'll call my aunt."])
        _summarize(self.store, S1, "2026-11-20", [
            _block(S1, 1, "2026-11-20", "One application a day", "plan", "open", "She plans to apply daily.", 1),
            _block(S1, 2, "2026-11-20", "Maybe the guzheng", "plan", "open", "She might learn the guzheng.", 2),
            _block(S1, 3, "2026-11-20", "Call her aunt", "plan", "open", "She'll call her aunt.", 3)],
            ts="2026-11-20T20:00:00")
        # The guzheng plan has its item already, made by an agent during the day.
        self.guzheng = self.tasks.do("add", "claude", S1, item={"what": "Guzheng lesson", "block": f"{S1}.2"})["id"]
        self.first = run_night(self.store, "2026-11-20", dry_run=False, plan={
            "place": [{"id": f"{S1}.1", "level": 1}, {"id": f"{S1}.2", "level": 2}, {"id": f"{S1}.3", "level": 2}],
            "level1": [f"{S1}.1"]})
        _retime(self.store, "2026-11-20T21:00:00", 0)  # the update was yesterday evening
        self.item = self.tasks.do("add", "user", None, item={"what": "Send today's application",
                                                             "block": f"{S1}.1"})["id"]

    def tearDown(self):
        self.tmp.cleanup()

    def night(self, close):
        return run_night(self.store, "2026-11-21", dry_run=False, plan={"close": close})

    def status(self, bid):
        st = self.store.state()
        return self.store.block(st.latest(bid).obj).status

    def test_new_open_plans_for_the_wrap_up(self):
        self.assertEqual(self.first["status"], "applied")
        # The guzheng plan has an item; the other two come back to be suggested.
        self.assertEqual([p["id"] for p in self.first["new_open_plans"]], [f"{S1}.1", f"{S1}.3"])
        self.assertEqual(self.first["new_open_plans"][0]["level"], 1)

    def test_a_done_item_closes_its_plan(self):
        n = self.tasks.do("close", "user", None, id=self.item, state="done")["n"]
        text = build_input(self.store, self.store.state(), "2026-11-21", pending(self.store.state()))
        self.assertIn("## The task list", text)
        self.assertIn(f"- tasks [n{n}], ", text)
        self.assertIn(f"“Send today's application” ({self.item}) closed as done by the user. "
                      f"Its plan: {S1}.1 One application a day (level 1).", text)
        res = self.night([{"id": f"{S1}.1", "status": "done", "reason": "its item was done", "cite": f"tasks [n{n}]"}])
        self.assertEqual(res["status"], "applied", res.get("errors"))
        self.assertEqual(self.status(f"{S1}.1"), "done")
        self.assertEqual(audit(self.store).errors, [])
        # Listed once: the next update doesn't show it again.
        self.assertNotIn("## The task list", build_input(self.store, self.store.state(), "2026-11-22", []))

    def test_an_accepted_close_counts(self):
        s = self.tasks.do("suggest", "claude", S2, change={"op": "close", "id": self.item, "state": "dropped"},
                          why="she stopped")
        n = self.tasks.do("accept", "user", None, sid=s["sid"])["n"]
        text = build_input(self.store, self.store.state(), "2026-11-21", [])
        self.assertIn(f"closed as dropped by Claude Code, as the user accepted", text)
        res = self.night([{"id": f"{S1}.1", "status": "dropped", "reason": "dropped from the list",
                           "cite": f"tasks [n{n}]"}])
        self.assertEqual(res["status"], "applied", res.get("errors"))
        self.assertEqual(self.status(f"{S1}.1"), "dropped")

    def refused(self, close, why):
        res = self.night([close])
        self.assertEqual(res["status"], "refused")
        self.assertTrue(any(why in e for e in res["errors"]), res["errors"])
        self.assertEqual(self.status(close["id"]), "open")

    def test_what_the_checker_refuses(self):
        add_n = self.tasks.entries()[-1]["n"]
        n = self.tasks.do("close", "user", None, id=self.item, state="done")["n"]
        self.refused({"id": f"{S1}.1", "status": "dropped", "reason": "x", "cite": f"tasks [n{n}]"},
                     "the plan closes the same way")
        self.refused({"id": f"{S1}.1", "status": "done", "reason": "x", "cite": f"tasks [n{add_n}]"},
                     "is not the close of an item (it is 'add')")
        self.refused({"id": f"{S1}.3", "status": "done", "reason": "x", "cite": f"tasks [n{n}]"},
                     f"which links to {S1}.1, not {S1}.3")
        self.refused({"id": f"{S1}.1", "status": "done", "reason": "x", "cite": "tasks [n99]"}, "does not exist")
        self.tasks.do("reopen", "user", None, id=self.item)
        self.refused({"id": f"{S1}.1", "status": "done", "reason": "x", "cite": f"tasks [n{n}]"},
                     "no longer stands")
        self.assertNotIn("## The task list", build_input(self.store, self.store.state(), "2026-11-21", []))

    def test_only_a_close_cites_the_list(self):
        n = self.tasks.do("close", "user", None, id=self.item, state="done")["n"]
        res = run_night(self.store, "2026-11-21", dry_run=False, plan={
            "public": [{"id": f"{S1}.1", "public": True, "reason": "x", "cite": f"tasks [n{n}]"}]})
        self.assertEqual(res["status"], "refused")
        res = run_night(self.store, "2026-11-21", dry_run=False, plan={
            "corrections": [{"id": f"{S1}.1", "block": self.store.text(self.store.state().latest(f"{S1}.1").obj),
                             "reason": "x", "cite": f"tasks [n{n}]"}]})
        self.assertEqual(res["status"], "refused")

    def test_no_list_no_task_cites(self):
        self.tasks.path.unlink()
        self.assertNotIn("## The task list", build_input(self.store, self.store.state(), "2026-11-21", []))
        self.refused({"id": f"{S1}.1", "status": "done", "reason": "x", "cite": "tasks [n1]"},
                     "there is no task list beside this memory")
        # Nothing to suggest items to: the wrap-up is given no plans for a list that isn't begun.
        self.assertNotIn("new_open_plans", self.night([]))


if __name__ == "__main__":
    unittest.main()
