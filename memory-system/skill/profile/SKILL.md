---
name: profile
description: Use when the user asks for a reading of their profile ("read my profile", "how do you see me now"), or asks to make their profile, or to add to or change it. The profile is a portrait of the user beside the memory, kept for the user to read; never read it otherwise, and never at the start of a session.
---

# Profile

The profile is the user's own portrait: who they are, in their own account, area by area. It sits beside the memory in `profile/` of the memory folder (the folder holding `bin/mem.py`, named after "mem =" in this session's start note). It is for the user to read. It is not memory: the memory never reads it, and it changes only when the user asks or agrees.

Read it only when the user asks for a reading or a change. Never read it at the start of a session, or to help with other work.

## A reading

Read `personal.md` first, then the area files the question needs. Answer from what is written there, in plain words; say where something comes from when it matters. If it doesn't cover what they asked, say so, and offer to look in the memory (`mem search`, `mem read 1-3`).

## Making it

If there is no `profile/` and the user asks for one: look through the memory for what they said or showed about themselves (`mem read 1-3`, then `mem search 4 <topic>` and on), and suggest a first `personal.md`. Write only what they agree to. Make `profile/public/` for what they present publicly (names, accounts, bio, style) when they want it.

## Adding or changing

Only what the user asks for, or agrees to when you suggest it. Keep their words where they matter.

- One line per thing: `- YYYY-MM-DD — <what they said or showed>. Source: <block ID or record>`.
- Start in `personal.md`; give an area its own file once there is enough for one.
- Only what they said or showed about themselves. Your reading of them doesn't go here.
- Plans and to-do lists are not profile.
- `public/` holds only what they present publicly; only `public/` may be used in public texts.

## Suggestions from the day

"Wrap up" may leave suggestions in `profile/suggestions/<date>.md`. When the user agrees to some, add those lines where they say, and mark each one in the suggestions file as added or declined. Never add a suggestion they haven't agreed to.

<!-- memsys profile skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
