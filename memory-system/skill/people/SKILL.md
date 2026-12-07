---
name: people
description: Use when the user asks to find the people in their memory ("fill in my people", "backfill the people", "who is in my memory"), or asks about their People view. Reads the memory and writes suggestions for the user's people files in profile/people/; never writes those files or changes a block.
---

# People

The user's people are files in `profile/people/` of the memory folder (the folder holding `bin/mem.py`, named after "mem =" in this session's start note), one per person, drawn as a net in the app's **People** view. They are the user's, like the profile: an agent reads them (`mem people list`, `mem people show <name>`) and suggests; only the user adds, changes or archives. They never touch the memory.

## Finding the people already in memory (the backfill)

1. Read the memory: `mem read 1`, `mem read 2`, `mem read 3`, then level 4 by page (`mem search 4 <query>` for names and words like friend, mum, classmate, teacher, she, he). Levels 5 and 6 the same way if the user wants them. Level 7, the archive, only when the user asks (`--user-asked`).
2. List every person in the user's life the blocks name or describe: family, friends, partners, classmates, teachers, colleagues, people online. Not public figures, authors or characters, and not agents. One person may appear under several descriptions ("the documentary friend", a name, a nickname): put them together when the blocks clearly mean the same person, and say so in Why when you're not sure.
3. For each, gather the block IDs about them.
4. `mem people list` first: someone who already has a file gets an `Action: blocks` entry, not a new one.

Write everything to one file, `profile/suggestions/people-backfill-<YYYY-MM-DD>.md`:

```
# People found in memory <YYYY-MM-DD>

## People

### <name as the user calls them; a short description if no name, like Documentary Friend>
Status: suggested
Action: new
Type: friend · Closeness: 3
Gender: unknown · Trans: unknown · Orientation: unknown
Also: <other names and descriptions the blocks use>
Blocks: <block IDs, comma>
Why: <one line: who they are to the user, from the blocks>
```

- Type: partner, family, friend, classmate, teacher, colleague, online or other.
- Closeness 1 (closest) to 5 (far): your guess from how the user speaks of them; she will correct it. Say in Why what it rests on.
- Gender, Trans and Orientation: only what the user said or the blocks state; otherwise `unknown`. Never guess them from a name.
- `Knows: <name> (how)` only when a block says two people know each other.
- Every block ID must exist. Run `mem people check` and fix what it names.

Never write a file in `profile/people/`, never change a block, and don't run `memtool`. Tell the user how many people you found, list them in a line each, and say they wait in the app's People view, where she adds or declines each one.

<!-- memsys people skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
