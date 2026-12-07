"""The wrap-up's suggestions, decided one at a time in the app's pop-ups: profile lines and milestones."""
import json
import unittest

from memsys import milestones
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
