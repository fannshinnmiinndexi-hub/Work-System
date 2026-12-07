"""How fast a dream fades (0.6.14: from half a day, forgotten below 10%), and old saved settings."""
import json
import tempfile
import unittest
from pathlib import Path

from memsys import config, dream

CFG = config.DEFAULT_CONFIG["dream"]
S = {"a": config.DEFAULT_SETTINGS["a"], "d": config.DEFAULT_SETTINGS["d"]}


def had(date):
    return [{"op": "dream", "key": date, "date": date}]


class FadingTests(unittest.TestCase):
    def test_a_dream_fades_within_days(self):
        R = lambda on: dream._strength(had("2026-12-01"), CFG, S, on)
        self.assertEqual(R("2026-12-01"), 1.0)
        self.assertLess(R("2026-12-02"), 0.85)  # was 0.95 a day on, with S0 = 2
        self.assertLess(R("2026-12-08"), 0.4)

    def test_below_the_line_a_dream_is_forgotten(self):
        self.assertEqual(dream._strength(had("2026-10-01"), CFG, S, "2026-12-05"), 0.0)

    def test_a_recall_still_keeps_it_longer(self):
        once = dream._strength(had("2026-12-01"), CFG, S, "2026-12-10")
        recalled = had("2026-12-01") + [{"op": "recall", "key": "2026-12-01", "date": "2026-12-04"}]
        self.assertGreater(dream._strength(recalled, CFG, S, "2026-12-10"), once)


class SavedConfigTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def load(self, dream_cfg):
        (self.root / "config.json").write_text(json.dumps({"dream": dream_cfg}), encoding="utf-8")
        return config.load_config(self.root)["dream"]

    def test_the_old_default_saved_whole_gives_way(self):
        self.assertEqual(self.load({"S0": 2.0, "budget": 60})["S0"], CFG["S0"])

    def test_a_value_she_chose_stays(self):
        self.assertEqual(self.load({"S0": 3.0})["S0"], 3.0)
        self.assertEqual(self.load({"S0": 2.0, "forget_below": 0.1})["S0"], 2.0)


if __name__ == "__main__":
    unittest.main()
