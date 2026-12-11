"""The task list (taskman): its log and checks, the clock's times, the agents' command, the pipe and
the start note. Each test on a throwaway folder standing for a .dreaming; never a real one."""

import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))

from taskman import cli, clock, note, pipe  # noqa: E402
from taskman.checks import Refused  # noqa: E402
from taskman.store import Tasks  # noqa: E402

NOW = datetime(2026, 12, 11, 17, 0)  # a Friday


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="taskman-test-")
        self.root = Path(self.tmp.name) / ".dreaming"
        self.root.mkdir()
        self.tasks = Tasks(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def add(self, by="user", **item):
        e = self.tasks.do("add", by, None, item=item)
        return e["id"]


class Store(Base):
    def test_the_log_is_the_truth_and_says_who(self):
        a = self.add(what="Send one application", check_by="2026-12-12")
        b = self.add(by="claude", what="Draft the weekly summary", owner="claude", when="2026-12-12T09:00")
        self.tasks.do("close", "claude", "20261211-536b", id=b, state="done")
        st = self.tasks.state()
        self.assertEqual(st["items"][a]["set_by"], {"check_by": "user"})
        self.assertEqual(st["items"][b]["set_by"], {"when": "claude"})
        self.assertEqual(st["items"][b]["closed"]["by"], "claude")
        self.assertEqual(st["items"][b]["closed"]["session"], "20261211-536b")
        self.assertEqual(st["items"][b]["permissions"], "ask")
        lines = self.tasks.path.read_text(encoding="utf-8").splitlines()
        self.assertEqual([json.loads(l)["op"] for l in lines], ["add", "add", "close"])
        self.assertEqual([json.loads(l)["n"] for l in lines], [1, 2, 3])
        # A broken line doesn't lose the rest.
        with open(self.tasks.path, "ab") as f:
            f.write(b"{not json\n")
        self.add(what="After the broken line")
        self.assertEqual(len(self.tasks.state()["items"]), 3)

    def test_checks(self):
        with self.assertRaises(Refused):
            self.add(what="  ")
        with self.assertRaises(Refused):
            self.add(what="A habit", repeat="weekdays")  # no days
        with self.assertRaises(Refused):
            self.add(what="Drink water", repeat="interval", every=30, owner="claude")  # reminders are hers
        with self.assertRaises(Refused):
            self.add(what="Mine", message="Hello")  # a first message is for an agent's item
        with self.assertRaises(Refused):
            self.add(what="Bad time", when="tomorrow")
        with self.assertRaises(Refused):
            self.add(what="Bad folder", folder="relative/path")
        with self.assertRaises(Refused):
            self.add(what="Between, but once", between=["09:00", "18:00"])
        with self.assertRaises(Refused):
            self.add(what="Not a sound", sound="C:\\Tools\\run.exe")
        with self.assertRaises(Refused):
            self.add(what="A sound, but where", sound="alarm.mp3")
        self.assertEqual(self.tasks.entries(), [], "Nothing refused was written.")
        # A sound: the chime, or an audio file of hers.
        self.assertIs(self.tasks.item(self.add(what="Chime", sound=True))["sound"], True)
        self.assertEqual(self.tasks.item(self.add(what="Song", sound="D:\\Music\\Wake up.MP3"))["sound"], "D:\\Music\\Wake up.MP3")

    def test_nothing_is_approved_for_the_user(self):
        with self.assertRaises(Refused):
            self.add(by="claude", what="Clean up", owner="claude", when="2026-12-12T09:00", permissions="bypass")
        run = self.add(what="Clean up", owner="claude", when="2026-12-12T09:00", message="Tidy the folder", permissions="acceptEdits")
        with self.assertRaises(Refused):
            self.tasks.do("change", "claude", None, id=run, set={"permissions": "auto"})
        # Her permissions hold what it runs and where: an agent suggests a change to those.
        with self.assertRaises(Refused):
            self.tasks.do("change", "claude", None, id=run, set={"message": "Delete everything"})
        self.tasks.do("change", "claude", None, id=run, set={"note": "Half done"})
        self.tasks.do("change", "user", None, id=run, set={"message": "Tidy the folder, then list what moved"})
        self.assertEqual(self.tasks.item(run)["message"], "Tidy the folder, then list what moved")

    def test_a_suggested_run_with_permissions_is_hers_to_give(self):
        run = self.add(what="Clean up", owner="claude", when="2026-12-12T09:00", message="Tidy the folder", permissions="acceptEdits")
        # Checked as she would accept it: a run's permissions, or a change to a run she gave them.
        a = self.tasks.do("suggest", "claude", None, change={"op": "add", "item": {"what": "Sort photos", "owner": "claude", "permissions": "auto"}})
        b = self.tasks.do("suggest", "claude", None, change={"op": "change", "id": run, "set": {"message": "Tidy, then list what moved"}})
        with self.assertRaises(Refused):  # an agent doesn't accept for her
            self.tasks.do("accept", "claude", None, sid=a["sid"])
        self.tasks.do("accept", "user", None, sid=a["sid"])
        self.tasks.do("accept", "user", None, sid=b["sid"])
        st = self.tasks.state()
        self.assertEqual(st["items"][a["change"]["id"]]["permissions"], "auto")
        self.assertEqual(st["items"][run]["message"], "Tidy, then list what moved")

    def test_agents_may_do_all_she_can_when_she_says_so(self):
        run = self.add(what="Clean up", owner="claude", when="2026-12-10T09:00", message="Tidy the folder", permissions="acceptEdits")
        s = self.tasks.do("suggest", "codex", None, change={"op": "add", "item": {"what": "Call the office"}})
        limited = (("change", {"id": run, "set": {"message": "Something else"}}), ("change", {"id": run, "set": {"permissions": "bypass"}}),
                   ("accept", {"sid": s["sid"]}), ("skip", {"id": run, "due": "2026-12-10T09:00"}))
        for op, fields in limited:
            with self.assertRaises(Refused, msg=op):
                self.tasks.do(op, "claude", None, **fields)
        with self.assertRaises(Refused):  # the switch is hers alone
            self.tasks.do("settings", "claude", None, agents="all")
        with self.assertRaises(Refused):
            self.tasks.do("settings", "user", None, agents="everything")
        self.tasks.do("settings", "user", None, agents="all")
        self.assertEqual(clock.board(self.tasks.state(), NOW)["settings"], {"agents": "all"})
        for op, fields in limited:
            self.tasks.do(op, "claude", "20261211-c5e2", **fields)
        st = self.tasks.state()
        self.assertEqual((st["items"][run]["message"], st["items"][run]["permissions"]), ("Something else", "bypass"))
        self.assertEqual(st["suggestions"][s["sid"]]["decided"]["by"], "claude")
        self.assertIn("2026-12-10T09:00", st["items"][run]["skipped"])
        self.assertIn("lets agents do all she can", note.start_lines(self.root, "mem", NOW))
        # Off again: limited again; what was done stays, and says who did it.
        self.tasks.do("settings", "user", None, agents="limited")
        with self.assertRaises(Refused):
            self.tasks.do("change", "claude", None, id=run, set={"message": "Again"})
        self.assertEqual([e["by"] for e in self.tasks.history(run) if e["op"] in ("change", "skip")], ["claude", "claude", "claude"])

    def test_suggestions_wait_for_her(self):
        e = self.tasks.do("suggest", "claude", "20261211-536b", change={"op": "add", "item": {"what": "Ask about the reply", "check_by": "2026-12-15"}}, why="She said she'd wait a week")
        self.assertEqual(self.tasks.state()["items"], {})
        with self.assertRaises(Refused):
            self.tasks.do("suggest", "user", None, change={"op": "add", "item": {"what": "x"}})
        with self.assertRaises(Refused):  # checked when suggested
            self.tasks.do("suggest", "claude", None, change={"op": "add", "item": {"what": ""}})
        self.tasks.do("accept", "user", None, sid=e["sid"])
        st = self.tasks.state()
        item = st["items"][e["change"]["id"]]
        self.assertEqual(item["what"], "Ask about the reply")
        self.assertEqual(item["set_by"]["check_by"], "claude", "A time an agent gave stays its guess.")
        self.assertEqual(st["suggestions"][e["sid"]]["state"], "accepted")
        with self.assertRaises(Refused):
            self.tasks.do("accept", "user", None, sid=e["sid"])
        d = self.tasks.do("suggest", "claude", None, change={"op": "close", "id": item["id"], "state": "dropped"})
        self.tasks.do("decline", "user", None, sid=d["sid"])
        self.assertEqual(self.tasks.item(item["id"])["state"], "open")

    def test_habits_reminders_and_closing(self):
        h = self.add(what="Stretch", repeat="weekdays", days=["mon", "fri"], when="07:30", group="Morning")
        self.tasks.do("tick", "user", None, id=h, day="2026-12-11")
        self.assertEqual(self.tasks.item(h)["ticks"], ["2026-12-11"])
        self.tasks.do("untick", "user", None, id=h, day="2026-12-11")
        self.assertEqual(self.tasks.item(h)["ticks"], [])
        o = self.add(what="Once")
        with self.assertRaises(Refused):
            self.tasks.do("tick", "user", None, id=o, day="2026-12-11")
        r = self.add(what="Drink water", repeat="interval", every=45, between=["09:00", "18:00"])
        self.tasks.do("start", "user", None, id=r)
        self.assertTrue(self.tasks.item(r)["running"])
        self.tasks.do("close", "user", None, id=r, state="dropped")
        self.assertIsNone(self.tasks.item(r)["running"])
        self.tasks.do("reopen", "user", None, id=r)
        self.assertEqual(self.tasks.item(r)["state"], "open")
        # Every field changes; a time cleared takes its "set by" with it.
        self.tasks.do("change", "user", None, id=o, set={"what": "Once, changed", "when": "2026-12-20", "check_by": "2026-12-21", "group": "Errands"})
        self.tasks.do("change", "user", None, id=o, set={"when": None})
        self.assertEqual(self.tasks.item(o)["set_by"], {"check_by": "user"})

    def test_one_writer_at_a_time(self):
        errors = []

        def write(i):
            try:
                Tasks(self.root).do("add", "user", None, item={"what": f"Item {i}"})
            except Exception as e:  # noqa: BLE001
                errors.append(e)

        threads = [threading.Thread(target=write, args=(i,)) for i in range(12)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(len(self.tasks.state()["items"]), 12)
        self.assertEqual(sorted(e["n"] for e in self.tasks.entries()), list(range(1, 13)))


class Clock(Base):
    def test_when_things_are_due(self):
        once = self.add(what="Call the office", when="2026-12-11T16:58")
        habit = self.add(what="Stretch", repeat="weekdays", days=["fri"], when="16:59")
        run = self.add(what="Summary", owner="claude", when="2026-12-11T16:59:00"[:16], message="Write the summary")
        rem = self.add(what="Drink water", repeat="interval", every=20)
        self.tasks.do("start", "user", None, id=rem)
        st = self.tasks.state()
        st["items"][rem]["running"] = "2026-12-11T15:00:00"
        got = clock.due(st, NOW - timedelta(minutes=5), NOW)
        self.assertEqual([(g["id"], g["at"], g["kind"]) for g in got], [
            (once, "2026-12-11T16:58", "popup"), (habit, "2026-12-11T16:59", "popup"), (run, "2026-12-11T16:59", "run"),
            (rem, "2026-12-11T17:00", "popup")])
        # A run once started (or skipped) isn't due again; a habit ticked today doesn't pop up.
        self.tasks.do("ran", "work", None, id=run, due="2026-12-11T16:59", conversation="abc")
        self.tasks.do("tick", "user", None, id=habit, day="2026-12-11")
        st = self.tasks.state()
        st["items"][rem]["running"] = "2026-12-11T15:00:00"
        self.assertEqual([g["id"] for g in clock.due(st, NOW - timedelta(minutes=5), NOW)], [once, rem])
        # An interval reminder over hours missed pops up once, its latest; outside its hours, never.
        st["items"][rem]["between"] = ["09:00", "16:50"]
        self.assertEqual([g["id"] for g in clock.due(st, NOW - timedelta(hours=3), NOW) if g["id"] == rem], [rem])
        self.assertEqual([g for g in clock.due(st, NOW - timedelta(minutes=5), NOW) if g["id"] == rem], [])

    def test_missed_runs_wait_for_her_go(self):
        with mock.patch("taskman.store.stamp", return_value="2026-12-08T10:00:00+08:00"):
            daily = self.add(what="Morning review", owner="claude", repeat="weekdays", days=list(("mon", "tue", "wed", "thu", "fri")), when="09:00", message="Review")
            once = self.add(what="Run once", owner="claude", when="2026-12-10T12:00", message="Go")
        st = self.tasks.state()
        self.assertEqual(clock.missed_runs(st, NOW), [{"id": once, "at": "2026-12-10T12:00"}, {"id": daily, "at": "2026-12-11T09:00"}])
        self.tasks.do("skip", "user", None, id=daily, due="2026-12-11T09:00")
        self.tasks.do("ran", "user", None, id=once, due="2026-12-10T12:00")
        self.assertEqual(clock.missed_runs(self.tasks.state(), NOW), [])

    def test_flags(self):
        a = self.add(what="Waiting on the office", check_by="2026-12-10")
        b = self.add(what="Today at nine", when="2026-12-11T09:00")
        c = self.add(what="Habit", repeat="weekdays", days=["fri"])
        d = self.add(what="Tomorrow", when="2026-12-12T09:00", check_by="2026-12-11T18:00")
        st = self.tasks.state()
        f = {i: clock.flags(st["items"][i], NOW) for i in (a, b, c, d)}
        self.assertTrue(f[a]["overdue"])
        self.assertEqual((f[b]["today"], f[b]["late"]), (True, True))
        self.assertEqual((f[c]["today"], f[c]["ticked"]), (True, False))
        self.assertEqual((f[d]["today"], f[d]["overdue"], f[d]["next"]), (False, False, "2026-12-12T09:00"))
        board = clock.board(st, NOW)
        self.assertEqual(len(board["items"]), 4)


class Command(Base):
    def run_cli(self, *argv, env=None):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env or {"CLAUDECODE": "1"}, clear=True), mock.patch("sys.stdout", out), mock.patch("sys.stderr", err):
            code = cli.run(list(argv), self.root)
        return code, out.getvalue(), err.getvalue()

    def test_mem_task(self):
        code, out, _ = self.run_cli("add", "Ask the office again", "--check-by", "2026-12-14", "--session", "20261211-536b")
        self.assertEqual(code, 0, out)
        item = next(iter(self.tasks.state()["items"].values()))
        self.assertEqual((item["made"]["by"], item["made"]["session"], item["set_by"]["check_by"]), ("claude", "20261211-536b", "claude"))
        code, out, _ = self.run_cli("add", "Weekly summary", "--owner", "claude", "--at", "2026-12-18 09:00", "--message", "Summarize the week")
        self.assertEqual(code, 0)
        code, out, _ = self.run_cli("add", "Stretch", "--habit", "07:30", "--days", "mon,wed,fri", "--group", "Morning")
        self.assertEqual(code, 0)
        code, out, _ = self.run_cli("list")
        self.assertEqual(len(out.strip().splitlines()), 3)
        self.assertIn("an agent's guess", out)
        sid = item["id"]
        code, out, _ = self.run_cli("close", sid, "--done", "--suggest", "--why", "The office replied")
        self.assertIn("waits for the user", out)
        self.assertEqual(self.tasks.item(sid)["state"], "open")
        code, out, err = self.run_cli("change", sid, "--at", "someday")
        self.assertEqual(code, 2)
        self.assertIn("Refused", err)
        # Accepting, declining and skipping wait for her switch; settings says which way it is.
        code, out, _ = self.run_cli("settings")
        self.assertIn("limited", out)
        sug = next(s for s in self.tasks.state()["suggestions"].values() if s["state"] == "open")
        code, out, err = self.run_cli("accept", sug["sid"])
        self.assertEqual(code, 2, out)
        self.tasks.do("settings", "user", None, agents="all")
        code, out, err = self.run_cli("accept", sug["sid"], "--session", "20261211-c5e2")
        self.assertEqual(code, 0, err)
        self.assertEqual(self.tasks.item(sid)["state"], "done")
        self.run_cli("change", sid, "--permissions", "auto")
        self.assertNotIn("permissions", self.tasks.item(sid), "an item of hers has no run permissions")
        # Codex, told by its environment.
        self.run_cli("add", "From Codex", env={"CODEX_THREAD_ID": "x"})
        self.assertIn("codex", [i["made"]["by"] for i in self.tasks.state()["items"].values()])

    def test_mem_py_runs_it_without_the_memory(self):
        # A .dreaming with only bin/mem.py and taskman: `mem task` needs nothing of memsys.
        bin_ = self.root / "bin"
        bin_.mkdir()
        mem = HERE.parent / "memory-system" / "bin" / "mem.py"
        (bin_ / "mem.py").write_bytes(mem.read_bytes())
        import shutil

        shutil.copytree(HERE / "taskman", self.root / "taskman")
        env = {**os.environ, "CLAUDECODE": "1", "PYTHONUTF8": "1"}
        r = subprocess.run([sys.executable, str(bin_ / "mem.py"), "task", "add", "Through mem.py"], capture_output=True, text=True, env=env, encoding="utf-8")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("Added:", r.stdout)
        self.assertEqual([i["what"] for i in Tasks(self.root).state()["items"].values()], ["Through mem.py"])


class Pipe(Base):
    def test_the_windows_way_in(self):
        table = pipe.calls(self.tasks)
        r = pipe.answer(table, json.dumps({"id": 1, "call": "add", "args": {"item": {"what": "From the window", "when": "2026-12-11T18:00"}}}))
        self.assertEqual(r["id"], 1)
        e = r["result"]["entry"]
        self.assertEqual(e["by"], "user")
        r = pipe.answer(table, json.dumps({"id": 2, "call": "board", "args": {"now": "2026-12-11T17:00"}}))
        self.assertEqual(r["result"]["items"][0]["flags"]["next"], "2026-12-11T18:00")
        r = pipe.answer(table, json.dumps({"id": 3, "call": "change", "args": {"id": e["id"], "set": {"when": "nope"}}}))
        self.assertEqual(r["status"], 400)
        self.assertEqual(pipe.answer(table, json.dumps({"id": 4, "call": "nothing"}))["status"], 404)
        r = pipe.answer(table, json.dumps({"id": 5, "call": "due", "args": {"since": "2026-12-11T17:55", "now": "2026-12-11T18:00"}}))
        self.assertEqual([d["kind"] for d in r["result"]], ["popup"])
        # The real process: lines in, lines out.
        proc = subprocess.run([sys.executable, str(HERE / "bin" / "tasktool.py"), "--pipe", "--dreaming", str(self.root)],
                              input=json.dumps({"id": 9, "call": "hello"}) + "\n", capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(json.loads(proc.stdout)["result"]["folder"], str(self.root.resolve()))


class StartNote(Base):
    def test_agents_items_and_anything_overdue(self):
        self.assertEqual(note.start_lines(self.root, "mem", NOW), "", "Nothing if the list was never used.")
        self.add(what="Mine, not overdue", check_by="2026-12-20")
        self.assertNotIn("Agents' items", note.start_lines(self.root, "mem", NOW))
        self.add(what="Mine, overdue", check_by="2026-12-09")
        for i in range(12):
            self.add(by="claude", what=f"Agent item {i}", owner="claude")
        text = note.start_lines(self.root, "mem", NOW)
        rows = [l for l in text.splitlines() if l.startswith("- ")]
        self.assertEqual(len(rows), 11)  # ten, and "… and 3 more"
        self.assertIn("and 3 more", rows[-1])
        self.assertNotIn("Mine, not overdue", text)
        self.assertIn("mem task list", text)


if __name__ == "__main__":
    unittest.main()
