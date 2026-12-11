---
name: set-up
description: Set up, check, move or remove the memory system in a .dreaming folder. Use when the user points you at this system's README.md, or asks to set up, install, check, move or remove their memory.
---

# Set up the memory

This folder is one memory system. It sits in the project it serves, as `<project>/.dreaming`, and serves the sessions started in `<project>` or its subfolders, unless a nearer `.dreaming` serves them; other memory folders keep their own store and hook, so they never touch each other. Setting up changes things outside the folder, so show the user what will change and wait for their yes before installing.

Run every command from the system folder: the one holding `install.py` and this `skill/` folder.

1. Check: `python install.py --check`. It reports Python, the packages, the store, how each agent on this computer gets the memory (Claude Code's hook, Codex's hook, Grok's rule), the summarize, wrap-up, dream, profile, milestones, diary, people and wake-up skills in each agent's skills folder, and that no scheduled tasks are left from earlier versions. If packages are missing, show the user `python -m pip install -r requirements.txt` and run it only after they agree. Use the same `python` throughout; it is the one the hook will run.
2. Show the plan: `python install.py --dry-run`. Tell the user, in a few lines, what it will make or change: the store in `./store`, the hook in `~/.claude/settings.json` and, where Codex is installed, in `~/.codex/hooks.json` (both backed up first), a rule in `~/.grok/rules` where Grok is installed, the shared skills `summarize`, `wrap-up`, `dream`, `profile`, `milestones`, `diary`, `people` and `wake-up` in each agent's skills folder (and the removal of the old `wrap-day` skill), the `dreaming` command in `~/.local/bin`, and the removal of any scheduled tasks an earlier version left. Ask whether to go ahead.
3. Install, once they say yes: `python install.py --yes`.
4. Check again: `python install.py --check`. Every line should read ok. If Codex got a new hook, tell the user that Codex runs it only after they approve it once: open Codex, type `/hooks`, and trust it. If one doesn't, tell the user what it says; don't edit their settings by hand. If it lists another memory folder's hook whose folder is gone, offer `python install.py --prune`, which takes away only hooks and tasks of folders that no longer exist.
5. Tell the user:
   - which folder this memory serves (the check names it), and that sessions opened there start with its level 1 from the next new session on;
   - typing `dreaming` in a terminal opened in this folder opens their app: levels, search, log, dreams, evaluation and settings, by clicking;
   - at the end of the day, "/summarize" in a new session writes the summaries of every session, and "wrap up" (in the same session or another, maybe with another model) imports them into memory; nothing runs on a schedule, and those sessions stay out of memory;
   - the update runs in dry-run mode at first: read `store/state/night/<date>/report.md` after a few days, then turn it on with `python bin/memtool.py config set night.dry_run false`;
   - `python bin/memtool.py evaluate` tests the memory when they want, and keeps a log of every run;
   - "have a good dream" makes a dream from memory, for fun; it never changes memory, and `python bin/memtool.py dream off` stops dreams coming up by themselves;
   - "wake me up", when they're caught in a loop, has the agent talk it through with them and bring back what their own memory holds; it gives no answers and writes nothing to memory.

Moving the folder: run this skill again from the new place; the install replaces this system's old hook. Copying an installed folder makes a second system with its own ID once it is set up. Removing: `python install.py --uninstall` takes away this system's hook and keeps `store/`, which is the memory itself; only then delete the folder, if the user wants it gone. Never delete the folder or the store yourself; the user does that.

Don't run `mem night` or `memtool` beyond the step above; the update belongs to "wrap up", and memtool is the user's.
