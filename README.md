<p align="center">
  <img src="docs/images/icons/work.png" width="60" alt="Work">&nbsp;&nbsp;
  <img src="docs/images/icons/work-chat.png" width="60" alt="Work Chat">&nbsp;&nbsp;
  <img src="docs/images/icons/work-remote.png" width="60" alt="Work Remote">&nbsp;&nbsp;
  <img src="docs/images/icons/minibrowser.png" width="60" alt="MiniBrowser">&nbsp;&nbsp;
  <img src="docs/images/icons/dreaming.png" width="60" alt="Dreaming"><br>
  <sub>Work · Work Chat · Work Remote · MiniBrowser · Dreaming</sub>
</p>

<h1 align="center">Work System</h1>

<p align="center">English | <a href="README.zh.md">中文</a></p>

<p align="center">
  <b>A Windows workstation built around Claude Code.</b><br>
  Files, terminals and a browser side by side. A chat view for Claude Code that also goes on your phone.<br>
  A floating browser. A window onto an AI agent's long-term memory.
</p>

<p align="center">
  <a href="https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest"><img alt="Version 3.3.15" src="https://img.shields.io/badge/version-3.3.15-d97757?style=flat-square"></a>
  <img alt="Windows, 64-bit" src="https://img.shields.io/badge/Windows-x64-3b82c4?style=flat-square">
  <img alt="Android 8 or later" src="https://img.shields.io/badge/Android-8%2B-3a9f6b?style=flat-square">
  <a href="https://claude.com/claude-code"><img alt="Built with Claude Code" src="https://img.shields.io/badge/built%20with-Claude%20Code-d97757?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-7a7870?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest"><b>Download</b></a> ·
  <a href="docs/install.md">Install</a> ·
  <a href="#a-tour">Tour</a> ·
  <a href="#how-its-made">How it's made</a> ·
  <a href="docs/building.md">Build from source</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.png">
  <img alt="Work Chat on the PC, open on Claude's answer with a table of tools, and the same conversation on the phone" src="docs/images/hero-light.png">
</picture>

<p align="center"><sub>Designed by Fangxin Mingdi, built with <a href="https://claude.com/claude-code">Claude Code</a>. One install, three apps, one shared Electron host.</sub></p>

## A tour

### Work Chat

Work's second view, made like the Claude app, for Claude Code conversations. Questions and approvals come up as cards; messages can be forked, rewound or quoted; side chats ask something aside; the model, effort, permission mode, context and plan usage sit under the box. Each folder keeps its own conversations, browser and terminals. [More](docs/work.md#work-chat)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-home-dark.png">
  <img alt="Work Chat's start page: the folders on the left, a greeting and the message box, with the folder, permission mode, account, model and effort under it" src="docs/images/chat-home-light.png">
</picture>

### Work

Files, an editor, terminals and a browser for one folder, side by side. A folder's dev servers start from its `launch.json` straight into the browser. If a file changed on disk while you edited it, saving offers to compare first. [More](docs/work.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/work-dark.png">
  <img alt="Work: the sample workspace's files and README, its site in the browser, and the site's server in a terminal" src="docs/images/work-light.png">
</picture>

### Work Chat Android

Work Chat on your phone, in step with the PC and usable on both at once, at home or away, through the PC's own private network. Files, the terminal and the browser come along at phone size. Phone accounts open every folder or only the ones you pick. [More](work/REMOTE-ACCESS.md#work-chat-android)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.png">
  <img alt="Work Chat Android: a conversation, and the sidebar with the folders" src="docs/images/phone-light.png">
</picture>

### Work Remote and agent tools

**Work Remote** controls a Work window on another PC, Work Chat included, with a small app of its own for the PC you control from. [More](work/REMOTE-ACCESS.md)

**Agent tools** give Claude Code, Codex and Grok in Work's terminals Work's live browser tabs and, with your OK per app, the other apps on the PC. Open the [sample workspace](examples/sample-workspace) in Work Chat and ask *"Start the sample site and type hello into its box"*: Claude Code works on the same tab you see. [More](docs/work.md#agent-tools)

### MiniBrowser

A floating browser with profiles, a PDF viewer and saved passwords. Its tabs move into Work and back without reloading. If you allow it, Claude Code outside Work, such as in the Claude app, can use it too, in a window of its own with your sign-ins. [More](docs/minibrowser.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/minibrowser-dark.png">
  <img alt="MiniBrowser showing the sample site" src="docs/images/minibrowser-light.png">
</picture>

### Dreaming

The window onto a Dreaming memory, a long-term memory for Claude Code, Codex and Grok sessions. What happened is kept in a hash-chained log and read in seven levels, from level 1, which every session starts with, to the archive; beside it are people, a diary, milestones, and dreams. [More](docs/dreaming.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dreaming-dark.png">
  <img alt="Dreaming: Tonight, with the last dream, the latest milestones and the memories fading" src="docs/images/dreaming-light.png">
</picture>

## Download

From the [latest release](https://github.com/fannshinnmiinndexi-hub/Work-System/releases/latest):

- **Work-System-Setup-3.3.15-x64.exe** (558 MB): Work, Work Chat, MiniBrowser and Dreaming, with the memory system and its Python.
- **Work-Remote-Setup-3.3.15-x64.exe** (128 MB): only for a PC that controls another one through Work Remote.
- **Work-Chat-3.3.15.apk** (6 MB): Work Chat Android. Work also offers it to your phone from Work Chat › Settings › Remote.

Setup is per user and needs no administrator. It runs on 64-bit Windows; it is made and tested on Windows 11. Work Chat needs Claude Code, installed and signed in once. The phone app needs Android 8 or later.

The installers aren't code-signed, so Windows may say "Windows protected your PC": choose **More info**, then **Run anyway**. Android asks you to allow installing apps from your browser or file manager.

[Install, upgrade and uninstall](docs/install.md) has the details, including what setup changes and where each app keeps its data.

## Docs

- [Install, upgrade and uninstall](docs/install.md)
- [Work, Work Chat and agent tools](docs/work.md)
- [Work Remote and Work Chat Android](work/REMOTE-ACCESS.md)
- [MiniBrowser](docs/minibrowser.md)
- [Dreaming](docs/dreaming.md) and [the memory system](memory-system/README.md)
- [Build and test](docs/building.md)
- [Changelog](CHANGELOG.md)
- [Examples](examples/): a sample workspace with a dev server, registering the agent tools by hand, and a person's file for Dreaming

## How it's made

One Electron host runs all three apps; each has its own window, icon and taskbar entry, and any of them can start first. Light and dark mode is one setting across them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/diagram-dark.png">
  <img alt="How the parts connect: MiniBrowser, Work, Work Chat and Dreaming in one Electron host; Work Remote and Work Chat Android reach in from outside; Work Chat runs Claude Code, whose agent tools use Work; Dreaming reads the memory, which every session starts from" src="docs/images/diagram-light.png">
</picture>

- `src/`: MiniBrowser, and the shared entry point (`src/app/main.cjs`)
- `work/`: Work, Work Chat and Work Remote (`electron/` for the main process, `src/` for the window)
- `dreaming/`: Dreaming, which shares Work's styles and parts
- `memory-system/`: the memory system, in Python
- `android/`: Work Chat Android, a WebView app with its own relay and EasyTier for away from home
- `mcp/`: the native helper behind the agent tools
- `scripts/` and `test/`: builds, and the tests

3.3.15 passed 305 unit tests and the suites that drive Work, Work Chat (the phone's too), agents' browser tools, Dreaming, profiles, windows, Work Remote and both installers, with throwaway data. The computer-use pause was tested with a stand-in for the mouse and keyboard; the computer-use suites, which need the screen to themselves, were not run for this version. Claude's use of MiniBrowser from outside Work was tested through its real helper program, not in the Claude app itself. One Work Chat test passed its checks but sometimes froze when it force-quit the app with terminals open; 3.3.14 does this too, and it isn't fixed yet. The memory system is as in 3.3.6. See [Build and test](docs/building.md).

## License

[MIT](LICENSE). The installers also carry Electron, CPython and its packages, and EasyTier, each under its own licence.
