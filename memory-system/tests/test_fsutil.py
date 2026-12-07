import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from memsys import fsutil


def locked(times, winerror=32):
    """os.replace that fails as Windows does while another program holds the file, `times` times."""
    real = os.replace
    calls = {"n": 0}

    def fake(src, dst):
        calls["n"] += 1
        if calls["n"] <= times:
            error = PermissionError(13, "The process cannot access the file")
            error.winerror = winerror
            raise error
        return real(src, dst)

    return fake, calls


class ReplaceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.src, self.dst = root / "f.tmp", root / "f"
        self.src.write_text("new", encoding="utf-8")
        self.dst.write_text("old", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    @unittest.skipUnless(sys.platform == "win32", "Windows file locks")
    def test_a_file_held_for_a_moment_is_replaced(self):
        fake, calls = locked(3)
        with mock.patch.object(fsutil.os, "replace", fake), mock.patch.object(fsutil.time, "sleep"):
            fsutil.replace(self.src, self.dst)
        self.assertEqual(calls["n"], 4)
        self.assertEqual(self.dst.read_text(encoding="utf-8"), "new")

    @unittest.skipUnless(sys.platform == "win32", "Windows file locks")
    def test_a_lock_that_lasts_is_raised(self):
        fake, calls = locked(99)
        with mock.patch.object(fsutil.os, "replace", fake), mock.patch.object(fsutil.time, "sleep"):
            with self.assertRaises(PermissionError):
                fsutil.replace(self.src, self.dst)
        self.assertEqual(calls["n"], 10)
        self.assertEqual(self.dst.read_text(encoding="utf-8"), "old")

    def test_other_errors_are_not_retried(self):
        fake, calls = locked(99, winerror=None)
        with mock.patch.object(fsutil.os, "replace", fake), mock.patch.object(fsutil.time, "sleep"):
            with self.assertRaises(PermissionError):
                fsutil.replace(self.src, self.dst)
        self.assertEqual(calls["n"], 1)


if __name__ == "__main__":
    unittest.main()
