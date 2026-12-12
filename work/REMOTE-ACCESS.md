# Work Remote

Open a live Work folder from another computer. **One computer controls the session; the host does the work.** Both apps draw their own view of that one session. This is not remote desktop, screen sharing, or a separate viewer for agent sessions.

## Start with `work-remote`

`work-remote` and its short name `work-r` open a Work Remote window on the terminal's folder. It is the one temporary Work window that can switch to Work Chat, for its one folder. It has its own tray icon (a radio tower, light or dark), numbered when there are several: "Work Remote (2)". Its X hides it to the tray and the session goes on; the icon's **Exit** ends it. The launch screen has two main choices:

- **Create a Work account.** For the folder the command ran in. If that folder is already open, its live Work window is used rather than a second copy. The account is made on this PC and the window is shared. You keep controlling Work here until a remote sign-in takes over.
- **Sign in to a Work account.** On the other PC: the connection code shown on the host, then the folder's account name and password. It opens the host's live session, not a copy of the folder. Later, pick the entry from the **history board**.

The launch screen can't be dismissed: Work is usable behind it only once the folder is shared or this PC has signed in to another. Until then only the window's Minimize, Maximize and Close work. Stopping sharing, deleting the folder's account or disconnecting brings the screen back.

A Work account belongs to **one folder on one host**. Accounts are kept in Work's own data, not in the folder or its repository. **Manage accounts** lists the accounts made on this PC: share one again, turn sharing off, change its password, or delete it. Deleting an account ends any connection using it and refuses later sign-ins, even from a PC that saved the password.

After a successful sign-in, the history board keeps the host, account name and password. The password is stored on that PC with [Windows-backed encryption](https://www.electronjs.org/docs/latest/api/safe-storage) and never shown. Picking the entry signs in again without retyping it.

## When sign-in works

The host checks two things:

1. The **folder's Work window is open and shared through Work Remote**.
2. The sign-in matches the account made for that folder on the host.

**Sharing at sign-in.** Sharing ends when Work closes, and a folder is shared again only from its window, unless you turn on its switch in Work Chat's **Settings › Remote › Work Remote: share at sign-in** (off for every account at first). Then, when Work starts at sign-in, it opens that folder's Work Remote window and shares it by itself, in the tray unless **Show Work Remote at sign-in** is on. It keeps trying while the network isn't there, and again if the line drops; **Stop sharing** ends that until the next sign-in. The other PC still needs the connection code, the account name and the password. This needs **Start at sign-in** (Settings › General), and starts only once you have signed in to Windows.

An ordinary `work` window doesn't become reachable because its folder has an account. Signing in never opens a closed folder, starts Work on the host, or wakes a sleeping PC. The host must be awake and the shared window open; it can be minimized or hidden in the tray. If the window changes folders, the session ends rather than carrying the old account's access into the new folder.

If a PC is already in control, another valid sign-in gets **In use** instead of displacing it. Wrong passwords slow down: after a few failures each account waits longer before another password is checked, up to a few minutes, and a sign-in gets **Too many attempts** meanwhile, even with the right password.

## Who can do what

**Before the handoff:** the host controls the window as usual.

**After the handoff:** only the PC in control operates Work. The host shows the same changes, but its clicks, shortcuts and typing reach nothing in the folder. On the host:

- **Minimize** or **Maximize** changes only the host's window; the session goes on.
- **Close** disconnects the other PC at once. A save-or-discard question is handled on the host after the disconnect.
- The **chat** (the round button at the bottom right, on both PCs) is for talking to the other side, each named by its computer. On the host it is the one thing that takes clicks and typing. It opens by itself when a message or a file arrives and starts empty each session.
- **Files in the chat** (3.2), either way: the paperclip, a drop on the chat (or its folded button), or a paste (a copied file, or a picture such as a screenshot). Each file is a card with its name, size and progress; the other PC saves it by itself, whole, in its folder for Work Remote's files: Downloads unless changed from the chat's folder button (the PC in control's downloads go to the same folder). A click on a card opens that PC's copy, the folder button beside it shows it in File Explorer. The host's files can come from any folder: the PC in control can fetch only the files the host sent, once each, during the session. Files received are saved outside the shared folder, and there is no size limit.
- **Ask for control**, in the note at the bottom, asks the PC in control to hand control over. It reads **Asking…** until the other PC answers (or a minute passes), and the window asked flashes in the taskbar if it isn't in front.
- **Each PC's pointer** (3.2) shows on the other's window, as an arrow with its PC's name, whoever has control, so either side can point at something. The windows can differ in size, so a position goes as a part of the window (a message of the conversation, Chat's box, a panel, a dialog, the title bar) and how far across it, and lands on the same thing on the other side. A click shows as a ring. Not drawn over a browser page, which lies above Work's window.

**Handing control over** (3.1.2): a session always starts with the PC in control in charge. From its pill in the title bar, **Give control to …** hands control to the host without disconnecting: the host works as usual, and the other PC watches. It sees the host's window as it changes (files, terminals, Work Chat and its conversations, the browser's pictures) but its clicks and typing reach nothing there. It can still read the shared folder's files and download them. Either side can ask the other for control (**Ask for control**, in the note or the pill; the pill's menu works while watching since 3.2), and the side that has control answers **Give control** or **Keep control**. While the host has control, its pill reads **Watched by …**, with Give control and Disconnect.

If the PC in control disconnects, or the network drops, control returns to the host once it notices. A reconnect earns control again and replays nothing. There is no simultaneous typing and no merging of edits.

## What goes over the wire

The host owns the session and runs the work. The PC in control draws its own file tree, editor, terminals and panels; it gets no video. The pointers go as parts of the window, not screen coordinates, and move nothing.

- **On sign-in**, the host sends what's needed to show the folder: tabs, panels, unsaved drafts and the terminals' current state. File contents come as they're opened, never the whole folder.
- **During use**, Work actions and their results. An edit changes the host's draft and both editors show it; **Save** writes the file once, on the host. Terminals run on the host and their output reaches both views.
- **On reconnect**, the current state, then new changes. Old edits, saves and terminal input aren't replayed.

The host checks that each action comes from the PC in control, is meant for the shared window, and is one Work Remote allows. **The shared folder holds** (3.0): Files reach only that folder's files, with links and junctions followed to where they really are; the conversations read, resumed or forked are only that folder's; folders outside it can't be added to Claude Code. A whole file opened from the other PC is at most 4 MB; a bigger one is downloaded in pieces. It is still **not a sandbox**: terminals and Claude Code run as the host's Windows user, in that folder, and can do what that user can. Share a folder only with someone you'd trust with that. The connection gives no control of the Windows desktop, MiniBrowser or Dreaming.

## Connecting

No VPN, public IP or port forwarding. Both PCs make outbound connections only.

- **The Work network** (the usual way). On the PC that stays at home, **Connection settings › Work network › Make one on this PC** starts a private [EasyTier](https://github.com/EasyTier/EasyTier) network that carries only Work Remote, and shows its **pair code** (`WN1…`). Each other PC pastes it once. EasyTier runs without administrator rights, a driver or an adapter, and lets nothing else in: the home PC admits only Work Remote's relay, which runs inside its Work; the others admit nothing. Shared nodes run by EasyTier's community introduce the PCs; they connect directly when they can, otherwise through those nodes, which see only sealed frames.
- **A relay address.** Connection settings can instead name a relay: `scripts/work-remote-relay.cjs` run somewhere both PCs reach, or, for a quick test, one behind a temporary [Cloudflare quick tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/), whose address the connection code then carries.

The connection code lets the other PC find the host and check its identity before it sends a password. The relay routes sealed frames between the two PCs and keeps nothing; the host, not the relay, checks the account. Only the real host can take its route (it signs a fresh challenge with the key its connection code pins), and joins are limited per host and per source. After signing in, the two PCs also try a direct WebRTC link (with the STUN servers in Connection settings) and move the session onto it when it opens.

## Work Remote, the small app

`Work-Remote-Setup-<version>-x64.exe` installs Work Remote on its own, for a PC that only controls. It has its own install folder, data (`%APPDATA%\Work Remote`), Start entry, tray icon and `work-r` / `work-remote` commands, and can sit beside the full Work System. Paste the Work network's pair code once, then sign in with the connection code, account name and password. Work Chat opens only while connected, and runs on the home PC. It can't host, so it has no accounts to make or manage, and no MiniBrowser or Dreaming.

## The browser panel

Pages run only on the host. The PC in control shows the host's tabs and the active page as a live picture (a JPEG each time it changes). Its clicks, scrolling, typing (input methods and voice typing too), copy and paste go into the host's page; tabs open, close, move and navigate on the host. Cookies and sign-ins stay in the host's browser session for that window.

What a page would open on the host's screen comes to the PC in control instead: alert, confirm and prompt boxes, drop-down lists, file pickers (files upload into the shared folder first), permission questions, and download notices; downloads save into the shared folder. Claude's browser tools act on the host's pages, and panels Claude opens or closes on the host do the same on the PC in control. Not passed through: drag and drop into a page, the page's right-click menu, and developer tools.

## Work Chat

Work Chat on the PC in control drives the host's Claude Code: its conversations, settings, plugins, modes and transcripts are the host's, and Claude Code starts in the shared folder. This PC's own conversations step aside for the session; the host's running ones show in their place. Conversations started from afar join the host's Work Chat as they start, so they go on there after the session. The host's Work Chat doesn't act while controlled, but it follows along: Work or Work Chat as on the PC in control, the same conversation and panels, the replies as they come.

Alerts are for the person at the PC in control: the host's terminals and conversations pop up there, with Work Chat's sound and by that PC's settings; the host shows and plays none while controlled. Files attached in Work Chat on the PC in control upload into the host's shared folder and attach from there. Dreaming, MiniBrowser and computer use aren't used through Work Remote.

Plugin commands can take minutes, so the host runs them and the PC in control asks until they finish. Transcripts come in pieces of at most 192 KB, so each makes its round trip on a slow link; a line too big for one piece comes without its images, its longest texts cut. A conversation picked up again (resumed or forked) runs in its own folder on the host, which must be in the shared folder; a new one starts in the shared folder.

## Work Chat Android

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../docs/images/phone-dark.png">
  <img alt="Work Chat Android: a conversation, and the sidebar with the folders" src="../docs/images/phone-light.png">
</picture>

The phone's Work Chat connects the way a PC connects to Work Remote: a code finds the PC, then an account signs in.

- **Pair code.** Work Chat › Settings › Remote shows it while Work Chat Android is on (`WC-` and ten groups). It carries a secret, from which the phone and the PC both make the key in Chat's addresses and the PC's own EasyTier network for its phone, the first 12 bytes of the PC's certificate's SHA-256, and the port (the PC keeps that port across restarts). Typed into the app, it reaches the PC from any network, through that network at first; the PC's hello then tells the app its home addresses, which it tries first next time. Turning Work Chat Android off and on makes a new code.
- **Direct link.** Signed in, the phone and the PC try a direct WebRTC link, as two PCs do in Work Remote, and move the line onto it when it opens. It follows the PC's Work Remote Connection settings: **Direct when possible** (the default) and their STUN servers. Started from both ends, it gets through where the phone can't reach the PC's port: Windows Firewall keeps Work out on that network, or the phone is away and on EasyTier, which goes through shared nodes when it finds no direct way. On a phone's own hotspot that took a conversation's transcript from about 70 KB/s to 1.7 MB/s. A link that doesn't open in 10 s is dropped and the phone stays on the line it has; one that drops later ends the line, and the phone connects again.
- **QR code** (Show the QR code). The other way to pair: scanned with the camera on the same Wi-Fi, it opens this PC's download page, which gives the app and pairs it (Open in Work Chat). It carries the whole fingerprint and the home address. The page is plain http, so use it only on a Wi-Fi you trust: before pairing, the app shows a **check code** (the fingerprint's first 4 bytes), which must match the one under the QR code in Settings.
- **Phone accounts.** A name, a password (at least 8 characters, kept as a scrypt hash) and what it opens: **Full access** or **Selected folders**. A phone signs in once and gets a token of its own; the PC keeps only its hash. Wrong passwords slow down per account, as Work Remote's do. The manager lists each account's phones; Sign out ends one, a new password ends all of the account's, Delete ends the account and its phones. A change to an account ends its phones' lines; they come back with what it now allows, and say why.
- **Selected folders** means the phone opens only those folders and what's inside them (links and junctions followed to where they really are): their windows, the sidebar's and the folder picker's folders, their conversations, Files, uploads and downloads, and where a conversation picked up again runs. A folder it can't open isn't named to it. Such an account also has no Terminal panel and no `!` shell lines, its conversations can't run in auto or bypass-permissions mode, and it can't change Claude Code's plugins, MCP servers, modes or commands, or start dev servers. It is still **not a sandbox**: Claude Code runs as the PC's Windows user, so a project's own settings, hooks and tools can reach further.
- **Open folder…** on the phone browses the PC's folders: its drives and home with full access, the account's folders otherwise.
- **Files.** A whole file opened on the phone is at most 4 MB; bigger ones download to the phone's Downloads.

Accounts and phones are kept in Work's data (`chat-android-accounts.json`), not in a folder. They are set on the PC only, never through Work Remote or from a phone.

## Tests

`npm.cmd run test:remote` covers Work Remote on disposable folders (sign-in, handoff, control handed over and asked for, the chat's files and the pointers, the shared folder's limits, the browser, uploads and downloads, the small app), and `test:chat` covers Work Chat Android (`test/work-chat-phone.test.cjs`). `npm.cmd test` has the unit checks: accounts, the wire, the relay, the Work network, the chat's files (`test/work-remote-talk-files.test.cjs`), and the folder limits (`test/confine.test.cjs`, `test/phone-accounts.test.cjs`).
