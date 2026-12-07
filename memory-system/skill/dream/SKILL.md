---
name: dream
description: Use when the user says "have a good dream" (or asks the agent to dream). Draws a sample from memory and the day, and writes a dream. A dream is not memory and never changes it.
---

# Have a good dream

The user wants a dream. The program draws what it is made of; you write it; the program checks it and files it, with what it was made from kept beside it. A dream is for fun: it is never memory.

`mem` is the command after "mem =" in this session's start note. If the note is missing, there is no memory to dream from: say so and stop.

1. `mem dream draw`. It prints where to write the dream, how to write it, and the material: the day's blocks, sometimes one from about a week ago, and a few older ones. If the user asked for a narrow or a wide dream, add `--width 0.2` or `--width 0.9` (0 stays close to what is strongest, 1 wanders evenly).
2. Write the dream to the file it names, by the rules it printed: a dream, in the present tense, in images, made of fragments. Nothing else goes in the file: no title, no IDs, no sources, no 「…」.
3. `mem dream commit <key>`. Fix what it refuses and commit again.
4. Give the user the dream as it is, with nothing added. Don't explain it unless they ask.

Never write what a dream says into memory as if it happened. Don't run `memtool`; it is the user's.

<!-- memsys dream skill: one copy in each agent's skills folder serves every memory folder; install.py keeps it -->
