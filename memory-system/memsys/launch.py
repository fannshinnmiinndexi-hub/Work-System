"""`dreaming` in a terminal: starts the Dreaming app of Work System on this memory folder, and
names the terminal's shell (--terminal=<pid>) so Dreaming closes that terminal once its window
shows, as `work` closes the terminal it was typed in. Dreaming comes with Work System."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

SHELLS = ("cmd.exe", "powershell.exe", "pwsh.exe")


def find_app() -> Path | None:
    """Dreaming.exe: DREAMING_EXE, else the Work System this Python came with
    (<install>/resources/python/python.exe), else beside Work.exe on PATH, else the default install folder."""
    given = os.environ.get("DREAMING_EXE")
    if given:
        p = Path(given)
        return p if p.is_file() else None
    exe = Path(sys.executable).resolve()
    candidates = [exe.parent.parent.parent / "Dreaming.exe"] if exe.parent.name.lower() == "python" and \
        exe.parent.parent.name.lower() == "resources" else []
    work = shutil.which("Work.exe") or shutil.which("work")
    candidates += [Path(work).with_name("Dreaming.exe")] if work else []
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidates.append(Path(local) / "Programs" / "Work" / "Dreaming.exe")
    return next((c for c in candidates if c.is_file()), None)


def _processes() -> dict[int, tuple[int, str]]:
    """pid -> (parent pid, exe name), from Windows' process snapshot."""
    import ctypes
    from ctypes import wintypes

    class Entry(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD), ("szExeFile", ctypes.c_wchar * 260)]

    k = ctypes.windll.kernel32
    k.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snap = k.CreateToolhelp32Snapshot(0x2, 0)
    out = {}
    if not snap or snap == wintypes.HANDLE(-1).value:
        return out
    try:
        e = Entry()
        e.dwSize = ctypes.sizeof(Entry)
        ok = k.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            out[e.th32ProcessID] = (e.th32ParentProcessID, e.szExeFile.lower())
            ok = k.Process32NextW(snap, ctypes.byref(e))
    finally:
        k.CloseHandle(snap)
    return out


def shell_pid(procs: dict[int, tuple[int, str]] | None = None, me: int | None = None) -> int:
    """The shell the user typed `dreaming` in, or 0. Through dreaming.cmd, Python's parent is a cmd:
    the shell itself when typed in cmd, or a `cmd /c` that PowerShell started for the batch file."""
    if os.name != "nt":
        return 0
    try:
        procs = procs if procs is not None else _processes()
    except Exception:  # noqa: BLE001 - no terminal to close, then
        return 0
    parent = procs.get(me if me is not None else os.getpid(), (0, ""))[0]
    pname = procs.get(parent, (0, ""))[1]
    if pname not in SHELLS:
        return 0
    grand = procs.get(parent, (0, ""))[0]
    if pname == "cmd.exe" and procs.get(grand, (0, ""))[1] in ("powershell.exe", "pwsh.exe"):
        return grand
    return parent


def start_app(repo: Path) -> bool:
    """Starts Dreaming.exe on `repo`; False when Work System isn't installed."""
    exe = find_app()
    if not exe:
        return False
    args = [str(exe), f"--memory={repo}", f"--python={Path(sys.executable).resolve()}"]
    pid = shell_pid()
    if pid:
        args.append(f"--terminal={pid}")
    flags = 0x00000008 | 0x00000200 if os.name == "nt" else 0  # detached, its own process group
    subprocess.Popen(args, creationflags=flags, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, close_fds=True)
    return True
