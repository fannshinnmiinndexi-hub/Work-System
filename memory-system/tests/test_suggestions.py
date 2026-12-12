"""The wrap-up's suggestions, decided one at a time in the app's pop-ups: profile lines and milestones."""
import json
import unittest

from memsys import milestones, people
from memsys import suggestions as sg

from tests.test_people_and_app import Base
from tests.test_rollback_and_loose_ends import S1

PERSONAL = "# Personal\n\n## Identity\n- 2026-11-02 — a new flat.\n\n## Work and attention\n- 2026-11-20 — old line.\n\n## School\n- x\n"


class Profile(Base):
    def setUp(self):
        super().setUp()
        (self.repo / "profile" / "personal.md").write_text(PERSONAL, encoding="utf-8")
        self.sdir = self.repo / "profile" / "suggestions"

    def write(self, name, text):
        (self.sdir / name).write_text(text, encoding="utf-8")

    def test_waiting_add_decline(self):
        self.write("2026-11-25.md", "# Suggestions 2026-11-25\n\n"
                   "## personal.md, Work and attention\n- 2026-11-25 — a habit. Source: x.1\nWhy: lasting.\nStatus: suggested\n\n"
                   "## personal.md — Fear and courage\n- 2026-11-25 — brave. Source: x.2\nWhy: a theme.\n\n"
                   "## personal.md\n- 2026-11-25 — at the end. Source: x.3\n\n"
                   "## People\n\n### Mo\nAction: new\nType: friend\n")
        # A file decided as a whole (a Status line above its parts) waits for nothing.
        self.write("2026-11-22.md", "# Suggestions\n\nStatus: declined\n\n## personal.md — School\n- no.\n")
        waiting = sg.profile_pending(self.repo)
        self.assertEqual([(s.section, s.why) for s in waiting],
                         [("Work and attention", "lasting."), ("Fear and courage", "a theme."), ("", "")])
        # As the app does: the list is read again after each decision (a Status line may be added).
        self.assertEqual(sg.add_profile("2026-11-25.md", waiting[0].line, self.repo), "personal.md")
        sg.add_profile("2026-11-25.md", sg.profile_pending(self.repo)[0].line, self.repo)
        sg.decline_profile("2026-11-25.md", sg.profile_pending(self.repo)[0].line, self.repo)
        text = (self.repo / "profile" / "personal.md").read_text(encoding="utf-8")
        self.assertIn("- 2026-11-20 — old line.\n- 2026-11-25 — a habit. Source: x.1\n\n## School", text)
        self.assertTrue(text.rstrip().endswith("## Fear and courage\n- 2026-11-25 — brave. Source: x.2"))
        self.assertNotIn("at the end", text)
        self.assertTrue(list((self.repo / "profile" / ".history").glob("personal-*.md")))  # the version before kept
        self.assertEqual(sg.profile_pending(self.repo), [])
        s = (self.sdir / "2026-11-25.md").read_text(encoding="utf-8")
        self.assertEqual(s.count("Status: added"), 2)
        self.assertEqual(s.count("Status: declined"), 1)
        with self.assertRaisesRegex(sg.SuggestionError, "already"):
            sg.add_profile("2026-11-25.md", waiting[0].line, self.repo)
        # People's suggestion still waits, so its file stays listed; the decided one is gone.
        self.assertEqual(sg.waiting_files(self.repo), {"profile/2026-11-25.md"})

    def test_only_profile_files(self):
        self.write("2026-11-26.md", "## ../../store/x.md\n- no\n\n## people/lan.md\n- no\n")
        for s in sg.profile_pending(self.repo):
            with self.assertRaisesRegex(sg.SuggestionError, "not a profile file"):
                sg.add_profile("2026-11-26.md", s.line, self.repo)
        with self.assertRaisesRegex(sg.SuggestionError, "no suggestions file"):
            sg.add_profile("../personal.md", 0, self.repo)

    def test_two_statuses_are_one_suggestion(self):
        # As a wrap-up wrote it on 2026-12-12: two lines in one part, each with its own Status.
        part = ("## personal.md, Work and attention\n- one. Source: x.1\nWhy: a.\nStatus: suggested\n\n"
                "- two. Source: x.2\nWhy: b.\nStatus: suggested\n\n")
        self.write("2026-12-12.md", "# Suggestions\n\n" + part + "## personal.md, School\n- y\nStatus: suggested\n")
        errs = sg.check_profile(self.repo)
        self.assertEqual(len(errs), 1)
        self.assertRegex(errs[0], r"2026-12-12.md line 3 \(personal.md, Work and attention\): 2 Status: lines")
        self.assertEqual(people.check_all(self.s, self.repo), errs)  # what `mem people check` prints
        first = sg.profile_pending(self.repo)[0]
        self.assertEqual(len(first.lines), 2)
        sg.add_profile("2026-12-12.md", first.line, self.repo)
        self.assertEqual([s.section for s in sg.profile_pending(self.repo)], ["School"])
        with self.assertRaisesRegex(sg.SuggestionError, "added already"):
            sg.add_profile("2026-12-12.md", first.line, self.repo)
        text = (self.repo / "profile" / "personal.md").read_text(encoding="utf-8")
        self.assertEqual((text.count("- one."), text.count("- two.")), (1, 1))
        self.assertEqual(sg.check_profile(self.repo), [])  # marking left one Status
        self.write("2026-12-12.md", part)
        sg.decline_profile("2026-12-12.md", 0, self.repo)
        self.assertEqual(sg.profile_pending(self.repo), [])
        with self.assertRaisesRegex(sg.SuggestionError, "declined already"):
            sg.decline_profile("2026-12-12.md", 0, self.repo)

    def test_the_first_status_counts(self):
        # What the old marking left: the first Status decided, the second still "suggested".
        self.write("2026-12-12.md", "## personal.md, School\n- one\nStatus: added (2026-12-13)\n- two\nStatus: suggested\n")
        self.assertEqual(sg.profile_pending(self.repo), [])
        self.assertEqual(len(sg.check_profile(self.repo)), 1)

    def test_lines_already_in_the_section_are_left_out(self):
        self.write("2026-12-12.md", "## personal.md, Work and attention\n- 2026-11-20 — old line.\n- new\n- new\n\n"
                   "## personal.md, Work and attention\n- new\n\n## personal.md, School\n- new\n")
        for _ in range(3):
            sg.add_profile("2026-12-12.md", sg.profile_pending(self.repo)[0].line, self.repo)
        text = (self.repo / "profile" / "personal.md").read_text(encoding="utf-8")
        # Once in each section: another section's line is no reason to leave it out.
        self.assertEqual(text, PERSONAL.replace("old line.\n", "old line.\n- new\n").replace("- x\n", "- x\n- new\n"))
        self.assertEqual(sg.profile_pending(self.repo), [])

    def test_check_names_an_unknown_status(self):
        self.write("2026-12-12.md", "## personal.md\n- a\nStatus: maybe\n")
        self.assertRegex(sg.check_profile(self.repo)[0], "not 'maybe'")


class People(Base):
    def write(self, *entries):
        (self.repo / "profile" / "suggestions" / "2026-12-12.md").write_text(
            "## People\n\n" + "\n".join(entries), encoding="utf-8")

    def waiting(self):
        return people.all_suggestions(self.repo)[0]

    def test_two_statuses_new(self):
        self.write("### Mo\nStatus: suggested\nAction: new\nType: friend\nStatus: suggested\nWhy: met.\n",
                   "### Lan\nStatus: suggested\nAction: new\nType: friend\n")
        self.assertTrue(any("Mo: 2 Status: lines" in e for e in people.check_all(self.s, self.repo)))
        mo = self.waiting()[0]
        people.apply_suggestion("2026-12-12.md", mo.line, self.repo)
        self.assertEqual([s.heading for s in self.waiting()], ["Lan"])
        with self.assertRaisesRegex(people.PeopleError, "already added"):
            people.apply_suggestion("2026-12-12.md", mo.line, self.repo)
        self.assertEqual(people.check_all(self.s, self.repo), [])

    def test_two_statuses_blocks_and_decline(self):
        self.put("mo", "# Mo\n")
        entry = f"### Mo\nAction: blocks · Status: suggested\nBlocks: {S1}.1\nStatus: suggested\n"
        self.write(entry)
        line = self.waiting()[0].line
        people.apply_suggestion("2026-12-12.md", line, self.repo)
        self.assertEqual(self.waiting(), [])
        with self.assertRaisesRegex(people.PeopleError, "already added"):
            people.apply_suggestion("2026-12-12.md", line, self.repo)
        self.assertEqual(people.parse(people.raw("mo", self.repo), "mo").list("Blocks"), [f"{S1}.1"])
        ss, errs = people.all_suggestions(self.repo, None)
        self.assertEqual((ss[0].fields["Action"], ss[0].statuses, errs), ("blocks", 1, []))
        self.write(entry)
        people.decline_suggestion("2026-12-12.md", line, self.repo)
        self.assertEqual(self.waiting(), [])


class Milestones(Base):
    def test_add_to_a_new_thread_and_decline(self):
        d = milestones.home(self.s) / "suggestions"
        d.mkdir(parents=True)
        (d / "2026-11-27.md").write_text(
            "# Suggestions 2026-11-27\n\n"
            f"## 2026-11-27 — A turning point\nThread: Courage\nSteps: {S1}.1\nWhy: it turned.\nWhat changed.\n\n"
            f"## 2026-11-26 — Not this\nThread: Courage\nSteps: {S1}.2\n", encoding="utf-8")
        waiting = sg.milestone_pending(self.s)
        self.assertEqual([m["title"] for m in waiting], ["A turning point", "Not this"])
        self.assertEqual(sg.add_milestone(self.s, "2026-11-27.md", waiting[0]["line"]), "courage.md")
        sg.decline_milestone(self.s, "2026-11-27.md", sg.milestone_pending(self.s)[0]["line"])
        th = milestones.parse((milestones.home(self.s) / "courage.md").read_text(encoding="utf-8"))
        self.assertEqual([(m.date, m.title, m.steps) for m in th.milestones], [("2026-11-27", "A turning point", [f"{S1}.1"])])
        self.assertEqual(sg.milestone_pending(self.s), [])
        self.assertEqual(sg.waiting_files(self.repo, self.s), set())

    def test_two_statuses(self):
        d = milestones.home(self.s) / "suggestions"
        d.mkdir(parents=True)
        f = d / "2026-12-12.md"
        doubled = lambda n, title: (f"## 2026-11-2{n} — {title}\nThread: Courage\nSteps: {S1}.{n}\nStatus: suggested\n"
                                    f"What changed.\nStatus: suggested\n\n")
        f.write_text("# Suggestions\n\n" + doubled(1, "One") + doubled(2, "Two"), encoding="utf-8")
        self.assertEqual(sum("2 Status: lines" in e for e in milestones.check_all(self.s)), 2)
        one = sg.milestone_pending(self.s)[0]
        sg.add_milestone(self.s, f.name, one["line"])
        self.assertEqual([m["title"] for m in sg.milestone_pending(self.s)], ["Two"])
        with self.assertRaisesRegex(sg.SuggestionError, "added already"):
            sg.add_milestone(self.s, f.name, one["line"])
        sg.decline_milestone(self.s, f.name, sg.milestone_pending(self.s)[0]["line"])
        self.assertEqual(sg.milestone_pending(self.s), [])
        self.assertEqual(milestones.check_all(self.s), [])

    def test_a_milestone_already_in_the_thread_is_left_out(self):
        d = milestones.home(self.s) / "suggestions"
        d.mkdir(parents=True)
        text = f"# Suggestions\n\n## 2026-11-21 — One\nThread: Courage\nSteps: {S1}.1\nStatus: suggested\n"
        for name in ("2026-12-11.md", "2026-12-12.md"):
            (d / name).write_text(text, encoding="utf-8")
            sg.add_milestone(self.s, name, 3)
        th = milestones.parse((milestones.home(self.s) / "courage.md").read_text(encoding="utf-8"))
        self.assertEqual([m.title for m in th.milestones], ["One"])
        self.assertEqual(sg.milestone_pending(self.s), [])


class Pipe(Base):
    def test_waiting_and_decide_over_the_pipe(self):
        from memsys import pipe

        ctx = pipe.Context(str(self.s.root), self.repo)
        call = lambda name, args, post=False: pipe.answer(ctx, json.dumps({"id": 1, "call": name, "args": args, "post": post}))
        (self.repo / "profile" / "suggestions" / "2026-11-25.md").write_text(
            "## personal.md, Identity\n- a line.\n\n## People\n\n### Mo\nAction: new\nType: friend\n", encoding="utf-8")
        got = call("suggestions", {"area": "profile"})["result"]["suggestions"]
        self.assertEqual(sorted(x["kind"] for x in got), ["people", "profile"])
        self.assertEqual([x["kind"] for x in call("suggestions", {"area": "people"})["result"]["suggestions"]], ["people"])
        files = lambda: [f["path"] for f in call("files", {"area": "profile"})["result"]["files"]]
        self.assertIn("suggestions/2026-11-25.md", files())
        for _ in got:
            x = call("suggestions", {"area": "profile"})["result"]["suggestions"][0]
            r = call("suggestion/decide", {"kind": x["kind"], "file": x["file"], "line": x["line"], "add": x["kind"] == "people"}, True)
            self.assertIn("result", r, r)
        self.assertEqual(call("suggestions", {"area": "all"})["result"]["suggestions"], [])
        self.assertNotIn("suggestions/2026-11-25.md", files())  # decided: it leaves the list
        self.assertIn("error", call("suggestion/decide", {"kind": "nope", "file": "x", "line": 0}, True))


if __name__ == "__main__":
    unittest.main()
