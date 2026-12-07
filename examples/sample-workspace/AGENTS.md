# Working in the sample workspace

This folder is a demo for Work. Keep it small and plain: Markdown notes, a static site, short scripts.

## Work's browser

In a Work terminal, Claude Code, Codex and Grok have Work's browser tools (`work-browser`): use them to open, read and act on Work's live browser tabs. They work while the browser panel is closed and Work is minimized; open the panel only when asked.

A script can do the same through the connector, from a Work terminal in this folder:

```powershell
node scripts/browser-connector.cjs inspect
node scripts/browser-connector.cjs navigate "http://localhost:8642/"
node scripts/browser-connector.cjs fill "#note" "hello"
node scripts/browser-connector.cjs click "#count"
```

The terminal supplies the connector's credentials as environment variables. Never print or share `WORKSPACE_BROWSER_TOKEN`.

## The sample site

`.work/launch.json` names one dev server, **sample site**, on port 8642: `node scripts/serve.cjs 8642`, serving `site/`.
