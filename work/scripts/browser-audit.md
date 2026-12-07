# Work browser audit · 2026-11-28

Work's 12 browser MCP tools are the same interactive browser tools Codex has in this Work session. That is parity with *this session's browser panel*, not with public web research or a general browser automation library. That distinction matters: Work can act in an open, signed-in tab; a public search tool finds sources across sites and gives citations without driving that tab.

## What worked

- **Read and act:** HTTP(S) navigation and history, visible page text, element references and text/CSS targeting, mouse clicks, Unicode form input, select boxes, editable text, keys, scrolling and waits. A native-MCP probe read 42,988 characters with a second request at offset 40,000 and confirmed a click was delivered as trusted pointer input.
- **Keep the workspace usable:** agent calls opened a closed browser panel, followed a new-window link as a tab, and took screenshots of minimized and hidden Work without taking focus. A forced empty capture triggered one temporary reveal and then restored the previous window state. The moved-tab handoff has a separate regression suite.
- **Debug:** console and failed-load diagnostics worked, as did HTTP-error logging for Work-owned tabs. Dev-server discovery read both launch files and preferred `.work` on duplicate names. The authenticated Windows relay passed tests for wrong tokens, missing terminals and large replies.

## Fixed in the audit

A disabled button was reported as clicked even though nothing happened. A covered control could fall back to a scripted click. Work now returns an error for those cases and for hidden controls; callers can inspect or screenshot instead. Numeric references no longer alias across tabs or document loads. Console replies and screenshot captions now repeat the warning that website content is untrusted.

## Next gaps, in order

1. **Reach more of the page safely.** The inspector and selectors are main-document DOM only. Both a same-origin iframe and an open shadow root were invisible to inspect and text waits in the probe. Add frame-aware inspection and explicit frame targets, then open-shadow traversal; test detached frames, focus and private fields before enabling input in either. Keep closed roots and browser-native UI out of scope.
2. **Make the target predictable when the page moves.** Actions use the active tab; tab indexes can change and the bridge currently uses URL matching when settling a switch. Two tabs can share a URL. Prefer stable tab IDs and optional explicit targets, and test parallel requests and manual tab changes. Separate the page's display text from fuller role/accessible-name information for controls; duplicate text should be easy to disambiguate.
3. **Make visual actions possible.** Screenshots are viewport-only, downscaled to 1,280 px wide. Add element screenshots and bounded pointer actions (coordinate click, hover, drag), with viewport/zoom dimensions and invalidation after navigation. For file uploads/downloads or actions that transmit or delete data, keep a user-controlled confirmation boundary; tool descriptions alone do not enforce consent.
4. **Make waits and debugging more precise.** A single native-relay probe measured about 1.2 s for a simple click; fixed post-action settling accounts for much of that. Add targeted conditions and return when they are satisfied. Console is a recent error-oriented log, not a request timeline; moved MiniBrowser tabs do not get Work's per-request HTTP diagnostics. Consider read-only timings/status with URL redaction before expanding network visibility.

Do not add arbitrary page-script execution, general secrets export, or browser-wide privileges just to match a longer tool list. Keep public web search, source retrieval and citations as a separate capability. The named pipe and token route local clients; they are not a sandbox for untrusted local software. A workspace dev-server config runs local code, so review unfamiliar configs before starting them. Not tested here: real websites, third-party sign-in flows, CAPTCHAs, or installed user profiles.

Verified with the staged app, disposable localhost pages, the native MCP executable, and `npm run test:agent-tools`, `npm run test:dev-server`, and the MCP/registration unit tests. The extended agent-tool test covers pagination, trusted input, blocked clicks and stale refs.
