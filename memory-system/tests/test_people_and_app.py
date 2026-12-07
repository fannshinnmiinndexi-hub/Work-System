"""People files, the net, suggestions, the app's pipe (memtool --pipe), and the `dreaming` launcher."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys import people

from tests.test_rollback_and_loose_ends import S1, fixture

MIRA = """# Mira
Also: 米拉, from the book club
Type: friend · Group: school
Closeness: 1
Gender: woman · Trans: yes · Orientation: bi
Knows: Kai (roommates)
Blocks: {b1}

## Notes
Went to the museum together.
"""


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.s = fixture(root / "store")
        self.repo = root / "repo"
        (self.repo / "profile" / "people").mkdir(parents=True)
        (self.repo / "profile" / "suggestions").mkdir(parents=True)

    def tearDown(self):
        self.tmp.cleanup()

    def put(self, slug, text):
        (self.repo / "profile" / "people" / f"{slug}.md").write_text(text, encoding="utf-8")


class PeopleFiles(Base):
    def test_parse_round_trip(self):
        p = people.parse(MIRA.format(b1=f"{S1}.1"), "mira")
        self.assertEqual(p.name, "Mira")
        self.assertEqual(p.closeness, 1)
        self.assertEqual(p.knows(), [("Kai", "roommates")])
        self.assertEqual(p.notes, "Went to the museum together.")
        again = people.parse(people.render(p), "mira")
        self.assertEqual(again.fields, p.fields)
        self.assertEqual(again.notes, p.notes)

    def test_errors_name_the_line(self):
        with self.assertRaisesRegex(people.PeopleError, "line 1"):
            people.parse("Mira\n", "mira")
        with self.assertRaisesRegex(people.PeopleError, "line 2: 'Age: 20' is not a field"):
            people.parse("# Mira\nAge: 20\n", "mira")
        for bad, msg in (("Closeness: 9", "Closeness"), ("Type: enemy", "Type"), ("Orientation: x", "Orientation"),
                         ("Colour: blue", "Colour"), ("Blocks: nope", "not a block ID"), ("Memory name: 米拉", "English")):
            with self.assertRaisesRegex(people.PeopleError, msg):
                people.parse(f"# Mira\n{bad}\n", "mira")

    def test_new_save_archive_keep_history(self):
        p = people.new("Xiao Bai", {"Type": "classmate"}, self.repo)
        self.assertEqual(p.slug, "xiao-bai")
        self.assertEqual(people.new("Xiao Bai", None, self.repo).slug, "xiao-bai-2")
        people.set_archived("xiao-bai", True, self.repo)
        self.assertTrue(people.parse(people.raw("xiao-bai", self.repo), "xiao-bai").archived)
        self.assertTrue(list((self.repo / "profile" / "people" / ".history").glob("xiao-bai-*.md")))
        with self.assertRaises(people.PeopleError):
            people.save_text("xiao-bai", "no heading", self.repo)
        with self.assertRaises(people.PeopleError):
            people.path_of("../store", self.repo)


class Net(Base):
    def test_blocks_nearness_links_together(self):
        self.put("mira", MIRA.format(b1=f"{S1}.1"))
        self.put("kai", f"# Kai\nType: friend\nBlocks: {S1}.1, {S1}.2\n")
        self.put("dad", "# Dad\nType: family\nKnows: Nobody (?)\n")
        n = people.net(self.s, self.repo)
        by = {p["slug"]: p for p in n["people"]}
        self.assertEqual(by["mira"]["near"], 1)  # S1.1 is on level 1
        self.assertEqual(by["dad"]["near"], 4)  # no blocks
        self.assertEqual(by["kai"]["block_count"], 2)
        self.assertEqual(n["links"], [{"a": "mira", "b": "kai", "how": "roommates"}] if n["links"][0]["a"] == "mira"
                         else [{"a": "kai", "b": "mira", "how": "roommates"}])
        self.assertEqual(n["together"][0]["blocks"], 1)
        self.assertTrue(any("Nobody" in e for e in n["problems"]))
        d = people.person_detail(self.s, "kai", self.repo)
        self.assertEqual({b["id"] for b in d["blocks_found"]}, {f"{S1}.1", f"{S1}.2"})

    def test_unreadable_file_is_left_out_and_named(self):
        self.put("bad", "# Bad\nCloseness: 7\n")
        n = people.net(self.s, self.repo)
        self.assertEqual(n["people"], [])
        self.assertTrue(any(e.startswith("bad.md") for e in n["problems"]))


class Suggestions(Base):
    def write(self, text):
        (self.repo / "profile" / "suggestions" / "2026-11-27.md").write_text(text, encoding="utf-8")

    def test_new_blocks_change_and_decline(self):
        self.put("mira", MIRA.format(b1=f"{S1}.1"))
        self.write("# Suggestions 2026-11-27\n\n- 2026-11-27 — a profile line. Source: x\n\n## People\n\n"
                   f"### Xiaobai\nStatus: suggested\nAction: new\nType: friend · Closeness: 3\nBlocks: {S1}.2\nWhy: met.\n\n"
                   f"### Mira\nStatus: suggested\nAction: blocks\nBlocks: {S1}.2\n\n"
                   "### Mira\nStatus: suggested\nAction: change\nCloseness: 2 · Knows: Xiaobai (met at the group)\n\n"
                   "### Ghost\nStatus: suggested\nAction: new\n")
        ss, errs = people.all_suggestions(self.repo)
        self.assertEqual(errs, [])
        self.assertEqual([s.heading for s in ss], ["Xiaobai", "Mira", "Mira", "Ghost"])
        f = "2026-11-27.md"
        self.assertEqual(people.apply_suggestion(f, ss[0].line, self.repo), "xiaobai")
        people.apply_suggestion(f, ss[1].line, self.repo)
        people.apply_suggestion(f, ss[2].line, self.repo)
        people.decline_suggestion(f, ss[3].line, self.repo)
        mira = people.parse(people.raw("mira", self.repo), "mira")
        self.assertEqual(mira.list("Blocks"), [f"{S1}.1", f"{S1}.2"])
        self.assertEqual(mira.closeness, 2)
        self.assertEqual(mira.knows(), [("Kai", "roommates"), ("Xiaobai", "met at the group")])
        left, _ = people.all_suggestions(self.repo)
        self.assertEqual(left, [])
        text = (self.repo / "profile" / "suggestions" / f).read_text(encoding="utf-8")
        self.assertIn("a profile line", text)  # the rest of the file is untouched
        self.assertEqual(text.count("Status: added"), 3)
        self.assertEqual(text.count("Status: declined"), 1)
        with self.assertRaisesRegex(people.PeopleError, "already"):
            people.apply_suggestion(f, ss[0].line, self.repo)

    def test_check_names_missing_blocks(self):
        self.write("## People\n\n### Mo\nAction: new\nBlocks: 20990101-zzzz.1\nType: rival\n")
        errs = people.check_all(self.s, self.repo)
        self.assertTrue(any("rival" in e for e in errs))
        self.assertTrue(any("20990101-zzzz.1 is not in the memory" in e for e in errs))


class Pipe(Base):
    """memtool --pipe, the Work System app's way in: the same calls as the server, as JSON lines."""

    def setUp(self):
        super().setUp()
        self.put("mira", MIRA.format(b1=f"{S1}.1"))
        from memsys import pipe

        self.pipe = pipe
        self.ctx = pipe.Context(str(self.s.root), self.repo)

    def call(self, name, args=None, rid=1, post=False):
        return self.pipe.answer(self.ctx, json.dumps({"id": rid, "call": name, "args": args or {}, "post": post}))

    def test_every_view_loads(self):
        for name, args in (("status", {}), ("level", {"n": 1}), ("level", {"n": "7"}), ("block", {"id": f"{S1}.1"}),
                           ("block/history", {"id": f"{S1}.1"}), ("seal", {}), ("search", {"q": "tests"}),
                           ("log", {}), ("dreams", {}), ("files", {"area": "profile"}), ("files", {"area": "diary"}),
                           ("milestones", {}), ("skips", {}), ("fixes", {"all": True}), ("evaluate", {}),
                           ("settings", {}), ("people", {}), ("person", {"slug": "mira"}),
                           ("person/raw", {"slug": "mira"})):
            r = self.call(name, args)
            self.assertIn("result", r, f"{name}: {r}")

    def test_thread_rows_carry_their_milestones_unmeasured(self):
        from memsys import milestones

        home = milestones.home(self.s)
        home.mkdir(parents=True, exist_ok=True)
        (home / "drumming.md").write_text(f"# Drumming\n\nFirst lesson.\n\n## 2026-11-20 — First lesson\n\nSteps: {S1}.1\n\nShe began.\n"
                                          f"\n## 2026-11-21 — First show\n\nSteps: {S1}.1\n\nShe played.\n", encoding="utf-8")
        row = next(r for r in self.call("milestones")["result"]["rows"] if r["path"] == "drumming.md")
        self.assertEqual(row["milestones"], [{"date": "2026-11-20", "title": "First lesson"}, {"date": "2026-11-21", "title": "First show"}])
        self.assertEqual(row["last"], "2026-11-21")
        for r in self.call("dreams")["result"]["rows"]:
            self.assertIsInstance(r["opening"], str)
        # The word statistics are kept between shows while the records stay the same.
        first = milestones.word_stats(self.s)
        if first is not None:
            self.assertIs(milestones.word_stats(self.s), first)

    def test_prepared_milestone_pages_are_reused_until_inputs_change(self):
        from unittest.mock import patch
        from memsys import api, milestones

        home = milestones.home(self.s)
        home.mkdir(exist_ok=True)
        p = home / "drumming.md"
        p.write_text(f"# Drumming\n\n## 2026-11-21 — First show\n\nSteps: {S1}.1\n\nShe played.\n", encoding="utf-8")
        args = {"path": p.name}
        with patch.object(api, "_thread_page", wraps=api._thread_page) as render:
            self.assertEqual(self.call("milestones/prepare")["result"]["count"], 1)
            self.assertIn("recalls", self.call("milestones/show", args)["result"]["text"])
            render.assert_called_once()
            p.write_text(p.read_text(encoding="utf-8").replace("She played.", "A new note."), encoding="utf-8")
            self.assertIn("A new note.", self.call("milestones/show", args)["result"]["raw"])
            self.assertEqual(render.call_count, 2)
            self.call("milestones/prepare")
            self.call("block/public", {"id": f"{S1}.1", "public": True}, post=True)
            self.assertIn("result", self.call("milestones/show", args))
            self.assertEqual(render.call_count, 4, "a store-log change invalidates prepared measures")

    def test_the_store_is_kept_between_calls_and_follows_changes(self):
        from memsys import api

        a, b = api._store(self.ctx), api._store(self.ctx)
        self.assertIs(a, b, "one store for calls in a row: the log is replayed once")
        a.state()
        a._blocks["marker"] = object()
        self.assertIn("result", self.call("block/public", {"id": f"{S1}.1", "public": True}, post=True))
        c = api._store(self.ctx)
        self.assertIs(c, a)
        self.assertNotIn("marker", c._blocks, "a change in the log drops the parsed blocks")
        self.assertTrue(self.call("block", {"id": f"{S1}.1"})["result"]["public"], "and the next read sees the change")
        cfg = self.s.root / "config.json"
        cfg.write_text(cfg.read_text(encoding="utf-8") + " ", encoding="utf-8")
        self.assertIsNot(api._store(self.ctx), a, "a changed config.json opens the store again")

    def test_level_rows_carry_the_recall_chance(self):
        rows = self.call("level", {"n": 1})["result"]["rows"]
        self.assertTrue(rows)
        for r in rows:
            self.assertIn("R", r)
            if r["R"] is not None:
                self.assertGreater(r["R"], 0)
                self.assertLessEqual(r["R"], 1)

    def test_level_storage_reads_only_its_level(self):
        from unittest.mock import patch
        from memsys.store import State

        levels = []
        insts = State.level_insts

        def track(state, level):
            levels.append(level)
            return insts(state, level)

        with patch.object(State, "level_insts", track):
            result = self.call("level", {"n": 1, "storage": True})["result"]
        self.assertEqual(levels, [1])
        self.assertEqual(result["bar"], self.call("status")["result"]["bars"][0])

    def test_search_shares_one_index_and_query_vector_across_levels(self):
        from unittest.mock import patch
        from memsys import embed, search

        if search.np is None:
            self.skipTest("requires numpy")
        calls = []
        model = embed.Embedder({})
        model._embed = lambda texts: search.np.ones((len(texts), 2), dtype=search.np.float32)

        def counted_embed(texts, kind="passage"):
            calls.append(kind)
            return embed.Embedder.embed(model, texts, kind)

        with patch.object(embed, "_override", model), patch.object(model, "embed", counted_embed):
            with patch.object(search.Index, "save", autospec=True) as save:
                with patch.object(search, "Index", wraps=search.Index) as make:
                    result = self.call("search", {"q": "testing"})["result"]
                    make.assert_called_once()
                    save.assert_called_once()
        self.assertEqual(calls.count("query"), 1)
        self.assertEqual({r["level"] for r in result["rows"]}, {1, 2})

    def test_keyword_preview_does_not_load_a_model_or_write_an_index(self):
        from unittest.mock import patch
        from memsys import search

        with patch.object(search, "get_embedder") as model, patch.object(search.Index, "save") as save:
            good = self.call("search/keywords", {"q": "minimal", "level": 1})["result"]
            missing = self.call("search/keywords", {"q": "zzznomatchzzz"})["result"]
            model.assert_not_called()
            save.assert_not_called()
        self.assertEqual([r["id"] for r in good["rows"]], [f"{S1}.1"])
        self.assertEqual(missing["rows"], [])

    def test_tonight_reads_only_the_newest_live_dream(self):
        import datetime as dt
        from unittest.mock import patch
        from memsys import api, dream, milestones

        date = dt.date.today().isoformat()
        diary = self.repo / "diary"
        diary.mkdir()
        (diary / f"{date}-today.md").write_text("Today.", encoding="utf-8")
        (diary / "2020-01-01-older.md").write_text("Older.", encoding="utf-8")
        home = milestones.home(self.s)
        home.mkdir()
        for name in ("One", "Two"):
            (home / f"{name}.md").write_text(f"# {name}\n\n## 2026-11-20 — Earlier\n\nWords.\n"
                                            f"\n## 2026-11-21 — New in {name}\n\nWords.\n", encoding="utf-8")
        directory = dream.dreams_dir(self.s)
        for key in ("2026-11-20", "2026-11-21-2", "2026-11-21-10", "2026-11-22"):
            (directory / f"{key}.md").write_text(f"Dream {key}.", encoding="utf-8")
            dream._log(self.s, {"op": "dream", "key": key, "date": key[:10], "tokens": 12})
        dream._log(self.s, {"op": "delete", "key": "2026-11-22"})
        with patch.object(api, "_dream_opening", wraps=api._dream_opening) as opened:
            result = self.call("tonight")["result"]
            opened.assert_called_once_with(directory, "2026-11-21-10")
        self.assertEqual(result["diary"], [{"path": f"{date}-today.md"}])
        self.assertEqual(result["dream"]["opening"], "Dream 2026-11-21-10.")
        self.assertEqual([m["title"] for m in result["milestones"]], ["New in One", "New in Two"])
        with patch.object(dream, "log_entries", wraps=dream.log_entries) as logged:
            rows = self.call("dreams")["result"]["rows"]
            self.assertEqual(logged.call_count, 1)
        self.assertEqual(rows[0]["strength"], result["dream"]["strength"])
        with patch.object(api, "_dream_opening") as opened:
            nav = self.call("dream", {"key": "2026-11-21-2", "navigation": True})["result"]["navigation"]
            opened.assert_not_called()
        self.assertEqual((nav["prev"], nav["next"]), ("2026-11-20", "2026-11-21-10"))
        with patch.object(api, "_dream_opening", wraps=api._dream_opening) as opened:
            links = self.call("life/links", {"dates": ["2026-11-20"], "skip": "diary"})["result"]["days"]
            opened.assert_called_once_with(directory, "2026-11-20")
        self.assertEqual(list(links), ["2026-11-20"])
        self.assertEqual([m["title"] for m in links["2026-11-20"]["milestones"]], ["Earlier", "Earlier"])
        self.assertEqual(links["2026-11-20"]["diary"], [])
        with patch.object(dream, "log_entries") as log:
            links = self.call("life/links", {"dates": [date, "2026-11-21"], "skip": "dreams"})["result"]["days"]
            log.assert_not_called()
        self.assertEqual(links[date]["diary"], [{"path": f"{date}-today.md"}])
        self.assertEqual(len(links["2026-11-21"]["milestones"]), 2)
        self.assertEqual(self.call("life/links", {"dates": ["../outside"]})["status"], 400)

    def test_tonight_status_and_fading_do_not_count_tokens(self):
        from unittest.mock import patch
        from memsys.store import Store

        level_rows = [r for n in (1, 2, 3) for r in self.call("level", {"n": n})["result"]["rows"] if r["R"] is not None]
        expected = [{k: r[k] for k in ("id", "title", "level", "R")}
                    for r in sorted(level_rows, key=lambda r: r["R"])[:5]]
        with patch.object(Store, "tokens", side_effect=AssertionError("Tonight does not need token counts")):
            self.assertEqual(self.call("fading")["result"]["rows"], expected)
            summary = self.call("status", {"summary": True})["result"]
        full = self.call("status")["result"]
        self.assertNotIn("bars", summary)
        self.assertEqual(summary, {k: full[k] for k in summary})

    def test_bad_lines_and_safety(self):
        self.assertIsNone(self.pipe.answer(self.ctx, "  \n"))
        self.assertEqual(self.pipe.answer(self.ctx, "{nope")["status"], 400)
        self.assertEqual(self.pipe.answer(self.ctx, "[1]")["status"], 400)
        self.assertEqual(self.call("../x")["status"], 404)
        self.assertEqual(self.call("status", rid=9)["id"], 9)
        self.assertIn("text", self.call("evaluate")["result"])  # GET: the log, not a run
        self.assertEqual(self.pipe.answer(self.ctx, '{"id":1,"call":"status","args":[1]}')["status"], 400)
        self.assertEqual(self.call("file", {"area": "profile", "path": "../../store/config.json"})["status"], 404)
        self.assertEqual(self.call("person", {"slug": "../../x"})["status"], 404)

    def test_writes(self):
        self.assertEqual(self.call("person/new", {"name": "Kai", "fields": {"Type": "online"}}), {"id": 1, "result": {"slug": "kai"}})
        r = self.call("person/save", {"slug": "kai", "name": "Kai", "fields": {"Closeness": "9"}})
        self.assertIn("Closeness", r["error"])
        self.assertIn("result", self.call("person/archive", {"slug": "kai", "archived": True}))
        net = self.call("people")["result"]
        self.assertTrue(next(p for p in net["people"] if p["slug"] == "kai")["archived"])
        self.assertIn("Say why", self.call("block/correct", {"id": f"{S1}.1", "text": "x", "reason": ""})["error"])

    def test_over_a_real_process(self):
        import os
        import subprocess
        import sys

        root = Path(__file__).resolve().parent.parent
        code = ("import sys; sys.path.insert(0, %r); from pathlib import Path; from memsys import pipe; "
                "pipe.serve(%r, Path(%r))" % (str(root), str(self.s.root), str(self.repo)))
        p = subprocess.Popen([sys.executable, "-X", "utf8", "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, encoding="utf-8", env={**os.environ, "PYTHONUTF8": "1"})
        try:
            self.assertTrue(json.loads(p.stdout.readline())["ready"])
            # Two first searches at once: they used to import numpy on two threads and never answer.
            calls = [("person", {"slug": "mira"}), ("status", {}), ("search", {"q": "lite"}), ("search", {"q": "mode"}), ("evaluate", {})]
            for i, (name, args) in enumerate(calls, 1):
                p.stdin.write(json.dumps({"id": i, "call": name, "args": args}) + "\n")
            p.stdin.flush()
            got = {}

            def read():
                for _ in calls:
                    r = json.loads(p.stdout.readline())
                    got[r["id"]] = r

            import threading

            reader = threading.Thread(target=read, daemon=True)
            reader.start()
            reader.join(60)
            self.assertEqual(set(got), set(range(1, len(calls) + 1)), "calls left unanswered")
            self.assertNotIn("error", got[3])
            self.assertNotIn("error", got[4])
            self.assertIn("米拉", json.dumps(got[1], ensure_ascii=False))
        finally:
            p.stdin.close()
            self.assertEqual(p.wait(30), 0)
            p.stdout.close()
            p.stderr.close()


class Launcher(unittest.TestCase):
    """`dreaming` names the terminal's shell, so Dreaming closes that terminal once it shows."""

    def test_shell_pid(self):
        if __import__("os").name != "nt":
            self.skipTest("Windows only")
        from memsys.launch import shell_pid

        # typed in PowerShell: pwsh -> cmd /c dreaming.cmd -> python
        self.assertEqual(shell_pid({1: (0, "pwsh.exe"), 2: (1, "cmd.exe"), 3: (2, "python.exe")}, 3), 1)
        # typed in cmd: the batch runs in that cmd
        self.assertEqual(shell_pid({1: (0, "explorer.exe"), 2: (1, "cmd.exe"), 3: (2, "python.exe")}, 3), 2)
        # run by an agent or Explorer: no terminal to close
        self.assertEqual(shell_pid({1: (0, "node.exe"), 3: (1, "python.exe")}, 3), 0)

    def test_finds_the_app(self):
        import os
        from memsys import launch

        with tempfile.TemporaryDirectory() as d:
            exe = Path(d) / "Dreaming.exe"
            exe.write_bytes(b"")
            old = os.environ.get("DREAMING_EXE")
            os.environ["DREAMING_EXE"] = str(exe)
            try:
                self.assertEqual(launch.find_app(), exe)
                os.environ["DREAMING_EXE"] = str(Path(d) / "none.exe")
                self.assertIsNone(launch.find_app())
            finally:
                os.environ.pop("DREAMING_EXE") if old is None else os.environ.__setitem__("DREAMING_EXE", old)


if __name__ == "__main__":
    unittest.main()
