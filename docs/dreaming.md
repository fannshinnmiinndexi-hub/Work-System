# Dreaming

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/dreaming-dark.png">
  <img alt="Dreaming: Tonight, with the last dream, the latest milestones and the memories fading" src="images/dreaming-light.png">
</picture>

Dreaming is the window onto a Dreaming memory: a `.dreaming` folder with its own Python program. Type `dreaming` in a terminal in that folder (the memory system installs the command): Dreaming opens on it and the terminal closes. After that, **Dreaming** in Start, or **Start Dreaming** in Work's **…** menus, opens the memory it had last, or with none yet, the first one set up on this account; Settings can choose another folder. The memory system's code lives in this repository, in `memory-system/`. The search model in `memory-system/vendor/` is not in git: `node scripts/sync-memory-system.cjs <a .dreaming folder>` copies only the vendor files listed in `scripts/memory-payload.json` after checking their hashes. It never replaces the repository source. Review source changes separately.

The sidebar lists the views: Tonight, where Dreaming opens with a preview of tonight's dream; Levels, Search and Log; People, Profile, Diary, Milestones and Dreams; Fixes, Skipped, Doctor, Evaluate and Settings. What you open (a block, a person, a dream, a fix) goes in the panel on the right, a tab each; drag either panel's header to place it, as in Work. Dreaming reads and changes the memory only through the folder's `memtool --pipe`, so every check and log entry is the memory system's own.

## Memory setup

Work System's setup brings the Dreaming memory system and a Python to run it, so nothing else needs installing. To set up or update a memory, open Dreaming and choose **Settings › Memory setup** (or **Set up a memory** when no memory is open yet), or run `Dreaming.exe --memory-setup`. The memory setup finds the `.dreaming` folders already set up on this account (by the start hooks they left for Claude Code, Codex and Grok) and updates the ones you tick. Their code and docs are replaced, and the files that change are kept in their `backup` folder first. The memory itself (store, dreams, profile, people, milestones, diary) is never touched. You can also add a folder, or make a new memory in a project folder. Before anything outside the folders changes, it shows what each folder's installer would do (hooks, skills, the `dreaming` command) and waits for **Agree**. Nested memories keep the memory system's rule: a session belongs to the nearest `.dreaming` above its folder. Run it again any time with `Dreaming.exe --memory-setup`. Setup records its registrations under `~/.work-system/registrations`. Uninstall removes matching registrations and leaves memories, edited hooks and entries without receipts alone. Run setup after upgrading an older installation to record its registrations.

## The memory system

What a memory is, how it is read and written, and how it dreams: [memory-system/README.md](../memory-system/README.md), the [guide](../memory-system/docs/GUIDE.md) and the [design](../memory-system/docs/DESIGN.md).
