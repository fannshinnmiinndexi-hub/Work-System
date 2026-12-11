# Task manager design

One list of what is to be done: open loops, scheduled tasks, habits and interval reminders. It is mainly the user's; agents keep their part of it as they work. This is the design alone; how to build it is separate.

## Principles

- **One list.** An item with a time is scheduled; an item without one is an open loop. Any item's time can be set or cleared at any time.
- **The user manages it.** They add, change, tick and close items whenever they like. Agents add and change items as they work too.
- **When an agent isn't sure the user wants a change, it suggests it** instead of making it, and the change is made only if the user accepts.
- **Every change is logged with who made it:** the user, or the agent and its session. The log is the truth; the list is drawn from it.
- **A guess never looks like a promise.** A time or check-by an agent set is marked as the agent's; one the user gave is marked as theirs.
- **Nothing is approved for the user.** A run has only the permissions the user gave it.
- **Unless the user lets agents do all they can.** A switch in Work's Settings (the list's `settings` entry, which only the user writes): with it on, an agent may also give a run its permissions, change a run the user gave them, accept or decline suggestions and skip a missed run. Every change still says which agent made it.
- **It is not memory.** The list lives in the `.dreaming` folder beside the memory's store, like the profile and milestones, and never writes the memory log. Memory still changes only at "wrap up". Like the profile, it never goes into a copy of the system someone shares.

## An item

- **What it is.**
- **Who owes it:** the user, or an installed agent (Claude Code, Codex, Grok), so that a run knows what to start.
- **How it repeats:** once; on chosen weekdays (a habit); or every so many minutes while it runs (an interval reminder).
- **When:** a date and time for one that happens once, a time of day for a habit, the interval for a reminder. Optional for all of them; an item with no time is open.
- **Check by:** for something being waited on, when to look again. Optional.
- **Set by:** for the time and the check-by, the user or an agent.
- **State:** open, done or dropped. A habit is ticked or not for each day it is due.
- **Links:** a memory block (the plan it came from), a project folder. Both optional.
- **Group:** for habits, a group such as Morning or Evening. Optional.
- For an item an agent owes and that has a time:
  - **First message:** what the run starts with. Written when the item is made; the user can change it at any time before the run.
  - **Permissions:** either given when it is scheduled (the run starts with them) or asked while it runs.

## Where items come from

- **The user,** in the window.
- **Agents,** with their command, while they work. Something an agent is waiting on goes here, not into a project's notes; a project's "Where it stands" stays its history.
- **"Wrap up"** suggests an item for each new open plan on memory levels 1 to 3, linked to its block. A suggestion goes in only when the user accepts it, as with profile and milestone suggestions.
- **Habit and reminder apps it replaces:** their habits (names, groups, weekdays) and reminders are brought in once, at the switch. Ticks and streaks start fresh.

## When an item's time comes

- **Work keeps the clock.** Nothing is left to Windows Task Scheduler. What is due fires while Work runs; while Work is closed, nothing fires. The installer has a tick to start Work at sign-in.
- **An item the user owes:** a pop-up, with its sound if it has one: Work's chime, or an audio file she chooses, played once through and stopped when she answers (2026-12-11). An interval reminder pops up at each interval while it runs.
- **An item an agent owes:** Work starts that agent in the item's project folder (or the system's folder if it has none) as a Work Chat conversation the user can open and watch, sending the item's first message. It runs with the permissions given when it was scheduled, or asks as any session does; if the user is away, it waits. A run is an ordinary session: the start hook registers it and summarizing covers it.
- **Missed times** (the computer off or asleep, Work closed): when Work starts again, the reminders missed show once, together, as one note. A run that was missed doesn't start late on its own; it waits for the user's go, since what it was for may already be done.

## Closing, and memory

- An item is closed by the user or by an agent, and the log says who.
- At "wrap up", a closed item linked to an open plan block closes that block (done or dropped) in the update. If the agent isn't sure the user wants the block closed (an item dropped from the list may still be a plan in their life), it suggests the close instead.
- **The list's log is a source the update may cite, for this alone:** closing a linked plan block. The memory's checker refuses the close unless the cited log entry exists and says the item was closed, done or dropped. Every other memory still cites session records only. (The memory system's design changes to say so.)
- An item stays on the list until it is closed, even after its block sinks below level 3 and is paused in memory. The list does not fade.

## The window

- A small floating window of its own, opened when Work starts and kept for as long as Work runs. It belongs to no Work window: it can sit over one or be dragged anywhere on the screen. As in the habit app it replaces, a shortcut shows or hides it from anywhere (Ctrl+Alt+T: Alt+H, the habit app's, stays with it while both run; 2026-12-11), and it can stay on top of other windows. Its **–** folds it into a small round icon, always on top, with a count of what is due today, overdue or waiting for the user (red when something is overdue); a click opens the window again, a drag moves the icon, and it stays folded across restarts (her ask, 2026-12-11, in place of the bar she didn't want). An agent shows, folds or hides it with Work's `work_tasks` tool, without taking the focus.
- It shows what is due today (timed items, today's habits with their ticks, reminders running), the open loops, and what is being waited on, with any check-by that has passed marked overdue.
- On each item: tick or done, drop, change (its first message and permissions included), and **Check**, which opens a new Work Chat conversation in the item's project folder (or the system's folder), starting with the item and asking the agent to find out where it stands and update it.

## Agents

- One command for the list, `mem task`, from each session's start note: read the list, add, change, close, tick, reopen, start and stop a reminder; with the user's switch on, also accept, decline and skip (`mem task settings` says which).
- **At session start,** after level 1: the items agents owe and anything overdue, at most about ten lines. The user's own items stay on their board.

## Switching over

- The apps and lists it replaces stay until the user is happy with it. Then an agent goes through the old lists and suggests items, and the user accepts the ones they want.

## Where it lives

- `task-manager/` in the Work repository: this design and the code that keeps the list (the store and its log, the checks, the agents' command, and a pipe the window talks to, as Dreaming talks to `memtool --pipe`). Python, like the memory system, so the agents' command and the window go through the same code. The setup installs it into each `.dreaming` folder with the memory system.
- The window and the clock are Work's: the page in `work/src/`, the window, the clock and the runs in `work/electron/`.
- The list itself: in each `.dreaming` folder, beside `store/`.
