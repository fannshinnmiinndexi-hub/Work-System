---
name: summarize
description: Use when the user says "/summarize" or "summarize", for this session, for the day ("summarize the day") or for certain sessions ("summarize the guzheng session", "everything except this morning's"). Writes the memory summaries from the sessions' records, checked word for word by the memory program. It writes summaries only; "wrap up" imports them into memory later.
---

# Summarize

Write summary blocks; the program checks them and refuses anything that doesn't hold. Summaries wait until the user says "wrap up", which imports them into memory (the wrap-up skill), maybe in another session with another model. Never run `mem night` here.

`mem` is the command after "mem =" in this session's start note, and `<ME>` its memory ID. Each folder with a `.dreaming` has a memory of its own; the note names the one serving this session, so use that command and no other. If the note is missing, there is no memory here: say so and stop.

## Which sessions

- **This session**: "/summarize" said in a session that had work of its own before it, or "summarize this session". Write its summary as under "For each session", with `<S>` = `<ME>`. Done.
- **This day's session itself**: "/summarize" or "summarize this session" in a session already marked as the day's (you ran `mem day start` here). Write its summary as under "For each session", with `<S>` = `<ME>` and `--self` added to `prepare` and `commit`. `prepare` prints what to keep: only what the user said or decided here (corrections to memory, new things about their life), never the summarizing or wrapping up, nor what came from other sessions' records or memory. Only a day's session summarizes itself: no list names another one, and never summarize one with another's ID. If nothing here is worth keeping, write nothing; it is never skipped.
- **The day's sessions**: "summarize the day", or "/summarize" as the first thing asked in a session opened for it. Start with `mem day start --session <ME>`. It marks this session as the day's (it stays out of memory) and lists every session not yet summarized: its ID, when it started, its size and its first line.
  - Nothing more said: every session on the list.
  - **Only some** ("only the guzheng one", "just this morning's", by ID): those, and leave the rest alone. Don't skip them: they stay on the list for later.
  - **All but some** ("except the one about taxes"): the rest; leave those alone in the same way.
  - **"Skip X"** or "X isn't worth keeping": `mem day skip --of <X> --reason "the user said so"`. Skipped entries are never read again.
  - Sessions named by what they were about or when: match them by the first lines and start times. If two could fit, or none does, ask before writing anything.
  - **Sessions outside the project** ("summarize the sessions in .sandbox today"): work out the folder's full path (ask if unsure), then `mem day add --dir "<folder>" [--date YYYY-MM-DD]`. It brings in the sessions opened in that folder or below it on that day; a folder another memory serves is left to that memory.
  - If `day start` says the day is too long for one context, it lists batches. Give each batch to a subagent, one at a time (if you can't start subagents, do the batches yourself, one after another), with the "For each session" steps, the `mem` command and the session IDs, and wait for each to finish. Otherwise do them yourself, oldest first.
  - Then `mem day status --session <ME>`: the sessions left should be only the ones the user left out.

## For each session

For session `<S>`:
- `mem summary prepare --session <S>`. It prints the new entries' range, the next block ID, where to write the draft, and the rules for blocks. Read the new entries: `mem record <S> --from <first new entry> --to <last new entry> --fold-tools`. Expand relevant tool runs with `mem record <S> --from <first> --to <last>` before citing them.
- For another session: you weren't in that conversation. Write only what the record shows; when it is unclear what was meant, leave it out rather than guess.
- One block per thing worth keeping, in the form and by the rules `prepare` printed. Keep the private and intimate too (identity, body, sex, health): never leave something out because it is personal. The memory is the user's alone, and they can seal any block.
- A fork (the list says "fork of …") starts with the same entries as the session it came from. That part is written once, under that session; `prepare` starts the fork where it splits off.
- `mem summary check --session <S>`. Fix everything it refuses, and check again. Never change a quote to make it pass unless the record really says it that way.
- `mem summary commit --session <S> --writer "<your model name>"` (with `--self` for this day's session itself).
- If nothing in another session is worth keeping: `mem day skip --of <S> --reason "<why, in a few words>"`. A session that recalled memories can't be skipped; summarize it, even if only its recalls go in.
- A session still open elsewhere is summarized as far as it goes now; the rest waits for the next time.

## Telling the user

In a line or two per session: what was kept (block titles), which were skipped, which left for later, and anything the check flagged. Then say the summaries wait for "wrap up".

Don't run `memtool`; it is the user's. Recalled memories are copied in by the program; don't write them yourself.

<!-- memsys summarize skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
