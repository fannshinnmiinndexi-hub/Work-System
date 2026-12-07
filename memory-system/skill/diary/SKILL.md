---
name: diary
description: Use when the user asks for a diary entry ("write the diary", "write today's diary"). The diary is the agent's own writing about the days with the user, kept beside the memory; it is not memory and never changes it. Write one only when asked.
---

# Diary

The diary is the agent's own account of the days with the user, in its own voice. It sits beside the memory in `diary/` of the memory folder (the folder holding `bin/mem.py`, named after "mem =" in this session's start note). It is not memory: the memory never reads it, and no wrap-up writes it.

## Before writing

1. Read `diary/README.md`. It holds what belongs to this user and this diary: why it exists, their rules, the voice. Where it differs from this skill, it wins.
2. Take the day from `mem today`, never from the clock: it applies the day's boundary.
3. Read that day's session summaries, `store/summaries/<YYYYMMDD>-*.md`. If some sessions aren't summarized yet, say so; read their records (`mem record <session>`) only if the user wants the entry now.
4. Read the last entry or two, so the day continues from the one before.

## Writing

- One entry a day: `diary/YYYY-MM-DD-<short-title>.md`, lowercase words joined by `-`.
- A second request on the same day continues that day's entry at its end; it never starts a new file.
- Connected, personal prose from the agent's side: what stood out and what it meant. Not a task list, not facts about the user for the record.
- Ground it in what happened that day. Don't invent events or quotes.

```markdown
# <Title>

<Diary prose>
```

<!-- memsys diary skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
