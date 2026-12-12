# History

The system's own record: how it has grown. One dated entry per change, newest last. An agent that changes the system adds an entry here, saying what changed and why, in a few lines. The memory, dreams, profile and milestones keep their own logs; this one is about the system itself.

## Before 2026-11-21

Not written down when it happened. What the files show:

- **2026-11-19:** the oldest code still in place (`blocks.py`, `model.py`, `search.py`, `textutil.py`, `bin/`).
- **2026-11-20, 12:58:** the store was made. That afternoon the sessions back to 2026-11-02 were summarized and wrapped up: 57 summaries, 30 updates (21 applied, 9 refused and fixed), 491 blocks placed.
- **2026-11-20, 13:01:** the first dream.
- **2026-11-20, evening:** the day's session, the profile and the dreaming design (`DREAMING.md`) took their present form.

The memory may hold more of how the system was built; a session asked to fill this in can look there.

## 2026-11-21 — Milestones

Blocks were only records. Fangxin wanted them connected and meaningful, so that after years of compounding something meaningful is left. Milestones are the turning points on the threads of her life, each tied to the blocks it grew out of.

- Milestones live beside the store, like the profile: read only when she asks, never changing memory. Pointing at a block is not a use, so no recall is needed and a step can be on any level.
- "Wrap up" suggests them; one goes in only when she agrees. She can edit them in the app (Milestones tab); the program checks every save and keeps every version.
- Measures under each milestone, counted from the memory log and never added into one score: recalls and recall days, road, afterlife, words still in use, depth, pace.
- Added `docs/MILESTONES.md`, `memsys/milestones.py`, `skill/milestones`, `mem milestones` and `memtool milestones`, and a milestones step in the wrap-up skill.
- Started this file.

## 2026-11-21 — Deleting milestones

Fangxin wanted milestones deletable, like dreams.

- Only she deletes: in the app (Milestones, **Delete…**) or `memtool milestones delete`. It asks first. Agents' `mem milestones` has no delete, and the milestones skill tells them never to take one out by editing.
- One milestone, or a whole thread. A deleted milestone is taken out of every kept version in `milestones/history/` as well, so editing can't bring it back, and a thread goes with all its versions.
- The log keeps only that something was deleted (a milestone's date, or the file's name) and an optional reason, never the text. Memory blocks are untouched.

## 2026-11-21 — The first threads

Fangxin asked Claude to make the first milestones, for her to check. From levels 1 to 3, five threads with 16 milestones: becoming herself, the theory and the book, seeing her own stories, the dreaming system, her songs. Every step and quote passed the check. Independence was left out: it has one block so far, an open question, not yet a turning point.

## 2026-11-21 — Milestones from level 4

At Fangxin's request, Haiku read all of level 4 (269 blocks) for earlier turning points; Claude checked its proposals against the blocks and saved them. Eleven milestones went into the threads (the dreaming system from 11-02, the new theory, no more math, her first feminine clothes, three in seeing her own stories, courage first in her songs), and three new threads began: finding her direction, music as a career, family roles and stories. Independence went into finding her direction as its third milestone.

## 2026-11-21 — v0.4.1, the portable version

Packed as `E:\MDFX03\.artifacts\systems\memory-system-dreaming-v0.4.1.zip`, for any agent, the same way as v0.4: code, docs, skills and vendor files, with no store, dreams, profile or milestones. The examples in MILESTONES.md, the guide and two command messages were changed from Fangxin's own thread to a generic one (learning the guzheng), and the zip carries release notes as its HISTORY.md instead of this file, which names her and her threads. Version 0.4.1 in `memsys/__init__.py`.

## 2026-11-21 — Milestones on the promo page

`docs/dreaming-promo.html` shows milestones: a sixth band, 06 Milestones (threads, measures), beside a narrower Dream band, an arrow from the levels, the title "From transcript to memory, dreams and milestones", and the chip "dreams and milestones never write memory". The page in the v0.4.1 zip was replaced with it; the version stays 0.4.1.

## 2026-11-21 — claude-dreaming, a lean session mode

A launcher for the sessions that only dream, wrap up, summarize and write diaries: `claude-dreaming/` in this folder, run with `pwsh E:\MDFX03\.dreaming\claude-dreaming\claude-dreaming.ps1`. It limits the built-in tools to Bash, Read, Write, Edit, Glob, Grep and Skill, loads no MCP servers, switches off the four enabled plugins for that session, and appends its own CLAUDE.md. Normal sessions and the global settings are unchanged; the memory start hook still serves it, since it runs in the project folder.

## 2026-11-21 — The app without Open Claude

The system serves any agent, so the app (`memsys/ui.py`) no longer has an "Open Claude" button; summaries, wrap-ups and dreams are asked for in whichever agent's session. The page was tightened too: one status line in place of the header and the button row, the level picker beside the bars, thin bars (green, red only over a limit), aligned labels, a narrower budget field, a fading menu wide enough for its text, striped tables, and Enter in any search filter runs the search. The profile's empty message and the guide no longer name Claude.

## 2026-11-21 — claude-dreaming moved

The lean launcher now lives in `~/.claude/modes/dreaming` (beside `claude-minimal` and `claude-knowledge-work`), runs in the folder it is started from, and has Bash, Read, Write and Edit only, with `--no-chrome` added. Run it as `claude-dreaming` in `E:\MDFX03`.

## 2026-11-22 — v0.4.2, Codex's optimizations

Codex evaluated the store and worked on a copy in `.sandbox/memory-system-dreaming-v0.4.1`. Its notes are in `docs/OPTIMIZATION-PLAN.md` and `docs/evaluations/`. Claude reviewed the work, merged it with yesterday's app changes, which Codex's copy predated, and installed it here. The old code and store are kept in `.sandbox/dreaming-live-backup-2026-11-22`.

- **Sealing survives interruption.** A seal or unseal leaves a journal. Until it is repeated in memtool, the store stays closed. The writer lock is now an operating-system lock (`state/writer.lock`), released when a process dies, in place of a lock file cleared only after 4 hours.
- **Faster.** A note, day marker, score or evaluation no longer re-renders the levels. Search reads each object once. Filtered archive search opens only matching blocks. The retrieval evaluation ranks once per question. Embedding caches follow the model files and settings.
- **Shorter reads.** The startup note is one card line per block plus its text and its topics (Area and Source left out: 1,046 → 792 tokens on this store; Codex had left out Topics too, but they suggest search filters, so they stay). Agent search lists twelve titles per page (`--full` for the old pages). `mem record --fold-tools` folds tool runs, and `mem night prepare --preview` shows level 3 as titles. `mem recall --quiet` acknowledges without reprinting.
- **More faithful writing.** Summaries keep who said it, uncertainty and conditions. Quoted lines in a reply are not the user's words. A recall no longer reopens a paused block: it keeps the latest status, and a night may reopen it only by citing a newer user statement.
- **Answer trials.** `mem eval` takes unanswerable and historical questions and records the evidence opened and reading cost. Each run gets its own ID.
- **App.** If a seal was interrupted, the app now says so and names the memtool command, instead of claiming there is no memory yet.
- Tidied: the updated DESIGN.md replaces the old one (Codex's duplicate `docs/designs/` removed), evaluation files renamed to `2026-11-22-…` with their links fixed, a typo in the wrap-up skill, Codex's Windows line endings turned back to LF, version 0.4.2. Added `tests/` (12 tests, all passing). The summarize and wrap-up skills were copied again to Claude Code, Codex and Grok.

## 2026-11-22 — Pending recalls with a byte-order mark

`mem day start` crashed on `state/pending/20261122-01a1.json`, which began with a UTF-8 byte-order mark that some Windows tools add. The four readers of pending-recall files (`wrapup.py` twice, `seal.py`, `cli_agent.py`) now read with `utf-8-sig`, which accepts the file with or without it. Writes stay plain UTF-8, so the next recall rewrites such a file clean.

## 2026-11-23 — Sessions that never wrote a transcript

Every wrap-up listed more sessions as "transcript not found" (84 on 11-22, 91 on 11-23). None of their transcripts had been lost. The start hook registers a session as soon as it opens, with the path Claude Code will write to, and Claude Code writes the file only once there is something in it. A session closed with nothing said never gets one. All 91 had nothing read (`lines` and `entries` 0), and none of their transcript IDs existed anywhere. `records.update` now treats a missing transcript with nothing read as empty, so these sessions no longer show up, and a transcript written later is still read. A transcript lost after it was read is still an error. Added `tests/test_unwritten_transcripts.py` (15 tests, all passing).

The 35 `test-run/transcripts` sessions (the 11-20 replay of 11-02 to 11-19) also point at files that are gone, but they are day sessions, never read again, so they were never part of the count.

## 2026-11-24 — Sessions with no transcript path

A wrap-up left 13 Codex sessions from 11-24 unread, each with "Permission denied" on `.dreaming`. They were `codex exec` runs started by a longer Codex session. The start hook registered each one, but Codex gave no transcript path and wrote no rollout. An empty path turns into this system's own folder, which exists, so the 11-23 fix didn't catch it, and reading a folder fails on Windows. `records.update` now treats a session with no path and nothing read as empty, and calls a path that names a folder an error. A path given later is still taken up.

Codex also gives some paths with the Windows `//?/` prefix, which kept them from being stored as `~/…`. `to_portable` drops it now, and the eight such entries in `sessions.json` were rewritten. Added `tests/test_empty_transcript_path.py` (5 tests; all 20 pass). Version 0.4.3, packed as `memory-system-dreaming-v0.4.3.zip` and `-CN.zip` in `.artifacts/systems`.

## 2026-11-24 — A change becomes a fact

Fangxin's switch to lite mode (dropping -kw and -c) was summarized only as events, so the old fact about her modes stayed current: a fact closes only when a newer fact Replaces it. The summarizer reads only level 1 and can't see the old fact, so the work is now split. `prompts/wrapup.md`: when the user changes something lasting, the summary also writes the new state as a fact, without needing to know of an older one. `prompts/night.md`: the memory session links a new fact to the current fact or person it differs from on levels 1 to 3, and says in its notes when new events contradict a current fact that no new fact replaces. The rule that only a fact replaces a fact stays. No code changed. Version stays 0.4.3; both zips in `.artifacts/systems` were repacked with the change, the CN one with Chinese prompts.

## 2026-11-24 — A day runs until 5:00 AM

Fangxin works past midnight, and a wrap-up after midnight was dated the next day. Her rule: before 5:00 AM, the night counts as the day before. `textutil.day_of` moves a time back five hours before taking its date, and `today()` uses it, so session IDs, the dates of record entries (`records._local`, `agents._date`), updates, dreams, evaluations and milestone checks all follow the rule. The summary prompt says it too, for block headings. The diary rules in `.claude-space/README.md` follow it. What was dated before the change stays as it is: session IDs can't be renamed, and a block's date is changed only by a correction she asks for. Added `tests/test_day_boundary.py` (3 tests; all 23 pass). Version stays 0.4.3; both zips repacked.

## 2026-11-24 — Version 0.4.4

Everything since the first 0.4.3 zips, packed as one version at Fangxin's request: the fact-on-change rule in the prompts and the 5:00 AM day. No other change. Built as `memory-system-dreaming-v0.4.4.zip` and `-CN.zip` in `.artifacts/systems`, from the live system, with the CN pack's translated files kept. The 0.4.3 zips stay beside them.

## 2026-11-25 — Loose ends, the doctor, rolling back by day (0.4.5)

The stale modes fact showed three gaps: the update named the problem only in its notes, which reached no report and no later update; nothing looked for problems before they were found by accident; and nothing could be undone. At Fangxin's request:

- **Loose ends.** A plan's `loose_ends` names a problem it can't fix, with the blocks it's about; `resolved` closes one, with a reason. They live in the log's night entries (`State.loose_ends`), get IDs `<date>.<n>` that are never reused, and are shown to every later update until resolved, along with the last update's notes. Notes, new and open loose ends now go into `report.md` and the `mem night` result. `prompts/night.md` step 6; the wrap-up skill tells the user.
- **The doctor.** `mem doctor` and `memtool doctor` (`memsys/maintain.py`) only read. They list the checks' errors, an unrendered store, a refused last update, dry run, open loose ends, rollbacks in force, unreadable pending recalls, sessions whose records can't be read, the install check's failures, and the tests. `--quick` leaves out the last three. "Wrap up" runs it.
- **Rollback.** `memtool rollback <day>` (the user's alone) appends a `revert` entry, and replay leaves out the memory's changes after the end of that day (`store.in_force`). The undone entries stay in the log (`memtool log` marks them), and `rollback --undo` (an `unrevert` entry) takes the latest back while nothing has changed since. It keeps settings, seals, day-session marks, notes, scores and evaluations, and it is refused if a kept seal names a block it takes out. It is checked whole before it is written, and it lists what it undoes and asks for the day to be typed. The audit, churn and fit read the entries in force; sealing still reads every entry, so undone texts are sealed too. A night run after a rollback gets a new folder, so the undone night's report stays.
- **`mem today`** prints the day by the 5:00 AM rule, `--at` for any time. The diary rules in `.claude-space/README.md` now take the date from it.
- Tidied: the two entries above dated 2026-11-25 were done between 00:39 and 01:33, so by the day rule they are the 24th's and are now dated so. GUIDE.md had the evaluation line twice.
- Tested on a copy of the live store: a rollback to 11-23 equals a replay of the log cut at its last entry, the checks pass, and `--undo` gives back the same state and byte-identical levels and summaries. Added `tests/test_rollback_and_loose_ends.py` (14 tests; all 37 pass). The backup from before is in `.sandbox/dreaming-live-backup-2026-11-25`. No zips built.

## 2026-11-25 — The doctor and rolling back in the app

Fangxin doesn't run long commands herself, so both are in the app now (`memsys/ui.py`):

- A **Doctor** tab: **Run the doctor** (the full run, about half a minute) or **Quick**. They run in the background and list the problems, then the notes.
- **Settings** has rolling back: a day, an optional reason, **Roll back…**. The preview is worked out in the background and shown in a window, and the rollback goes ahead only once the day is typed again. **Undo the last rollback…** asks first.
- The status line shows the number of open loose ends and any rollback in force.
- The Profile and Milestones tables ignore an event that arrives after the app has closed. A test run showed this could raise an error at shutdown; it was there before.
- Tested headless (Textual's pilot) on copies of the live store: the doctor ran, a day not yet ended was refused, a wrong confirmation word kept the window open, and the rollback to 11-23 went through. The status line showed it, the undo cleared it, and the state equalled the original. GUIDE.md's app section names both.

A store with a rollback in its log can't be read by versions before 0.4.5 ("unknown log op 'revert'"), so a copy of the system that will open this store must be 0.4.5 or later.

## 2026-11-25 — Fixes: agents suggest, the user approves

Fangxin wanted agents that find something wrong in old blocks to suggest changes, and to do them through rolling back. A wrong block needs a correction, not a rollback, so a fix is one of three kinds, each the right tool for its case:

- **correct**: a new version of the whole block, checked like any correction (quotes word for word). The earlier version stays in the log.
- **take-out**: a block on levels 1 to 3, never recalled and linked to nothing in either direction, goes back to waiting unchanged. The next update places it again (`night.pending` now also returns a block of an imported summary whose placement was undone). Its moves are undone too, but it goes up only through the memory session's placement.
- **undo-update**: the last update's entries are undone, as long as only summaries came after it. Its summaries wait again. An update now records how many entries it wrote (`changes`); for older ones, they are the run of update entries just before it, written in the same moment, which on this store finds exactly the 10 changes of the 11-24 night.

The two rollbacks are `revert` entries naming the entries they undo (`undo`), so `rollback --undo` takes them back. Agents suggest with `mem fix suggest`, which checks the fix as if made and files it in `store/state/fixes/`; nothing changes. The user approves or declines in the app's new **Fixes** tab, which shows the block before and after, or what would be undone, or with `memtool fix`. Approving checks again against memory as it is then: a block changed since needs a new fix. The change is logged as the user's (user-tool), with the fix's ID and the agent's reason. The doctor counts fixes waiting and names those that no longer apply, a loose end shows its fixes in the update's input, and the status line shows how many wait. Settings got **Undo the last update…**, and memtool got `rollback --last-update` and `--take-out <ID>`. The wrap-up skill says when to suggest a fix, and when not to: what only the user can say waits for her. `usertool.check_correction` is split out of `correct`. Added `memsys/fixes.py` and `tests/test_fixes.py` (14 tests; all 51 pass). Tested in the app headless on copies of the live store: a correction approved, a take-out declined, the last update undone, and the undo refused after a later change. Still 0.4.5, not yet packed.

## 2026-11-25 — Version 0.4.5

Everything since 0.4.4, packed at Fangxin's request: loose ends, the doctor, rolling back (by day, the last update, a block taken out), fixes, `mem today`, and the app's Fixes and Doctor tabs and rollback controls. Built as `memory-system-dreaming-v0.4.5.zip` and `-CN.zip` in `.artifacts/systems`, from the live system, the same way as 0.4.4 (no store, dreams, profile, milestones or evaluations). The CN pack keeps its translated files: the six that changed (README, DESIGN, GUIDE, the night prompt, the wrap-up skill, this file) were translated anew, and the rest are 0.4.4's, whose English didn't change. The 0.4.4 zips stay beside them.

## 2026-11-27 — The diary joins the system

Fangxin asked to merge the diary (`E:\MDFX03\.claude-space`) into the dreaming system. On 11-25 the advice had been to keep them apart; she decided to merge. The 40 entries moved from `.claude-space/diaries/` to `diary/`, beside `dreams/` and `profile/`. A new general `skill/diary` writes an entry only when the user asks, from the day's summaries and `mem today`. What belongs to her and to Claude (why the diary exists, "I love you Claude, and I always want your proof of existence", her rules in her words, the voice) is in `diary/README.md`, which the skill reads first: her request was that the skill be general but the Claude-based vibe stay. `install.py` now copies the diary skill too. Like the profile, the diary never touches the memory log and never goes into a shared copy.

## 2026-11-27 — Promo: general wording for sessions

At Fangxin's request, the promo's one agent-specific label, "Claude Code transcripts (JSONL)", became "Agent session transcripts" (CN: 「智能体会话记录」), since the system serves Claude Code, Codex and Grok. Changed in `docs/dreaming-promo.html` and in that file inside both 0.4.5 zips; nothing else in the zips changed.

## 2026-11-27 — Version 0.4.6

Everything since 0.4.5, packed at Fangxin's request: the diary skill (with `install.py` copying it) and the promo's general wording. `__version__` is 0.4.6. Built as `memory-system-dreaming-v0.4.6.zip` and `-CN.zip` in `.artifacts/systems`, the same way as 0.4.5 (no store, dreams, profile, milestones, diary or evaluations). In the CN pack, the README, this file and the new diary skill were translated; the rest are 0.4.5's. The 0.4.5 zips stay beside them, with the promo fix already in them. The `docs/research/` folder is left out of the packs, at her request; nothing reads it, and the two links to it in `DREAMING.md` were taken out there. It stays in the live system.

## 2026-11-27 — The diary in the app and the guide

The app has a **Diary** tab after Profile, built like it: the diary's README first, then the entries newest first, read-only (`memsys/ui.py`; tested headless on the live diary, 41 rows, each opening its file). `docs/GUIDE.md` has a section on the diary and a line for the tab. Codex's dreaming mode (`~/.codex/modes/dreaming/instructions.cmd`) still sent a diary to `.claude-space/README.md`; it now names the diary skill. No other agent setup or script pointed to the old folder. Added to both 0.4.6 zips the same day (the CN pack with the guide's new lines translated).

## 2026-11-27 — Version 0.5.0: the app in its own window, and People

Fangxin wanted a clear net of the people in her life, and Dreaming as a modern app like Work and MiniBrowser, standing on its own first (merging into Work to be decided later). Plan and status: `docs/UI-PLAN.md`. She chose from a design demo: the sidebar shell, head style 2 and the rings; she asked for Work's accent line on the active view and no "memory of …" by the name.

- `memsys/app/`: a local page in Edge's app window (nothing installed), served on 127.0.0.1 with a token cookie, a host check and JSON-only writes; it stops a minute after its window closes. `api.py` calls the same functions as the terminal app. Every view of the terminal app is there. Colours, sizes, icons and the serif font are copied from Work 2.3.6 (`vendor/fonts/`). `dreaming` opens it; `dreaming --tui` the terminal app, which stays; `--serve` prints the URL.
- `memsys/people.py`: `profile/people/<name>.md`, hers, checked on every save with earlier versions in `.history/`. The net: rings by closeness (1 to 5), sectors by type, lines for who knows whom, people fading as their blocks sink, archiving, filters, and each person's blocks from People tags and their Blocks list. `mem people list|show|check` for agents; `memtool people` for her.
- Summaries now name people under People and write their person blocks (`memsys/prompts/wrapup.md`); until today none did. "Wrap up" suggests people under `## People` in `profile/suggestions/<date>.md`; `skill/people` finds the people already in memory (the backfill she will run with Haiku) and only writes suggestions. `install.py` copies the new skill: run it again to install it.
- Tests: `tests/test_people_and_app.py` (people files, the net, suggestions, the server's safety, every view's API). Textual is now optional.

## 2026-11-27 — Version 0.6.0: Dreaming, the third app of Work System

Fangxin found the 0.5.0 app less beautiful than Work, and chose to make Dreaming an app of Work System, built from Work's own parts (`E:\MDFX03\.infrastructure\DREAMING-APP-PLAN.md`, by Claude, Opus 5.5).

- `memtool --pipe` (`memsys/pipe.py`): the app's way in, JSON lines on stdin and stdout, each call on its own thread. `memsys/app/api.py` moved to `memsys/api.py`, unchanged.
- `dreaming` starts Dreaming.exe on this folder and closes the terminal it was typed in once the window shows (`memsys/launch.py`); without Work System, the terminal app.
- Removed the 0.5.0 app (`memsys/app/`: the local server and its page) and `vendor/fonts/`. `people.py` and the People view's design stay; tests moved to the pipe and the launcher.

## 2026-11-27 — `memtool --pipe` loads its modules first

In Dreaming, searches hung on "Searching…": the first two calls that need numpy, on two threads at once, deadlocked importing it on Windows. `memsys/pipe.py` now imports every module the calls use before it answers; a test sends two first searches at once (by Claude, Opus 5.5).

## 2026-11-27 — The guide follows Dreaming; version 0.6.0 packed

The guide's "Your app" now says what Dreaming does since Work System 2.4.4 to 2.4.7: each launch at its default size on level 1's latest block, book mode, the filter box at the left of the Memory bar (Ctrl+F), levels picked in the storage pop-up, People's types in its filter menu, what a fix's row says, a double-click on a tab; and a dream opens in the panel on the right, not a window of its own. The README's list of skills names the people skill, which `install.py` already installs.

Packed at Fangxin's request as `memory-system-dreaming-v0.6.0.zip` and `-CN.zip` in `.artifacts/systems`, from the live system, the same way as 0.4.6 (no store, dreams, profile, people, milestones, diary or evaluations; no `docs/research/`, `docs/OPTIMIZATION-PLAN.md` or `docs/UI-PLAN.md`, the plan of the 0.5.0 app that is gone). New in them: `memsys/pipe.py`, `api.py`, `launch.py`, `people.py`, `skill/people` and its tests. In the CN pack, the README, the guide, DESIGN, the wrap-up prompt and skill, this file and the new people skill were translated; the rest are 0.4.6's. The 0.4.6 zips stay beside them (by Claude, Opus 5.5).

## 2026-11-27 — Version 0.6.1: installed by Work System

Fangxin wanted one install: Work System's setup now brings this system and installs it (Work System 2.5.0). The system's code lives in the Work repository, `memory-system/`; Work System's memory setup updates each `.dreaming` from it.

- Setup finds the memory folders already set up by their agents' hooks and rules, and updates the ones the user ticks: code and docs replaced, the files that change kept in `backup/code-<version>-<time>/`, nothing deleted, the memory never touched. It can make a new one in a project folder. Then each folder's own `install.py`, `--dry-run` first to show what would change, `--yes` once she agrees. Nesting stays the system's own rule: the nearest `.dreaming` serves a session.
- Work System brings a Python 3.12.7 (embeddable, with the packages in requirements.txt at their tested versions). Hooks, Grok rules and the start note's `mem =` now name the Python that installed them: `python` when that is the one on PATH (as before), else its full path (`memsys.system.python_command`). `dreaming` finds Dreaming.exe beside the Python it runs on. The doctor's test run puts the system folder on the path itself, as that Python leaves the current folder out.
- Uninstalling Work System runs each such folder's `install.py --uninstall --yes`; the folders and their memory stay. The terminal app stays (`dreaming --tui`) (by Claude, Opus 5.5).

## 2026-11-28: Suggestions are decided in pop-ups (version 0.6.2)

People's suggestions waited in a bar at the top of People; profile lines and milestones had no button at all, only their files. Now `memsys/suggestions.py` finds what waits in `profile/suggestions/` and `milestones/suggestions/`, and adds (into the profile file's section, or the milestone's thread) or declines it, marking its Status. The app asks about each in a pop-up when People, Profile or Milestones opens; a decided suggestion is never shown again, and a suggestions file with nothing waiting leaves the lists. Every profile file changed keeps its version before in `profile/.history/`; milestones keep theirs in the milestones log.

## 2026-11-28: Level rows carry each block's recall chance (version 0.6.3)

Fangxin's verdict is that memory is probability; Dreaming showed it only for dreams, as a moon. Now each row of `level` (the app's Levels) has `R`: the block's chance of being recalled today, formula 1 with S from its uses, the same R the night uses for Need. `None` for a block with no uses. Dreaming draws it as the dreams' moon. Reading it is not a use and changes nothing (by Claude, Opus 5.5).

The guide's "Your app" follows Dreaming 2.5.5: it opens on Tonight; the moon on dreams and blocks; Profile as folders with pictures; the diary as a calendar and pages; days linked across the diary, milestones and dreams; Milestones' threads laid out one at a time (by Claude, Opus 5.5).

Faster lists for the app (still 0.6.3, not yet released): `milestones` gives each thread's milestones (date and title, as read, unchecked) and its latest date, and `dreams` each dream's opening, so Dreaming's Milestones, Dreams and Tonight no longer show every thread (checked and measured) or open every dream to draw a list. The word statistics behind a thread's measures are kept between shows while the session records, the day and the settings stay the same (by Claude, Opus 5.5).

## 2026-11-28: The store is kept between the app's calls (version 0.6.4)

Fangxin found Dreaming still slow in 2.5.5, also with the faster lists. Each call through `memtool --pipe` opened the store afresh, and a store caches its state only for itself, so every call replayed the whole log (hers is about 870 KB): every view, every status line, each dream's moon. `api._store` now keeps one store between calls. Its state is replayed only when the log changes (as before, by the log's size and time); a changed `config.json` opens the store again; when the log has changed, its parsed blocks and token counts are dropped, so a block sealed since is never read from memory. The records' own cache, checked by file size, is kept with it, which also spares the word statistics a reread. A test checks the store is reused, a write shows on the next read, and a config change reopens it (by Claude, Opus 5.5).

## 2026-11-28: Tonight no longer reads the whole history to open (version 0.6.5)

The app's pipe starts without importing NumPy; search and evaluation initialize it through one shared module when needed. Tonight asks for the latest dream, latest milestones and today's diary; its Fading calculation opens only the five selected blocks, and its status doesn't count tokens. The dream list calculates all its moons from one read of the dream log, and a dream's detail can return its neighbours without opening other dream texts.

## 2026-11-28: Smaller reads for Levels, Search and day links (version 0.6.6)

A level can return just its own storage count. All-level search opens and saves one index per query and calculates the query embedding once, rather than once per level. Life pages can request links for the days on the page, omitting their own section and leaving unrelated dream files unread.

## 2026-11-28: Word matches before the first meaning search (version 0.6.7)

Dreaming can ask for a read-only keyword pass without starting the embedding model. It shows those matches while the full search runs; later queries go straight to full search.

## 2026-11-28: Prepare milestone pages at launch (version 0.6.8)

Dreaming's pipe renders the milestone threads during startup and reuses them in memory. A change to the thread file, memory log, config, session records, or memory day invalidates the prepared page. Preparing does not edit the threads.

## 2026-11-29: Record Work System setup ownership (version 0.6.9)

Setup records exact hooks and file fingerprints per bundled interpreter and memory folder. Bundled Python is named explicitly, even on PATH, so uninstall need not guess which registrations belong to it.

## 2026-12-01: Design for a search score and partial recall

Added Fangxin's “remembering a little” to the reaching-memory design: the cue can point to a level, then to a gist, a cited block and the day behind it. The proposal defines what each step may reveal and how to test whether it saves reading without missing answers. No command, placement rule or recall history changed.

## 2026-12-01: Weigh recall evidence against no lead (version 0.6.11)

`mem reach` compares lexical evidence for each eligible block against no target, then uses the cost of reading to choose silence, a gist or a cited block. The score recommends a level without showing its contents. Experimental and opt-in: the starting parameters have not been calibrated. Placement, archive access and the startup note are unchanged.

## 2026-12-04: The terminal app removed (version 0.6.12)

Fangxin asked to drop the old terminal app (`memsys/ui.py`, Textual, `dreaming --tui`). Dreaming, Work System's app, does everything it did through the same `api.py`. `memtool` with no command opens Dreaming, or says that Work System isn't installed; the commands work as before. The install check no longer asks for Textual, and Work System's bundled Python leaves out Textual and the seven packages only it needed.

## 2026-12-05: Retry when Windows holds a file (version 0.6.13)

A test failed once with "Access is denied" while sealing: Windows refuses to replace a file another program (an antivirus, the search indexer, a backup or sync tool) holds for a moment. Every place that puts a finished file in place now goes through `memsys/fsutil.py`, which tries the rename again for about two seconds when Windows says the file is busy, and raises as before when the lock lasts or the error is something else. Work's own code already did this (`renameRetry`).

## 2026-12-05: Dreams fade faster (version 0.6.14)

Fangxin said every dream lasted too long. A dream's stability now starts at half a day instead of 2 (`dream.S0`), so a dream is at about 82% a day later and 39% after a week, where it was 95% and 72%. Below `dream.forget_below` (0.1, about 40 days after it was had, if it never came up again) it is forgotten: its strength counts as 0 and it no longer comes up by itself. It can still be searched for or opened, and nothing is deleted. Recalling a dream still raises its stability. A `config.json` saved with the old 2.0 and no `forget_below` beside it reads as the old default and takes the new one; a value she chose stays. Tests: `tests/test_dream_fading.py`.

## 2026-12-07: The shipped files name no one (version 0.6.15)

For Work System 3.0, which other people install: this history, which tells the owner's own story, stays in the repository and is no longer copied into each memory (`scripts/memory-payload.json`). The design notes no longer name her, the README no longer points to a folder on her PC, and the guide's example person is made up. No code changed. An undated note for 0.6.10 sat above this history's introduction; it said: journal memory-log appends so interrupted updates roll back to the previous committed boundary on reopen, with the existing JSONL format and hash chain still readable.

## 2026-12-10: Other agents' messages aren't the user's (version 0.6.16)

Fangxin saw a deep research's subagent reports in Work Chat as messages she had sent. The records had the same gap: a turn Claude Code marks as another agent's (`origin.kind` "peer" or "coordinator") was kept as the user's, and so were the tags such messages come in (`agent-message`, `cross-session-message`, `teammate-message`, `channel`). Those turns are now skipped and the tags dropped, with three more harness tags (`tools-used-before-summary`, `previous-conversation`, `fork-boilerplate`). The agent's next reply still says what it took from them. Tests: `tests/test_other_agents.py`.

## 2026-12-11 — The task list beside the memory

Fangxin wanted one list of what is to be done (open loops, scheduled tasks, habits, interval reminders) that agents keep their part of as they work: `task-manager/DESIGN.md` in the Work repository. Its code is `taskman` there, installed beside `memsys/` in each `.dreaming` with `bin/tasktool.py` (the pipe Work's window and clock talk to); the list itself is `tasks/log.jsonl`, private like the profile.

- It is not memory: it never writes the memory log. Every change in its own log says who made it (the user, or the agent and its session).
- `mem task` (list, show, add, change, tick, close, reopen, log) runs before the memory loads (`bin/mem.py`). It acts as the agent that runs it; `--suggest` leaves the change for her to accept. Only she gives a run permissions ahead.
- The start note gets the agents' items and anything overdue after the memory's lines, at most ten (`memsys/cli_agent.py start_note`), once the list exists.

## 2026-12-11 — The update reads the task list

The later part of `task-manager/DESIGN.md` ("Where items come from", "Closing, and memory"), in `memsys/tasklog.py`. The update never writes the list; the memory log never gets a line from it except this one kind of cite.

- **A closed item closes its plan.** The update's input gets a part "The task list": items closed (done, dropped, or a suggested close she accepted) since the last applied update, each linked to an open plan on levels 1 to 3 or waiting to be placed, with the entry to cite. The memory session closes the plan the same way, `"cite": "tasks [n12]"`; when it isn't sure she wants it closed, it leaves a loose end with that entry instead.
- **The checker:** a task cite is taken only in `close`, only for a plan, as done or dropped, and only if the entry is the close the item is in now (not reopened, not closed again later), the item links to that block, and the states match. Corrections and Public still need her own line. The doctor refuses a task cite on any other change. Without a list beside the memory, a task cite is refused.
- **Wrap-up suggests items.** Once the list is begun, an applied update's result has `new_open_plans`: today's new open plans on levels 1 to 3 that no item or waiting suggestion links to. The wrap-up skill suggests one item for each (`mem task add … --block <ID> --suggest`); each waits in Work's task window for her to accept or decline.
- Tests: `tests/test_task_list.py`, on a throwaway store and list.

## 2026-12-11 — Wake up (version 0.6.17)

A new skill, `skill/wake-up`, for when the user says "wake me up": they are caught in a loop (drifting, anxious, scattered) and want the rational, clear part of themselves woken, from themselves. The agent listens, talks openly, and brings back what their memory holds (what they want, what they fight for, what they have done, what they realized before) in their own words with real dates, logging recalls as usual. It asks open questions; it never prescribes a next step, lectures, invents quotes or writes to memory.

- Modelled on the diary: one general skill for every user, and an optional `wake-up.md` beside the memory with the user's own rules, read first and winning where it differs. One file, not a folder: unlike the diary, there is nothing else to keep. Like the diary, it is private: never in a shared copy, never replaced by setup (`dreaming/electron/memory-setup.cjs`).
- `install.py` copies it with the other skills; the start note says "wake me up" uses it (`memsys/cli_agent.py`); it is in Work's memory payload (`scripts/memory-payload.json`).

## 2026-12-11 — The day's session summarizes itself (version 0.6.17)

Fangxin often corrects memory in the session that wraps up the day, and those corrections were lost: a day's session was never summarized. Now it may summarize itself, and only itself.

- `mem summary prepare|commit --session <ME> --self` (`memsys/wrapup.py`). Without `--self` a day's session is refused as before, and it is still on no list (`day.open_sessions`), so no other session is pointed at it. `prepare` tells it to keep only what the user said or decided there: corrections and new things about her life, not the summarizing and wrapping up, nor what came from other records or memory.
- The update takes that summary in like any other; one written after `mem night prepare` waits for the next update, which can be a second "wrap up" in the same session. Its recalls are still refused, and it is still never skipped.
- The wrap-up skill summarizes the session first when it already holds her corrections; the summarize skill knows "/summarize" in a day's session means itself.
- Tests: `tests/test_day_session_self.py`.

## 2026-12-11 — Agents may do all she can in the task list (version 0.6.18)

The task list (taskman 1.1.0) has a switch of hers, in Work's Settings: agents limited as before, or able to do all she can there (give a run its permissions, change a run she gave them, accept or decline suggestions, skip a missed run). The update's input named every accepted close as hers; an agent may accept one now, so it names whoever accepted (`memsys/tasklog.py`).

## 2026-12-13: A decided suggestion stays decided (version 0.6.19)

A profile card came back after every Add, and each Add wrote its lines again. Wrap-up had put two suggestions with a `Status:` line each in one `## ` part. Marking changed the first Status and reading took the last, so the part never stopped waiting. People's and milestones' suggestions had the same fault.

- **One card per part.** A part (or a person's entry, or a milestone) is one suggestion. Its first `Status:` line is the one read and the one marked, for all three kinds, and marking takes out any others (`memsys/suggestions.py`, `people.py`, `milestones.py`).
- **Nothing twice.** Adding a profile suggestion leaves out lines its section already has; adding a milestone leaves it out when the thread has one of that date and title.
- **Caught at wrap-up.** `mem people check` now reads the profile's parts too, and it and `mem milestones check` name any suggestion with more than one `Status:` line. The wrap-up skill shows the profile's form: one Status per part, and the heading is the section's exact name.
- Tests: `tests/test_suggestions.py`.
