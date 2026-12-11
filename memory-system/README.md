# Memory system

A long-term memory for agent sessions, built as docs/DESIGN.md describes. Python 3.12; no server. docs/GUIDE.md is for the person whose memory it is: what to do day to day, and their own commands.

**Work System's setup installs and updates it** (its memory setup, in Dreaming): it finds the memory folders already set up on the computer by their agents' hooks and rules, replaces their code and docs (keeping the files that change in `backup/`, and never touching the memory), or makes a new one, then runs each folder's `install.py`, first `--dry-run` to show what would change, then `--yes` once the user agrees. It brings its own Python (3.12, with the packages in requirements.txt), and the hooks then name that Python. Uninstalling Work System takes away the hooks of the folders that use its Python; the folders stay.

**Without Work System, an agent reads and follows [`skill/set-up/SKILL.md`](skill/set-up/SKILL.md)** (the `/set-up` skill). It checks what is there, shows the user what will change, installs once they agree, and checks again. That is all it takes; the rest of this file says how the system works.

## One folder, one system

A `.dreaming` folder sits in the project it serves, as `<project>/.dreaming`, and is set up from there: it serves the sessions started in `<project>` (and its subfolders). Put it in place before setting it up; after a move, set it up again.

Each `.dreaming` folder is a memory system of its own: its own store (`./store`), an ID made at its first install (`store/system.json`), and a start hook (or rule) for each agent, carrying that ID. Nothing is scheduled. It serves the sessions opened in the folder that holds it, or below it, unless a nearer `.dreaming` serves them. So two systems never answer the same session, and installing, moving or removing one never touches another.

- The summarize, wrap-up, dream, profile, milestones, diary, people and wake-up skills are the same for every system: one copy each in every agent's skills folder, and they take the `mem` command from the session's start note, which names the system serving that session.
- Nothing in the folder names where it sits: the code finds its parts relative to itself, and what the store keeps names paths relative to this folder (a transcript under the home folder as `~/…`). The only absolute paths are the ones the install writes outside it: the hook and the skills.
- Moving a folder: set it up again from the new place; its old hook is replaced. Copying an installed folder makes a second system, with an ID of its own once it is set up.
- Removing one: `python install.py --uninstall` first, then delete the folder if you like (its store is the memory). A folder deleted without that leaves a hook that fails at every session start; `python install.py --prune`, run from any other memory folder, takes such hooks and their tasks away.

## Agents

The memory serves Claude Code, Codex (with any model it runs, DeepSeek included) and Grok, whichever are installed (`memsys/agents.py`):

- **Claude Code**: a SessionStart hook in `~/.claude/settings.json` registers each session and gives it level 1.
- **Codex**: the same hook in `~/.codex/hooks.json`. Codex runs a new hook only after the user approves it once in Codex (`/hooks`).
- **Grok**: it runs Claude Code's hooks too, but shows their output only to the user, so the hook stays silent there. A rule in `~/.grok/rules` has Grok run `mem start` first instead: that prints level 1 and a memory ID it claims for the session.
- **Any other agent** that reads instructions and runs commands can do as Grok does: tell it to run `python <.dreaming>/bin/mem.py start --agent <name>` at the start of each session. Its sessions are kept if `memsys/agents.py` can read its transcripts; otherwise import them as text (`mem import`).

When the day is summarized, `day start` also looks through every agent's sessions for ones opened in the project since the install that no hook registered, so no session is missed. A session `mem start` served is found by the memory ID in its transcript.

## Parts

- `memsys/records.py`: turns transcripts into session records (Claude Code's here; Codex's and Grok's in `memsys/agents.py`), and imports records already written in the text format (`mem import`). Append-only: earlier entries never change.
- `memsys/blocks.py`, `memsys/checks.py`: the block format and the checker. The checker runs on every summary, on every update plan and correction, and over the whole store (`mem check`).
- `memsys/store.py`: the hash-chained log (`log/log.jsonl`) is the truth. Block texts live in `objects/` by hash. Levels (`levels/1.md` … `7.md`) and summaries (`summaries/`) are rendered from the log.
- `memsys/wrapup.py`: summaries (prepare, check, commit) and recall.
- `memsys/day.py`: the day's session: marks it, so it is on no list and no other session summarizes it, and lists the sessions not yet summarized. It may summarize itself (`mem summary prepare|commit --session <ME> --self`) for what the user said or corrected there; otherwise it stays out of memory.
- `memsys/night.py`: the update, run at "wrap up". It writes a plan from the input `mem night prepare` gives it; the program checks all of it, applies it or none, then pauses, archives and fades.
- `memsys/search.py`, `memsys/embed.py`, `memsys/words.py`: text search on levels 1 to 3; BM25, embeddings and rank fusion on 4 to 7; the word log and formulas 5 and 6.
- `memsys/reach.py`: experimental cue-based recall (formulas 11 and 12). `mem reach "<cue>"` suggests a level; repeat with `--level N` to see one lead. It never logs a use.
- `memsys/model.py`, `memsys/fit.py`: formulas 1 to 4 and 7, the stability model in shadow, the rule comparison, the fit, and the evaluation the user runs (with its log).
- `memsys/evaluate.py`: questions, finding, using, churn.
- `memsys/seal.py`: sealing, with the text encrypted under a passphrase.
- `memsys/dream.py`: dreaming (docs/DREAMING.md): the sample, the check, the sources file, how dreams fade and come up, and deleting one (the user's alone). Dreams are kept in `dreams/`, beside the store, and never touch the memory log.
- `profile/` (made only when the user asks): the user's portrait, for them to read: `personal.md`, a file per area, `public/`. It sits beside the store and never touches the memory log; no session reads it unless the user asks for a reading. "Wrap up" writes suggestions to `profile/suggestions/`; only the ones the user agrees to are added (`skill/profile`). Like the store and `dreams/`, it never goes into a copy of the system you share.
- `memsys/milestones.py`: milestones (docs/MILESTONES.md): the turning points on the threads of the user's life, built from memory blocks, read only when the user asks. They live in `milestones/` beside the store, one file per thread, with `suggestions/` from "wrap up", `log.jsonl` of every change and `history/` of every version. Their measures (recalls, road, afterlife, words still in use, depth, pace) are counted from the memory log; nothing here writes to it. Only the user deletes one (`memtool milestones delete`, or the app), and then it goes from every kept version too. Like the profile, it never goes into a copy of the system you share.
- `diary/`: the agent's own diary about the days with the user, written only when the user asks (`skill/diary`). `diary/README.md` holds what belongs to this user and this diary: why it exists, their rules, its voice; the skill stays general and reads it first. One entry a day, from the day's summaries. Like the profile, it never touches the memory log and never goes into a copy of the system you share.
- `memsys/maintain.py`: the doctor (`mem doctor`, `memtool doctor`), and rolling back (`memtool rollback`: by day, the last update, or one block taken out), which undoes by a log entry and deletes nothing.
- `memsys/fixes.py`: fixes agents suggest to old blocks (`mem fix suggest`), checked when suggested and again when the user approves one (`memtool fix`, the app's Fixes tab). Kept in `store/state/fixes/`.
- `memsys/system.py`: which system serves a session.
- `memsys/agents.py`: the agents: where each keeps its sessions, how to read them, and finding the sessions no hook registered.
- `bin/mem.py` is the agents' command line; `bin/memtool.py` is the user's.
- The user's app is **Dreaming**, the third app of Work System (the Work repository, `dreaming/`). It reaches the memory only through `memtool --pipe` (`memsys/pipe.py`): JSON lines on stdin and stdout, no port. `memsys/api.py` is what the pipe answers, calling the same functions as memtool's commands, so every check and log entry is the same. `memtool` with no command, or `dreaming`, a launcher the install puts in `~/.local/bin`, starts Dreaming.exe on the system in the folder it's typed in and names the terminal's shell so Dreaming closes it (`memsys/launch.py`). Dreaming comes with Work System; the older terminal app was removed in 0.6.12.
- `memsys/suggestions.py`: the wrap-up's profile and milestone suggestions waiting for the user, added or declined one at a time from the app's pop-ups (people's are in `people.py`); a decided one is marked in its file and no longer shown.
- `memsys/people.py`: the user's people, `profile/people/` (one file per person, `me.md` for the user): read, checked and drawn as a net in the app, with each person's blocks taken from People tags and the file's Blocks list and their nearness from the levels those blocks are on. Suggestions (`## People` in `profile/suggestions/`, from "wrap up" and `skill/people`) are added only when the user agrees. Agents read with `mem people`; the user changes them in the app or with `memtool people`. Never touches the memory log; like the profile, never goes into a copy you share.
- `skill/set-up` sets the system up; `skill/summarize` is what "/summarize" runs (this session's summary, or the day's sessions'); `skill/wrap-up` is what "wrap up" (or "wrap up the day") runs: it imports the summaries into memory and writes none, so the two can be done by different models; `skill/dream` is what "have a good dream" runs; `skill/profile` is what a reading of the profile, or a change to it, runs; `skill/milestones` is what a reading of the milestones, or adding one, runs; `skill/diary` is what a request for a diary entry runs; `skill/wake-up` is what "wake me up" runs: when the user is caught in a loop, it talks openly with them and brings back what their own memory holds, in their words, without giving answers or writing to memory. `wake-up.md`, if the user keeps one beside the memory, holds their rules for how to talk to them; the skill reads it first. Like the diary, it never goes into a copy of the system you share.
- `install.py`: `--check`, `--dry-run`, an install (asking before each step, or `--yes`), `--uninstall`, `--prune`. It also keeps the `dreaming` launcher; one copy serves every system folder.

## Commands

Agents (`python bin/mem.py …`): `start [--agent A]` (level 1, for an agent without a start hook), `today` (the day by the 5:00 AM rule), `doctor [--quick]`, `fix suggest|list|show`, `read 1-3`, `grep <1-3> <text>`, `search <4-7> <query> [filters]`, `show`, `recall <ID> --session S`, `record S`, `summary prepare|check|commit --session S` (`wrapup` still works), `areas`, `people list|show|check` (read only).
The day's session: `summary prepare|commit --session S --self` (itself, only itself), `day start|status --session S`, `day skip --of S`, `day add --dir F [--date D]` (sessions opened outside the project), `night prepare`, `night --plan <file>`.
Milestones: `milestones list|show <thread>|check|new <name>|log` (deleting is the user's).
Dreams: `dream draw [--width ω]`, `dream commit <key>`, `dream recall <key> --session S`, `dream search <words>`, `dream list`. Upkeep: `init`, `import`, `index`, `check`, `render`, `status`, `eval`, `model`.

User (`dreaming`, the app, or `python bin/memtool.py …`): `search` (every level), `show`, `log`, `correct`, `edit`, `seal`, `unseal`, `sealed`, `public`, `unskip`, `rollback <day>` (and `--last-update`, `--take-out <ID>`, `--undo`), `fix list|show|approve|decline`, `fading`, `check`, `doctor`, `status`, `evaluate`, `dream` (with `dream delete <key>`), `milestones` (with `milestones delete <thread> [--milestone …]`), `people`, `config`.

## History

`HISTORY.md` is the system's own record of how it has grown, one dated entry per change. Work System's repository keeps the one for the system it carries; a memory starts with none. An agent that changes the system in a memory adds a dated entry to that memory's `HISTORY.md`, starting the file if it isn't there.

## Setting up by hand

1. Python 3.12 with the packages in `requirements.txt`. `vendor/py` holds tiktoken (o200k_base, its encoding file in `vendor/tiktoken`), and `vendor/models/multilingual-e5-small` the embedding model. Without the model, or without onnxruntime and tokenizers, search is keyword only.
2. `python install.py --check`, then `python install.py --dry-run` to see what it would change, then `python install.py`. Use the same `python` the hook will run (the one on PATH).
3. The update starts in dry-run mode. Read its reports in `store/state/night/<date>/report.md` after a few days' wrap-ups, then `python bin/memtool.py config set night.dry_run false`.
