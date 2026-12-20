'use strict';
// Claude Code outside Work's terminals (the Claude app) uses MiniBrowser with her sign-ins, through
// `work-mcp.exe --minibrowser` (her ask, 2026-12-21: "add browser use MCP for it, so sessions in Claude
// Code can directly use it"). Off until she ticks "Let Claude use MiniBrowser" in MiniBrowser's … menu:
// there is no terminal token here, so that switch is what keeps other programs out.
//
// Each connection has its own windows, one for each profile it uses, and only its own tabs: never one she
// opened. The blue border is Work's own (agent-frame.cjs), around the page; it goes when the agent has
// done nothing for a while, since nothing here says when its reply ends.
const pageAgent = require('./page-agent.cjs');
const pageLog = require('./page-log.cjs');
const { createPageActions } = require('./page-actions.cjs');
const { followDownload } = require('./agent-downloads.cjs');
const { shortName } = require('./agent-frame.cjs');
const { withSurface, captureSurface } = require('./browser-surface.cjs');

const OFF = 'MiniBrowser is not open to agents. Ask the user to turn it on: in MiniBrowser, the … menu, "Let Claude use MiniBrowser".';
const IDLE = 30000; // the border stays this long after the last action: an agent thinks between two
const sleep = ms => new Promise(r => setTimeout(r, ms));

// `mini()`: MiniBrowser's controller (src/runtime.cjs). `frames`: agent-frame.cjs.
function createMiniAgent({ mini, state, frames, idle = IDLE }) {
  const on = () => state.read().agentMiniBrowser === true;
  const clients = new Map(); // a connection -> { token, agent, tabs: Set, current, calls, timer, framed, files, count }
  const records = new WeakMap(); // a MiniBrowser window -> its record, as agent-frame.cjs takes it
  const pages = new WeakMap(); // tab -> its page for page-agent.cjs
  const watched = new WeakSet(); // sessions whose downloads are followed
  let made = 0;

  const alive = tab => !!tab && !tab.content.isDestroyed() && tab.owner.items.includes(tab) && !tab.owner.window.isDestroyed();
  const clientOf = tab => [...clients.values()].find(c => c.tabs.has(tab));
  function tabsOf(client) {
    for (const tab of client.tabs) if (!alive(tab)) client.tabs.delete(tab);
    if (!client.tabs.has(client.current)) client.current = [...client.tabs].at(-1) || null;
    return [...client.tabs];
  }
  function recordOf(owner) {
    if (!records.has(owner.window)) records.set(owner.window, { win: owner.window, workspace: null });
    return records.get(owner.window);
  }
  function pageOf(tab) {
    if (!pages.has(tab)) {
      // While a hidden page is lent to a window that can paint it, MiniBrowser's layout leaves it there.
      const lent = async run => {
        tab.lent = (tab.lent || 0) + 1;
        try { return await run(); }
        finally { if (!--tab.lent) delete tab.lent; if (alive(tab)) tab.owner.changed(); }
      };
      pages.set(tab, { content: tab.content, withSurface: run => lent(() => withSurface(tab.view, tab.owner.window, run)), capture: () => lent(() => captureSurface(tab.view, tab.owner.window)) });
    }
    return pages.get(tab);
  }

  // The border sits on the page while one of the agent's tabs is the one that shows.
  function place(owner) {
    if (owner.window.isDestroyed()) return;
    const tab = owner.active;
    const shows = tab && clientOf(tab)?.framed === recordOf(owner) && tab.mode === 'page' && tab.view.getVisible();
    frames.placePanel(recordOf(owner), 'browser', shows ? tab.view.getBounds() : null);
  }
  function unframe(client) {
    if (client.framed) frames.panel(client.framed, 'browser', client.token, null);
    client.framed = null;
  }
  function using(client, doing = 'is using MiniBrowser') {
    const tab = client.current;
    if (!alive(tab)) return;
    const record = recordOf(tab.owner);
    if (client.framed !== record) unframe(client);
    client.framed = record;
    frames.panel(record, 'browser', client.token, { name: shortName(client.agent), folder: '', doing });
    place(tab.owner);
  }
  function settle(client) {
    clearTimeout(client.timer);
    if (client.calls || client.waiting) return;
    client.timer = setTimeout(() => unframe(client), idle);
    client.timer.unref?.();
  }

  // Her own press, wheel or key in the page (user-pause.cjs); the address and the buttons are in src/runtime.cjs.
  const USES = new Set(['mouseDown', 'mouseWheel', 'keyDown', 'rawKeyDown']);
  function adopt(client, tab) {
    client.tabs.add(tab);
    const { content } = tab;
    tab.agentOpened = true;
    tab.owner.placed = () => place(tab.owner);
    // A link to a new window: the agent goes on there if its own click opened it.
    tab.agent = { opened(created) {
      adopt(client, created);
      if (content.workAgentInput) go(client, created);
    } };
    const hers = (_event, input) => { if (!content.workAgentSending && USES.has(input?.type)) content.workUserAt = Date.now(); };
    content.prependListener('before-input-event', hers);
    content.prependListener('before-mouse-event', hers);
    pageLog.watch(content);
    const { session } = content;
    if (watched.has(session)) return;
    watched.add(session);
    session.on('will-download', (_event, item, from) => {
      const owner = [...clients.values()].find(c => [...c.tabs].some(t => t.content === from));
      if (!owner) return;
      owner.count++;
      owner.files.push(followDownload(item));
      if (owner.files.length > 50) owner.files.shift();
    });
  }
  // The agent's tab from now on. It shows in its window, unless she put one of her own in front there.
  function go(client, tab) {
    client.current = tab;
    const { owner } = tab, front = owner.active;
    if (front !== tab && (!front || front.mode === 'welcome' || client.tabs.has(front))) owner.select(tab.id, { focus: false });
  }
  async function open(client, url, profile) {
    const { tab, profile: chosen } = await mini().openAgentTab(profile, tabsOf(client).map(t => t.owner));
    if (!clients.has(client.key)) { tab.owner.close(tab.id, { focus: false }).catch(() => {}); throw new Error('The agent left.'); }
    tab.agentProfile = chosen;
    adopt(client, tab);
    // An empty document first: a page that was never loaded runs no script.
    await tab.content.loadURL('about:blank').catch(() => {});
    go(client, tab);
    if (url) tab.owner.load(url, tab);
    return tab;
  }

  const currentPage = ({ client }) => (tabsOf(client), client.current ? pageOf(client.current) : null);
  async function activeTarget(at, ms = 10000, stop = () => false) {
    for (const end = Date.now() + ms; ;) {
      if (stop()) return null;
      const target = currentPage(at)?.content;
      if (target && !['', 'about:blank'].includes(target.getURL())) return target;
      if (Date.now() > end) return null;
      await sleep(100);
    }
  }
  const { onPage, tabTurn, downloadsSince, downloadResult, untilDownload } = createPageActions({ frames, currentPage, activeTarget,
    pageOf: at => currentPage(at)?.content.id,
    shownPage: ({ client }) => (tabsOf(client), client.current?.owner.active?.content),
    using: ({ client }, doing) => using(client, doing),
    check: ({ client }) => { if (!clients.has(client.key)) throw new Error('The agent left.'); if (!on()) throw new Error(OFF); },
    downloads: ({ client }) => client.files, downloadCount: ({ client }) => client.count });

  const list = client => tabsOf(client).map((tab, index) => ({ index, title: tab.title || tab.content.getTitle(), url: tab.content.getURL(), active: tab === client.current, profile: tab.agentProfile?.name }));
  async function close(tab) {
    const { owner } = tab;
    await owner.close(tab.id, { focus: false });
    // Closing the last tab leaves a start page: that window was only the agent's, so it goes too.
    if (owner.items.length === 1 && owner.active?.mode === 'welcome' && !owner.window.isDestroyed()) owner.window.close();
  }

  async function newTab(at, address, profile) {
    const { client } = at, url = address ? pageAgent.httpUrl(address) : null;
    const instead = await tabTurn(at);
    if (instead) return instead;
    const count = client.count;
    const tab = await open(client, url, profile);
    using(client);
    if (!url) return { profile: tab.agentProfile, tabs: list(client) };
    const target = await activeTarget(at, 15000, () => downloadsSince(at, count).length > 0 || tab.mode === 'error');
    if (tab.mode === 'error') { const why = tab.error; await close(tab); throw new Error(`The page could not be opened (${why}).`); }
    if (target) {
      await pageAgent.settled(target, async () => {});
      await pageAgent.arrived(target);
    }
    const started = target ? downloadsSince(at, count) : await untilDownload(at, count, 1500);
    if (started.length) {
      if (!target && alive(tab)) await close(tab); // it opened only for the file
      return { ...downloadResult(started), tabs: list(client) };
    }
    if (!target) throw new Error('The page did not open in time. Look at browser_tabs.');
    const now = await pageAgent.pageState(target);
    return { profile: tab.agentProfile, tabs: list(client), ...now, ...(now.signIn ? { note: now.signIn.kind === 'verification'
      ? `This page asks for a human check before it opens (${now.signIn.reason}). Don't try to pass it: show it with browser_show and ask the user to do it.`
      : `This page wants a sign-in for profile "${tab.agentProfile.name}" (${now.signIn.reason}). Show it with browser_show (signIn: true) and ask the user to sign in there.` } : {}) };
  }

  async function tabs(at, command) {
    const { client } = at, action = command.tab || 'list';
    if (action === 'list') return { tabs: list(client) };
    if (action === 'downloads') return { downloads: client.files };
    if (action === 'new') return newTab(at, command.url);
    if (!['select', 'close'].includes(action)) throw new Error('action is list, select, new, close or downloads.');
    const tab = Number.isInteger(command.index) && tabsOf(client)[command.index];
    if (!tab) throw new Error(`No tab ${command.index}. Tabs: ${JSON.stringify(list(client))}`);
    const instead = await tabTurn(at);
    if (instead) return instead;
    if (action === 'close') await close(tab); else go(client, tab);
    tabsOf(client);
    if (client.current) using(client); else unframe(client);
    const target = client.current?.content;
    return { tabs: list(client), ...(target ? await pageAgent.pageState(target) : {}) };
  }

  async function profiles(at, command) {
    const op = command.op || 'list', profile = typeof command.profile === 'string' ? command.profile : undefined;
    if (op === 'list') return { profiles: mini().profileList() };
    if (op === 'bookmarks') return mini().profileBookmarks(profile, typeof command.query === 'string' ? command.query.slice(0, 200) : '');
    if (op !== 'open') throw new Error('action is list, open or bookmarks.');
    if (typeof command.url !== 'string' || !command.url.trim()) throw new Error('open needs a url.');
    return newTab(at, command.url, profile);
  }

  // The window in front, for her to see the page or do something there.
  function show(client, signIn) {
    tabsOf(client);
    const tab = client.current;
    if (!tab) throw new Error('This session has no tab to show. Open one with browser_navigate.');
    tab.owner.select(tab.id, { focus: false });
    const { window } = tab.owner;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    client.waiting = signIn;
    using(client);
    if (signIn) frames.state(client.token, 'waiting', 'sign-in');
    return { shown: true, url: tab.content.getURL(), ...(signIn ? { note: 'Tell the user what to do there and end your reply; go on in the same tab once they say it is done.' } : {}) };
  }

  async function run(at, command) {
    const { client } = at;
    if (client.waiting) { client.waiting = false; frames.state(client.token, 'working'); }
    if (command.action === 'tabs') return tabs(at, command);
    if (command.action === 'profiles') return profiles(at, command);
    if (command.action === 'show') return show(client, command.signIn === true);
    if (command.expect != null) pageAgent.validateWait(command.expect);
    let page = currentPage(at);
    if (!page && command.action === 'navigate' && !['back', 'forward'].includes(command.url)) {
      pageAgent.httpUrl(command.url); // refused before a window opens for it
      page = pageOf(await open(client));
    }
    if (!page) throw new Error('This session has no browser tab. Open one with browser_navigate or browser_tabs.');
    using(client);
    return onPage(command, at, page);
  }

  return {
    on,
    set(value) {
      state.write({ agentMiniBrowser: value === true });
      if (!on()) for (const client of clients.values()) { clearTimeout(client.timer); client.waiting = false; frames.state(client.token, 'working'); unframe(client); }
      return on();
    },
    // `key`: the connection (mcp.cjs). `agent`: the program that started its relay.
    async call(key, agent, command) {
      if (!on()) throw new Error(OFF);
      if (!mini()?.openAgentTab) throw new Error('MiniBrowser is not available here.');
      if (!clients.has(key)) clients.set(key, { key, token: 'minibrowser ' + ++made, agent, tabs: new Set(), current: null, calls: 0, files: [], count: 0, framed: null });
      const client = clients.get(key);
      clearTimeout(client.timer);
      client.calls++;
      try { return await run({ client, agent, get record() { return client.current && recordOf(client.current.owner); } }, command); }
      finally { client.calls--; settle(client); }
    },
    // The session closed: its pages stay for her to read, as ordinary tabs.
    gone(key) {
      const client = clients.get(key);
      clients.delete(key);
      if (client) {
        clearTimeout(client.timer);
        frames.state(client.token, 'working');
        unframe(client);
        for (const tab of client.tabs) if (alive(tab)) delete tab.agent;
      }
      mini()?.quitIfIdle(); // started for an agent, with no window left
    },
  };
}

module.exports = { createMiniAgent, OFF };
