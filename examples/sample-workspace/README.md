# Sample workspace

A folder to try Work on. Open it from Work's folder picker, or run `work` in a terminal in this folder. Nothing here needs installing except [Node.js](https://nodejs.org) for the dev server.

- `memory/` and `notes/`: Markdown and text. Work shows Markdown rendered; the `</>` button switches to the source. Edit and save with **Ctrl+S**.
- `site/` and `.work/launch.json`: a small web site and the dev server that serves it. Open a new browser tab in Work and pick **sample site**: Work starts `scripts/serve.cjs` and opens the page. A `.work/launch.json` (or Claude Code's `.claude/launch.json`) lists each server by `name` and `port`, with `runtimeExecutable` and `runtimeArgs` to start it, and optionally `cwd`, `env` and `url`.
- `scripts/`: `hello.ps1` and `hello.sh` to run in Work's terminal panel, and `browser-connector.cjs`, which drives Work's browser from a terminal script.
- `AGENTS.md`: notes for an agent working in this folder.

With Claude Code installed, open the folder in Work Chat and ask, for example, "Start the sample site and type hello into its box": Claude Code uses Work's browser tools on the same tab you see.
