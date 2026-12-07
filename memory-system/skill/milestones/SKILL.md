---
name: milestones
description: Use when the user asks about their milestones or threads ("read my milestones", "how far has this thread come", "add this as a milestone", "make a thread for X"), or agrees to a milestone that "wrap up" suggested. Milestones are the turning points on the long lines of the user's life, built from memory blocks; never read them otherwise, and never at the start of a session.
---

# Milestones

Milestones are the user's: the turning points on the threads of their life, each tied to the memory blocks it grew out of. They sit in `milestones/` of the memory folder (the folder holding `bin/mem.py`, named after "mem =" in this session's start note), one file per thread. `docs/MILESTONES.md` there is their design. They read memory and never change it.

Read them only when the user asks, or to add a suggestion they agreed to. Never at the start of a session, or to help with other work.

`mem` is the command after "mem =" in the start note.

## A reading

`mem milestones list`, then `mem milestones show <thread>` for the threads the question needs. Each milestone shows its measures: recalls (and on how many days), the road (first step to the milestone), the afterlife (milestone to the latest recall), words still in use, depth (the level of each step) and pace (days since the one before). Answer from them in plain words. They are numbers, not a verdict: don't add them into a score or judge the user by them. Open a step with `mem show <ID>` when its words matter.

## Adding or changing

Only what the user asks for, or agrees to when it was suggested.

- A new thread: `mem milestones new "<name>" --about "<a line>" --by <your name>`.
- A milestone goes into its thread file, in date order:

  ```
  ## YYYY-MM-DD — <what changed, in a few words>
  Steps: <block ID>, <block ID>, …
  <what changed, in a line or two, with the user's words in 「…」>
  ```

  The date is the turning point's own, usually the last step's. Steps are memory block IDs, on any level. Every 「…」 must be found word for word in a step. Your reading of the user doesn't go in; what changed is said in their words, or plainly.
- After any edit, `mem milestones check --by <your name>`: it logs the change, keeps the version, and says what doesn't hold. Fix what it refuses.
- When the user agrees to a suggestion in `milestones/suggestions/<date>.md`, add it to its thread (making the thread if it is new), and set the suggestion's `Status:` to added; the ones they turn down, to declined.

Never delete a milestone or a thread, and don't take one out by editing: deleting is the user's alone. If they want one gone, tell them how: in the app, Milestones, choose the thread, **Delete…**; or `memtool milestones delete <thread> [--milestone "YYYY-MM-DD — title"]`. It removes it from every kept version too, for good.

<!-- memsys milestones skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
