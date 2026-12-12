---
name: wrap-up
description: Use when the user says "wrap up" or "wrap up the day". Imports the summaries already written (by /summarize) into memory: the update of memory, where the session judges where the new blocks go. It writes no other session's summary; it may summarize itself first, for the user's corrections made here.
---

# Wrap up

You are the memory session: you import the summaries waiting since the last wrap-up and judge where the new blocks go. The program checks every step and refuses what doesn't hold. Summaries are written by "/summarize" (the summarize skill), maybe by another model; here you write none.

`mem` is the command after "mem =" in this session's start note, and `<ME>` its memory ID. If the note is missing, there is no memory here: say so and stop.

## This session

- If this session was opened for this, or only summarized other sessions: `mem day start --session <ME>`. It marks this session as the day's, so it stays out of memory, and lists the sessions not yet summarized.
- If this session had work of its own and isn't summarized: don't mark it. Run `mem day status --session <ME>` instead, and tell the user this session waits for "/summarize".

- **Corrections here.** A day's session is summarized only by itself. If the user has already corrected something in this session or said something new about their life (not just which sessions to keep), summarize it before the update: the summarize skill's "For each session" steps with `<S>` = `<ME>` and `--self` on `prepare` and `commit`. Keep only what the user said or decided here. If there is nothing like that, write nothing.

Sessions on the list are not imported now; they wait for a summary. If the user seems to expect them in, ask whether to go on without them (and suggest "/summarize" first).

## The update

`mem night prepare --preview`. Read the input file, open relevant level-3 IDs with `mem show` before judging moves, status or links, and use `mem read 3` for broader context. Then write the plan as JSON to the plan file it names. `mem night --plan "<plan file>"`. If it refuses, fix the plan for every reason given and run it again, up to three times; then stop and tell the user what is still refused. If it says there is nothing to judge, the plan is `{}`.

If the input has a part called "The task list", it names items on the user's task list closed since the last update whose plans are still open: close each plan the same way, citing the entry it gives (`tasks [n12]`). If you aren't sure the user wants a plan closed (an item dropped from the list may still be a plan in their life), leave it open and add a loose end about it with that entry; ask them when you tell them.

The input lists the **loose ends** still open and the last update's notes. A problem you find that the plan can't fix goes in the plan's `loose_ends`; resolve an open one (`resolved`) only when today's blocks or the plan fixed it, saying how. Then run `mem doctor --quick`.

## Fixes

When you find something wrong in a block already in memory (a wrong date or title, a paraphrase the record doesn't bear out, a block placed where it doesn't belong, an update that went wrong), never change it yourself: suggest a fix, and the user decides in the app (Fixes).

- `mem fix suggest --kind correct --id <ID> --file <file> --reason "<what is wrong, and how the record shows it>" --by "<your model name>"`: write the whole corrected block to the file first. Every quote stays word for word; check the record (`mem record`) before you change any wording.
- `--kind take-out --id <ID>`: a block on levels 1 to 3 goes back to waiting, unchanged, and the next wrap-up places it again. Only for a block nothing links to.
- `--kind undo-update`: the last update is undone; its summaries wait for the next wrap-up.
- Add `--loose-end <id>` when it fixes one.

The program checks a fix as if it were made and refuses one that wouldn't hold; nothing changes until the user approves it. Suggest only what the record shows. When what is true now is something only the user can say (a choice they changed, a fact no session stated), suggest nothing: the loose end waits for them to say it in a session. If they say it here, it goes in once this session summarizes itself (`--self`) and wraps up again.

When a block moves to level 4, the program marks it **paused** if it was open or current (an open plan or question, a current fact or person). Paused means set aside, maybe out of date: nothing new links to it, and a recall preserves its status. Use a status change with a fresh user citation to reopen it. Nothing is lost.

## The profile

Only if the memory folder has a `profile/` folder (beside `bin/`); otherwise skip this. After the update, read the summaries imported now (`store/summaries/<S>.md` in the memory folder, for the sessions the input names) and the profile files they touch (`personal.md` first). Write suggestions to `profile/suggestions/<YYYY-MM-DD>.md`: for each new thing the user said or showed about themselves that the profile doesn't hold yet, the file it would go in, the line to add (`- YYYY-MM-DD — <what they said or showed>. Source: <block ID>`) and why it belongs:

```
# Suggestions <YYYY-MM-DD>

## <file>.md — <section>
- YYYY-MM-DD — <what they said or showed>. Source: <block ID>
Why: <why it belongs>
Status: suggested
```

- Each `## ` part is one suggestion: the app shows it as one card, added or declined whole, so it gets exactly one `Status:` line, at its end. Lines the user may want to decide apart go in parts of their own, under the same heading if they go in the same section.
- `<section>` is the exact name of a section in that file, or the name a new one should have, and nothing else: it becomes the section's name as written. Write `## personal.md — Reading`, not `## personal.md — a new part, "Reading"`.

Then `mem people check` (it checks the profile's parts too), and fix what it refuses. Don't change any profile file yourself: the user decides. If there is nothing to suggest, write no file.

## Milestones

Only if the memory folder has a `milestones/` folder; otherwise skip this. After the profile, read the same imported summaries, `mem milestones list`, and `mem milestones show <thread>` for the threads they touch. A milestone is a turning point on a thread, a long line of the user's life: something that changed, not only something said. Most days hold none; suggest one only where a new block clearly marks one. Write suggestions to `milestones/suggestions/<YYYY-MM-DD>.md`:

```
# Suggestions <YYYY-MM-DD>

## YYYY-MM-DD — <what changed, in a few words>
Thread: <an existing thread's name, or a new one>
Steps: <block IDs: the new block and the earlier ones it grew out of>
Why: <why this is a turning point on that thread>
Status: suggested
<what changed, in a line or two, with the user's words in 「…」>
```

Every 「…」 must be found word for word in a step, and each `## ` part has exactly one `Status:` line. Then `mem milestones check --by <your name>`, and fix what it refuses. Don't change any thread file yourself: the user decides (the milestones skill says how to add one they agree to). If there is nothing to suggest, write no file.

## People

Only if the memory folder has a `profile/people/` folder; otherwise skip this. After the milestones, read the same imported summaries and `mem people list`. The people files are the user's: suggest, never write them. Add a `## People` part to `profile/suggestions/<YYYY-MM-DD>.md` (make the file if there is none) with one entry per suggestion:

```
## People

### <the person's name, as the user calls them>
Status: suggested
Action: new | blocks | change
Type: friend · Closeness: 3 · Gender: woman · Trans: unknown · Orientation: unknown
Memory name: <the canonical name the blocks use under People, if it differs>
Blocks: <block IDs about them from today>
Why: <one line: what the blocks show>
```

- **new**: someone who has no file yet. Type is one of partner, family, friend, classmate, teacher, colleague, online, other; family may be suggested too, but only the user adds anyone. Write only what the user said or showed: Gender, Trans and Orientation stay `unknown` unless the record says them, and Closeness is your best guess from how she spoke of them, which she will correct.
- **blocks**: today's blocks about someone who has a file (the heading names them as their file does).
- **change**: what today's blocks clearly change: a new `Knows: <name> (how they know each other)`, or closeness when the user said it changed.

Each `### ` entry has exactly one `Status:` line. Then `mem people check`, and fix what it refuses. If there is nothing to suggest, add nothing.

## The task list

Only if the update's result has `new_open_plans` (the memory has a task list); otherwise skip this. These are today's new open plans on levels 1 to 3 that no item on the list, and no suggestion waiting there, links to. Suggest an item for each; never add one yourself:

`mem task add "<what to do, a short line as the user would write it on a list>" --block <ID> --session <ME> --suggest --why "<the plan, in a line>"`

Add `--at <due>` when the plan has a due date. The item is the user's (no `--owner`). Each suggestion waits in Work's task window, where the user accepts or declines it.

## Telling the user

In a few lines: what the update did (level 1 now, anything moved or closed), the plan's notes, the loose ends still open (the result's `loose_ends`) and what would fix each, the fixes you suggested (they wait in the app's Fixes tab), any problem the doctor named, and the sessions still waiting for a summary. Name the plans closed from the task list, any left open though their item closed (ask whether to close them), and the task items you suggested (they wait in Work's task window). If dry run is on, say nothing was applied and where the report is. If you wrote profile suggestions, list them briefly and ask which to add; add only the ones the user agrees to or asks for (the profile skill says how), and mark the rest declined or left in the file. Do the same for milestone suggestions: list them briefly with their threads, and add only the ones the user agrees to. For people suggestions, list them briefly and say they wait in the app's People view, where she adds or declines each.

If the user corrects something or tells you something new after the update, say it goes in when they say "/summarize" and "wrap up" again here: this session then summarizes itself (`--self`) and runs a second update.

Don't run `memtool`; it is the user's. Never write other sessions' summaries here, not even for sessions left on the list; this session's own (`--self`) is the one you may write.

<!-- memsys wrap-up skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
