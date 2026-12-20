'use strict';
// The agent browser tools: agents in a Work terminal reach the browser panel of that terminal's
// window through one authenticated named pipe (mcp.cjs). work-mcp.exe (the MCP tools) and the
// terminal script browser-connector.cjs both use it. Each live terminal gets its own token.
//
// The live tabs are independent of the panel. Ordinary calls never reveal Work or focus its UI.
// Each session has its own browser (browser.js): a call acts on the tabs of the terminal it came from.
// While she uses the page an agent works in, the agent's next action there waits (user-pause.cjs).
const fs = require('node:fs');
const path = require('node:path');
const pageAgent = require('./page-agent.cjs');
const pageLog = require('./page-log.cjs');
const { startMcpPipe } = require('./mcp.cjs');
const { shortName } = require('./agent-frame.cjs');
const { createPageActions } = require('./page-actions.cjs');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// `miniAgent`: MiniBrowser for agents outside Work (mini-agent.cjs), on the same pipe.
// `fixture`: the disposable data folder of a test run, else undefined. `computer`: computer.cjs,
// which answers the work-computer tools (`work-mcp.exe --computer`) on the same pipe.
// `frames`, `turns`: the border around a panel an agent uses, the ring where it clicks, and when it
// finishes or waits for her (agent-frame.cjs). `handing(record, text, id)`: the pop-up for a sign-in
// handoff (`id`: the terminal it leads to, if she isn't there); returns what takes it away. `profiles`: MiniBrowser's profiles for browser_profiles (main.cjs openProfileTab), { list, open }.
function startAgentBridge({ miniAgent, workData, fixture, scripts, windows, terminals, servers, computer, profiles, taskWindow, sessions, reveal, blocked = () => false, frames, turns, handing = () => () => {} }) {
  const file = path.join(workData, 'bridge.json');

  // Work's own page, for its browser panel: open it, list and switch tabs (browser.js, agent*).
  const panel = (record, code) => record.win.webContents.executeJavaScript(`(() => { const b = window.__app.browser; ${code} })()`);

  // `at`: { record, key, token, agent }: a window, the session whose browser it is (browser.js agentKey)
  // and its agent.
  const pageOf = ({ record, key }) => { const b = record.browsers?.get(key); return b?.agent ?? b?.active; };
  const currentPage = at => {
    const { record } = at, id = pageOf(at);
    const page = record.nativeTabs.get(id) || record.browserPages.get(id);
    return page && !page.content.isDestroyed() ? page : null;
  };
  const currentTarget = at => currentPage(at)?.content;
  // The session's page once it is there and matches the tab its agent is in (after a switch or a new tab).
  async function activeTarget(at, ms = 10000, stop = () => false) {
    const { record } = at, key = JSON.stringify(at.key);
    const until = Date.now() + ms;
    for (;;) {
      if (stop()) return null;
      const want = await panel(record, `return b.agentStart(${key});`).catch(() => null);
      const target = currentTarget(at);
      if (target && target.id === want && target.getURL()) return target;
      if (Date.now() > until || record.win.isDestroyed()) return null;
      await sleep(150);
    }
  }
  async function pageFor(at, create = false) {
    let page = currentPage(at);
    if (!page && create) {
      await panel(at.record, `return b.agentNewTab(${JSON.stringify(at.key)});`);
      if (await activeTarget(at)) page = currentPage(at);
    }
    if (!page) throw new Error('This session has no browser tab. Open one with browser_navigate or browser_tabs.');
    pageLog.watch(page.content);
    return page;
  }

  const downloadCount = ({ record, key }) => record.downloadCounts?.get(key) || 0;
  const ownDownloads = ({ record, key }) => (record.agentDownloads || []).filter(d => d.key === key);
  const { onPage, tabTurn, downloadsSince, downloadResult, untilDownload } = createPageActions({ frames, currentPage, pageOf, activeTarget, downloadCount, downloads: ownDownloads,
    shownPage: ({ record, key }) => { const id = record.browsers?.get(key)?.active; return id != null && (record.browserPages.get(id) || record.nativeTabs.get(id))?.content; },
    using: (at, doing) => showUse(at.record, 'browser', at, doing),
    check: at => { if (!terminals.terminalForToken(at.token)) throw new Error('The terminal closed.'); } });

  async function tabs(at, command) {
    const { record } = at, key = JSON.stringify(at.key), list = `return b.agentTabs(${key});`;
    const action = command.tab || 'list';
    const index = Number(command.index);
    if (action === 'list') return { tabs: await panel(record, list) };
    if (action === 'downloads') return { downloads: ownDownloads(at).map(({ key: _own, ...d }) => d) };
    if (action === 'new') {
      const url = command.url ? pageAgent.httpUrl(command.url) : 'about:blank';
      const count = downloadCount(at);
      const id = await panel(record, `return b.agentNewTab(${key}, ${JSON.stringify(url)});`);
      const target = await activeTarget(at, 10000, () => downloadsSince(at, count).length > 0);
      if (target) {
        await pageAgent.settled(target, async () => {});
        await pageAgent.arrived(target);
      }
      const started = target ? downloadsSince(at, count) : await untilDownload(at, count, 1500);
      if (started.length) {
        // Like a browser, the tab opened only for the file closes; one that shows a page stays.
        if (!target || ['', 'about:blank'].includes(target.getURL())) {
          await panel(record, `return b.agentClosePage(${JSON.stringify(id)});`).catch(() => {});
        }
        const now = currentTarget(at);
        return { ...downloadResult(started), tabs: await panel(record, list), ...(now ? await pageAgent.pageState(now) : {}) };
      }
      if (!target) throw new Error('The new tab did not open.');
      return { tabs: await panel(record, list), ...(await pageAgent.pageState(target)) };
    }
    if (!Number.isInteger(index)) throw new Error('Give the tab\'s index (from browser_tabs with action "list").');
    if (action === 'select' || action === 'close') {
      const left = await panel(record, `return b.agent${action === 'select' ? 'Select' : 'Close'}(${key}, ${index});`);
      if (!left) throw new Error(`No tab ${index}. Tabs: ${JSON.stringify(await panel(record, list))}`);
      const target = left.length ? await activeTarget(at) : null;
      return { tabs: left, ...(target ? await pageAgent.pageState(target) : {}) };
    }
    throw new Error('action is list, select, new or close.');
  }

  // The border around a panel an agent uses, from its first action there until it finishes its reply:
  // the browser; Terminal, for a command it runs or a tab it opens or closes; Files, for what it opens.
  const IN_USE = new Set(['inspect', 'click', 'press', 'fill', 'upload', 'scroll', 'wait', 'navigate', 'screenshot', 'start-server']);
  function usedPanel(command) {
    const browser = command.action === 'tabs' ? ['new', 'select', 'close'].includes(command.tab)
      : command.action === 'profiles' ? ['open', 'handoff'].includes(command.op) : IN_USE.has(command.action);
    return browser ? 'browser' : command.action === 'terminal' && ['new', 'run', 'close'].includes(command.op) ? 'terminal' : null;
  }
  function showUse(record, name, { token, agent, key }, doing = `is using the ${name}`) {
    if (!frames || !turns) return;
    frames.panel(record, name, token, { name: shortName(agent), folder: record.workspace ? path.basename(record.workspace) : '', doing, key: name === 'browser' ? key : undefined });
    turns.hold(token, `${name} ${record.win.id}`, how => frames.panel(record, name, token, null, how));
  }
  const fileName = file => { const name = path.win32.basename(file) || file; return name.length > 40 ? name.slice(0, 39) + '…' : name; };

  async function browserAction(command, at) {
    const { record } = at, key = JSON.stringify(at.key);
    // Servers from launch.json work without an open browser page.
    if (command.action === 'servers') {
      const r = await servers.listServers(record);
      return { folder: record.workspace || null, launchJson: r.file, launchFiles: r.files, error: r.error || undefined, servers: r.servers };
    }
    if (command.action === 'start-server') {
      const result = await servers.startServer(record, String(command.name || ''));
      if (currentTarget(at)?.getURL() === 'about:blank') {
        await pageAgent.navigate((await pageFor(at)).content, { url: result.url });
      } else {
        await tabs(at, { tab: 'new', url: result.url });
      }
      return result;
    }
    if (command.action === 'open-panel') return panel(record, `return b.agentOpenPanel(${key});`);
    // Files, terminal or browser, shown or hidden for her (main.js agentPanel).
    if (command.action === 'panel') {
      const name = String(command.panel || ''), op = String(command.op || 'open');
      if (!['files', 'terminal', 'browser', 'right'].includes(name)) throw new Error('panel must be files, terminal, browser or right.');
      if (!['open', 'close', 'toggle'].includes(op)) throw new Error('action must be open, close or toggle.');
      return record.win.webContents.executeJavaScript(`(async () => window.__app.agentPanel(${JSON.stringify(name)}, ${JSON.stringify(op)}))()`);
    }
    // A file or folder shown in Files, and Work's terminal panel used where she sees it (main.js agentOpen, agentTerminal).
    if (command.action === 'open-file') {
      if (typeof command.path !== 'string' || !command.path.trim() || command.path.length > 2000) throw new Error('path must be a file or folder.');
      const line = Number.isSafeInteger(command.line) && command.line > 0 ? command.line : null;
      const opened = await record.win.webContents.executeJavaScript(`window.__app.agentOpen(${JSON.stringify(command.path)}, ${JSON.stringify(line)})`);
      showUse(record, 'files', at, 'opened ' + fileName(opened.opened));
      return opened;
    }
    if (command.action === 'terminal') {
      const op = String(command.op || 'list');
      if (!['list', 'new', 'run', 'read', 'close'].includes(op)) throw new Error('action must be list, new, run, read or close.');
      if (op === 'run' && (typeof command.command !== 'string' || !command.command.trim())) throw new Error('run needs a command.');
      if (typeof command.command === 'string' && (command.command.length > 8000 || /[\r\n]/.test(command.command.trim()))) throw new Error('command must be one line.');
      const opts = { op, tab: Number.isSafeInteger(command.tab) ? command.tab : null, command: typeof command.command === 'string' ? command.command.trim() : '',
        wait: Math.max(0, Math.min(120, Number(command.wait) || 10)), lines: Math.max(1, Math.min(400, Number.isSafeInteger(command.lines) ? command.lines : 60)) };
      return record.win.webContents.executeJavaScript(`window.__app.agentTerminal(${JSON.stringify(opts)})`);
    }
    if (command.action === 'tabs') return (['new', 'select', 'close'].includes(command.tab) && await tabTurn(at)) || tabs(at, command);
    // The task list's window (tasks.cjs agentWindow): shown without the focus, folded, or hidden.
    if (command.action === 'tasks') {
      const op = String(command.op || 'show');
      if (!['show', 'collapse', 'hide', 'status'].includes(op)) throw new Error('action must be show, collapse, hide or status.');
      const tw = taskWindow?.();
      if (!tw) throw new Error('There is no task list in this Work.');
      return tw.agentWindow(op);
    }
    // Work Chat conversations an agent starts and goes on in (agent-sessions.cjs).
    if (command.action === 'session') {
      if (!sessions) throw new Error('Work Chat sessions are not available in this Work.');
      return sessions.call(command);
    }
    // MiniBrowser's profiles, and a page opened with one's sign-ins as a new tab of this panel.
    if (command.action === 'profiles') {
      if (!profiles) throw new Error('MiniBrowser profiles are not available in this Work.');
      const op = command.op || 'list';
      if (op === 'list') return { profiles: await profiles.list() };
      if (op === 'bookmarks') {
        const profile = typeof command.profile === 'string' ? command.profile : undefined;
        return profiles.bookmarks(profile, typeof command.query === 'string' ? command.query.slice(0, 200) : '');
      }
      // Sign-in handoff: the user sees this tab (the panel opens, Work comes to the front) with a bar
      // saying what to do. While they are in another session, only a pop-up, which takes them there; the agent goes on in the same tab once they press Continue.
      if (op === 'handoff') {
        const target = await activeTarget(at);
        if (!target) throw new Error('There is no tab to hand over. Open one with browser_profiles first.');
        const text = typeof command.message === 'string' && command.message.trim() ? command.message.trim().slice(0, 300) : 'Sign in on this page.';
        const seconds = Math.max(10, Math.min(900, Number(command.timeout) || 300));
        const terminal = terminals.terminalForToken(at.token)?.id;
        const here = await panel(record, `return b.onScreen(${key});`);
        if (here) {
          await panel(record, `return b.agentOpenPanel(${key});`);
          reveal?.(record);
        }
        const answered = handing(record, text, here ? null : terminal);
        let timer;
        const handed = () => Promise.race([
          record.win.webContents.executeJavaScript(`window.__app.browser.agentHandoff(${key}, ${JSON.stringify(text)}, ${JSON.stringify(terminal ?? null)})`),
          new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), seconds * 1000); }),
        ]).finally(() => clearTimeout(timer));
        let answer;
        try { answer = await (turns ? turns.waiting(at.token, 'sign-in', handed) : handed()); } // her turn: the border says so
        finally { answered(); }
        if (answer === 'timeout') await record.win.webContents.executeJavaScript(`window.__app.browser.agentHandoffEnd(${key})`).catch(() => {});
        const now = await activeTarget(at);
        return { handedBack: answer === 'continue', answer, ...(now ? await pageAgent.pageState(now) : {}) };
      }
      if (op !== 'open') throw new Error('action is list, open, bookmarks or handoff.');
      if (typeof command.url !== 'string' || !command.url.trim()) throw new Error('open needs a url.');
      const url = pageAgent.httpUrl(command.url);
      const profile = typeof command.profile === 'string' ? command.profile : undefined;
      const instead = await tabTurn(at);
      if (instead) return instead;
      const opened = await profiles.open(record, profile, url, at.key);
      const target = await activeTarget(at);
      if (!target || target.id !== opened.id) throw new Error('The tab did not open in Work.');
      pageLog.watch(target);
      await pageAgent.settled(target, async () => {});
      await pageAgent.arrived(target);
      const state = await pageAgent.pageState(target);
      // A profile tab that lands on a sign-in says so plainly (signIn is in the state too).
      return { profile: opened.profile, tabs: await panel(record, `return b.agentTabs(${key});`), ...state,
        ...(state.signIn ? { note: state.signIn.kind === 'verification'
          ? `This page asks for a human check before it opens (${state.signIn.reason}). Don't try to pass it: ask the user, or use action "handoff" with a message like "Complete the check on this page", then continue.`
          : `This page wants a sign-in for profile "${opened.profile.name}" (${state.signIn.reason}). Ask the user, or use action "handoff" so they can sign in here, then continue.` } : {}) };
    }
    if (command.expect != null) pageAgent.validateWait(command.expect);
    const page = await pageFor(at, command.action === 'navigate' && !['back', 'forward'].includes(command.url));
    return onPage(command, at, page);
  }

  let pipe;
  return {
    async start() {
      pipe = startMcpPipe({ fixture,
        callOutside: sessions ? async command => ({ result: await sessions.call(command, { fromOutside: true }) }) : undefined,
        callMini: miniAgent ? async (client, agent, command) => ({ result: await miniAgent.call(client, agent, command) }) : undefined,
        miniGone: client => miniAgent?.gone(client),
        resolveWindow: (claimed, _pids, token) => {
          const id = terminals.windowForToken(token);
          return id !== undefined && (claimed === null || Number(claimed) === id) ? id : null;
        },
        call: async (window, command, identity) => {
          const record = windows.get(window);
          if (record && blocked(record)) throw new Error('Work Remote is using this window.');
          if (!record) return null;
          const run = async () => {
            if (command.family === 'computer') {
              if (!computer) throw new Error('Computer use is not available in this Work.');
              return { result: await computer.call({ record, token: identity.token, agent: identity.agent }, command) };
            }
            // The session: the conversation or terminal its agent runs in.
            const id = terminals.terminalForToken(identity.token)?.id;
            const at = { record, token: identity.token, agent: identity.agent, key: await panel(record, `return b.agentKey(${JSON.stringify(id ?? null)});`) };
            if (IN_USE.has(command.action) || ['tabs', 'profiles'].includes(command.action)) {
              await panel(record, `return b.agentStart(${JSON.stringify(at.key)});`);
              turns?.hold(at.token, `browser tab ${record.win.id}`, () => { if (!record.win.isDestroyed()) panel(record, `b.agentDone(${JSON.stringify(at.key)});`).catch(() => {}); });
            }
            const used = usedPanel(command);
            if (used) showUse(record, used, at);
            return { result: await browserAction(command, at) };
          };
          return turns ? turns.during(identity.token, run) : run();
        },
      });
      await pipe.ready;
      try { fs.unlinkSync(file); } catch {}
    },
    close() {
      pipe?.close();
      try { fs.unlinkSync(file); } catch {}
    },
    // Added to each terminal's environment.
    env: windowId => ({
      ...(fixture ? { WORK_USER_DATA: workData } : {}),
      WORKSPACE_WINDOW_ID: String(windowId),
      WORKSPACE_BROWSER_CLI: path.join(scripts, 'browser-connector.cjs'),
      WORKSPACE_BROWSER_GUIDE: path.join(scripts, 'browser-connector-guide.md'),
    }),
  };
}

module.exports = { startAgentBridge };
