"""The task list's pipe for Work: python bin/tasktool.py --pipe [--dreaming <folder>].
Installed in a .dreaming folder beside memtool.py; its list is that folder's tasks/."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from taskman import pipe  # noqa: E402


def main(argv):
    if "--pipe" not in argv:
        print("Usage: tasktool.py --pipe [--dreaming <folder>]", file=sys.stderr)
        return 2
    root = ROOT
    if "--dreaming" in argv:
        root = Path(argv[argv.index("--dreaming") + 1]).resolve()
    for s in (sys.stdin, sys.stdout):
        s.reconfigure(encoding="utf-8")
    pipe.serve(root)
    return 0


sys.exit(main(sys.argv[1:]))
