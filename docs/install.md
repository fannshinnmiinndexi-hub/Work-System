# Install, upgrade and uninstall

Quit **Work**, **MiniBrowser** (including from its tray menu) and **Dreaming**. Run **Work-System-Setup-3.3.10-x64.exe**. Setup is per-user, needs no administrator access, and lets you choose the install folder. It asks before removing the old separate installs and leaves their data folders in place.

Setup also brings the Dreaming memory system and a Python to run it, so nothing else needs installing. Nothing opens when setup ends. To set up a memory, see [Dreaming](dreaming.md#memory-setup).

Work Chat runs **Claude Code**, which isn't part of setup: install it from [claude.com/claude-code](https://claude.com/claude-code) and sign in once in a terminal. Work finds it on PATH, in `~/.local/bin` (where its own installer puts it, also when it was installed while Work waited in the tray), or as npm's `claude.cmd`. Without it, Work Chat's start page says how to get it; the rest of Work doesn't need it.

Open **Work**, **MiniBrowser** or **Dreaming** from Start, or run `work`, `chat`, or `minibrowser` (short: `mini-`), in a terminal. Work from Start and `chat` (on the terminal's folder) open Work Chat's tray window, with nothing open (Work Chat is local only); its X hides it to the tray, whose icon or menu brings it back (Exit closes it). `work` opens a temporary Work window on the terminal's folder, as do Files' Open folder and Explorer's Open with: it has no Work Chat, and its X closes it. The terminal closes once the app shows, and MiniBrowser opens maximized. There are no desktop shortcuts. To pin MiniBrowser, open it from Start, right-click its taskbar icon, and choose **Pin to taskbar**. Uninstall **Work System** from Windows Settings.

## Data

- **MiniBrowser:** `%APPDATA%\Mini Browser` for installed builds; `.mini-browser` beside the executables for an uninstalled copy. These locations are separate; setup does not import a portable profile. Saved passwords, emails, cards and addresses use Windows account encryption.
- **Dreaming:** `%APPDATA%\Dreaming` for its settings (the memory folder, the window and panel layout). The memory stays in its `.dreaming` folder.
- **Work:** `%APPDATA%\WorkSpace` for settings and workspace state, or `WORK_USER_DATA` when explicitly set. Workspace files stay in their own folders.

Uninstalling asks whether to delete this data too; the answer is No unless you choose Yes, and a silent uninstall (`/S`) keeps it unless given `--delete-app-data`. Either way it removes what Work System made elsewhere: its Start entries, PATH entry, MiniBrowser's browser registration, Work's Open with registration, the agent browser tools and memory hooks it recorded, setup's caches in `%LOCALAPPDATA%`, the apps' notification settings, and the Windows Firewall rules for its EasyTier (Windows asks before they go). Deleting the data also removes `%LOCALAPPDATA%\Dreaming`, the old `%APPDATA%\Claude Workspace`, and the Claude modes and unchanged commands made in Work. Memory folders and your own files always stay. There is no auto-update feed.
