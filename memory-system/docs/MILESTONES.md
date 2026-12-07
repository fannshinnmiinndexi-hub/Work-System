# Milestones

Memory keeps what happened, one block at a time. Milestones say what it added up to: the turning points on the long lines of the user's life. They are built from memory blocks and never change memory. After years, they are what is left that means something.

## What they are

- **A thread** is one ongoing line of the user's life: "learning the guzheng", "finding work I love", "living abroad". Wider than a topic, narrower than an area; it runs for months or years. Thread names are free, not a fixed list like the areas.
- **A milestone** is a turning point on a thread: what changed, said in a few lines, with the memory blocks it grew out of as its steps. It holds no record lines of its own. The milestones of a thread, in date order, make its chain: each one comes after the one before.

## Where they live

`milestones/`, beside the store, like `profile/` and `dreams/`.

- `<thread>.md`: one file per thread, its milestones oldest first.
- `suggestions/<date>.md`: milestones "wrap up" suggests, in the same form.
- `log.jsonl`: every change to a thread file, who made it and why, with the file's hash before and after.
- `history/<hash>.md`: every earlier version of a thread file, so an edit never loses the old one. Only a delete takes something out of them.

Like the store, dreams and the profile, milestones never go into a copy of the system you share.

## The form

```
# Learning the guzheng

What this thread is about, in a line or two (optional).

## 2026-12-20 — First piece played through
Steps: 20261117-3f2a.1, 20261206-8b1e.3, 20261220-c47d.2
After a month of weekend practice she played a whole piece without stopping. 「我终于弹完了一整首」.
```

- The heading's date is the turning point's own date, usually the last step's.
- `Steps:` lists memory block IDs, one or more. An ID stays the same when a block sinks or is recalled, so a step can be on any level, the archive included. Pointing at a block is not a use: it doesn't change its fading.
- Quotes are marked 「…」 as in memory, and each must be found word for word in one of the steps.

## Who writes them

They are the user's. An agent reads them only when the user asks ("read my milestones", "how far has this thread come"), never at the start of a session and never to help with other work.

- **Suggesting:** after the update, "wrap up" reads the summaries just imported and the thread files, and writes to `suggestions/<date>.md` a milestone only where a new block marks a real turning point on a thread, with its steps and why. Calling something a turning point is an agent's view, so nothing goes in until the user agrees.
- **Adding:** a milestone the user agrees to, or asks for, goes into its thread file, and the suggestion is marked added or declined.
- **Editing:** the user can edit any thread file in the app (Milestones tab). The program checks every save: the form, every step a real block, every quote found in a step. A save that doesn't hold is refused; one that does is logged, and the old version kept in `history/`.
- **Deleting:** the user's alone, like a dream: in the app (Milestones, **Delete…**, then what to delete) or `memtool milestones delete <thread> [--milestone 'YYYY-MM-DD — title']`. It asks first. A deleted milestone is taken out of its thread and out of every kept version of it, so editing can't bring it back; a deleted thread goes with all its versions. The log keeps only that something was deleted, the date of a milestone or the file's name, and the reason if one was given: never its text. Memory is untouched: the blocks it pointed at stay as they were. Agents can't delete; `mem milestones` has no delete.

When the user asks for a milestone and remembers only a few words from a step, `mem reach` can help locate its underlying memory block on levels 2 through 6. Open a promising gist with `mem show ID` to check the wording. For a step already listed in the thread, use its recorded block ID directly. The thread file itself supplies the milestone date and the relationship among its steps.

## Measures

Shown beside each milestone, counted by the program from the memory log. They are numbers, never added into one score: the judging is the user's.

- **Recalls:** how often the user came back to its steps, and on how many separate days. Recalls spread over months mean more than many on one day, as in the spacing effect (formula 2).
- **The road:** from the first step to the milestone: how long the change took.
- **The afterlife:** from the milestone to the latest recall of any step: how long it stayed alive.
- **Words still in use:** formula 6 over the steps' quotes: how much of their distinctive weight the user still says in their last 30 active days.
- **Depth:** the level each step is on now. All on 1 to 3 means fresh; sunk to 5 and 6 means settled into the past.
- **Pace:** the days since the previous milestone on the thread.

A sealed step shows only that it is sealed; its text, words and uses stay out of the measures.
