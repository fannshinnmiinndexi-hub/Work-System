"""Set this memory system up for the agents on this computer: Claude Code, Codex and Grok, the
ones whose folders exist. It changes things outside this folder, so it asks before each step and
backs up what it edits.

Each .dreaming folder is a system of its own: its store, an ID made at the first install
(store/system.json), and a SessionStart hook that carries that ID. Nothing is scheduled: the
user runs the update by wrapping up the day, and the evaluation when they want it. The hook
answers only sessions opened in the folder holding this one, or below it, unless a nearer
.dreaming serves them, so systems never answer the same session or touch each other's parts.

  python install.py --check      # what is set up here, and what isn't
  python install.py --dry-run    # what an install would change
  python install.py              # install, asking before each step
  python install.py --yes        # install without asking (an agent, once the user agreed)
  python install.py --uninstall  # take away this system's hook; the store stays
  python install.py --prune      # take away hooks of memory folders that no longer exist

An install:
  1. makes the store (./store) and this system's ID
  2. copies the summarize, wrap-up, dream, profile, milestones, diary, people and wake-up skills to each agent's skills folder (~/.claude/skills,
     ~/.codex/skills, ~/.grok/skills); one copy serves every memory folder
  3. puts the `dreaming` command in ~/.local/bin (it opens the app of the system in the folder you're in)
  4. gives each agent's sessions their level 1 (memsys/agents.py):
       Claude Code  this system's SessionStart hook in ~/.claude/settings.json
       Codex        the same hook in ~/.codex/hooks.json; the user approves it once in Codex (/hooks)
       Grok         a rule in ~/.grok/rules that has it run `mem start` first
  5. takes away this system's scheduled tasks from earlier versions, if any are left
Any other agent that reads instructions and runs commands can use the memory the same way as
Grok: tell it to run `python <this folder>/bin/mem.py start` at the start of each session.
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent
MEM = (REPO / "bin" / "mem.py").as_posix()
STORE = REPO / "store"
SYSTEM_FILE = STORE / "system.json"
SKILLS = ("summarize", "wrap-up", "dream", "profile", "milestones", "diary", "people", "wake-up")  # copied to ~/.claude/skills/<name>; one copy serves every memory folder
OLD_SKILLS = ("wrap-day",)  # skills of earlier versions, taken away at install when they are this system's
SKILL_MARK = "memsys {name} skill"
LAUNCHER_MARK = "memsys dreaming launcher"
# `dreaming` in a terminal opens the app of the memory system in that folder. One copy serves every
# system folder, so it goes in a folder on PATH: ~/.local/bin, where Claude Code's own command lives.
LAUNCHER_DIR = Path.home() / ".local" / "bin"


def launcher_text(py: str = sys.executable) -> str:
    if os.name == "nt":
        return (f"@echo off\r\nrem {LAUNCHER_MARK}: opens the app of the memory system in this folder (a .dreaming\r\n"
                "rem folder, or the folder holding one). install.py keeps it.\r\n"
                "setlocal\r\nset \"HERE=%CD%\"\r\n"
                "if exist \"%HERE%\\bin\\memtool.py\" goto run\r\n"
                "if exist \"%HERE%\\.dreaming\\bin\\memtool.py\" (set \"HERE=%HERE%\\.dreaming\" & goto run)\r\n"
                "echo No memory system here: open the terminal in a .dreaming folder.\r\nexit /b 1\r\n"
                f":run\r\n\"{py}\" \"%HERE%\\bin\\memtool.py\" %*\r\n")
    return (f"#!/bin/sh\n# {LAUNCHER_MARK}: opens the app of the memory system in this folder. install.py keeps it.\n"
            "here=$PWD\n[ -f \"$here/bin/memtool.py\" ] || here=\"$PWD/.dreaming\"\n"
            "[ -f \"$here/bin/memtool.py\" ] || { echo 'No memory system here: open the terminal in a .dreaming folder.'; exit 1; }\n"
            f"exec \"{py}\" \"$here/bin/memtool.py\" \"$@\"\n")


def launcher_path() -> Path:
    return LAUNCHER_DIR / ("dreaming.cmd" if os.name == "nt" else "dreaming")


def on_path(d: Path) -> bool:
    return any(_same(x, d) for x in os.environ.get("PATH", "").split(os.pathsep) if x)
LEGACY_TASKS = ("Memory nightly update", "Memory monthly")
HOOK_RE = re.compile(r'"([^"]+/bin/mem\.py)" hook session-start(?: --system ([0-9a-f]+))?')
REQUIRED = ("numpy", "jieba", "wordfreq", "regex", "cryptography")
OPTIONAL = {"onnxruntime": "meaning search", "tokenizers": "meaning search", "janome": "Japanese words"}


def _same(a: str | Path, b: str | Path) -> bool:
    return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def python_cmd() -> str:
    """This Python as hooks and rules call it (memsys.system.python_command)."""
    if str(REPO) not in sys.path:
        sys.path.insert(0, str(REPO))
    from memsys.system import python_command

    return python_command()


def hook_cmd(sid: str, mem: str = MEM, agent: str = "claude") -> str:
    return f'{python_cmd()} "{mem}" hook session-start --system {sid}' + ("" if agent == "claude" else f" --agent {agent}")


def codex_home() -> Path:
    return Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")


def grok_home() -> Path:
    return Path(os.environ.get("GROK_HOME") or Path.home() / ".grok")


GROK_MARK = "memsys grok rule"
GROK_RULE_RE = re.compile(r"memsys grok rule ([0-9a-f]+): (.+?) -->")


def grok_rule_path(sid: str) -> Path:
    return grok_home() / "rules" / f"dreaming-{sid}.md"


def grok_rule(sid: str, mem: str = MEM) -> str:
    project = Path(mem).parent.parent.parent
    return (f"<!-- {GROK_MARK} {sid}: {mem} -->\n"
            f"# Long-term memory of {project.name or project}\n\n"
            f"When this session's working folder is {project} or a folder inside it, first, before "
            f"anything else, run this command once and read what it prints. It is your long-term memory's "
            f"level 1, with this session's memory ID and how to use the memory:\n\n"
            f"    {python_cmd()} \"{mem}\" start --agent grok\n\n"
            f"In any other folder, or if it says this memory doesn't serve the folder, ignore this rule.\n")


def grok_rules() -> list[tuple[Path, str, str]]:
    """(file, ID, mem.py) of every memory system's Grok rule."""
    out = []
    for f in sorted((grok_home() / "rules").glob("dreaming-*.md")):
        m = GROK_RULE_RE.search(f.read_text(encoding="utf-8"))
        if m:
            out.append((f, m.group(1), m.group(2)))
    return out


def agent_skill_dirs(home: Path) -> list[Path]:
    """The skills folders of the agents on this computer: Claude Code's always, Codex's and
    Grok's when their folders exist."""
    return [home / "skills"] + [h / "skills" for h in (codex_home(), grok_home()) if h.is_dir()]


def other_systems(home: Path, sid: str | None) -> bool:
    """Whether another memory folder is still set up here (by any agent's hook or rule)."""
    hooks = memory_hooks(load_settings(home / "settings.json")) + memory_hooks(load_settings(codex_home() / "hooks.json"))
    return any(i != sid for _, i in hooks) or any(i != sid for _, i, _ in grok_rules())


def memory_hooks(settings: dict) -> list[tuple[str, str | None]]:
    """(mem.py, ID) of every memory system's SessionStart hook in the settings."""
    out = []
    for entry in settings.get("hooks", {}).get("SessionStart", []):
        for h in entry.get("hooks", []):
            m = HOOK_RE.search(h.get("command", ""))
            if m:
                out.append((m.group(1), m.group(2)))
    return out


def identity(settings: dict, system_file: Path = SYSTEM_FILE, mem: str = MEM) -> tuple[str, str]:
    """(ID, how it was found). The ID is kept in store/system.json from the first install.
    A copy of an installed folder carries that file too, but the original's hook still names
    the original's mem.py, which still exists: then the copy gets an ID of its own."""
    sid = None
    if system_file.exists():
        sid = json.loads(system_file.read_text(encoding="utf-8")).get("id")
    if not sid:
        return secrets.token_hex(4), "new"
    for other, oid in memory_hooks(settings):
        if oid == sid and not _same(other, mem) and Path(other).exists():
            return secrets.token_hex(4), f"new: this folder is a copy of {Path(other).parent.parent}"
    return sid, "kept"


def _is_own(cmd: str, sid: str | None, mem: str | None) -> bool:
    """A hook is this system's if it carries its ID (wherever the folder was then) or runs
    this folder's mem.py (under any ID, or from before IDs). With neither, nothing is."""
    m = HOOK_RE.search(cmd)
    return bool(m) and ((sid is not None and m.group(2) == sid) or (mem is not None and _same(m.group(1), mem)))


def own_hooks(settings: dict, sid: str | None, mem: str = MEM, agent: str = "claude") -> list[str]:
    return [h.get("command", "") for entry in settings.get("hooks", {}).get("SessionStart", [])
            for h in entry.get("hooks", []) if _is_own(h.get("command", ""), sid, mem)]


def with_hook(settings: dict, sid: str | None, mem: str | None = MEM, add: bool = True,
              drop=lambda path, oid: False, agent: str = "claude") -> dict:
    """The settings with this system's hook in place (or, with add=False, gone). Its own older
    hooks go first; every other system's stays, unless `drop(mem.py, ID)` says so. Already in
    place, the settings come back as they are."""
    if add and own_hooks(settings, sid, mem) == [hook_cmd(sid, mem, agent)]:
        return settings
    data = copy.deepcopy(settings)
    entries = data.setdefault("hooks", {}).setdefault("SessionStart", [])

    def ours(cmd: str) -> bool:
        m = HOOK_RE.search(cmd)
        return bool(m) and (_is_own(cmd, sid, mem) or drop(m.group(1), m.group(2)))

    kept = []
    for entry in entries:
        hooks = entry.get("hooks", [])
        left = [h for h in hooks if not ours(h.get("command", ""))]
        if left or not hooks:
            kept.append(dict(entry, hooks=left) if hooks else entry)
    if add:
        kept.append({"hooks": [{"type": "command", "command": hook_cmd(sid, mem, agent)}]})
    data["hooks"]["SessionStart"] = kept
    return data


def _ps_str(s: str) -> str:
    return "'" + str(s).replace("'", "''") + "'"


def _remove_tasks_ps(sid: str) -> str:
    """PowerShell that unregisters this system's tasks: those with its ID, and the ones from
    before IDs that run this folder's mem.py."""
    legacy = ", ".join(_ps_str(n) for n in LEGACY_TASKS)
    return (f"Get-ScheduledTask | Where-Object {{ $_.TaskName.Contains({_ps_str('[' + sid + ']')}) -or "
            f"(({legacy}) -contains $_.TaskName -and (($_.Actions | ForEach-Object {{ $_.Arguments }}) -join ' ')"
            f".Contains({_ps_str(MEM)})) }} | Unregister-ScheduledTask -Confirm:$false")


def _powershell(script: str) -> subprocess.CompletedProcess:
    return subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
                          capture_output=True, text=True)


def our_tasks(sid: str) -> list[str]:
    r = _powershell(f"Get-ScheduledTask | Where-Object {{ $_.TaskName.Contains({_ps_str('[' + sid + ']')}) }} "
                    "| ForEach-Object { $_.TaskName }")
    return [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]


def load_settings(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as ex:
        sys.exit(f"{path} is not valid JSON ({ex}); fix it first, nothing was changed")


def save_settings(path: Path, data: dict) -> None:
    if path.exists():
        shutil.copy2(path, path.with_suffix(f".json.bak-{dt.datetime.now():%Y%m%d%H%M%S}"))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class Asker:
    def __init__(self, dry: bool, yes: bool):
        self.dry, self.yes = dry, yes

    def __call__(self, q: str) -> bool:
        if self.dry:
            print(f"[dry run] would: {q}")
            return False
        if self.yes:
            print(f"- {q}")
            return True
        if not sys.stdin or not sys.stdin.isatty():
            print(f"[not asked] {q}\n  No one to ask here: run again with --yes once the user has agreed.")
            return False
        return input(f"{q} [y/N] ").strip().lower() in ("y", "yes")


def serves_text() -> str:
    sys.path.insert(0, str(REPO))
    from memsys import system

    where = REPO.parent
    if not system.serves(where):
        other = system.owner(where)
        return f"nothing: {where} is served by {other}, which is nearer"
    return f"sessions opened in {where} or below it (unless a nearer .dreaming serves them)"


def install(a, home: Path) -> None:
    ask = Asker(a.dry_run, a.yes)
    settings_path = home / "settings.json"
    settings = load_settings(settings_path)
    sid, how = identity(settings)
    shown = "with a new ID, made when it installs" if a.dry_run and how.startswith("new") else sid
    print(f"Memory system {shown} ({how}) in {REPO}\nIt serves {serves_text()}.")

    sys.path.insert(0, str(REPO))
    from memsys import config

    if not (STORE / "log" / "log.jsonl").exists():
        if ask(f"make the memory store at {STORE} (tokenizer {a.tokenizer})"):
            from memsys.store import Store

            Store.init(STORE, tokenizer=a.tokenizer)
    if not a.dry_run:
        STORE.mkdir(exist_ok=True)
        SYSTEM_FILE.write_text(json.dumps({"id": sid}, indent=1) + "\n", encoding="utf-8")

    for skills in agent_skill_dirs(home):
        for skill in SKILLS:
            dst = skills / skill / "SKILL.md"
            text = (REPO / "skill" / skill / "SKILL.md").read_text(encoding="utf-8")
            have = dst.read_text(encoding="utf-8") if dst.exists() else None
            if have == text:
                print(f"- the {skill} skill in {dst.parent} is current")
            elif have is not None and SKILL_MARK.format(name=skill) not in have:
                print(f"! {dst} is another {skill} skill, not this system's; left alone. The memory needs it: "
                      "move that skill elsewhere and run this again.")
            elif ask(f"copy the {skill} skill to {dst.parent} (one copy serves every memory folder)"):
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(text, encoding="utf-8")
        for skill in OLD_SKILLS:
            dst = skills / skill / "SKILL.md"
            if dst.exists() and SKILL_MARK.format(name=skill) in dst.read_text(encoding="utf-8") and \
                    ask(f"remove the old {skill} skill from {dst.parent} (summarize and wrap-up replace it)"):
                shutil.rmtree(dst.parent)

    lp, text = launcher_path(), launcher_text()
    have = lp.read_bytes().decode("utf-8") if lp.exists() else None
    if have == text:
        print(f"- the `dreaming` command in {lp.parent} is current")
    elif have is not None and LAUNCHER_MARK not in have:
        print(f"! {lp} is another program named dreaming; left alone. Open the app with: python bin/memtool.py")
    elif ask(f"put the `dreaming` command in {lp.parent} (type `dreaming` in this folder to open the app)"):
        lp.parent.mkdir(parents=True, exist_ok=True)
        lp.write_text(text, encoding="utf-8", newline="")
        if os.name != "nt":
            lp.chmod(0o755)
        if not on_path(lp.parent):
            print(f"! {lp.parent} is not on PATH, so `dreaming` won't be found; add it, or use python bin/memtool.py")

    new = with_hook(settings, sid)
    if new == settings:
        print(f"- the hook in {settings_path} is current")
    elif ask(f"put this system's SessionStart hook in {settings_path} (a backup is kept; other memory "
             f"folders' hooks stay): {hook_cmd(sid)}"):
        save_settings(settings_path, new)

    if codex_home().is_dir():
        cpath = codex_home() / "hooks.json"
        cur = load_settings(cpath)
        new = with_hook(cur, sid, agent="codex")
        if new == cur:
            print(f"- the Codex hook in {cpath} is current")
        elif ask(f"put this system's SessionStart hook in {cpath} for Codex (a backup is kept; other "
                 f"memory folders' hooks stay): {hook_cmd(sid, agent='codex')}"):
            save_settings(cpath, new)
            print("  Codex runs a new hook only after you approve it: open Codex, type /hooks, and trust it.")
    if grok_home().is_dir():
        rp, text = grok_rule_path(sid), grok_rule(sid)
        if rp.exists() and rp.read_text(encoding="utf-8") == text:
            print(f"- the Grok rule {rp} is current")
        elif ask(f"put a rule in {rp.parent} that has Grok run `mem start` at the start of sessions in "
                 f"{REPO.parent} (Grok shows hooks' output only to you, not to the model)"):
            for f, i, m in grok_rules():
                if f != rp and (i == sid or _same(m, MEM)):
                    f.unlink()  # this system's rule from an older place or ID
            rp.parent.mkdir(parents=True, exist_ok=True)
            rp.write_text(text, encoding="utf-8")

    if a.work_system and ask("record the exact Work System registrations for uninstall"):
        from memsys.registration import record
        # Only exact entries present after this setup belong to this installation.
        registered = {}
        for conf, agent in [(settings_path, "claude"), (codex_home() / "hooks.json", "codex")]:
            cmd = hook_cmd(sid, agent=agent)
            if cmd in own_hooks(load_settings(conf), sid, agent=agent):
                registered[str(conf)] = {"type": "command", "command": cmd}
        files = {}
        for dst, expected in [(grok_rule_path(sid), grok_rule(sid)), (lp, launcher_text())]:
            if dst.is_file() and dst.read_text(encoding="utf-8") == expected.replace("\r\n", "\n"):
                files[str(dst)] = dst
        for skills in agent_skill_dirs(home):
            for name in SKILLS:
                dst = skills / name / "SKILL.md"
                if dst.is_file() and dst.read_text(encoding="utf-8") == (REPO / "skill" / name / "SKILL.md").read_text(encoding="utf-8"):
                    files[str(dst)] = dst
        record(REPO, registered, files)

    if os.name == "nt" and not a.no_tasks:
        old = our_tasks(sid)
        if old and ask(f"take away the scheduled tasks of earlier versions ({', '.join(old)}); nothing is "
                       "scheduled now: you run the update by wrapping up the day"):
            _powershell(_remove_tasks_ps(sid))
    if not a.dry_run:
        night = config.load_config(STORE)["night"] if STORE.exists() else {}
        print("Done. Check it with: python install.py --check")
        if night.get("dry_run", True):
            print("The update starts in dry-run mode; read store/state/night/<date>/report.md after a few "
                  "days' wrap-ups, then: python bin/memtool.py config set night.dry_run false")


def uninstall(a, home: Path) -> None:
    ask = Asker(a.dry_run, a.yes)
    settings_path = home / "settings.json"
    settings = load_settings(settings_path)
    sid = json.loads(SYSTEM_FILE.read_text(encoding="utf-8"))["id"] if SYSTEM_FILE.exists() else None
    new = with_hook(settings, sid, add=False)
    if new != settings and ask(f"take this system's hook out of {settings_path} (a backup is kept)"):
        save_settings(settings_path, new)
        settings = new
    if sid and os.name == "nt" and not a.no_tasks and our_tasks(sid) and \
            ask(f"unregister this system's scheduled tasks from earlier versions ([{sid}])"):
        _powershell(_remove_tasks_ps(sid))
    cpath = codex_home() / "hooks.json"
    cur = load_settings(cpath)
    new = with_hook(cur, sid, add=False)
    if new != cur and ask(f"take this system's hook out of {cpath}, Codex's (a backup is kept)"):
        save_settings(cpath, new)
    for f, i, m in grok_rules():
        if (i == sid or _same(m, MEM)) and ask(f"remove this system's Grok rule {f}"):
            f.unlink()
    others = other_systems(home, sid)
    for skills in agent_skill_dirs(home):
        for skill in SKILLS + OLD_SKILLS:
            dst = skills / skill / "SKILL.md"
            if dst.exists() and SKILL_MARK.format(name=skill) in dst.read_text(encoding="utf-8"):
                if others:
                    print(f"- the {skill} skill in {dst.parent.parent} stays: other memory folders use it")
                elif ask(f"remove the {skill} skill from {dst.parent} (no memory folder uses it now)"):
                    shutil.rmtree(dst.parent)
    lp = launcher_path()
    if lp.exists() and LAUNCHER_MARK in lp.read_text(encoding="utf-8"):
        if others:
            print("- the `dreaming` command stays: other memory folders use it")
        elif ask(f"remove the `dreaming` command from {lp.parent} (no memory folder uses it now)"):
            lp.unlink()
    print(f"The store stays in {STORE}, and the dreams in {REPO / 'dreams'}: they are the memory itself, and its dreams.")


def prune(a, home: Path) -> None:
    ask = Asker(a.dry_run, a.yes)
    settings_path = home / "settings.json"
    settings = load_settings(settings_path)
    cpath = codex_home() / "hooks.json"
    codex = load_settings(cpath)
    gone_codex = [(p, i) for p, i in memory_hooks(codex) if not Path(p).exists()]
    if gone_codex and ask(f"take {len(gone_codex)} hook(s) of memory folders that are gone out of {cpath}"):
        save_settings(cpath, with_hook(codex, None, mem=None, add=False, drop=lambda p, i: not Path(p).exists()))
    for f, i, m in grok_rules():
        if not Path(m).exists() and ask(f"remove the Grok rule {f} (its memory folder is gone)"):
            f.unlink()
    gone = [(p, i) for p, i in memory_hooks(settings) if not Path(p).exists()]
    if not gone:
        print("Every memory hook in Claude Code's settings points to a folder that exists.")
        return
    for p, i in gone:
        print(f"- {Path(p).parent.parent} ({i or 'no ID'}) is gone (or on a drive not connected now)")
    if ask(f"take the hooks of these {len(gone)} folder(s) out of {settings_path} (a backup is kept), "
           "and unregister any scheduled tasks they left"):
        save_settings(settings_path, with_hook(settings, None, mem=None, add=False,
                                               drop=lambda p, i: not Path(p).exists()))
        if os.name == "nt" and not a.no_tasks:
            for _, i in gone:
                if i:
                    _powershell(f"Get-ScheduledTask | Where-Object {{ $_.TaskName.Contains({_ps_str('[' + i + ']')}) }} "
                                "| Unregister-ScheduledTask -Confirm:$false")


def check(a, home: Path) -> int:
    bad = 0

    def row(ok: bool | None, what: str, note: str = "") -> None:
        nonlocal bad
        bad += ok is False
        print(f"{'ok  ' if ok else ('--  ' if ok is None else 'NO  ')}{what}" + (f": {note}" if note else ""))

    v = sys.version_info
    row(v >= (3, 12), "Python", f"{v.major}.{v.minor} at {sys.executable}")
    import importlib

    for mod in REQUIRED:
        try:
            importlib.import_module(mod)
            row(True, f"package {mod}")
        except ImportError:
            row(False, f"package {mod}", "missing: python -m pip install -r requirements.txt")
    for mod, why in OPTIONAL.items():
        try:
            importlib.import_module(mod)
            row(True, f"package {mod}")
        except ImportError:
            row(None, f"package {mod}", f"missing; only needed for {why}")
    sys.path.insert(0, str(REPO))
    try:
        from memsys.tokens import get

        get("tiktoken:o200k_base").count("测试 test")
        row(True, "tokenizer", "tiktoken o200k_base from vendor/")
    except Exception as ex:  # noqa: BLE001
        row(False, "tokenizer", str(ex)[:160] + " (the tiktoken in vendor/ is for Windows and Python 3.12; "
            "elsewhere: pip install tiktoken)")
    settings = load_settings(home / "settings.json")
    sid = json.loads(SYSTEM_FILE.read_text(encoding="utf-8"))["id"] if SYSTEM_FILE.exists() else None
    if (STORE / "log" / "log.jsonl").exists():
        from memsys.checks import audit
        from memsys.store import Store

        rep = audit(Store(STORE))
        row(rep.ok, "store", f"{STORE}" + ("" if rep.ok else f"; {len(rep.errors)} problems, first: {rep.errors[0]}"))
    else:
        row(False, "store", "none yet (install makes it)")
    row(bool(sid), "system ID", sid or "none yet (install makes it)")
    row(serves_text().startswith("sessions"), "serves", serves_text())
    if sid:
        own = own_hooks(settings, sid)
        row(own == [hook_cmd(sid)], "hook", f"in {home / 'settings.json'}" if own == [hook_cmd(sid)] else
            (f"{len(own)} of this system's hooks, run the install again" if own else "not in the settings yet"))
    others = [(p, i) for p, i in memory_hooks(settings) if not _is_own(f'"{p}" hook session-start'
                                                                     + (f" --system {i}" if i else ""), sid, MEM)]
    for p, i in others:
        exists = Path(p).exists()
        row(True if exists else None, "another memory folder's hook",
            f"{Path(p).parent.parent}" + ("" if exists else " - that folder is gone; python install.py --prune")
            + ("" if i else " (installed before IDs)"))
    if sid and codex_home().is_dir():
        own = own_hooks(load_settings(codex_home() / "hooks.json"), sid)
        want = hook_cmd(sid, agent="codex")
        row(own == [want], "Codex hook", f"in {codex_home() / 'hooks.json'} (approve it once in Codex: /hooks)"
            if own == [want] else (f"{len(own)} of this system's hooks, run the install again" if own else "not there yet"))
    if sid and grok_home().is_dir():
        rp = grok_rule_path(sid)
        ok = rp.exists() and rp.read_text(encoding="utf-8") == grok_rule(sid)
        row(ok, "Grok rule", str(rp) if ok else ("an older copy; run the install again" if rp.exists() else "not there yet"))
    for skills in agent_skill_dirs(home):
        for skill in SKILLS:
            dst = skills / skill / "SKILL.md"
            have = dst.read_text(encoding="utf-8") if dst.exists() else ""
            mine = (REPO / "skill" / skill / "SKILL.md").read_text(encoding="utf-8")
            ok = SKILL_MARK.format(name=skill) in have
            row(ok and have == mine, f"{skill} skill",
                (str(dst.parent) if have == mine else f"{dst.parent}: an older copy; run the install again") if ok else
                (f"{dst.parent}: another skill has this name" if dst.exists() else f"not in {skills} yet"))
    lp = launcher_path()
    have = lp.read_bytes().decode("utf-8") if lp.exists() else ""
    ok = LAUNCHER_MARK in have
    row(ok and have == launcher_text() and on_path(lp.parent), "`dreaming` command",
        (f"{lp}" if have == launcher_text() and on_path(lp.parent) else
         f"{lp.parent} is not on PATH" if have == launcher_text() else "an older copy; run the install again")
        if ok else ("another program has this name" if lp.exists() else "not made yet"))
    if sid and os.name == "nt" and not a.no_tasks:
        names = our_tasks(sid)
        row(not names, "no scheduled tasks", "none, as it should be" if not names else
            f"left from an earlier version: {', '.join(names)}; run the install again to take them away")
    print("All set." if not bad else f"{bad} thing(s) to fix.")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--check", action="store_true", help="report what is set up")
    g.add_argument("--uninstall", action="store_true", help="take away this system's hook and tasks")
    g.add_argument("--prune", action="store_true", help="take away hooks of memory folders that are gone")
    ap.add_argument("--dry-run", action="store_true", help="only say what would change")
    ap.add_argument("--yes", action="store_true", help="don't ask (for an agent, once the user has agreed)")
    ap.add_argument("--tokenizer", default="tiktoken:o200k_base")
    ap.add_argument("--claude-home", default=str(Path.home() / ".claude"),
                    help="Claude Code's settings folder (default: ~/.claude)")
    ap.add_argument("--work-system", action="store_true", help="record exact registrations for Work System uninstall")
    ap.add_argument("--no-tasks", action="store_true", help="leave scheduled tasks from earlier versions alone")
    a = ap.parse_args()
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass
    home = Path(a.claude_home)
    if a.check:
        sys.exit(check(a, home))
    (uninstall if a.uninstall else prune if a.prune else install)(a, home)


if __name__ == "__main__":
    main()
