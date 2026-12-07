"""A day runs until 5:00 AM: the hours after midnight count as the day before."""
import datetime as dt
import unittest

from memsys import records, textutil


class DayBoundary(unittest.TestCase):
    def test_before_five_is_the_day_before(self):
        self.assertEqual(textutil.day_of(dt.datetime(2026, 11, 25, 1, 30)), "2026-11-24")
        self.assertEqual(textutil.day_of(dt.datetime(2026, 11, 25, 4, 59, 59)), "2026-11-24")

    def test_five_starts_the_new_day(self):
        self.assertEqual(textutil.day_of(dt.datetime(2026, 11, 25, 5, 0)), "2026-11-25")
        self.assertEqual(textutil.day_of(dt.datetime(2026, 11, 24, 23, 59)), "2026-11-24")

    def test_transcript_time_gets_the_shifted_day(self):
        local = dt.datetime(2026, 11, 25, 2, 15).astimezone()
        ts, day = records._local(local.isoformat())
        self.assertTrue(ts.startswith("2026-11-25 02:15"))
        self.assertEqual(day, "2026-11-24")


if __name__ == "__main__":
    unittest.main()
