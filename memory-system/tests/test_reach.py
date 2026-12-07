"""The retrieval model, its disclosure policy and the boundary of its corpus."""
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from memsys import config
from memsys.cli_agent import build_parser
from memsys.reach import Candidate, NO_LEAD, action, probabilities, reach
from memsys.store import Store


class MathTests(unittest.TestCase):
    def test_odds_against_null_by_hand(self):
        # Two levels with equal priors. For this word u=1/2. Bayes factors: 1.5 and 0.5.
        docs = [Candidate(None, 2, {"music"}, 1), Candidate(None, 6, set(), 0)]
        null, scores = probabilities(docs, {"music"})
        self.assertEqual(null, 0.5)
        for (p, log_b), expected_p, factor in zip(scores, [0.375, 0.125], [1.5, 0.5]):
            self.assertAlmostEqual(p, expected_p)
            self.assertAlmostEqual(math.exp(log_b), factor)

    def test_no_evidence_conserves_prior_mass_by_level(self):
        docs = [Candidate(None, 2, set(), 1)] + [Candidate(None, 6, set(), 0) for _ in range(200)]
        null, scores = probabilities(docs, set())
        self.assertAlmostEqual(null, 0.5)
        self.assertAlmostEqual(scores[0][0], 0.25)
        self.assertAlmostEqual(sum(p for p, _ in scores[1:]), 0.25)
        self.assertEqual(probabilities([], set()), (1.0, []))

    def test_decision_depends_on_evidence_and_actual_reading_cost(self):
        self.assertEqual(action(0.1, 20, 80, 100), (0, None))
        self.assertEqual(action(0.4, 20, 80, 100)[1], "gist")
        self.assertEqual(action(0.9, 20, 80, 100)[1], "block")
        self.assertEqual(action(0.9, 20, 101, 100)[1], "gist")
        self.assertEqual(action(1, 101, 200, 100), (0, None))


class ReachTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.addCleanup(tmp.cleanup)
        self.s = Store.init(tmp.name, "bytes4")
        self.sid = "20261201-abcd"
        self.n = 0
        self.target = self.add("Amber loom", "violet quartz shuttle.", 3)
        for i in range(9):
            self.add("Weather", f"Rain clouds {i}.", 2)

    def add(self, title, body, level):
        self.n += 1
        bid = f"{self.sid}.{self.n}"
        obj = self.s.objects.put(f"### 2026-12-01 — {title}\nID: {bid}\nKind: event\n"
                                 f"Topics: craft\n{body}\nSource: {self.sid} [e001]")
        self.s.commit([dict(op="place", id=bid, level=level, obj=obj)])
        return bid

    def test_recommendation_gist_full_and_no_use(self):
        log = self.s.log.path.read_bytes()
        cue = "amber loom violet quartz"
        hint = reach(self.s, cue)
        self.assertTrue(hint.startswith("Level 3 · search score "))
        self.assertNotIn(self.target, hint)
        self.assertEqual(reach(self.s, cue + " amber amber"), hint)
        full = reach(self.s, cue, 3)
        self.assertIn("violet quartz shuttle.", full)
        self.assertIn("Source:", full)
        # One distinctive match plus one unsupported word: a real middle state,
        # not a forced truncation of the strong-cue result.
        partial = reach(self.s, "amber tapestry", 3)
        self.assertIn("Amber loom", partial)
        self.assertIn("Gist (lead only):", partial)
        self.assertNotIn("shuttle", partial)
        with patch.dict(config.SEARCH_BUDGET, {3: 26}):
            card = reach(self.s, cue, 3)
            self.assertIn("Gist (lead only):", card)
            self.assertIn(self.target, card)
            self.assertNotIn("violet", card)
            self.assertNotIn("Source:", card)
        self.assertEqual(reach(self.s, cue, 3, 2), "No more leads.")
        self.assertEqual(log, self.s.log.path.read_bytes())

    def test_ambiguous_leads_are_stable_separate_pages(self):
        other = self.add("Amber loom", "violet quartz shuttle.", 3)
        first, second = [reach(self.s, "violet quartz shuttle", 3, i) for i in (1, 2)]
        self.assertIn("Gist (lead only):", first)
        self.assertIn("--page 2", first)
        self.assertEqual(first.splitlines()[1].split(" | ")[0], self.target)
        self.assertEqual(second.splitlines()[1].split(" | ")[0], other)

    def test_hidden_blocks_cannot_change_the_score(self):
        cue = "amber loom violet quartz"
        before = reach(self.s, cue)
        hidden = []
        for state in ("level1", "sealed", "archived"):
            bid = self.add("Amber loom", f"{cue} privatemarker", 1 if state == "level1" else 2)
            if state == "sealed":
                self.s.commit([dict(op="seal", id=bid)])
            elif state == "archived":
                self.s.commit([{"op": "archive", "id": bid, "from": 2}])
            hidden.append(self.s.state().latest(bid).obj)
        with patch.object(self.s, "block", wraps=self.s.block) as read:
            self.assertEqual(reach(self.s, cue), before)
            self.assertEqual(reach(self.s, "privatemarker"), NO_LEAD)
            self.assertFalse({call.args[0] for call in read.call_args_list} & set(hidden))
        self.s.commit([dict(op="seal", id=self.target)])
        self.assertEqual(reach(self.s, cue), NO_LEAD)

    def test_abstention_and_cli_bounds(self):
        for cue in ("", "?!", "unrelated", "craft"):
            self.assertEqual(reach(self.s, cue), NO_LEAD)
        for level, page in [(1, 1), (7, 1), (3, 0), (None, 2)]:
            with self.assertRaises(ValueError):
                reach(self.s, "amber", level, page)
        with self.assertRaises(ValueError):
            reach(self.s, " ".join(str(x) for x in range(33)))
        args = build_parser().parse_args(["reach", "amber", "loom", "--level", "3", "--page", "2"])
        self.assertEqual((args.query, args.level, args.page), (["amber", "loom"], 3, 2))
