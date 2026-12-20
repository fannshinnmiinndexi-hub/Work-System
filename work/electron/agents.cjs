'use strict';
// Registers Work's agent tools (work-mcp.exe) with the agents found on PATH: the browser tools
// (work-browser) and the computer tools (work-mcp.exe --computer, work-computer). On start of the
// installed Work, so a new install has them at once, and from Work's "Agent tools…" dialog.
// Registering the computer tools turns nothing on: computer use stays off until she switches it on.
const { ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { whichSync } = require('./terminals.cjs');

const isWin = process.platform === 'win32';

// Each server's name in the CLIs, its relay arguments, and where Work notes what it did. The
// browser's keys predate the computer tools; the uninstaller (memory-uninstall.py) reads both.
const SERVERS = {
  browser: { mcp: 'work-browser', args: [], label: 'Browser tools', stateKey: 'mcpAgents', receiptKey: 'mcpAgentReceipts' },
  computer: { mcp: 'work-computer', args: ['--computer'], label: 'Computer tools', stateKey: 'mcpComputerAgents', receiptKey: 'mcpComputerAgentReceipts' },
};
// MiniBrowser's tools, for Claude Code alone, once she turns them on in MiniBrowser (mini-agent.cjs).
const MINI = { mcp: 'minibrowser', args: ['--minibrowser'], label: 'MiniBrowser tools', stateKey: 'mcpMiniBrowserAgents', receiptKey: 'mcpMiniBrowserAgentReceipts' };
const serverNamed = server => server === 'minibrowser' ? MINI : SERVERS[server];

// `isolated`: a Work on disposable test data, which leaves the agents' settings alone.
// `trusted(event)` throws unless the request comes from Work's own page.
// handle(channel, fn): how its calls are answered (main.cjs handleWork, so Work Remote forwards them
// to the host, whose agents they are).
function startAgents({ workExecutable, isolated, state, windows, trusted, handle = (channel, fn) => ipcMain.handle(channel, fn) }) {
  const helper = path.join(path.dirname(workExecutable), 'work-mcp.exe');
  const MCP_AGENTS = { claude: 'Claude Code', codex: 'Codex', grok: 'Grok' };
  function agentArgs(name, action, server) {
    const { mcp, args: extra } = serverNamed(server);
    const args = ['mcp', action];
    if (name !== 'codex') args.push('-s', 'user');
    args.push(mcp);
    if (action === 'add') args.push('--', helper, ...extra);
    return args;
  }

  // How each CLI shows what it has: the helper's path in it means the tools are there.
  const check = (name, server) => name === 'grok' ? ['mcp', 'list'] : ['mcp', 'get', serverNamed(server).mcp];

  // `output`: resolve with what it printed (null if it failed), not with whether it worked.
  function runAgent(file, args, output = false) {
    const options = { cwd: path.dirname(helper), timeout: 60000, windowsHide: true };
    if (isWin && /\.(cmd|bat)$/i.test(file)) {
      // npm CLI shims require cmd.exe. Quote the entire invocation, refuse expansion
      // characters, and disable AutoRun and delayed expansion.
      if ([file, ...args].some(arg => /[%!"\r\n]/.test(arg))) return Promise.resolve(false);
      const command = '"' + [file, ...args].map(arg => '"' + arg + '"').join(' ') + '"';
      file = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
      args = ['/d', '/s', '/v:off', '/c', command];
      options.windowsVerbatimArguments = true;
    }
    return new Promise(resolve => execFile(file, args, options, (err, stdout) => resolve(output ? (err ? null : String(stdout)) : !err)));
  }

  // Fingerprint the registration the CLI reports after Work writes it. A later
  // edit changes the fingerprint and leaves ownership with the user.
  async function fingerprint(name, cli, server) {
    const { mcp } = serverNamed(server);
    let output = await runAgent(cli, check(name, server), true);
    if (typeof output !== 'string') return null;
    output = output.replace(/\r\n/g, '\n').trim();
    if (name === 'grok') output = output.split('\n').find(line => line.includes(mcp))?.trim() || '';
    if (!output.includes(mcp) || !output.toLowerCase().includes(helper.toLowerCase())) return null;
    return createHash('sha256').update(output).digest('hex');
  }

  let agentQueue = Promise.resolve();
  function setAgent(name, cli, action, automatic = false, server = 'browser') {
    const { stateKey, receiptKey } = serverNamed(server);
    const job = agentQueue.then(async () => {
      if (isolated || !cli || (action === 'add' && !fs.existsSync(helper))) return false;
      const current = state.read()[stateKey]?.[name];
      // On start: left alone if you removed it through the menu, or if it is there as it should be.
      if (automatic && (current === false || (current === helper && await fingerprint(name, cli, server)))) return false;
      if (action === 'add') await runAgent(cli, agentArgs(name, 'remove', server));
      if (!await runAgent(cli, agentArgs(name, action, server))) return false;
      const digest = action === 'add' ? await fingerprint(name, cli, server) : null;
      state.write({
        [stateKey]: { ...state.read()[stateKey], [name]: action === 'add' ? helper : false },
        [receiptKey]: { ...state.read()[receiptKey], [name]: digest ? { helper, digest } : null },
      });
      return true;
    });
    agentQueue = job.catch(console.error);
    return job;
  }

  async function registerAgents() {
    const added = { browser: [], computer: [] };
    for (const [name, label] of Object.entries(MCP_AGENTS)) {
      const cli = whichSync(name);
      for (const server of Object.keys(SERVERS)) if (await setAgent(name, cli, 'add', true, server)) added[server].push(label);
    }
    for (const [server, labels] of Object.entries(added)) {
      if (labels.length) for (const r of windows.values()) r.win.webContents.send('app:toast', `${SERVERS[server].label} added to ${labels.join(', ')}`);
    }
  }

  // Agent tools: Work's renderer shows the status and the choices in its own dialog. The status is
  // what each CLI has now, not only what Work last did.
  function agentEntries() {
    return Promise.all(Object.entries(MCP_AGENTS).map(async ([name, label]) => {
      const cli = whichSync(name);
      const entry = { name, label, installed: !!cli, canChange: !isolated && !!cli && fs.existsSync(helper), tools: {} };
      for (const server of Object.keys(SERVERS)) {
        const manual = action => name + ' ' + agentArgs(name, action, server).map(arg => arg === helper ? '"' + arg + '"' : arg).join(' ');
        const added = !!cli && !isolated && await fingerprint(name, cli, server);
        entry.tools[server] = { status: cli ? (added ? 'added' : 'not added') : 'not installed', commands: manual('add') + '\n' + manual('remove') };
      }
      // The browser tools' status as before, for older callers.
      entry.status = entry.tools.browser.status;
      entry.commands = entry.tools.browser.commands;
      return entry;
    }));
  }
  handle('agents:status', event => { trusted(event); return agentEntries(); });
  handle('agents:set', (event, name, action, server = 'browser') => {
    trusted(event);
    if (!Object.hasOwn(MCP_AGENTS, name) || (action !== 'add' && action !== 'remove') || !Object.hasOwn(SERVERS, server)) return false;
    return setAgent(name, whichSync(name), action, false, server);
  });
  const registerMini = () => setAgent('claude', whichSync('claude'), 'add', true, 'minibrowser');
  return { registerAgents, registerMini };
}

module.exports = { startAgents, SERVERS };
