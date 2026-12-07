"""Which memory system a session belongs to.

Each `.dreaming` folder is a system of its own, with its own store, hook and scheduled tasks.
It serves the sessions opened in the folder that holds it, or below it, unless a nearer
`.dreaming` serves them. So two systems never answer the same session.
"""

from __future__ import annotations

import os
from pathlib import Path

from . import config

FOLDER = ".dreaming"  # the system's folder; an older one may still be named .memory
FOLDERS = (FOLDER, ".memory")
AGENT_ENV = "MEMSYS_AGENT"  # set for the agents a memory system starts (the night, evaluation)


def _same(a: Path, b: Path) -> bool:
    return os.path.normcase(str(a)) == os.path.normcase(str(b))


def python_command(exe: str | None = None) -> str:
    """How hooks, rules and the start note call this Python: `python` when that is the one on PATH,
    else its full path (Work System's own Python, for one). Unquoted with forward slashes, so it runs
    the same in cmd, PowerShell and bash; a path with spaces is shortened (8.3) or else quoted."""
    import shutil
    import sys

    exe = exe or sys.executable
    found = shutil.which("python")
    if not Path(exe).with_name('work-system-bundle.json').is_file() and found and _same(os.path.abspath(found), os.path.abspath(exe)):
        return "python"
    if " " in exe and os.name == "nt":
        try:
            import ctypes

            buf = ctypes.create_unicode_buffer(1024)
            if ctypes.windll.kernel32.GetShortPathNameW(str(exe), buf, 1024):
                exe = buf.value
        except (OSError, AttributeError):
            pass
    exe = Path(exe).as_posix()
    return f'"{exe}"' if " " in exe else exe


def owner(cwd: str | os.PathLike, repo: Path | None = None) -> Path | None:
    """The system folder that serves a session opened in `cwd`: the nearest `.dreaming` (or older `.memory`) at or
    above it. A system folder with another name serves its parent folder the same way."""
    here = (repo or config.REPO).resolve()
    start = Path(cwd).resolve()
    for d in (start, *start.parents):
        for name in FOLDERS:
            cand = d / name
            if (cand / "bin" / "mem.py").is_file():
                return cand.resolve()
        if _same(d, here.parent):
            return here
    return None


def serves(cwd: str | os.PathLike, repo: Path | None = None) -> bool:
    found = owner(cwd, repo)
    return found is not None and _same(found, (repo or config.REPO).resolve())


def agent_env() -> dict:
    """The environment for an agent this system starts: its own sessions stay out of memory."""
    return dict(os.environ, **{AGENT_ENV: "1"})
