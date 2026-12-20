# Changelog

## 3.3.15 — 2026-12-21

- Claude Code outside Work, in the Claude app for one, can use MiniBrowser with your sign-ins. Turn it on in MiniBrowser: **… › Let Claude use MiniBrowser** (off until you do). Each session works in MiniBrowser windows of its own, with Work's blue border around the page, and never sees the tabs you opened. It waits while you use its page, turns amber when you need to sign in, and starts MiniBrowser if it isn't running.

## 3.3.14 — 2026-12-20

- Agents can start Work Chat sessions, go on in them and read their replies (`work_session`, one of Work's built-in agent tools, so every mode that has them has it). The sessions show in Work Chat's sidebar like any other. With **Agent tools… › Sessions from outside Work** on, Claude Code in the Claude app can do it too, by voice for one. Agents reach only the sessions started this way, and can't start one in Bypass.

## 3.3.13 — 2026-12-20

- Work Chat Android opens long conversations again. After the app was closed, a conversation with many screenshots could stay a blank page: the phone read all of it from the start, each screenshot twice. Now the PC leaves out what Work Chat doesn't show, so one that took 135 requests and about 50 MB takes 5 and about 1 MB.
- On the phone, older pictures from Claude's tool steps show as a short note; open the conversation on the PC to see them. The newest ones, the pictures you sent and all the text are still there.
- "Loading…" stays on screen until the conversation is there. On the phone, a sync could wipe it and leave the page empty.

## 3.3.12 — 2026-12-20

- The browser panel shows only the browser of the session you're in, and the button that listed the others is gone. In Work Chat that's the conversation on screen, and a side chat uses its conversation's browser; in Work, the agent whose terminal tab you pick.
- When an agent in another session needs you to sign in on a page, its browser no longer appears beside the conversation you're in. A pop-up takes you to it.

## 3.3.11 — 2026-12-20

- Using the mouse or keyboard yourself no longer stops an agent that uses the computer: it pauses, and goes on once you have been away from them for 15 seconds. It then looks at the screen again before it clicks or types, so nothing lands where things have moved. **Stop** in the pop-up still stops it, until you type in its terminal. The pop-up says when it is paused.
- The same in the browser panel: click, scroll or type in the page an agent is working in, or send it to another address, and the agent waits until you have been away from it for 15 seconds, then goes on. It can still read the page meanwhile, and the border says it is paused. Moving the mouse over the page doesn't pause it.
- Each session has its own browser. Agents in the same folder no longer share tabs, so they can use the browser at the same time. In Work Chat the panel shows the browser of the conversation on screen. In Work, a button at the left of the tabs lists the browsers once there is more than one.
- You can look at another tab while an agent works: it goes on in its own.
- An agent that opens a page or a tab no longer takes the typing focus, so what you type stays in the box you type in.
- Agents can upload files. They give a file straight to the page (`browser_upload`), or drop it on an area that takes dropped files. The Windows file picker, which they couldn't see, no longer opens for an agent's click; it still opens for yours.
- The pop-up for an agent that waits for you, for an approval or an answer, stays until you answer, look at it or dismiss it. It went after 20 seconds. With several waiting, it says how many more.
- An agent that hands you a page to sign in on shows a pop-up too, when you are in another app. That, and an agent asking to use an app, now play Work Chat's sound. All of it follows Work Chat's Notifications and Sound settings.

## 3.3.10 — 2026-12-19

- Work Chat has a new look. Claude’s replies are in a serif (Source Serif 4, bundled), as in the Claude app; your messages, menus and tool steps stay as they were. The conversation fades out just above the box, and small grey text is easier to read in the light theme.
- Work Chat’s sidebar is a little wider, and a conversation’s title has the whole row until its ⋯ button shows.
- The line under Work Chat’s box is no longer cut off at its left end beside an open panel. When there’s little room it leaves out the token counts, the squares and the profile, then goes onto a second line. The context percentage always shows.
- In Work Chat, the right-click, folder, mode and profile menus look like its other menus. The context pop-up is simpler. When Claude asks something, the option Claude Code is on is outlined.
- Work Chat’s folder line above a conversation stays on one line; when the path is long, its beginning is shortened and the folder’s own name stays. Settings shows all the initial’s colours in one row.

## 3.3.9 — 2026-12-17

- Menus stay in the window. A menu with no room under its button opens over it, and one taller than the window scrolls: Work Chat's folder menu under the start page's box ran past the window's bottom, with Open folder… out of reach. The same for every menu in Work, Work Chat and Dreaming, Chat's pop-ups over its buttons, the line tip in Markdown files and the terminal's selection bar.
- Work Chat's sidebar takes a folder only when it's opened in Chat. A folder opened in a temporary Work window (Files' Open folder, Open with) no longer joins it.

## 3.3.8 — 2026-12-14

- Computer use: text an agent types into Windows 11's Notepad arrives as written. Work sent 20 characters at a time, and Notepad, which looks each one up late, turned the waiting ones into copies of the last ("Typed by the agent" became "Typed" and a row of spaces). Each character now waits until the one before shows in the field, also when the PC is busy, and one the app drops is sent again. Where a field can't be read, there is a short pause after each.
- Computer use: after typing, Work reads the field back where it can. If it says something else (autocorrect, formatting, lost characters), the agent is told to look before going on. It was told only how many characters were sent.
- Computer use: a Tab or Enter in the text can no longer carry typing on into a password field. Only the field it started in was checked.
- Computer use: typing a long text no longer runs into a 30-second limit, and the agent keeps the mouse and keyboard until it is done.

## 3.3.7 — 2026-12-13

- A border shows while an agent is at work, so you know not to interrupt it: around every screen from its first action on the computer, and a slim one around a panel of Work's while it works there: the browser, Terminal when it runs a command, Files when it opens something. Light flows around it, and it goes when the agent finishes its reply, its terminal closes, or you stop it. It never takes the mouse or the typing focus, and agents' screenshots don't show the screen's border (other screenshots and recordings may leave it out too).
- Its colour says what the agent needs from you. Blue: it's working. Amber: it's waiting for you, for a permission, a question or a sign-in. One soft green pulse: it has finished.
- Its label names the agent and the app: "Claude is using Notepad". With several agents there is a line for each, those waiting for you first.
- A soft ring lands on the button an agent is about to press, just before it does, on the screen and in the browser panel. Each press takes about a third of a second longer for it.
- A "not now" list, in Agent tools: choose apps such as Cubase, and while one is in front, agents ask before they use the computer. **Go ahead** holds until the agent finishes that reply; after **Not now** it doesn't ask again while that app stays in front. Looking (screenshots) doesn't ask.
- The pop-up with **Stop** stays until the agent finishes its reply, also when it works without the mouse and keyboard, and says when the agent is waiting for you.
- Agents can close Work Chat's whole right side at once, and open it again with the same panels (`work_panel`, panel `right`).
- Work Remote and Work Chat Android give a direct connection 20 seconds to open instead of 10 before they stay on the relay, so a slow first answer no longer leaves a session on the slower path.
- Agents' tools: a large reply, such as a screenshot, could lose a piece on its way to an agent that was busy. All of it now arrives.
- Work Chat: selecting text in a reply and pressing **Quote** quickly could quote only part of it. A selection still being made no longer brings the Quote bar up.

## 3.3.6 — 2026-12-13

- Dreaming: a suggestion card you added or declined no longer comes back. When a suggestion in a wrap-up's file had two `Status:` lines, Add said "Added." but the same card returned, and for profile lines and milestones each Add wrote them again. One suggestion is now one card, its first `Status:` line counts, and deciding it takes out any others, for profile lines, people and milestones.
- Dreaming: Add leaves out what is already there: a profile line its section already has, or a milestone its thread has with the same date and title.
- Memory system 0.6.19: `mem people check` reads the profile's suggestions too, and it and `mem milestones check` name any suggestion with more than one `Status:` line, so wrap-up fixes it before you see a card. The wrap-up skill says how a profile suggestion is written: one `Status:` line for each part, and the section's exact name as its heading. To bring this to a memory you already have, update it in the memory setup window.

## 3.3.5 — 2026-12-12

- Modes: only what is ticked in the Claude Code manager is on. Claude Code loads any skill, command or plugin a mode's settings don't name, so one added after a mode was saved (or one that came with a new Claude Code) was on in it, in Work and in commands like `claude-m`. Work now names them in each mode as off until you tick them: when it starts, and while it runs whenever skills, commands, plugins or Claude Code change. Nothing a mode already says is changed, and a full session still has everything.
- Claude Code manager: slash commands written as `.md` files (`.claude/commands`) are listed under Skills, to turn on or off like a skill, and so are the skills Claude Code itself brings and those of your Claude account.
- Work Chat: the "/" list offers only what the conversation's mode has on, new skills and commands too. An older conversation picked up again follows its own mode, not the one picked for new ones.
- Claude Code manager: **Replace…** puts the ticks in place of the mode they started from, after showing what changes; from a full session, it asks which mode. The mode keeps its name, commands and any lines you added to its launcher, and the mode as it was goes to the Recycle Bin. It stands where Cancel was: Esc or a click beside the window closes it.

## 3.3.4 — 2026-12-12

- Agent tools: `browser_inspect` no longer lists a compose form's other words (QQ Mail's Subject, Image, Font Size…) as To recipients with no address. It did once a recipient was entered and Subject had the focus, because QQ Mail then takes its To box away.

## 3.3.3 — 2026-12-12

- Agent tools: `browser_inspect` lists the recipients of a message being written (`recipients`: To, Cc and Bcc, each with its address). The address comes from the chip's text, its attributes, or the page's own data when the chip shows only a name (QQ Mail's). When it can't be read, the address is `null` and `recipientsNote` says to check that recipient before sending; it never takes another address nearby, like the sender's, instead.
- Agent tools: a click on a control named for a download (GitHub's "Download raw file", which builds the file first) waits up to 3 s for it and returns `download` (name, path), so it no longer looks as if nothing happened.
- Agent tools: `browser_inspect` lists checkboxes drawn without a real checkbox (QQ Mail's mail list) as `checkbox` with `checked=true` or `false`, and an element without text says what it is `near`, so a row's checkbox can be told apart from the others.
- Agent tools: `browser_inspect` and `browser_wait` read text inside open shadow roots and same-origin frames, which they left out: an opened QQ Mail message showed its subject and sender but not its body. Its text comes after the page's own.
- Settings › General: the **Start at sign-in** switch shows what is really set and stays where you put it. It always read as off, even when Work did start at sign-in.
- Settings › General: **Show the window at sign-in**, under it. Off (as before), Work waits in the tray; on, Work Chat opens on your screen.
- Settings › Remote: **Work Remote: share at sign-in**. Turn it on for a Work account and its folder is shared again each time you sign in to Windows, so the other PC can connect after a restart; it still needs the connection code, the account name and the password. Off for every account until you turn it on. If the network isn't up yet, or the line drops later (a sleep, say), Work tries again until the folder is shared; **Stop sharing** ends it until the next sign-in. **Show Work Remote at sign-in** says whether those windows open on your screen or wait in the tray.

## 3.3.2 — 2026-12-12

- Downloads: a file from a tab of Work's browser panel saves straight into your Downloads folder, with no Save dialog to click each time (as MiniBrowser saves). A name already there gets a number, like `report (1).txt`.
- Agent tools: a link or address that is a file says so. `browser_tabs new`, `browser_navigate` and `browser_click` return `download` (name, path) and a note, not "The new tab did not open." or "ERR_FAILED (-2)", so an agent doesn't take it for a failure and retry. A tab opened only for the file closes. `browser_tabs downloads` gives the path from the start, and `waitingForUser` if a download still waits on a dialog.
- Agent tools: `browser_profiles open` and `browser_navigate` follow a page that sends itself on (a redirect or a sign-in "jump" page) and return where it lands.
- Agent tools: a human check comes back as `signIn` with `kind: "verification"` and a note to hand the tab to you: Cloudflare's "Just a moment..." page and Turnstile, reCAPTCHA and hCaptcha. Invisible ones, like reCAPTCHA's badge, are left out.
- Agent tools: a click by ref is no longer refused as "not visible" for a control that fades in under the mouse (QQ Mail's Preview). It still has to be laid out, not hidden by CSS, and not covered.
- Agent tools: `browser_inspect` shows an element's title or hidden text when it says more than the element shows (`full="…"`, and `titles` for other short elements), so a recipient chip showing only a name can be checked before sending.
- Agent tools: `expect` and `browser_wait` say to wait for something only the action brings; text already on the page (a sidebar's "Sent") is found at once.

## 3.3.1 — 2026-12-11

- Task list: the window's **–** folds it into a small round icon that stays on top of other windows, with a count of what is due today, overdue (in red) or waiting for you. Click it to open the window again; drag it anywhere. It stays folded after Work restarts.
- Task list: agents can show your task list's window, fold it, or hide it (`work_tasks`, beside Work's other agent tools), without taking your typing focus.
- Task list: **Agents in the task list**, a switch in Settings › General. Off, agents add and change items and suggest the rest, as before. On, they can do all you can there: give a run its permissions, change what a run you set up runs, where and when, accept or decline suggestions, and skip a missed run. Every change still says which agent made it. `mem task` gains accept, decline, skip, start, stop and settings.
- Task list: an agent can now suggest giving a run permissions, or changing a run you set up; it goes in only if you accept it, and the suggestion's card shows the run's first message and permissions. Before, such a suggestion was refused.
- Agent tools: `browser_profiles` lists or searches a MiniBrowser profile's bookmarks (names and addresses only). It says plainly when a profile tab lands on a sign-in (a password, a two-step code, or a sign-in address), and can hand the tab to you: Work comes to the front with a bar saying what to do, and the agent goes on in the same tab when you press **Continue**. `browser_tabs` lists the window's downloads with where each was saved. Browsing history and cookies stay out of reach.

## 3.3.0 — 2026-12-11

- Memory (0.6.17): a new skill, wake-up. When you're caught in a loop (drifting, anxious, scattered), say "wake me up". The agent talks with you about what's happening and brings back what your memory holds: what you said you want, what you fight for, what you've already done, what you realized before, in your own words and with the real dates. It asks open questions and leaves the thinking and the choice to you; it never tells you what to do next, never lectures, and writes nothing to memory. If you keep a `wake-up.md` in your `.dreaming` folder, the agent reads it first and follows your rules for how to talk to you. Memory setup installs the skill with the others and never touches that file.
- Memory (0.6.17): the session that wraps up the day can now keep what you say in it. If you correct something there ("no, I graduate in 2028") or tell it something new, it summarizes itself before the update, keeping only what you said, and the update takes it in. Say something after the update and it goes in when you say "/summarize" and "wrap up" again in that session. Only that session can summarize itself; no other session reads it.
- The task list: one list of what is to be done (one-off items, weekday and interval items, open loops, things you're waiting on), kept beside your memory in `.dreaming/tasks/`. Agents keep their part of it as they work (`mem task`), and each change says who made it; an agent's suggestion waits for you to accept or decline it. Work shows it in a window of its own (Ctrl+Alt+T): today, open loops, waiting-on with overdue check-bys, runs waiting for your go, and suggestions, each item a card you can edit. Items pop up at their time, a missed one is noted once when Work starts, and a reminder can play Work's chime or an audio file of yours. A run starts at its time as a Work Chat conversation in its folder, with its first message and the permissions you gave. Memory (0.6.17) reads it: an item you close closes its linked plan, and "wrap up" suggests an item for each new open plan.
- Start Work at sign-in: a tick on the installer's last page and a switch in Settings › General. Work then starts hidden in the tray, so the task list's window and clock run from sign-in.
- Computer use: **Approve every app**, a switch under Computer use in Agent tools. With it on, an agent's request to see or use an app is approved at once, browsers included. Apps you never share and Work's own windows stay refused, the activity pop-up says which agent may look at or use what, with Stop, and your mouse and keys still stop the agent. Turning it off ends what it approved.
- Agent tools: `browser_profiles` opens a page as a tab of Work's browser panel with a MiniBrowser profile's sign-ins, without showing or focusing anything and without taking a tab you have open.
- Work Chat: type a session ID in the sidebar's search to open that conversation, by its whole ID or its first 8 characters or more. A whole ID not in the list is looked up in Claude Code's transcripts and opens in its folder's window.
- Work Chat: the reply box under a quote stays open while you click a path, use Files or select text in the terminal; it closes on Esc, Enter, a click on empty space, or another conversation. The reply in a quote chip's **With reply** can be changed there.
- Work Chat: a message with many images sends. Chat kept only 8 pasted images at a time, so a 9th failed ("Couldn't attach …") and so did the next sends for a minute; it now keeps up to 100.
- Work Chat: a question of several paragraphs from Claude shows as written, without the bars Claude Code draws beside it and with its paragraphs apart.
- Work Remote: an answer more than 15 seconds late no longer ends the session. A card asks whether to stop or wait, and checks again every few minutes.
- Work's desktop alert ("Reply ready") is as tall as its card; at some display scalings it had a line across it and empty space below.
- Work Chat Android: the PC's certificate for the phone always loads. About 1 in 256 had a serial number that couldn't be read, and the phone's connection then didn't start.

## 3.2.0 — 2026-12-11

- Work Remote: files go through the chat between the two PCs, either way, as in WeChat. Send them with the paperclip, by dropping them on the chat (or its folded button), or by pasting (a copied file, or a picture such as a screenshot). Each file is a card with its name, size and progress, and a picture gets a small preview. The other PC saves it by itself, whole, in its folder for Work Remote's files: Downloads unless you change it from the chat's folder button (it's the same folder the PC in control's downloads go to). A click on a card opens the file; the folder button beside it shows it in File Explorer. The host can send files from any folder; the other PC can fetch only the ones it was sent, once each, during the session. Either side can send while the host is controlled and while the PC in control watches.
- Work Remote: each PC's pointer shows on the other's window, as an arrow with that PC's name, whoever has control. A position goes as a part of the window (a message of the conversation, Chat's box, a panel, a dialog, the title bar) and how far across it, so it lands on the same thing when the two windows are different sizes. A click shows as a ring. The arrow isn't drawn over a browser page.
- Work Remote: while the PC in control watched, its pill's menu (Ask for control, Downloads go to, Disconnect) opened under the lock, so nothing in it could be clicked. It now opens above it. The note's Ask for control and the chat also stay above dialogs shown from the other PC (Settings, Plugins, the keyboard shortcuts), which used to cover them. Ask for control reads Asking… until the other PC answers, or says after a minute that it hasn't, and the window asked flashes in the taskbar when it isn't in front.
- Work Remote: handing control to the host could end the session ("Disconnected from …"). A view update the PC in control sent at that moment reached the host after the hand-over and was refused, and the PC in control took the refusal for a broken session. The host now drops such an update.
- Work Remote: a conversation whose first message was long (one with a 456 KB pasted picture) never showed on the PC in control, and a message sent to it stayed at "Sending…". The host looked for the conversation's folder only in the first 256 KB of its transcript; it now reads on until it finds it.
- Work Chat through Work Remote: the PC in control can choose the Claude Code profile (claude, or claudee where the host has it) from the start page, as Settings already allowed.

## 3.1.2 — 2026-12-10

- Work Chat Android: a conversation already running on the PC couldn't send from the phone ("Not sent: it's back in the box"), and its terminal couldn't scroll back. The phone drew that terminal from the PC's last 64 KB of output, and Claude Code redraws its screen in place, so after a while that output no longer held its message box or the lines above. Once the output is cut, the phone now gets the terminal as the PC shows it (the scrollback, the screen and the box), at the size it was drawn at. Work Remote's PC in control had the same problem, and now gets it the same way.
- Work Chat Android: Chat's Claude Code terminal scrolls back with a swipe, as the Terminal panel's do.
- Work Remote: the PC in control can hand control to the host without ending the session (**Give control to …** in its pill). The host then works as usual and the other PC watches: it sees the host's files, terminals, Work Chat and pages as they change, can read and download the shared folder's files, and changes nothing. Either side can ask the other for control (**Ask for control**, in the note at the bottom or the pill); the side with control answers **Give control** or **Keep control**. A session still starts with the PC in control in charge. While watched, the host's pill has Give control and Disconnect.

## 3.1.1 — 2026-12-10

3.1.0 was a test build, never released; 3.1.1 is the same with the fixes found testing it on her phone, all listed below.

- Work Chat: file paths in Claude's replies are links once Work finds them on disk (`C:\…`, `~\…`, `src/app/main.cjs:12`, `work/electron/`, a bare `README.md`). A click opens a folder in Files (one outside the window's folder in File Explorer), a page, PDF or picture in the browser panel, and any other file in Files at its line. Right-click: Open, Open in browser panel, Open in Files, Show in folder, Copy path. Windows paths also keep their backslashes in replies: `E:\MDFX03\.infrastructure` showed as `E:\MDFX03.infrastructure`. On the phone and through Work Remote, only paths in the window's folder are links, since only that folder is reachable there.
- Files: the filter box takes a whole path, in quotes too (as Explorer's Copy as path gives it) and with `:line`. Enter opens the file, or the folder in the tree, or another folder in its own window.
- The Claude Code manager, from a terminal's … menu, has **Launch in UI**: a new Work Chat conversation with its ticks. **Launch in terminal** is beside it.
- Claude's tools in Work: `work_open_file` shows you a file (at a line) or a folder in Files, and `work_terminal` runs commands in a tab of Work's terminal panel, where you see them, and reads what it shows.
- Work Chat: a subagent's report (a deep research's, say), another session's or a teammate's message, and a channel's showed as messages you sent. They now fold under "Report from …" or "Message from …". Claude Code's last few harness tags are hidden too. The memory system (0.6.16) no longer records them as yours.
- Work Chat: "Not sent: Invalid or stale tools selection. Reopen the manager." A conversation running in another folder, or a plugin or MCP server added or removed since Work Chat read the modes, could no longer start. It now starts with the mode as it is in that folder.
- Work Chat Android: the phone and the PC now try a direct WebRTC link once the phone signs in, Work Remote's way, and move the line onto it when it opens. On her phone's own hotspot, Windows Firewall let Work in only on public networks, so the phone went through EasyTier's shared nodes: about 70 KB/s and 300 ms or more for each call, and a 1.5 MB conversation took 9 s to open. The direct link carried 1.7 MB/s there, with no change to the firewall. It follows Work Remote's Connection settings (Direct when possible; its STUN servers); a link that doesn't open in 10 s leaves the phone on the line it has.
- Work Chat Android: resuming a conversation from the phone could wait 20 s and then say Claude Code was showing something Work Chat can't show, and `/exit` from the phone could do nothing. The PC set the new Claude Code to its own size before the phone knew that terminal, so the phone drew its first screen 119 columns wide in 80, garbled, and never found its message box. The PC's answer to the launch now carries the size, and the phone takes it before any output.
- Work Chat: Claude Code asks "Resume this conversation?" before picking up an old, long one (with what it will cost of the 5-hour limit). Its card could run out Chat's 90 s start-up wait while it waited for an answer; the time a question is up no longer counts.
- Work Chat Android: a reply finished on the PC could stay "working" on the phone. The phone compared the PC's transcript times with its own clock, and this PC's clock was 25 s behind; a turn shorter than that never ended there. The phone now learns the PC's clock with each read and compares on one clock. Times passed between the phone and the PC (a conversation's start, a side chat's, "Resume here?") keep to it too, and Work Remote does the same between two PCs.
- Work Chat: the plan usage meter stayed on an older reading. usage-meter's newest readings came from sessions with no transcript yet (Work Chat's own `/usage` reading, one just started), and Work Chat took them for another profile's. The meter also reads again a moment after each reply, and a click on it always asks Claude Code's `/usage` anew; on the phone, where a click did nothing, the PC reads it and the phone gets it a moment later.

## 3.0.0 — 2026-12-07

Work System for other people's PCs as well as its owner's: a new user's first run, folder limits that hold, and the phone's rough spots.

- Work Chat: when Claude Code shows something Work Chat has no card for (auto mode's "set it up?" answered Yes opens its own set-up screen), Work Chat showed nothing, and the next message was typed into that screen and stayed at "Sending…". Now its terminal opens over Work Chat with a note to answer it there, the message goes back in the box, and nothing is typed until Claude Code's message box is back. Switching to auto mode stops at its question instead of pressing on.
- Work Chat without Claude Code: the start page says it isn't on this PC yet, with How to install and Check again, instead of an error at the first message. Work also finds Claude Code installed through npm (`claude.cmd`), and in `~/.local/bin` when it was installed while Work waited in the tray.
- Work Chat no longer greets everyone as Fangxin: with no name set, the greeting has none. If yours went, type it once in Settings.
- Work Chat and the Claude Code manager show the claudee profile and DeepSeek only on a PC that has them (`~/.claudee`, `claude-deepseek-env.cmd`); a setting with nothing to choose doesn't show. Forking a claudee conversation keeps it on claudee.
- Dreaming: with no memory open, its card offers Set up a memory. The memory system (0.6.15) no longer copies its owner's history into each memory, and its docs no longer name her or her folders. Memory setup tries a file move again when Windows refuses it for a moment (an antivirus looking at a new file), which could make setting up a new memory fail.
- Work Chat Android, Selected-folders accounts: folder limits now go by where a path really is, so a link or junction inside a folder no longer leads out of it. Such a phone also can't read, resume or fork another folder's conversations, has no Terminal panel and no `!` shell lines, can't run conversations in auto or bypass-permissions mode, and can't change Claude Code's plugins, MCP servers, modes or commands, or start dev servers. Folders it can't see keep their place in the PC's sidebar. Renaming a file on the phone works again (it was always refused). This is still not a sandbox: Claude Code runs as your Windows user.
- Work Remote: the shared folder holds the same way. Files outside it, links and junctions included, and other folders' conversations are refused, and a conversation picked up again must be in the shared folder.
- Work Chat Android: the phone no longer receives the PC's saved state, which held the private key of Work Chat Android's certificate.
- Work Chat Android: a link from the download page that would pair the app with another PC (or this one again) now asks first, and shows a check code to compare with the one under the QR code in Settings › Remote. The download page and Settings say to scan only on a Wi-Fi you trust.
- Claude's browser tools: waiting for text or a change on a page no longer reads what's typed in password fields.
- Files opened whole from another device (Work Remote, the phone) stop at 4 MB; bigger ones are downloaded instead of sent in one message.
- Work Chat Android: the PC keeps the port it paired on across restarts, so a phone doesn't lose it when 8871 is briefly taken. EasyTier for the phone restarts again after a run that held, instead of staying off after five stops over days. A tapped notification opens its conversation's folder. A phone with full access opens the folder Work had last (else the home folder) when no Chat window is open, instead of failing. Opening a downloaded file no longer closes the app on Android 8 and 9. When its account changes on the PC, the phone says so instead of "closed (1005)".
- Uninstalling removes Work's PATH marker keys from the registry once they're empty.
- Names, as chosen: the phone app is Work Chat Android everywhere (its icon still says Work Chat), both codes are pair codes (the Work network's was a pairing code), Work Remote's choice is Sign in to a Work account, and `chat` says "Opening Work Chat…".
- Work Remote: an upload whose session ends as it starts says it's no longer on the host, not that it was cancelled, and the host removes a cancelled upload's temporary file before the upload counts as over.
- README and work/REMOTE-ACCESS.md describe Work System as it is now: the Work network and the small Work Remote app, the Claude Code requirement, each folder's own browser session, the quick fades, Tonight, and what a restricted phone account can and can't do.

## 2.6.45 — 2026-12-07

- Chat Android: a message to a running conversation reaches Claude Code in about a quarter of a second, not 0.7 s or more. Chat waited for Claude Code's screen to be still before typing, as it does while Claude Code starts; on the phone the screen updates coming over the network kept putting that off.
- Chat Android: a line to the PC that died without closing (the tunnel or the Wi-Fi dropping it) left a message at "Sending…" for half a minute or more, until Android gave the connection up. The phone now notices when the PC hasn't answered anything for 15 s, connects again and comes back to the same conversation, and a message on its way then is back in the box to send again.
- Chat Android: a phone paired with the pair code used EasyTier's tunnel for the whole session, even at home. Once the PC answers through the tunnel and gives its home addresses, the phone tries them and goes straight there if it can (on the same Wi-Fi, 0.1 s to connect instead of 5 s).
- Chat Android: when the PC answers but its pair code has changed (Chat Android turned off and on, or Work updated to 2.6.44), the app says so and asks for the new code, instead of saying the PC can't be reached.
- Chat Android: the app no longer offers a PC's older app as an update.
- Chat Android's folder picker, on an account with selected folders: it opens in the current folder (its parent is off limits), and lists the account's folders by name with the path beside it.

## 2.6.44 — 2026-12-07

- Work Remote is now also a small app of its own, for a second PC that only controls: `Work-Remote-Setup-2.6.44-x64.exe`, about 122 MB instead of the whole Work System's 557 MB. It joins the Work network with the pairing code, signs in with the connection code, the account name and the password, keeps the history board, and controls the host's Work and Work Chat. It has no Create or Manage accounts, no MiniBrowser, no Dreaming and no Chat of its own. It has its own folder, data, Start entry, tray icon and `work-r` / `work-remote` commands, and can sit beside the full Work System.
- Chat Android connects as Work Remote does: a pair code, then an account and its password. Work Chat › Settings › Remote shows the pair code to type into the app; it works from any network. The QR code is still there (Show the QR code), to download the app and pair it on the same Wi-Fi. Either way the phone then signs in with a phone account, once.
- Settings › Remote has a manager for phone accounts. Each has a name, a password and what it opens: Full access (every folder) or Selected folders (only the folders you pick, and what's inside them). It lists each account's phones, connected or when last seen. Sign out ends one phone's access, a new password signs out all of the account's phones, and Delete ends the account. A change reaches the phones at once. A phone on Selected folders sees only those in its sidebar, folder picker, Files and lit folders, and the PC refuses the rest.
- Chat Android: Open folder… and Add a folder work on the phone. They did nothing; now a sheet browses the PC's folders (its drives and home, or the account's folders) and opens the one you pick.
- Chat Android: the sidebar lights the folders open on the PC, as the PC's does. The phone's question about them always failed.
- Chat Android: Settings › Phone shows the account this phone signed in with, with Sign out.
- After installing this version, pair each phone again (the pair code or the QR code) and sign in with an account you make in Settings › Remote. Phones paired before can't connect without one.

## 2.6.43 — 2026-12-07

- Chat Android updates itself wherever it is, over the same encrypted line as Chat (through EasyTier too). Update on its start page downloads the PC's app inside Work Chat, then Android's installer opens; the first time Android asks to allow updates from Work Chat. Before, it only downloaded on the PC's home Wi-Fi, from the address in the QR code.
- The Claude Code manager's Start from buttons follow the order you dragged the modes into on Chat's start page.
- Work Chat: the folder picker under the box has an X on each folder you opened before, to take the ones you don't use off the list. The folder, its conversations and the sidebar stay as they are.

## 2.6.42 — 2026-12-07

- Chat Android switches folders without reloading. Each folder you open in the sidebar keeps its own page in the app, connected in the background, as the PC keeps a window per folder; going back to one shows it at once, where you left it. The last four are kept. On campus Wi-Fi, which keeps devices apart, everything goes through EasyTier's public relay (about 300–550 ms a round trip), and a switch spent about 2.5 s rebuilding the page before reading anything.
- Chat Android: no white flash between pages. The page starts in Chat's dark or light from its first frame, and the app's window shows that colour, not white, while a page loads.
- Chat Android reads a conversation running on the PC that you aren't looking at from its last 256 KB only, enough to know whether Claude works, asks or is done; it's read whole when you open it. After a switch the phone read a 3.6 MB running conversation through the relay, holding everything else up for 15 seconds.
- Work Chat: the start page's modes can be put in your own order. Drag one above or below another in the mode list (on the phone, hold it a moment first); the order is kept, on the phone too, and Settings › Claude Code › Mode follows it. "Full session" is now "full session", like the other modes.

## 2.6.41 — 2026-12-07

- Chat Android opens another folder's conversation much faster. The phone's WebView kept none of Work's files, because the PC's certificate is its own; every switch downloaded all of Work again. The app now keeps those files once fetched. The line to the PC is also compressed, and a conversation is read in 1 MB pieces instead of 192 KB ones, so a long one opens in a few round trips. This matters most away from home.
- Chat Android: taps look like an app's. The blue browser flash is gone; buttons and rows darken briefly while pressed, and long presses don't select their text.
- Chat Android has Work's icon (the `</>` on a white tile, as an Android adaptive icon), and its notifications use it too.
- Chat Android: Copy (under a message, on code blocks, in menus) copies to the phone's clipboard. The WebView refused to copy, so it said it couldn't.
- Chat Android: the terminal scrolls with a finger, keeps going after a flick, and in full-screen programs scrolls them as a mouse wheel would.
- Chat Android: Settings › Phone. Sound plays at the media volume or the alarm volume, and Vibrate (when the volume is 0, always, or never) lets you notice a reply on a silent phone. Try plays a reply's alert as set. The app plays the chime itself, with the window closed too; its notifications are silent, so nothing plays twice.
- Work Chat: while Claude is working, Rename (/rename, and in the title's and the list's menus), /color, /fast and /exit aren't used; they say "Can't be used while Claude is working," as the model, effort and context pickers already did. Each typed a command into Claude Code that interrupted its turn. Messages and other commands you send still wait above the box until the turn ends.
- Work Chat: the effort under the box shows the effort Claude Code is really running at. Each conversation now keeps the effort it started at, shared with the phone. A reload, a restart of Work, or another conversation changing the default effort no longer changes the label. An earlier /effort in the transcript no longer hides an effort picked for a resume. A conversation restarted from its Claude Code screen (Enter after it exited) keeps its effort.

## 2.6.40 — 2026-12-07

- Chat Android has everything Chat has, at phone size. Files, Terminal and Browser buttons in the title bar open each panel over the conversation, one at a time, on the PC window's own folder, terminals and pages. A terminal opened on the phone is also a tab in the PC's panel and fits the phone's width; above the keyboard there are keys a phone lacks (Esc, Tab, Ctrl+C, arrows). The browser shows the PC's pages laid out at the phone's width; a tap clicks, a swipe scrolls, and the keyboard comes up only in a field to type into. Files opens and edits files and shows pictures and videos, all on the PC.
- Chat Android: files to and from the phone. In Files, … › Download to the phone saves a file into the phone's Downloads (with a notification that opens it), and Upload from the phone… puts the files you pick into that folder on the PC. A file other than a picture attached in Chat goes to the PC's folder too.
- Chat Android alerts: when Claude replies or asks you something and you're not looking at that conversation, the phone shows a notification; tapping it opens the conversation. Neither the PC nor the phone alerts for a conversation you're looking at on the other.
- Chat Android is encrypted. The app talks to your PC over TLS, trusting only your PC's own certificate, whose fingerprint comes in the QR code; a key that never goes over the network is in it too. Something else answering at your PC's address gets nothing. After installing this app, scan the code in Settings › Remote again and tap Open in Work Chat.
- Chat Android away from home: on another Wi-Fi or mobile data the app reaches your PC through a private network of its own (EasyTier, as the Work network uses), with no VPN on the phone. It tries your home Wi-Fi first and falls back by itself.
- Chat Android: the app's pages can be inspected from the PC (chrome://inspect), and Back no longer asks "Leave this page?" when Chat reloads.

## 2.6.39 — 2026-12-06

- Work Chat types nothing into Claude Code behind your back: no more quiet /context when a conversation starts, opens or finishes a turn, as in the Claude app. The ctx meter under the box still comes from the last reply. For the percentage it uses the model's own context window, remembered from any /context report (one before for the same model will do). The Context pop-up shows the last breakdown and how old it is, and Refresh there (or /context in the box) asks Claude Code again. The quiet /context could be typed twice at once into one conversation, and it raced the phone for Claude Code's box.
- Chat Android: your messages are behind a round button at the right edge, above the box (next to where the jump arrow shows), instead of in the title bar. They open as a sheet from the bottom, numbered, with the one in view marked. A tap on one goes there; a tap above the sheet closes it.

## 2.6.38 — 2026-12-06

- Work Chat: a conversation picked up again (after Work restarted, say) goes on in its own mode. It took the mode picked for new conversations instead, so picking lite on the phone put a running full conversation into lite when it started again, short of its tools. Each conversation's mode is now kept; one from before this version goes on in full.
- Chat Android: the sidebar's other folders list their conversations. The PC answered the phone as it answers Work Remote, with the window's own folder only, so the others showed "No conversations in this folder yet."
- Chat Android: your messages in a conversation, from a button right of its title (the PC has them as dashes at the left, where a phone has no room). A tap on one goes there.

## 2.6.37 — 2026-12-06

- Rewind works again while the phone is connected. Chat closes a rewind list it finds open that it didn't open itself, taking it for one left over; with the phone connected, each side saw the other's rewind list that way and pressed Esc in the middle of it ("Couldn't find this message in Claude Code's rewind list"), on the phone and on the PC. Now only the PC closes a left-over list, and never while someone is using Claude Code's box.
- Chat Android stays connected when you close its window. It keeps running in the background, with a notification ("Keeps the line to your PC open"); open the app again and it is where you left it, with no reconnecting. Exit in that notification (or Stop in Android's list of active apps) closes it. This needs the 2.6.37 app; Android asks once to allow its notification.

## 2.6.36 — 2026-12-06

- Chat Android: what you send from the phone into a conversation running on the PC always reaches Claude Code. About half the time it was lost: after a reply the PC's Chat quietly types /context to update the context meter, and the phone's message went in between its text and its Enter, so Claude Code got "/contextPhone joins in", an unknown command. The phone and the PC now take turns at Claude Code's box, and the PC holds its /context until the phone's message is in.

## 2.6.35 — 2026-12-06

- Work Chat: a conversation picked up again keeps its effort. Claude Code was started without one, so it took the effort its profile keeps for the default model (Sonnet's medium), and an Opus conversation at high came back at medium.
- Work Chat: one command at a time into Claude Code's box. A slash command waiting for Claude to finish and a rewind could type into the box together and go to Claude as one message ("/rewind/effort high"). Now each waits its turn, and while one is on its way the model and effort, context, Rewind and Fork buttons show as unusable.
- Chat Android: the mode and profile at the bottom left are one button; a tap lists both (more can join them there).

## 2.6.34 — 2026-12-06

- Chat Android: menus fit the phone. A side menu (Effort, More models, Plugins, Transcript view) opens under its row, inside its menu, instead of off the screen's edge, and a tap opens or closes it. A long tool line stops at the screen's edge with "…", its arrow beside it. The status line starts at its beginning and fits: the context meter reads "ctx 94%" (the rest is in its pop-up), and on a narrow phone the profile's name ends in "…". Settings put a list or field under its label; a reply's Copy and time always show.
- Work Chat: a code block in a reply has a Copy button at its top right (on hover on the PC).

## 2.6.33 — 2026-12-06

- Chat Android: you can scroll up through a conversation with your finger. Work Chat took only the wheel, the scrollbar and the keys as your own scrolling, so a swipe up was pulled back to the end.

## 2.6.32 — 2026-12-06

- Chat Android: the page stays put. The status line under the box reached past both sides of the screen, so the whole page could be dragged sideways (and up and down); now only the conversation, the sidebar and dialogs scroll, and a long status line (with the context meter) scrolls within itself.
- Chat Android: the app no longer shows Android's own "Work Chat" bar above Work Chat, so its title bar with the sidebar button is in sight. This needs the 2.6.32 app.

## 2.6.31 — 2026-12-06

- Chat Android sends. On the phone nothing was sent at all: the phone reaches the PC over plain http on your Wi-Fi, and there the browser has no `crypto.randomUUID`, which every new conversation needs (the red note from 2.6.30 said so). The phone now makes its own, and Copy works there too (the clipboard is also missing on plain http).
- The red note on the phone shows below the title bar, not half under it.

## 2.6.30 — 2026-12-06

- Chat Android says what went wrong: when the line to the PC closes, Claude Code doesn't start, or the page hits an error, a red note at the top of the phone says so, and says it again after the page starts over. (Sending from the phone could do nothing at all, with no word why.)

## 2.6.29 — 2026-12-06

- Chat Android: the phone keyboard's Enter sends the message. Android keyboards mostly don't send an Enter key to the page, so Enter only added a line to the box and nothing was sent; the Send button beside the box worked.

## 2.6.28 — 2026-12-06

- Chat Android: opened again after Android closed it in the background, the app comes back to the folder and conversation you had open. Before, it showed a new conversation, as if what you'd sent was gone (it wasn't: it was in the sidebar).
- Chat Android: the app's Update button downloads the new app through the phone's browser. In 2.6.27 it did nothing; from 2.6.27, update by scanning the PC's QR code again, or tap Open Work Chat to keep using it as it is.

## 2.6.27 — 2026-12-06

- Chat Android, second version: Work Chat on the phone. The app opens Work Chat from the PC: the sidebar with your folders and conversations, the message box, replies as they come, permission questions, modes and models, Settings. It is the PC's own Chat, not a copy: the same Claude Code, the same conversations, the same pins, read marks and settings, and the PC and the phone can be used at once. A conversation started on the phone runs on the PC and shows there too; one started on the PC shows on the phone. On the phone the sidebar opens over the conversation, and Back closes what's open. Pictures can be attached from the phone. The files, terminal and browser panels, alerts, and other networks than your Wi-Fi come next.
- Chat Android stays on after Work restarts, with the same code, so the phone you set up still reaches this PC. Turning it off ends its code; turned on again, it makes a new one to scan.
- Pins, read marks and archived conversations changed in one folder's window of Work Chat now show at once in its other folders' windows (before, another window could keep the old ones and later save over them).

## 2.6.26 — 2026-12-06

- Chat Android, first version. Work Chat › Settings › Remote turns it on and shows a QR code: scan it with the phone's camera and the app downloads straight from the PC over your Wi-Fi (no WeChat). Installed, the download page's Open in Work Chat connects the app to this PC, and the app says whether it reaches it. When the PC has a newer Work, the app offers its matching version from the PC. Chat itself on the phone comes next. Each code works until Chat Android is turned off; turning it on again makes a new one.
- Every release builds `Work-Chat-<version>.apk` beside the installer and ships it inside, so the PC always gives the matching app.
- A conversation keeps the mode it started in. Picking a mode on the start page afterwards no longer changed the running conversation's label, or the mode it picked up in after its Claude Code ended.
- Folders in Work Chat's sidebar fold open or shut only when you click them. Each folder's window now sees a fold made in another, so switching folders no longer showed folders opening or closing by themselves.
- Rewind finds a message that starts with a picture (it said "Couldn't find this message in Claude Code's rewind list" now and then).

## 2.6.25 — 2026-12-06

- Dreaming: every launch previews last night's dream on Tonight (it previewed today's diary, the row above). What you pick after that is kept when you switch views and come back, as before.
- Work and Work Chat show exactly the same panels, none included. Closing Work Chat's last panel and switching to Work leaves Work with no panels; before, Work opened Files, and the next switch back to Work Chat brought it in as an empty Files panel on the right.

## 2.6.24 — 2026-12-05

- Full is the only mode Work ships. lite, minimal and dreaming are now your own modes, kept exactly as they were (from your `~/.claude/modes` folder): you can rename and delete them in the Claude Code manager like any mode you made. Nothing in that folder changes until you change a mode there.
- Work Chat and the manager start in Full when no mode is chosen (they started in lite).
- The manager's tool list follows Claude Code: Work asks your Claude Code which tools it has (once per update, in the background, without reaching Anthropic), so a tool that comes with a new Claude Code shows without a new Work. Tools Claude Code names only in an interactive session (AskUserQuestion, plan mode) still come from Work's own list.

## 2.6.23 — 2026-12-05

- Switching folders in Work Chat is instant, and a folder no longer flashes Work Chat's start page first: its window shows once its conversation is drawn. Between folders already open, a switch takes about 85 ms (was about 250).
- Fewer, shorter fades: panels, the Work/Work Chat switch and Work Chat's right side just appear; a window from the tray fades in 90 ms (was 160). Menus, dialogs and new messages keep their short fade.
- Work Chat redraws only what changed while Claude works, instead of the whole conversation every update (a 41-turn conversation: 7 ms, was 47).
- Edits show as the terminal shows them: the lines around the change, line numbers, removed lines red and added green, and "+2 −1" beside the row. An approval for an edit colours its diff too.
- A failed step shows its error under its row; a long output shows its first 12 lines and "Show N more lines".
- Questions: several answers at once (checkboxes, your own answer, Next), the review of your answers, and Back to the question before when Claude asks several.
- Menus close when their button is clicked again.
- Dreams fade faster (about 39% a week after, was 72%) and are forgotten, no longer coming up by themselves, after about 40 days untouched; they can still be searched for and opened. Memory system 0.6.14, which also retries when Windows holds a file for a moment.
- Electron 44.12.1; dependency fixes (npm audit 14 → 10, none critical; the rest are build-time only).

## 2.6.22 — 2026-12-05

- Everything fades instead of popping. A window that opens or comes back (a folder opened for the first time, Work Chat from the tray, a Work Remote window from its icon) fades in; one that hides or closes fades out first. Switching folders in Work Chat fades the new one in over the old, with no blank moment. Panels fade in as they open and out as they close (a browser page's picture fades with its panel), and so do Work Chat's sidebar and its right side. Through Work Remote, the host follows each change; a panel opened there fades in on the host too.
- Work and MiniBrowser no longer both offer themselves for the same files. Work is in Explorer's Open with for Markdown and what MiniBrowser can't open (code, data and settings files such as .jsonl, .xml, .env, video and audio); web pages, PDFs, images and plain text (.txt, .log, .csv, .json, .yaml, .toml, .ini) are MiniBrowser's. Setup takes the old entries away.
- Files' ⋯ menu has Set as default app…, which opens Windows Settings at Work's Default apps page (only Windows Settings can choose a default).

## 2.6.21 — 2026-12-05

- Fixed: panels opened in Work Chat came to Work squeezed (a terminal at two thirds of the window, Files pressed to a thin strip). Switching views now tells the panels the new width before placing them, so Work gives a panel from Work Chat its usual share, three panels each keep room, and Work's own arrangement comes back unchanged however often you switch.

## 2.6.20 — 2026-12-05

- Chat is called Work Chat everywhere, to match Work Remote: the title bar's button, its tray icon ("Work Chat", menu "Open Work Chat"), pop-ups' Open Work Chat, notes, Settings and the keyboard list.
- Work Chat's sidebar lights the folders you've opened since Work started (each runs in the background); folders not opened yet stay grey.
- Each folder keeps what you typed in its box, and where its conversation was scrolled, when you switch to another folder and back. Only a new start of Work opens conversations at their end.
- Work Chat is local only: `chat-r` and `chat-remote` are gone. Work Chat through Work Remote is a `work-r` window's: it can switch to Work Chat, for its one shared folder (on the PC in control; the host follows along, as before). Work Chat's tray window never takes Work Remote.
- Each `work-r` window has a tray icon of its own, Work Remote's radio tower (light and dark, following the light/dark button), named as files are: "Work Remote", "Work Remote (2)"… Its X hides the window there and the session goes on; click the icon or Open to bring it back; Exit ends the session (asking first if Claude is working there).

## 2.6.19 — 2026-12-05

- Chat now has a window of its own, the tray window. `chat`, `chat-r` and Work from Start open it. Its X hides it to the tray (in Work view too), and everything in it keeps running. Click the tray icon, or open Work from Start or with `chat`, to bring it back. The tray menu has Open Chat and Exit; Exit asks first if Claude is still working. The tray icon follows the light/dark button, as MiniBrowser's does.
- In the tray window, each folder in Chat's sidebar is a unit of its own, with its own browser, terminals, files and Claude Code. You see one at a time, in the same window: opening another folder's conversation brings that folder in its place, and the one you left keeps running out of sight. A conversation's alert brings its folder forward.
- Windows from `work`, `work-r`, Files' Open folder and Explorer's Open with are temporary Work windows: their X closes them, and they have no Chat (the Work/Chat button says so), so Work also serves as a workstation without Claude Code.
- Chat opens with nothing open: no panels on the right and the sidebar shut, at every start and in each folder. A folder opened from the sidebar keeps the sidebar in sight.
- Each Work window's browser panel has its own one-time session (sign-ins, cookies), wiped when that window closes.
- Plan usage opens again while Claude is working; it's read by a Claude Code of its own, never the working one. Model, effort and context still wait.

## 2.6.18 — 2026-12-05

- Work starts in Chat with nothing open when opened from Start (or Explorer, with no folder). New terminal commands: `chat` opens Chat on the terminal's folder; `chat-r` (or `chat-remote`) opens Chat with Work Remote's screen. `work` still opens Work with Files.
- Each folder has its own Work window, so browsers, terminals and files stay apart. In Chat, opening another folder's conversation opens that folder's window, in Chat, on that conversation (or brings the window forward if it's open). So do the folder picker under the box, a folder's New conversation here, and its menu's Open its window (was Open in this window). A window with no folder yet takes the folder itself.
- While Claude is working, the model, effort, context and usage buttons don't act; a click shows a note that they can't be used while Claude is working. Before, changing the effort or model then typed into Claude Code's working terminal. `/model`, `/effort`, `/context` and `/usage` typed in the box do the same.
- Fixed: with a panel on Chat's right, the model menu's Effort cards (and More models, Connectors, Skills) opened under the panel. They open to the left when the panel is in the way.
- Through Work Remote, the host also follows a panel maximized on the PC in control and the shared folder folded in the sidebar.

## 2.6.17 — 2026-12-05

- Chat's sidebar lists folders, not just this window's: each with its conversations under it, folding open or shut with a click (kept after a restart). Add one with the folder button by "Folders"; folders you open in Work join on their own, at the top. Drag a folder up or down to reorder. Right-click (or ⋯) for New conversation here, Open in this window, Collapse or Expand, Move up, Move down, Copy path, and Remove from the sidebar (not for this window's own folder). Folders can't be pinned; conversations still can, from any folder.
- A conversation of another folder opens at once and takes the window to its folder (Files, new terminals, new conversations), as the folder picker does. It resumes in its own folder.
- Through Work Remote, the sidebar shows only the host's shared folder.
- A profile picker beside the mode picker under the start page's box: claude (~/.claude) or claudee (~/.claudee), for new conversations, the same choice as Settings' Claude Code profile. In a conversation, the line under the box names its profile next to its mode ("lite · claude").
- A conversation's plan usage (the ring and its panel) is its own profile's, whatever Settings picks; the start page shows the profile new conversations start in.

## 2.6.16 — 2026-12-05

- Work in Explorer's Open with, for every file type it shows: Markdown, text, data and code files, images, video, audio and PDFs. Choose it as the default in Windows Settings › Apps › Default apps › Work. A file opens in the Work window whose folder holds it, else in a new window on its folder. Uninstall takes the registration away.
- Work and Chat show the same panels. Chat opens with the panels Work has, top to bottom in Work's order; one opened or closed in Chat is open or closed in Work too. Chat's limit of two is gone (with side chats, the panels share the room above them). Each view keeps its own arrangement.
- A panel's maximize button works in Chat: the panel covers the whole window, and Restore puts it back on the right.
- Fixed: with many tabs in a narrow panel (Chat's right side), its buttons (maximize, close) went out of sight to the right. The tabs shrink and scroll now.
- Fixed: switching from Chat to Work and back moved the conversation to its end. It stays where it was, side chat too, and Work's panels keep their scroll positions through the switch.
- Fixed: after a rewind (or a Stop), Claude's last words in that turn showed folded as "Thought" though they were its reply. With Claude models, Claude Code writes Claude's thinking empty and the lines meant for you in a thinking block; a turn that ended on one, with no reply after it, now shows it as the reply. DeepSeek's reasoning stays folded.
- A little more room above your messages. When your message moves to the top after you send, the grey lines at the end of the turn before (its time and buttons, a note such as a skill running) no longer peek in above it.
- Copy turns into a tick when it has copied, then slowly fades back.

## 2.6.15 — 2026-12-04

- Chapters for your messages, as in Work's Markdown view: a short dash for each message of yours at the conversation's left, the one in view in blue. Hover to see them as a list of their first lines; click one to go there. A long conversation's dashes sit closer and scroll along.
- Fixed: a message with a picture sent while Claude was working stayed at "Sending…" for good, though Claude had it. Chat now reads such a message, picture included.

## 2.6.14 — 2026-12-04 (built, not released: in 2.6.15)

- Right-click in Chat's box (and other plain text fields: the quote reply box, the address bar, dialogs) shows a text menu, as Windows' own: Undo, Redo; Cut, Copy, Paste; Select All; Check spelling (kept after a restart). On a misspelled word its fixes come first. The terminal and the code editor keep their own right-click.

## 2.6.13 — 2026-12-04

- Setup opens nothing when it finishes: the "Set up your memory" box on its last page is gone. The memory setup is now in Dreaming, Settings › Memory setup, and the last page says so.
- Fixed: through Work Remote, the host's Settings › Usage kept saying "No reading yet" when the PC in control's reading came in after the panel had opened. It redraws as a reading arrives.
- Fixed: a background task's Stop square only opened the terminal. Right after a conversation starts, Chat reads Claude Code's /context unseen, and Stop gave up while that ran; it now waits for it. It also misread Claude Code's task list (its top edge, and the highlight). Checked against a real Claude Code: the task stops, its row goes, and Claude Code counts one shell fewer. Stop also works while Claude is still replying, through Claude Code's own task footer, without interrupting Claude. `npm.cmd run check:task-stop` repeats the check (`-- --working` for the second case).
- Fixed: a message could stay at "Sending…" for good when Chat had opened Claude Code's /usage screen in that conversation to read your plan usage: the message was typed into the screen. Plan usage is now always read in a Claude Code started unseen just for it (your idea), never in a conversation; a reading under a minute old is reused.
- Fixed: plan usage showed your other profile's account. Only readings from the shown profile's own conversations count now, and an old reading says it may be behind.
- Fixed: a rewind (or Fork from here) put your message back without its pictures.
- Fixed: a background task stopped with its square (or by Claude) stayed listed as running for good. Claude Code writes no end for a stopped task, so Chat now takes the stop itself as the end: its own Stop once Claude Code's task list shows it stopped, and Claude's stop from its result.
- Fixed: Chat's Background tasks listed tasks that never existed, which never went away. When a tool's output merely quoted Claude Code's "moved to the background as task …" notice (a search, a file read), Chat took it for a new task, and could mark a finished one running again. Only Claude Code's own notice counts now. The × on a task was checked in a test window: it closes the row, and the row stays closed.
- Chat's messages fade in when they arrive and fade out when they go (a taken-back message, a rewind, a send that failed), instead of popping in and out. A new paragraph of a reply or a new tool call fades in on its own. Opening or switching conversations still shows them at once, and nothing moves the view. Off when Windows is set to reduce animations.
- Dreaming no longer carries its slower backup paths for memory systems older than 0.6.3 (late November 2026): Tonight, Fading, a page's links to the same day, the milestone list and the dream list now take only the current memory system's answers. Work System's setup updates older memories.

## 2.6.12 — 2026-12-04

- Fixed: in Chat's Background tasks, an MCP tool's call (such as lite's shell) that ended while Claude was still working stayed listed as running for good. Claude Code writes that ending differently, and Chat now reads it. Each MCP row also has a × to close it, as you'd close a notification; the call itself keeps running until it finishes.
- Fixed: saving bookmarks, site permissions, profiles, restored tabs, Work's state, Chat's profile and plugins, or Work Remote's accounts could fail now and then with "Could not save" when Windows held the file for a moment (an antivirus scan, the search indexer). The save now tries again for up to half a second.
- The memory system is 0.6.12: its old terminal app (`dreaming --tui`) is gone; Dreaming does everything it did. The bundled Python leaves out Textual and the seven packages only it needed.
- Removed the unused old icons (`archive/old-icons`) and an old screenshot.
- Fixed: Dreaming's suggestion pop-ups sat about 25 px below the middle of the window since dialogs moved below the title bar (2.5.34). They're centred again.
- Tests: Work Remote's two app tests run one at a time, and its download check no longer counts an upload still showing in the tray; both made `test:remote` fail now and then. The Dreaming test waits for a dialog to finish rising in before measuring it.
- Removed a few unused lines (an unused import in Dreaming, an unused helper in MiniBrowser). Node no longer warns about module types when running the unit tests.

## 2.6.11 — 2026-12-04

- Fixed: a message with an image, taken back with Stop and sent again, lost its image. Claude got the text "[Image #n]" instead of the picture. A taken-back message now comes back with its images and files, even when Claude Code had already saved it.

## 2.6.10 — 2026-12-04

- Every move of the conversation's view glides instead of jumping: your message moving to the top after you send, following Claude's steps while it works, the reply's start when it's done, keeping up with the end, and Jump to the latest. Opening a conversation still shows it in place at once, and resizing or zooming keeps the end where it is. Scrolling yourself stops the glide.
- Fixed: typing in a tall message box could make the view flash up each time a line wrapped.
- Removed the old Work Remote dev-server tunnel and page proxy. Nothing used them since the browser started showing the host's own pages. While a window controls another PC, it no longer opens browser pages of its own.

## 2.6.9 — 2026-12-04

- Fixed: after Stop took a message back to the box, a copy of it sometimes stayed in the conversation as sending or sent. After the take-back, the view now goes to the end, not to the start of the previous reply.

## 2.6.8 — 2026-12-04

- Fixed: coming back to a conversation left at its end sometimes showed its middle, and the view shifted slightly as the conversation refreshed. Only your own scrolling now moves the view away from the end, and images keep their size when the conversation redraws.

## 2.6.7 — 2026-12-04

- Fixed: switching back and forth between conversations left at their end slowly drifted up from the end. A conversation now stays at its end while images and formatting finish loading.
- While Claude works, the view follows the newest step, also after you switch away and come back. When the reply is done, its first line goes to the top. Scrolling down no longer stops the following; scrolling up does, and scrolling back to the end while Claude works turns it back on.
- The quote reply box has only the reply field; Ask aside and Copy stay on the first bar. As you type, the box grows upward instead of covering the text you quoted.
- Fixed: a quote chip (or text) in one conversation's box appeared in another after you started a new conversation or forked. A message taken back with Stop after you switched conversations now returns to its own conversation's box.

## 2.6.6 — 2026-12-04

- Each conversation keeps its own place and its own message box. Switching away and back returns to where you were, without scrolling. Text and attachments stay with their conversation until Work closes.
- The quote reply box grows as you type, and Shift+Enter adds a new line. A quote's "With reply" opens a window with the whole quote and your reply.
- Pasted text in your messages shows in full, as typed text does, instead of folding into "Pasted text · N lines".
- Background tasks that Claude Code moved there from an MCP tool show an ⓘ instead of a stop button. Claude Code's task list doesn't hold them, so Chat can't stop them. They end when they finish, or with /exit.

## 2.6.5 — 2026-12-04

- Fixed: a conversation whose first message had large images was missing from Chat's list.

## 2.6.4 — 2026-12-04

- Settings › Claude Code › Model provider: Anthropic or DeepSeek, for new conversations. It replaces 2.6.3's Model setting. With DeepSeek, the model picker under the box lists DeepSeek Flash and V4 Pro. A conversation that ran on DeepSeek keeps DeepSeek's picker.
- Fixed: stopping a background task from Chat failed, then left the conversation showing "Working…" with the next message stuck on "Sending…". The stop now types `/tasks` into Claude Code directly. If it can't stop the task, it says why and leaves Claude Code's task list open in its terminal.
- The box's stop button shows only its spinning ring while stopping, without the square under it.

## 2.6.3 — 2026-12-04

- Settings › Claude Code › Model: the model new conversations start on. Choose Claude Code's default, an Anthropic model, or DeepSeek Flash (1M context) or V4 Pro. DeepSeek conversations run through `claude-deepseek-env.cmd` with your `DEEPSEEK_API_KEY`, as the DeepSeek commands do, and stay on DeepSeek when resumed, forked or asked aside. They aren't available on the claudee profile.
- A background task's stop button stops the task, through Claude Code's own task list, without showing its terminal. While Claude works, or when Chat can't tell which task to stop, the terminal shows instead.
- Stop buttons spin from the click until Claude Code has stopped.
- While Claude works, the conversation follows each new step. When the reply comes, its start goes to the top. Scrolling yourself stops this.

## 2.6.2 — 2026-12-04

- Chat shows what Claude Code shows, in its own UI, or brings up Claude Code's terminal when it can't. What commands print, Claude Code's errors and notices (a hit limit, an unknown command, a failed hook), compaction and recaps now appear in the conversation, and load back after a reload. Failures are amber.
- The working line is Claude Code's own: its word ("Pondering…", or "retrying, attempt 2 of 10" when a request failed), its spinning glyph and colours, the shimmer, and a gentler pulse when Windows' animations are off. A slash command that finishes at once no longer flashes "Working…".
- Background tasks, as in the Claude app: a panel above the box lists what Claude Code still runs for the conversation (shell commands, agents, and tools moved to the background), with their time, their output and a stop button. Tool steps say "still running".
- /color has its own menu, and the session colour edges the message box. The conversation's mode shows under the box. The "/" list also works mid-sentence, for skills. Slash commands show in blue in the box and in your messages. The "/" list leaves out commands the conversation's mode turns off.
- Typed commands with a UI in Chat open it instead of Claude Code's screen: /model, /effort, /context, /usage, /rename, /fork, /fast, /plugin, /mcp, /add-dir, /color, /copy, /resume. Commands Chat doesn't know bring up Claude Code's screen if they open one.
- /exit ends the conversation's Claude Code without showing its terminal, unless it asks about running tasks. The next message resumes it.
- Ultracode in the model menu's Effort list. Fast mode says why when Claude Code keeps it off.
- Rewind is faster. The message is back in the box at once. Esc Esc on an empty box opens Claude Code's rewind, as there. Extra Esc presses after a stop no longer reach Claude Code.
- A conversation that doesn't load offers Resume in the middle, with its progress. Before, it could stay on "Loading…".
- Pick several conversations in the sidebar with Ctrl or Shift and pin, mark, copy their IDs or archive them together.
- Read aloud is gone from replies.
- Through Work Remote, the host shows the /color menu when the PC in control opens it.

## 2.6.1 — 2026-12-03

- Chat's message box, reply box and answer field underline English misspellings as you type. Right-click an underlined word for suggestions, Add to dictionary, and Cut, Copy, Paste and Select all.
- Settings › General: Initial colour, the colour behind your initial when you have no profile picture. Nine to pick from, or your own; light colours get dark letters.
- Through Work Remote, the host shows what's going on in Chat: it follows the PC in control between Work and Chat, on the same conversation and right-side panels, read-only, with replies as they come. Before, switching to Chat from afar left the host on a blank Work page.
- Through Work Remote, the browser runs on the host: the PC in control sees its pages as a live picture and clicks, scrolls and types into them there, and no page loads on the PC in control. Tabs, Claude's browser tools, page dialogs, drop-down lists, file pickers, site permissions and downloads (into the shared folder) all work from the PC in control. Panels Claude opens or closes on the host do the same there.
- Through Work Remote, files attached in Chat on the PC in control upload into the host's folder, not only images.
- Work Remote has a chat between the two PCs, each named by its computer: a round button at the bottom right that opens a small window you can drag anywhere. On a controlled host it's the one thing that takes typing.
- Dreaming, MiniBrowser and computer use stay out of Work Remote.
- Agent tools is one panel: a Browser and a Computer checkbox for each agent, and the Computer use switch with Apps… and Activity…. The browser's … menu no longer has a separate Computer use… item. A blank tab is called New tab.
- Claude's clicks in Work's browser fail with a clear message when they don't reach the page, instead of reporting success.
- Fixed: a page's confirm opened from the PC in control, left unanswered for 15 seconds, ended the session. Downloads and uploads through Work Remote no longer fail when Windows holds a new file for a moment. A message sent in Chat from the PC in control no longer stays below the reply as "Sending…" when that PC's clock is ahead of the host's. A download in progress no longer shows "null" next to it.

## 2.6.0 — 2026-12-03

- Includes 2.5.34 (Chat), which had no installer of its own.
- Chat works through Work Remote. On the PC in control, Claude Code runs on the host in the shared folder, with the host's conversations, settings, plugins and modes; this PC's own conversations step aside for the session and come back after it. Conversations started from afar keep running on the host when the session ends. Only images attach from the PC in control.
- Through Work Remote, the host's terminals and Chat conversations pop up on the PC in control, named by the host's folder, and nothing pops up or sounds on the host while it is controlled. The pop-ups go when the session ends.
- Work terminal pop-ups now play Chat's sound, and Chat's Notifications (all, approvals only, never) and Sound settings apply to them too, in every open window. The sound plays only with a pop-up.

## 2.5.34 — 2026-12-03

- Added Chat, a second view of Work made like the Claude app, for Claude Code. The `</> Work` logo (or Ctrl+Shift+L) switches. Conversations of the folder in the sidebar, with search, archive, fork and rewind; Claude Code runs in the background, never as a terminal tab; questions, approvals and the folder-trust question come up as cards; a message sent while Claude works waits its turn, and Stop or Esc right after sending takes it back.
- Under the box: model and effort, permission mode, the context used (against the model's own window once /context has named it) and plan usage. Both are read from Claude Code when a conversation starts, when you open one whose Claude Code is running, and when you open their panels; the last plan usage reading is kept, so the panel has one after a restart. The mode you pick last is the one new conversations start in. The + menu: files, images and folders, MCP servers on or off for the folder, plugins with their skills, and a Plugins dialog to install, switch or uninstall them.
- Select text in a reply and a small box offers "Reply to Claude": Enter puts the quote, with your reply, in the message box. Side chats ask something aside without touching the conversation; they take a place on the right like Work's panels, below one when it's open. Settings: your name and profile picture (cropped to a round frame as you choose it), notifications (with a sound), the Claude Code profile (`.claude` or `.claudee`), keep the computer awake while Claude works, and Claude Code's own settings and instructions files.
- In Chat's right side, Files opens with its tree closed when a file is open (Work keeps its own). Send is a ↵ that shows once there's something to send, Stop a square, as in the Claude app.
- Dialogs sit in the middle of the whole window and are a little wider. In dark mode Work and Chat share one title bar. The Claude Code manager hides its command line when it runs out of height, so its buttons stay in view.
- `claude` and `claudee` typed in a Work terminal now pop up "Reply ready" and "Approval requested" like Claude sessions started from the manager. Subcommands and `-p` runs are unchanged.
- Agents can show or hide Work's files, terminal or browser panel for you (`work_panel` in `work-browser`).

## 2.5.33 — 2026-12-02

- Added computer use: agents in Work terminals can see and use other apps on this PC through the new `work-computer` tools. It is off until you turn it on in the browser panel's … menu (Computer use…). Each app needs your OK in a pop-up, to look or to use, for as long as that terminal stays open. Screenshots cover every app not approved, and Work itself is never shown or touched. Password managers and Windows' own prompts are never shared, password fields take no typing, and Windows' own keys are refused.
- While an agent uses the mouse and keyboard, a pop-up names it with Stop, and moving the mouse or pressing a key also stops it, until you type in its terminal. One agent at a time holds them.
- Agent browser tools… is now Agent tools…: each agent's browser and computer tools, computer use on or off, Apps… (end approvals, let browsers be used, your own never-shared list) and Activity… (what agents did since Work started; typed text is never kept).
- Work adds `work-computer` to Claude Code, Codex and Grok beside `work-browser`; adding it turns nothing on. Uninstalling removes both registrations unless you changed them.

## 2.5.32 — 2026-12-02

- Work Remote, on the PC in control: upload files from this PC into the host's folder. Right-click a folder or file in the tree and choose Upload from this PC…, or drag files from Explorer onto the tree. Uploads come in pieces, show their progress beside downloads, can be cancelled, and never overwrite: a name already there becomes "name (1).ext". A cancelled or broken upload leaves nothing on the host. Folders can't be uploaded yet.

## 2.5.31 — 2026-12-02

- Work Remote, on the PC in control: download the host's files to this PC from the file tree's right-click menu or the Download button. Downloads come in pieces, show their progress at the bottom right, can be cancelled, and go to Downloads or a folder you choose in the title bar's Work Remote menu.
- Images, video, audio and PDFs now open in the files panel, on the host and on the PC in control. Video and audio stream, so they play and seek before the whole file has come. Through Work Remote, images over 25 MB and PDFs over 100 MB offer Download instead.
- The browser panel on the PC in control is its own: pages load and take input there. The host's dev servers from `.work/launch.json` or `.claude/launch.json` open at their usual address (`http://localhost:5173`) through the session, live reload included, and can be started from a new tab. A page can call another of those servers by its port. The host's local HTML files open read-only from its folder. Other sites load directly. The session's pages and their data are cleared when it ends.

## 2.5.30 — 2026-12-02

- Work Remote, on the PC in control: zoom (Ctrl + / Ctrl − / Ctrl 0), text zoom, pin, book mode and hidden top bars work again. They change only that window; the controlled PC stays locked.
- Pasting into a terminal on the PC in control uses that PC's clipboard. Text goes to the other PC's terminal, and an image pastes into Claude Code there (scaled down if it's over 4 MB). Other programs take only text through Work Remote.
- `work-remote` and `work-r` close the terminal they were run from once Work shows, as `work` does.

## 2.5.29 — 2026-12-01

- Added the Work network: a private network for Work Remote only, so two PCs need no relay address or tunnel. The PC that stays at home makes it in Connection settings, and each other PC joins once with its pairing code. Work runs EasyTier 2.6.4 (LGPL-3.0, shipped unmodified with its licence) without administrator rights, drivers or a network adapter. Community shared nodes introduce the PCs, which connect directly when they can. Each PC lets the network reach nothing but the home PC's relay port. Windows may ask once whether to allow EasyTier.
- Uninstalling can now remove everything: it asks whether to delete Work System's data, and always removes setup's caches, the notification settings and its EasyTier's firewall rules. Memory folders stay.

## 2.5.28 — 2026-12-01

- Added Work Remote’s command launchers, local accounts, and encrypted sharing through a relay. The host runs file, terminal, and browser tab actions; live web pages are not displayed on the remote PC yet. No public relay ships with this build.
- Work Remote connects the two PCs directly when it can (WebRTC, like RustDesk), after signing in through the relay, and stays on the relay when it can’t. The title bar shows Direct or Relay. A Connection settings screen chooses direct or relay-only, the relay address, and STUN servers.
- The relay requires hosts to prove their key, limits joins per route and per source, and carries large messages over slow links; hosts throttle repeated wrong passwords. Messages travel in batches, so a busy terminal no longer ends a session through a slow tunnel.
- Claude sessions started from the Claude Code manager now pop up “Approval requested” as soon as Claude asks to use a tool, and “Reply ready” as soon as it finishes, instead of after 6 and 60 seconds without typing. No pop-up appears while you’re looking at that terminal. The hooks run without a shell, so they also work on PCs without Git Bash.

## 2.5.27 — 2026-12-01

- Removed the file-drop hint from MiniBrowser's new-tab page. Ctrl+O and file drops still work.

## 2.5.26 — 2026-12-01

- MiniBrowser can be selected for local web pages, PDFs, images and read-only text files in Windows Default apps.
- Open local files with Ctrl+O, the browser menu, or a file drop on the tab bar or new-tab page. Markdown renders without active content, and large text previews are bounded.

## 2.5.25 — 2026-12-01

- MiniBrowser can be selected as the Windows default browser. It asks before handing supported sign-in links back to desktop apps.
- Work pastes clipboard images into Claude Code drafts directly instead of waiting for the CLI to read the Windows clipboard.

## 2.5.24 — 2026-12-01

- Fixed terminal startup output, restart races and closed-tab cleanup.
- Memory system 0.6.11 adds experimental `mem reach`: a short cue can suggest a level, then a gist or a cited block. Ordinary recall is unchanged.

## 2.5.23 — 2026-11-30

- Added as-you-type spelling underlines in supported terminal agent prompts.
- Added desktop pop-ups for terminal notifications, with a button that opens the originating Work terminal.
- Tightened Work renderer, agent lookup, browser permission, and per-terminal browser tool boundaries. MiniBrowser counts trusted gestures for downloads.
- Work publishes saves safely and shares concurrent dev-server starts. Dreaming bounds calls and the memory log recovers interrupted appends.
- Updated Electron and CPython, locked the release package inventory, and added owned browser-tool registration cleanup on uninstall.

## 2.5.22 — 2026-11-30

- Fixed text and image paste in Work’s terminal. Ctrl+Shift+V remains text-only.
- Work’s browser tools send clicks and keypresses and capture the viewport or a pane while the panel is closed. Screenshot failures return a bounded error.
- MiniBrowser clears a copied password after 30 seconds if it is still on the clipboard.

## 2.5.21 — 2026-11-30

- Drag browser tabs left or right to reorder them in the same window. Removed the six-dot grip and browser-only tear-off window.

- Work browser tools use the same live tabs with the panel open, closed or never opened. Ordinary actions no longer open the panel, reveal Work or take focus. Use `browser_open_panel` to open the panel explicitly.
- Fill and targeted keypresses return candidate refs without sending input when several controls match. Inspect and target controls in same-origin frames and open shadow roots.
- In Work’s terminal, Ctrl+V passes an image-only clipboard through to the CLI’s image-paste shortcut. Use Alt+V in Claude Code on Windows; Ctrl+Shift+V remains text-only.

## 2.5.20 — 2026-11-30

- Drag Work’s browser grip outside the window to move all its tabs, including pages taken over from MiniBrowser, without reloading. The browser menu offers the same move.
- Middle-click closes terminal tabs and works in Work’s other tab strips and Dreaming’s closable tabs without starting autoscroll.
- Browser inspection exposes individual controls and their states. An ambiguous click returns candidate refs without clicking.
- Browser tools can wait for expected page content or a changed value and report that separately from sending a click. Scroll and screenshot a specific pane, including horizontal scrolling.
- Dreaming’s memory setup no longer shows `null` in the update footer or when a version is missing.

## 2.5.19 — 2026-11-30

- The Claude Code manager opens with all sections collapsed.
- Create a blank system prompt from the Claude Code manager and reuse its folder when saving a mode without overwriting the prompt.

## 2.5.18 — 2026-11-30

- Work’s Claude Code manager opens from the terminal menu. Launch a session with selected tools, save a mode, or create commands for Claude, DeepSeek, and the second Claude account.
- Right-click a mode to manage its commands. Custom modes can be renamed or sent to the Recycle Bin; hand-made commands stay untouched.
- Copying or quoting terminal output skips the left transcript gutter.

## 2.5.17 — 2026-11-29

- Work checks the disk version when saving a draft. Compare the two versions, overwrite deliberately, or save a separate copy.
- MiniBrowser isolates recovery profiles and removes plaintext email labels and lookup keys when opening existing autofill stores.
- Memory setup records its exact registrations for uninstall and pins bundled Python even when it is first on PATH. Releases use a reviewed file list and checksum-pinned vendor assets.
- Runtime tests remove their own successful fixtures and keep failures for diagnosis.

## 2.5.16 — 2026-11-29

- Work offers Save, Discard, and Cancel when closing a window with unsaved files. Ctrl+S still saves directly.
- Dreaming shows Tonight and its first preview before loading secondary sections and warming milestones. Memory setup stages code upgrades, backs up the previous files, and recovers interrupted updates on retry.
- MiniBrowser saves distinct cards with the same last four digits, name, and expiry. The preview form practice page includes a two-card test.
- Work and Dreaming use separate Vite caches in source preview. Form practice is available from both the preview console and the standalone preview.
- The installer finish page introduces Work System and offers **Set up your memory**.

## 2.5.15 — 2026-11-29

- The first thread preview in Milestones now honors **Scroll to bottom**. Returning to Milestones keeps the thread and position you left.

## 2.5.14 — 2026-11-29

- Dreaming’s People, Profile and Milestones show a toast when their Suggestions button has nothing to review.
- Dreaming’s Scroll to bottom setting controls whether clicking a thread scrolls to its end. Clicking a milestone always scrolls to that entry. Rows under threads start collapsed; the Milestones toolbar can expand them without changing the preview.
- Right-click Dreams in Dreaming’s sidebar or a dream in the list to open the dreams folder in Explorer.
- The Diary opens **About the diary** from its toolbar instead of a row above the calendar.

## 2.5.13 — 2026-11-29

- Dreaming aligns the startup Loading… and Nothing open messages at the same height.

## 2.5.12 — 2026-11-29

- Dreaming starts a fresh memory process after Setup and shows a retryable error instead of a blank window if startup fails. While it reads, the sidebar stays visible and the two panes show Loading… and Nothing open. Tonight appears when the initial reads finish.
- Each view remembers its selection and preview until Dreaming closes. Search also keeps its text and results when you switch views, but starts empty on a new launch.
- Suggestion cards are centered, use the tabs’ blue accent, and have a red Decline button.

## 2.5.11 — 2026-11-28

- Dreaming opens its window with the panes blank while it reads the initial views and prepares milestone pages. Tonight and its first preview appear together. Opening a prepared thread reuses its measures until the underlying memory changes.
- Memory system 0.6.8 adds the milestone preparation call. Update the memory through Setup to reuse the prepared pages.

## 2.5.10 — 2026-11-28

- Work's browser tools reject clicks on disabled, hidden or covered controls rather than clicking through from JavaScript. Element refs no longer repeat across pages or tabs; an old ref fails rather than targeting a different control. Console replies and MCP screenshots flag website content as untrusted.

## 2.5.9 — 2026-11-28

- Work opens the file tree, terminal and Markdown previews without starting the source editor. The editor loads the first time you open source; Markdown previews still follow disk changes before an editor is open.
- With memory system 0.6.7, Dreaming can show word matches for the first search while meaning search is getting ready. Later queries use the full search directly.

## 2.5.8 — 2026-11-28

- Dreaming opens the selected level without counting every other level. The full total is calculated when you open the storage pop-up. An all-level search shares one index and query embedding across the levels.
- Diary, milestone and dream pages ask only for links to the dates they show. Update to memory system 0.6.6 for these changes.
- Work refreshes just the file-tree branches affected by disk changes, preserving untouched rows and leaving closed folders unread.

## 2.5.7 — 2026-11-28

- Dreaming starts reading while its window opens. Tonight shows the diary, newest dream and milestones without waiting for Fading or a token count across the whole memory. The dream preview no longer loads every other dream to find its neighbours.
- Memory system 0.6.5: the Dreaming pipe starts without loading the numerical stack, and the dream list reads its log once for all moon calculations. Update the memory system in Setup for the full startup improvement.

## 2.5.6 — 2026-11-28

- Dreaming loads faster on a long history: the memory system keeps the store open between the app's calls, so the log is replayed once and again only when it changes, instead of for every call (each view, each status line, each moon).
- Memory system 0.6.4: the store kept between calls (a changed config.json opens it again; a change in the log drops its parsed blocks, so a block sealed since is never read from memory).

## 2.5.5 — 2026-11-28

- Dreaming opens on **Tonight**: today's diary entry, last night's dream, the latest milestone, the memories fading most and how the memory is doing, each opening on the right.
- **The moon**: a chance drawn as a phase. On a dream, how likely it is still in mind; on a block in Levels, how likely it is to be recalled today.
- **Diary** is a calendar, a day you wrote on showing its title; an entry reads as a page on ruled paper that leafs to the days before and after. The arrow keys move through the days written, and the calendar follows the page.
- **Milestones** lists the threads by their newest milestone; a click lays one out with its milestones (one thread at a time) and opens its page, which runs down to the milestone chosen. A thread reads as a page, its milestones down a line in its colour, her words set apart, the numbers small.
- **Dreams** lists the nights with their moons and first words; a dream opens as a night page, in dark mode filling the panel and fading into it at the edges.
- **Profile** opens and closes its folders as in Explorer, with pictures shown on the right (a folder's as a grid) and other text files as text.
- A diary page, a dream and each milestone link to the others of their day; a link takes the sidebar and the list along.
- MiniBrowser saves emails, cards and addresses as well as passwords. What a submitted form brings that is new is offered to save, one at a time (a checkout's card, then its billing address); clicking into a field one of them can fill brings the fill list up by itself, once a page, and the key button in the address bar brings it back. Nothing fills without a choice. A billing address fills the billing fields, not the shipping ones. A card keeps its number, name and expiry, never its security code, and fills only on a secure page; a security code typed in a password box is no longer taken for a password. Everything is encrypted with the Windows account. **…** › **Passwords, emails, cards and addresses** shows them in four sections: show, copy or delete a password; add or delete an email; add, show or delete a card or an address. An address is all encrypted.
- Fixed: in Work's terminal, under a program that tracks the mouse (Claude Code), every click was taken as the start of a selection, so the program never got it. A press now waits to see: moved a few pixels, it selects as before; released in place, it reaches the program as a click.
- For development: `npm run preview` (Work), `preview:dreaming` and `preview:console` run the apps from source with live reload, without building the installer. The console's **M** opens MiniBrowser, with a form practice page at http://localhost:5175/.
- Milestones, Dreams and Tonight open much faster: a list no longer checks and measures every thread or opens every dream, and a thread's page reuses the word statistics while nothing has changed.
- Memory system 0.6.3: the level rows carry each block's recall chance, the thread list its milestones and the dream list each dream's opening; the guide follows the app.

## 2.5.4 — 2026-11-28

- Fixed: the suggestion pop-ups said "No suggestions." Dreaming passes only the memory calls on its list, and the two new ones were missing. A test now checks that every call the pages make is on the list and answered by the memory system.

## 2.5.3 — 2026-11-28

- Suggestions from a wrap-up come up one at a time in a pop-up, like New person: **Add**, **Decline** or **Later**. People, Profile and Milestones each ask about theirs when opened, and a sparkles button brings back the ones put off. Profile lines go into their file and section, milestones into their thread. Once decided, a suggestion never comes up again, and a suggestions file with nothing waiting leaves the list. Before, profile lines and milestones had no button at all.
- Memory system 0.6.2: `memsys/suggestions.py` and its tests.

## 2.5.2 — 2026-11-28

- Every window with the system's title bar shows its app's sign drawn alone in the title bar's text colour, light or dark, as the developer tools windows already did: Dreaming's brain in the memory setup window, Work's `</>` in pop-ups from pages shown in Work, MiniBrowser's window in its pop-ups. No more white tile on a dark title bar. The taskbar keeps each app's icon.

## 2.5.1 — 2026-11-28

- Scrollbars match the theme everywhere: the thin rounded thumb Work uses in its file tree, in every scrolling area of Work, Dreaming, MiniBrowser and the memory setup window. In dark mode there is no longer a light track with arrows.

## 2.5.0 — 2026-11-27

- One install for everything: setup brings the Dreaming memory system (0.6.1) and its own Python 3.12, with the packages it needs. On its last page, **Set up your memory** (ticked) opens the memory setup. It finds the `.dreaming` folders already set up on this account by their agents' hooks, updates the ones you tick (code and docs replaced, the old files kept in `backup/`, the memory never touched), or makes a new one. It shows what each folder's installer would change for your agents and does it only when you agree. Nested memories keep the memory system's rule: the nearest `.dreaming` serves a session.
- The hooks then run Work System's Python. Uninstalling takes those hooks away and leaves every memory; an upgrade leaves them in place.
- Dreaming opens the first memory set up on this account when it has none saved, and uses Work System's Python when the one it had is gone. The terminal app stays (`dreaming --tui`).
- The memory system's code now lives in this repository (`memory-system/`).

## 2.4.7 — 2026-11-27

- Codex in a Work terminal finds its Work window. Codex starts its tools from a shared background server that belongs to no terminal, so Work could not tell which window they came from. In Work terminals, `codex` now runs `codex --no-daemon`. Everywhere else Codex is unchanged.
- The agent browser tools work behind your screens: with Work minimized, behind other windows, hidden in the tray, or with its browser panel closed. Pages keep running in the background, pictures are taken without showing them, and Work never takes the keyboard. When a page can't be pictured out of sight, or won't finish loading, Work comes up for a moment and then goes back down.
- New tools: `browser_press` (Enter, Escape, Tab, arrows, shortcuts like Control+A, or typing text key by key), `browser_tabs` (list, select, open, close; a link that opens a new window is followed into its tab), `browser_wait` (for text or an element), `browser_console` (console messages, failed loads, failed requests and HTTP errors). `browser_navigate` opens the browser panel and a tab when there are none. The terminal script has the same commands.

## 2.4.6 — 2026-11-27

- Codex in a Work terminal can use Work's browser again. The Codex app rewrites Codex's settings, which dropped Work's `work-browser` registration, and Work, going by its own note, never added it back. Work now checks each agent's real registration on start and adds it again if it is gone (not if you removed it through the menu). **Agent browser tools…** shows what each CLI has now.
- Dreaming starts the same way on every launch: Levels, level 1, its latest block previewed. Nothing from last time is reopened.
- `work` and `minibrowser` (or `mini-`) in a terminal say "Opening Work..." and "Opening MiniBrowser...", as `dreaming` says "Opening Dreaming…".

## 2.4.5 — 2026-11-27

- Each launch opens every app at its default size, centered on the screen: Dreaming at 1280 × 800 with its default layout (the sidebar's width, the Detail panel's share), MiniBrowser at 480 × 640 (3:4), also when it comes back from the tray. Work already did. Within a session, the sizes you set stay; Dreaming's kept tabs still come back.
- MiniBrowser's developer tools window has MiniBrowser's window drawn alone in the title bar's text colour (no tile, no outline), as Work's has its `</>`; it follows the light/dark button.

## 2.4.4 — 2026-11-27

Dreaming:

- A filter at the left of the Memory panel's bar (Ctrl+F), with Work's blue ring: it narrows the view's list as you type (Levels, Profile, Diary, Milestones, Dreams, Fixes, Skipped); on People it finds a person on the net. Esc clears it. The sidebar's filter is gone.
- Levels are picked in the storage pop-up: a click on a level opens it. The level tabs are gone.
- People's types (Family, Friends…) moved into its filter menu, first, with their colours and counts.
- Book mode, as Work's: a 4:3 window, 80% of the screen's height, centered.
- Fixes: the list leads with what a fix does (Correct, Take out, Undo update) and gives its reason the room; a fix opens as a page (what it is, who suggested it, why, and the change), not one block of code.

Work:

- A double-click on a kept file tab makes it the preview again, as in Dreaming (the preview there was closes; a file with unsaved edits stays kept). The tab menu has "Let the next file replace it".

## 2.4.3 — 2026-11-27

Dreaming:

- The Detail panel is open by default. A view you go to previews its first thing there (the first block, file, thread or dream; on People, the person you chose last, or you). Log and Care's views have nothing to preview, so the panel steps aside; hidden, it keeps its tabs.
- Right-click menus, native as Work's: on rows (Open, Open in a new tab, copy the ID, title or path, Show in Explorer, Open with default app), on Detail tabs (Copy, Show in Explorer, Reload, Keep open or let it go, Close, Close the others, to the right, all), on people in the net, on fields (Cut, Copy, Paste, Select all) and on selected text.
- Ctrl + / Ctrl - zoom the window and Ctrl 0 resets it; text zoom (the Aa button) sizes only the reading text, as in Work. Ctrl+Tab goes through the Detail tabs.
- Search's dates use a calendar of Dreaming's own, which follows light and dark (the browser's stayed light).
- Settings fill the panel; a check's or a rollback's result opens in a dialog in the middle. The Doctor's result and the loading lines sit in the middle of the panel.

## 2.4.2 — 2026-11-27

Dreaming:

- Only a double-click on a tab keeps it; a double-click on a kept tab makes it the preview again (the other preview closes). A double-click in the main panel's lists or on the People net keeps nothing.
- Going to another view closes the preview tab; the Detail panel closes when no kept tab is left.
- The level tabs show no counts. The storage button in the Levels header shows how full each level is: blocks, tokens of the limit, and the last update. A level over its limit has its tab in red.

## 2.4.1 — 2026-11-27

Dreaming, after its first use:

- The Detail panel works as Work's file tabs: a click opens in one preview tab (its name in italics) that the next click replaces; a double-click, on a row or on the tab, keeps it open, so the next opens beside it. A block or person opened from inside a person keeps that person's tab.
- Profile, Diary and Milestones list their files and threads in the main panel, as Levels lists blocks; the one you open reads in the Detail panel, with a thread's Edit, History and Delete there.
- A view still loading when you go to another can no longer draw into it: clicking Profile, then People, no longer showed the profile files under People.
- The sidebar's Memory, Life and Care are headings now, not folders that close.
- Search shows every filter, with date pickers for From and to; dates alone are enough to search.
- Searching no longer hangs on "Searching…": the memory system's `memtool --pipe` loads its modules before taking calls (its first two searches at once deadlocked; fixed in the `.dreaming` folder).

## 2.4.0 — 2026-11-27

- **Work System**: Work, MiniBrowser and Dreaming in one install. Setup, its finish page and the uninstall entry use the new name; the installer is `Work-System-Setup-<version>-x64.exe`. The app ID and install folder stay, so the upgrade keeps the current install and its data.
- **Dreaming**, the third app (`dreaming/`): a window onto a Dreaming memory (a `.dreaming` folder), with its own `Dreaming.exe`, Start entry, icon (the brain, on the tile of the other two) and app ID `local.dreaming`, in the host Work and MiniBrowser share. It is built from Work's parts: its title bar, dockview panels, tree, path row, tabs and Markdown view are imported from `work/src`. It talks to the memory only through `memtool --pipe`, a Python process of that folder, and passes only the calls on its list. Its light/dark is the one the other two share. Its settings are in `%APPDATA%\Dreaming`.
- `dreaming` in a terminal (the memory system's own command) starts Dreaming on that folder and closes the terminal once the window shows, as `work` does.
- Work's **…** menus have **Start Dreaming**.
- The host stays while Dreaming has a window; closing Work or MiniBrowser's tray Exit leaves Dreaming open.

## 2.3.6 — 2026-11-26

- MiniBrowser's detached developer tools use the dark MiniBrowser window icon in dark mode.

## 2.3.5 — 2026-11-26

- `minibrowser`, and its short form `mini-`, close the terminal they were run from once MiniBrowser shows, as `work` does (terminals inside Work stay). MiniBrowser opened this way is maximized, also when it was already open or in the tray. The commands are now a small program (`minibrowser.exe`, `mini-.exe`, from `work/build/launchers/minibrowser.cs`) instead of a batch file, which from PowerShell could not tell which terminal to close.
- Work's **Open MiniBrowser** places it about a third of the screen's width from the right edge, at its default size.
- The unused dark icons from 2.3.2 moved to `archive/old-icons`.

## 2.3.4 — 2026-11-26

- `minibrowser` in a terminal opens MiniBrowser, or brings it back from the tray, next to `work` for Work (`minibrowser.cmd` in the install folder, which setup puts on PATH).
- MiniBrowser's icon is its original white tile with the black window again, everywhere, matching Work's.

## 2.3.3 — 2026-11-26

- The taskbar did not follow the light/dark button, so the apps' icons are fixed again. MiniBrowser always uses its dark tile, also as its program file's icon (`Mini Browser.exe`), so its Start entry and pins show it too. Work always uses its original icon. Only MiniBrowser's tray icon still follows the button.

## 2.3.2 — 2026-11-26

- The light/dark button switches the apps' icons too. In dark, every window of both apps (and their pop-ups and MiniBrowser's developer tools) has a dark tile with a light glyph, in the colours of the dark top bars, on the taskbar, in Alt+Tab and in the title bar. MiniBrowser's tray icon now follows the same button instead of Windows' mode. Shortcuts and taskbar pins keep the program file's white icon, which cannot change. New icons: `assets/icon-dark.ico` and `work/build/work-icon-v3-dark.ico`, made by `scripts/icon.cjs` (Work's from its own icon, so the shape is the same).
- Work's unused old icons moved from `work/build` to `archive/old-icons`.

## 2.3.1 — 2026-11-26

- Work's title bar shows its `</>` again. Work's developer tools window now has the same `</>` in its title bar, dark on a light frame and light on a dark one, and it changes with the light/dark choice (`assets/devtools-light.ico`, `devtools-dark.ico`). The taskbar keeps Work's app icon.
- MiniBrowser's hidden top bars now work as Work's. The page stays still and the bars slide over it in 0.15 s with a soft shadow, drawn in a clear layer above the page. A 6 px strip on the top edge brings them the moment the pointer touches it. A menu opened from them keeps them out. Hiding fills the window at once while the bars slide away; showing them is immediate. This replaces 2.3.0's sliding page.

## 2.3.0 — 2026-11-26

- The words for moving tabs are the original ones again: **Open in Work** and **Recover tab from Work** on MiniBrowser's tab button, **Take over MiniBrowser** and **Release MiniBrowser** in Work's browser menu.
- Work's title bar shows Work's app icon, the same picture as its taskbar entry and developer tools window, instead of a drawn `</>`.
- MiniBrowser hidden to the tray comes back when it is opened from Start or its taskbar pin.
- MiniBrowser's top bars move more smoothly when hidden: they start to come as the pointer touches the top edge, the page slides back over them before they go (no blank strip), and the hide button and Escape slide the page too instead of jumping.
- On a dark Windows taskbar, MiniBrowser's tray icon is a light outline of its window, without the white tile (`assets/tray-dark.ico`). It changes with Windows' own light or dark mode, not with the apps' choice.
- Setup refreshes Windows' icon cache, so taskbar pins and jump lists stop showing MiniBrowser's icon from before 2.1.

## 2.2.0 — 2026-11-26

- The browser is called **MiniBrowser** everywhere: window titles, the tray, menus, messages, developer tools, the Start menu entry and setup. Its program file and data folder keep their old names (`Mini Browser.exe`, `%APPDATA%\Mini Browser`), so pins and data stay where they are.
- One pair of words for moving a tab between the apps: **Move to Work** and **Move back to MiniBrowser**, on MiniBrowser's tab button and in Work's browser menu. They replace Open in Work, Recover, Take over MiniBrowser and Release MiniBrowser.
- Pressed buttons in dark mode use plain grey instead of a blue tint, in both apps.
- Work's title bar has no divider between the hide-bars button and the text zoom button; the one before the panel buttons stays.
- Work keeps its saved state in memory: it reads `state.json` once instead of on every tab change in MiniBrowser.
- The agent browser tools and the terminal script (`$env:WORKSPACE_BROWSER_CLI`) both use the one authenticated named pipe. The local HTTP bridge and its port are gone, and `bridge.json` holds only the pipe's token.
- The light/dark code for pages is shared by both apps (`src/page-theme.cjs`).
- Work's main process is split into parts: saved state, files, terminals, dev servers, the agent bridge and agent registration. MiniBrowser's profile actions and tab dragging have their own files too.

## 2.1.1 — 2026-11-26

- Mini Browser shows local files as plain text only when their extension is a text type. Songs, documents and photos such as `.flac`, `.doc` and `.heic` no longer open as garbled text.
- Work saves its state to a temporary file first and then swaps it in, so a crash while saving no longer loses the theme, last folder or agent settings. A damaged state file is kept as `state.corrupt.json`.
- The agent browser tools: their instructions are one line about the tools, with no claims about sign-ins.
- **Open in Work** while Work's folder picker is open says to choose a folder first, instead of doing nothing.
- Work's file, terminal, state and shell requests are answered only for a Work window's own page, and each terminal only for the window that opened it.

## 2.1.0 — 2026-11-26

- One light/dark choice for both apps. The sun/moon button in either one switches every Work and Mini Browser window, and the pages in them. Work keeps the choice; a dark setting from Mini Browser 2.0 is carried over once.
- Colours: dark mode is the Clean look (neutral greys, blue accent) in both apps, and the active tab in both apps has a blue line along its top, in light and dark. Light mode: Mini Browser uses Clean light; Work keeps its own white and greys. Menus drawn above a web page, Work's dialogs, the source editor and the terminal follow light and dark.
- Mini Browser has a new black-and-white icon in Work's style: a browser window on a white tile.
- Work's reading view: with the mouse over rendered Markdown, a small label shows the source line it came from ("line 12", or "lines 12–14" for a paragraph over several lines). List items and table rows have their own lines.
- Both apps share one set of sizes and shapes (`src/ui/tokens.css`), and Mini Browser now uses the same Lucide icons as Work. Window buttons are 46 px wide in both, 40 px in a Mini Browser window narrower than 640 px, so its tabs keep their room. Menus, notices and the address field look the same.
- The title-bar buttons come in the same order in both apps: theme, pin, window shape, hide top bars. Work's text zoom and panel buttons follow.
- Work's files **…** menu: **Open in MiniBrowser** shows the open file in a Mini Browser tab; with no file open it reads **Open MiniBrowser**, as in the browser menu. Mini Browser can now show local files: from Work, or by typing a `file:///` address or a path such as `C:\notes\page.html`. Markdown and other text files show as plain text, as in common browsers. Network shares stay blocked, and websites still cannot open local files.
- Work's **Agent browser tools…** opens in Work's own dialog, which follows light and dark; **Release MiniBrowser** has its own icon.
- Mini Browser: the Work button by the address bar is gone. The Work button on each tab is now the only way to open a tab in Work or recover it.
- Work's browser panel: a pill address field like Mini Browser's, a loading bar, and keyboard focus rings on buttons and tabs.

## 2.0.0 — 2026-11-26

- One installer and one Electron host for Work and Mini Browser, with separate Start menu shortcuts, icons and taskbar identities. No desktop shortcuts.
- Live tab moves use the original view and browser profile. Removed separate-install pairing and the old frame-streaming fallback.
- Agent browser tools use the native `work-mcp.exe` helper and an authenticated named pipe. Work still registers the tools on start, and its browser menu can add or remove them.
- Both executables use the hardened Electron fuses. Setup keeps the existing data locations and asks before removing older separate installations.

See [Work’s earlier releases](work/CHANGELOG.md) and the `mini-1.9.12` Git tag for the pre-merge projects.
