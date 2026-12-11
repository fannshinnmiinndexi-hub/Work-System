# Using your memory

This is for you, the person whose memory this is. README.md, in the `.dreaming` folder, says how the system works; this says what you do with it. Run every command from inside this `.dreaming` folder.

## In short

1. **Set it up once.** Work System's setup does it: on its last page, leave **Set up your memory** ticked. It finds the memory folders already set up on this computer and updates them, or makes a new one in the folder you choose, and shows what will change before it changes anything. Its Python comes with Work System. Without Work System, open an agent session in the project and say "set up the memory in .dreaming"; it shows what will change and waits for your yes.
2. **Work as usual.** Every new session starts knowing what matters most now.
3. **At the end of the day,** open a new session and say **"/summarize"**: it writes the day's summaries. Then say **"wrap up"**, there or in another session (with another model if you like): it imports them into memory.
4. **If you like,** say **"have a good dream"** afterwards.
5. **To look inside,** open a terminal in `.dreaming` and type **`dreaming`**: your memory, your people, your dreams, your profile, the diary and milestones.

The rest of this guide is the detail.

## Setting it up

Point an agent at README.md and say "set this up". It runs a check, shows you what will change outside the folder, waits for your yes, installs and checks again.

It sets the memory up for every agent installed on this computer: Claude Code, Codex (DeepSeek too, when it runs through Codex) and Grok. Two things to know:

- **Codex** asks you once to approve the new hook. Open Codex, type `/hooks`, and trust it.
- **Grok** starts each session in this project by running one command that loads the memory. You'll see it run.

Whichever agent you use, the sessions in this project are all one memory, and "/summarize" in any of them keeps all of them.

By hand, it's the same three steps:

```
python install.py --check
python install.py --dry-run
python install.py
```

The memory serves the sessions you open in the folder that holds this `.dreaming`, and the folders below it. Another `.dreaming` elsewhere is a separate memory; the two never mix.

## Every day

You mostly do nothing. Each new session started in this project starts with level 1 of your memory, the small part that matters most now, and goes deeper only when the work needs it.

Keeping the day is two steps, so each can go to the model you choose:

1. **"/summarize"**, in a new session opened for it. It reads every session not yet summarized, writes their summary blocks (the program checks every quote against your actual words) and skips the ones with nothing worth keeping. It tells you what it kept. Say "only the guzheng one" or "all but the one about taxes" to choose.
2. **"wrap up"** (or "wrap up the day"), in the same session or a new one. It imports the summaries into memory: it sorts the new blocks into the levels and tells you what changed. It writes no summaries; sessions not yet summarized wait for the next "/summarize".

When the update finds something it can't fix, such as a fact that newer events say is out of date with nothing yet saying what is true now, it writes it down as a **loose end**. A loose end stays open, and every later update sees it, until one fixes it. "Wrap up" tells you the loose ends still open, and runs the doctor (below) to tell you of any other problem.

Sessions opened for these steps stay out of memory, with one exception. If you correct something there ("no, I graduate in 2028") or tell it something new, it summarizes itself before the update, keeping only what you said, and the update takes it in. Say something after the update and it goes in when you say "/summarize" and "wrap up" again in that session. No other session summarizes it.

Only sessions opened in this project come in by themselves. To keep others too, name the folder: **"summarize the sessions in .sandbox today"**. Sessions there that another memory serves are left to it.

Nothing runs on a schedule. A day you don't wrap up just waits for the next one; you can also do it twice in a day.

If you want one session kept while it's fresh, say **"/summarize"** in it. The day's "/summarize" then goes on from where it stopped.

## Dreams

Say **"have a good dream"**, best in the day's session after "wrap up". The agent dreams from the day's memories, sometimes one from a week ago, and a few older ones that are fading, and shows you the dream. Ask for a narrow dream to stay close to what is strongest, or a wide one to wander.

A dream is for fun: it never becomes memory and never changes it.

To read the dreams:

- **In the app:** type `dreaming`, open **Dreams** in the sidebar and click a dream. It opens in the panel on the right, with what it was made from below it; the list shows how much of each is still in the agents' mind.
- **Typed:** `python bin/memtool.py dream list`, then `dream show 2026-11-02` or `dream sources 2026-11-02`.
- **As files:** each dream is a Markdown file in `dreams/`, such as `2026-11-02.md`, with `2026-11-02.sources.md` beside it. Open them in any editor.

Reading a dream yourself changes nothing. Only an agent recalling it in a session keeps it in mind longer.

When dreaming is on, a dream you had may come to mind in a later session now and then, less as it fades. That costs a few tokens, so there is a switch:

- `dream off` / `dream on`: no dream comes up by itself while off; asking for one still works.
- `dream budget <tokens>`: how much a session may spend on dreams, on average (60 at first). 0 is the same as off.
- `dream list`, `dream show <key>`, `dream sources <key>`.

To delete a dream: in the app, click it in **Dreams**, then the bin at the top of its panel (**Delete this dream**), then **Delete**. Typed: `python bin/memtool.py dream delete <key>`. It is gone for good, files and all, and never comes up again.

## Your profile

Your portrait, in your own account: `profile/` in this folder, with `personal.md`, a file for each area of your life, and `public/` for what you show publicly. It's for you to read. No session reads it unless you ask for a reading ("read my profile", "how do you see me now").

- **Making it:** if there is none yet, ask the agent to make your profile. It suggests a first `personal.md` from your memory and writes only what you agree to.
- **Every day:** after "wrap up" updates memory, the same session suggests what to add to the profile from the day (`profile/suggestions/<date>.md`) and asks you. Only what you agree to, or ask for, goes in. In the app, opening Profile asks about each waiting suggestion in a pop-up: **Add** puts the line in its file and section, **Decline** leaves it out, **Later** keeps it for the sparkles button. Once decided, it doesn't come up again, and a suggestions file with nothing left waiting leaves the list.
- **Changing it:** ask for any change; you can also edit the files yourself.
- **In the app:** the Profile page shows every file.

## The diary

The agent's own diary about your days together: `diary/` in this folder, one entry a day, written in its own voice. It isn't memory, and nothing writes it unless you ask ("write today's diary").

- **What's yours:** `diary/README.md` says why the diary exists, your rules for it and how it should sound. The agent reads it before every entry, so change it there when you want the diary to change.
- **Writing:** the agent takes the day from the 5:00 AM rule and writes from that day's summaries, so it works best after "/summarize". Asking twice on the same day adds to that day's entry.
- **Reading:** in the app, the Diary page shows the README first, then the entries, newest first. They're Markdown files, so any editor works too.
- **Sharing:** like the profile, the diary never goes into a copy of the system you share.

## Waking up

When you're caught in a loop (drifting, anxious, scattered), say **"wake me up"**. The agent talks with you openly about what's happening and what's pulling at you, and brings back what your memory holds: what you said you want, what you fight for, what you've already done, what you realized before, in your own words and with the real dates. It asks open questions and leaves the thinking and the choice to you. It doesn't tell you what to do next, doesn't lecture, and writes nothing to memory; the session is summarized as usual. It ends when you feel awake, whatever you decide.

- **What's yours:** if you keep a `wake-up.md` in this folder, the agent reads it first. Put your rules for how it should talk to you there; where they differ from the skill, yours win.
- **Sharing:** like the diary, it never goes into a copy of the system you share.

## Your milestones

The turning points on the long lines of your life: `milestones/` in this folder, one file per thread ("learning the guzheng", "finding work I love"). Each milestone says what changed and lists the memory blocks it grew out of. No session reads them unless you ask ("read my milestones", "how far has this thread come").

- **Every day:** after "wrap up", the same session may suggest a milestone (`milestones/suggestions/<date>.md`) and asks you. Only what you agree to goes in. Most days have none. In the app, opening Milestones asks about each one in the same pop-up; **Add** puts it in its thread (making the thread if it is new).
- **Making and changing them:** ask for one, or do it yourself in the app.
- **The numbers under each one:** how often you came back to it and on how many days, how long the road was, how long it stayed alive after, how much of its words you still use, how deep its steps have sunk, and how long since the one before. They're never added into a score.
- **Nothing is lost by editing:** every saved version is kept in `milestones/history/`, and `milestones/log.jsonl` says who changed what.
- **Deleting:** in the app, choose the thread, press **Delete…**, pick one milestone or the whole thread, then OK. Typed: `python bin/memtool.py milestones delete <thread>` (add `--milestone "YYYY-MM-DD — title"` for one). It's gone for good, from every kept version too; the log keeps only that it was deleted, not what it said. Your memory blocks stay as they were. Only you can delete.

## The first week

The update starts in dry-run mode: it writes what it would do and changes nothing, so level 1 stays empty meanwhile. Read its reports in `store/state/night/<date>/report.md`. When they look like your memory, turn it on:

```
python bin/memtool.py config set night.dry_run false
```

The first live update places the whole week's blocks at once.

## Your people

The people in your life, as a net: `profile/people/` in this folder, one file per person. They're yours, like the profile: agents read and suggest, only you add or change. They never touch your memory.

- **The net:** you're in the middle. Each ring is a closeness, 1 (closest) to 5 (far); people sit in sectors by type (family, friends, online, classmates, teachers…), with a line from you in the type's colour, thicker when closer. Grey lines join people who know each other. Someone fades as the blocks about them sink to deeper levels; scroll to zoom, drag to move.
- **A head** shows their gender (the figure), their orientation (a halo in its flag's colours) and a trans-flag badge. Click it to open the person: who they are to you, your notes, and the blocks about them, newest first. A block opens beside it.
- **Filters:** a name search (other names too) in the bar's filter box; in the filter menu, types (with their colours and counts), closeness, gender, orientation, **Named together** (dotted lines between people whose blocks name both), **Show archived**.
- **Changing:** **New person**; on a person, the pencil for a form, the page icon to edit the file itself (it is checked when you save), the box to archive them (off the net, never deleted; **Show archived** brings them back). Every earlier version of a file is kept in `profile/people/.history/`.
- **Your own head:** open **You** in the middle and set your gender and orientation.
- **Where the blocks come from:** a block counts for someone when it names them under People (summaries do this from now on) or when its ID is under their Blocks.
- **Suggestions:** after "wrap up", new people and new blocks for people you have are suggested in `profile/suggestions/<date>.md`; opening People (or Profile) asks about each in a pop-up, like New person: **Add**, **Decline** or **Later**; the sparkles button brings back the ones put off. To find the people already in your memory, ask an agent to "fill in my people": it writes one suggestions file and changes nothing else.

By hand, a file looks like this; every line but the first is optional:

```
# Mira
Also: 米拉, from the book club
Memory name: Mira
Type: friend · Group: book club
Closeness: 1
Gender: woman · Trans: yes · Orientation: bi
Colour: #bcd3f5
Archived: no
Knows: Kai (roommates)
Blocks: 20261121-1b9d.3

## Notes
Anything, in your own words.
```

## Your app

Dreaming is the third app of Work System, beside Work and MiniBrowser. Open a terminal in this `.dreaming` folder and type `dreaming`: Dreaming opens on this memory and the terminal closes. Next time, **Dreaming** in Start, or **Start Dreaming** in Work's **…** menus, opens the memory it had last. Each launch starts the same way: at its default size, in the middle of the screen, on Tonight. Its light or dark is the one Work and MiniBrowser share (the moon at the top). The book button near it (**Book mode**) gives the window a 4:3 book shape, as in Work. Dreaming comes with Work System; without it, `dreaming` says so, and memtool's commands still work.

The sidebar has four groups. **Today**: Tonight. **Memory**: Levels, Search, Log. **Life**: People, Profile, Diary, Milestones, Dreams. **Care**: Fixes, Skipped, Doctor, Evaluate, Settings, with a count beside Fixes and Doctor when something waits. What you open (a block, a person, a dream, a fix) goes in the panel on the right, a tab each; drag a panel's header to put it elsewhere, as in Work. A double-click on a tab keeps it; on a kept tab, it lets the next one you open take its place again.

At the left of the Memory panel's bar, the blue filter box (**Ctrl+F**) narrows the list as you type: blocks, days, files, milestones, dreams, fixes. **Enter** opens the first one left; **Esc** clears it.

- **Tonight:** today in one place: today's diary entry (or a note that it isn't written yet), last night's dream, the latest milestone, the memories fading most on levels 1 to 3, and a line on how the memory is doing. Choose one to open it on the right.
- **The moon:** a chance drawn as a phase, full when strong, a thin crescent as it fades. On a dream, how likely it is still in mind; on a block in Levels, how likely it is to be recalled today (the R the night uses). Point at it for the number. Looking changes nothing: it is not a use.
- **People:** see "Your people" above. The filter box finds a person on the net; types, closeness, gender and orientation are in the filter menu at the right.
- **Levels:** the storage button at the right of the bar shows how full each level is; click a level there to open it. The line at the top says which level, how many blocks and tokens, and whether it is over. Open a block to read it with its older copies and uses, see its history, correct it, make it public or private, or seal it.
- **Search:** words, with filters for level, kind, people, topics, area and dates.
- **Log:** every change, or only one block's.
- **Dreams:** your nights, newest first, each with its moon and the dream's first words. A dream opens as a night page: the moon at its phase over the date, the dream, what it was made from, and the nights before and after. Delete is at its top; the on/off switch and the budget are in the **…** menu.
- **Profile:** your profile's folders, opening and closing as in Explorer (**Right** and **Left** too), with `personal.md` open first. Pictures show in the panel on the right (a click: actual size, and back); a folder's **Show its pictures** shows them all as a grid. Other text files show as plain text; anything else opens in its own app. The suggestions still waiting are listed too.
- **Diary:** a calendar, newest month first; a day you wrote on shows its title, and "today" marks today. A day opens as a page, with its date written out and the days before and after. The arrow keys move through the days you wrote on (**Up** and **Down** a week), and the calendar follows the page. Read only: entries are written when you ask an agent.
- **Days together:** a diary page ends with links to that day's milestones and that night's dream; a dream's page, and each milestone on a thread's page, link back the same way. A link takes the sidebar and the list with it.
- **Milestones:** your threads, by their newest milestone, each in its colour. A click lays a thread out with its milestones under it, newest first (one thread at a time), and opens its page, which runs down to its end; a milestone's row runs it to that milestone. The page reads like the diary's, the milestones down a line, with the numbers small under each. Type a name and press **New thread** to start one; **Edit** opens the thread to change it, and the program checks it when you save (a step must be a real block, a quote must be found in a step); **History** shows every change; **Delete…** removes a milestone or the whole thread for good.
- **Evaluate:** run an evaluation with a note, and read every earlier run.
- **Skipped:** sessions a summary read and found nothing in worth keeping, with their entries and why. Choose one to undo its skip; it asks why, and the next "/summarize" of the day reads those entries again.
- **Fixes:** changes the agents suggest to blocks already in memory: a correction (shown as the block now and after, in red and green), taking a block out so the next wrap-up places it again, or undoing the last update. Each row says what kind of fix it is, why, and which block. Choose one, read it, then **Approve** or **Decline…**. Nothing changes until you approve, and the program checks the fix again first. The line at the top shows how many wait.
- **Doctor:** press **Run the doctor** to look for anything wrong (about half a minute), or **Quick** for the store alone. It lists the problems, loose ends among them, and notes; it changes nothing. The line at the top shows how many loose ends are open.
- **Settings:** dry run, the fading rule, a check of the whole store, and rolling back: type a day, press **Roll back…**, read what it would undo, type the day again to go on. **Undo the last update…** undoes only the last wrap-up; its summaries wait to be placed again. **Undo the last rollback…** takes either back. The line at the top says when a rollback is in force.

## Your tool

The same, typed: `python bin/memtool.py …` (with no command, it opens the app). It is yours; the agents are told not to use it.

People:
- `people list`, `people show <name>`, `people check` (the files and the suggestions), `people new <name>`, `people archive <name>`, `people unarchive <name>`.

Looking:
- `search <words> [--level N] [--kind K] [--people P …] [--topics T …] [--area A] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--page 2]`: search every level, the archive (level 7) included, or one level.
- `show <ID>`: one block, its older copies and every time it was used.
- `log [--id <ID>] [--since YYYY-MM-DD] [--tail N]`: every change, with who made it and why.
- `status`: how full each level is, and counts.
- `check`: runs every check on the whole store.
- `doctor [--quick]`: looks for anything wrong: the checks, an update that was refused, sessions whose transcripts can't be read, loose ends still open, the install (hook, skills), and the tests. It only reads. `--quick` leaves out the sessions, the install and the tests.
- `dream on|off|budget <tokens>|list|show <key>|sources <key>|delete <key>`: see Dreams above.
- `evaluate [--note "…"]`: tests how well memory finds things, now, and adds the result to `store/eval/log.md`. The note says why you ran it. `evaluate --log` shows every run so far.

Changing:
- `edit <ID> [--reason "…"]`: correct a block in your editor. Quotes must stay word for word.
- `correct <ID> --file <file> --reason "…"`: the same, from a file holding the whole corrected block.
- `public <ID> on|off [--reason "…"]`: mark a block as one others may see, or not.

Keeping things private:
- `seal <ID> [--reason "…"]`: encrypts a block under a passphrase you choose. No agent can read it after that; only this tool, with your passphrase.
- `sealed list`, `sealed show <ID>`: your sealed blocks.
- `unseal <ID> [--reason "…"]`: brings it back, to level 7.
- If a seal or unseal is cut off (the computer stops, the window closes), the store stays closed until you finish it: run the same `seal <ID>` or `unseal <ID>` again with your passphrase. The app and the agents tell you which.

When a session was left out:
- `unskip`: lists the sessions a summary read and found nothing in worth keeping, with their entries and why.
- `unskip <session> --reason "…"`: undoes the latest of those skips. Its entries are unread again, and the next "/summarize" of the day summarizes them. The log keeps both the skip and its undoing. It can't reopen entries a summary of that session has already read.

Going back:
- `rollback <YYYY-MM-DD> [--dry-run] [--reason "…"]`: puts the memory back as it was at the end of that day (a day runs until 5:00 AM). It first lists what it undoes: the updates, the summaries (their sessions wait for "/summarize" again), the blocks that leave memory and what level 1 becomes. Then it asks you to type the day. Nothing is deleted: the undone changes stay in the log, marked as undone.
- `rollback --last-update`: undoes only the last wrap-up; its summaries wait for the next one, and nothing is summarized again. `rollback --take-out <ID>`: one block on levels 1 to 3 goes back to waiting, unchanged. Both show what they'd do and ask first.
- `rollback --undo`: takes the last rollback back, as long as the memory hasn't changed since.
- `fix list [--all]`, `fix show <ID>`, `fix approve <ID>`, `fix decline <ID> [--reason "…"]`: the fixes agents suggested (the app's Fixes view).
- A rollback keeps your settings, your seals and which sessions were the day's. Dreams, milestones and the profile aren't memory and stay as they are; it names any that mention a block it takes out. It refuses if a seal you kept names a block it would take out.

Settings:
- `config show`, `config set <key> <value>`: for example `night.dry_run false`, or which agent the evaluation asks to write and judge questions (`agent_command`; Haiku does the job well and costs little).
- `fading last_use|need --reason "…"`: how levels 4 to 6 fade. Leave it on `last_use` until an evaluation shows the other rule doing better.

`python bin/memtool.py <command> --help` gives the details of each.

## Moving, copying, removing

- **Moving** the folder: set it up again from the new place (`python install.py`). Its old hook is replaced.
- **Copying** an installed folder makes a second, separate memory once you set the copy up.
- **Removing** one: say "remove this memory system" to an agent, or run `python install.py --uninstall`. It takes away the hook and keeps the skills and the `dreaming` command while another memory folder uses them. Then delete the folder yourself if you want; agents are told never to. Your memory is `store/`; it stays until you delete it.
- If a memory folder was deleted without that, every session start shows an error from its leftover hook. `python install.py --prune`, from any other memory folder, cleans it up.
- **Backing up**: copy the whole folder. Everything is in it.

## Good to know

- A day runs until 5:00 AM. Anything after midnight and before 5:00 counts as the day before, in session IDs, block dates, updates and dreams.
- `mem today` says what day it is by this rule.
- No memory is ever deleted. Memories that matter less drift down the levels and end in the archive, where only you search freely. Only dreams, which are not memory, can be deleted, and only by you.
- What a block puts in 「…」 as yours must be your exact words; the program refuses anything else. Everything outside those marks is the agent's wording.
- Sealed blocks are the only encrypted ones. Everything else is plain text in `store/`, readable by anything that can read your files.
- The evaluation runs only when you run it. It needs questions first: ask a session to draw them (`mem eval draw`). Fitting the settings happens inside an evaluation, once there are a few hundred recalls, which may take months.

## Reading less and checking answers

If level 1 isn't enough, try `mem reach "the user's cue"` for an experimental, word-based recommendation. It gives a level and a search score (the estimated value of the next read, **not** a confidence percentage), or “No lead”. Repeat with `--level N` to see one gist or cited block; add `--page 2` for the next lead. A gist isn't evidence: open its ID with `mem show ID` before using it. Nothing is marked recalled automatically. Reach cannot see level 7. If you remember an exact phrase, try `mem grep 3 "amber loom"` on level 3, or substitute the shallow level you want to check. Reach weighs individual words and can say "No lead" even when the whole phrase is present. For a deeper level, try a query such as `mem search 4 "amber loom"`. Ordinary search is also worth trying when the wording or language differs.

The startup note keeps each selected memory’s wording, ID and topics. Use `mem show ID` for its sources. Agent search shows twelve titles per page. Open plausible matches, then use `mem recall ID --session S --quiet` for a block already read. Use `--page 2` for more titles or `--full` for the original full-text pages. Archive requests require the existing `--user-asked` flag.

During summarization, `mem record S --fold-tools` shows tool runs as entry ranges. Read a range in full with `mem record S --from e010 --to e020`. Interactive wrap-up uses `mem night prepare --preview`; unqualified prepare supplies full context.

For an answer trial, use `mem eval add --file questions.json` and `mem eval run --using` with your configured answering agent. Example items in the JSON array are `{"question":"What did I tentatively choose?","block":"<existing ID>"}` and `{"question":"What was the name of my invented observatory?","unknown":true}`. Add `"historical":true` to test the named older block rather than its replacement. Choose evidence accessible outside the archive for an answerable trial. The reader starts with compact level 1 and can browse titles, open blocks, or abstain. Each dated run in `store/eval/runs` has a unique ID, store sequence, paths taken, citation check and reader input token counts. The separate finding score measures availability. Compare answer trials on the same store and questions before changing defaults.
