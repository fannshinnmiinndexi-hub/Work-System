'use strict';
// work_session (mcp.cjs): an agent starts Work Chat conversations, goes on in them and reads the replies.
// Each is an ordinary conversation in its folder's Work Chat, in the sidebar like any other.
// Agents in Work's terminals have it, and, once the user turns it on in Agent tools, Claude Code outside
// Work (the Claude app). It sends to and reads only the conversations it started, never the user's own.
// It can't start one in Bypass, and can't send Claude Code's own commands (/…) or shell lines (!…).
const fs = require('node:fs');
const path = require('node:path');

const OFF = "Starting Work Chat sessions from outside Work is off. Ask the user to turn it on: in Work, the browser panel's … menu, Agent tools…, Sessions from outside Work.";
const PERMISSIONS = ['ask', 'acceptEdits', 'auto'];
const KEPT = 200; // the conversations it remembers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// `chatIn(folder)`: that folder's Work Chat window, opened hidden if it has none ('' : the one shown).
// `openChat(unit, { session })`: shown, on that conversation. `find(id)`: chat-sessions.cjs find.
function createAgentSessions({ state, chatIn, openChat, find }) {
  const outside = () => state.read().agentSessionsOutside === true;
  const started = () => (Array.isArray(state.read().agentSessions) ? state.read().agentSessions : []);
  const page = (unit, method, ...args) => unit.win.webContents.executeJavaScript(
    `window.__app.chat.${method}(...JSON.parse(${JSON.stringify(JSON.stringify(args))}))`);

  function textOf(message) {
    const text = typeof message === 'string' ? message.trim() : '';
    if (!text) throw new Error('message is needed.');
    if (text.length > 20000) throw new Error('message is too long (at most 20,000 characters).');
    if (/^[/!]/.test(text)) throw new Error('message must be plain words: it can\'t start with / or !.');
    return text;
  }
  function ownOf(id) {
    const own = started().find((s) => s.id === id);
    if (!own) throw new Error('Not a session started with work_session. List them with action list.');
    return own;
  }
  const unitOf = (own) => chatIn(own.folder);
  const accountOf = (id) => { try { return find(id)?.account || ''; } catch { return ''; } };
  async function read(own, wait = 0) {
    const unit = await unitOf(own), account = accountOf(own.id);
    const end = Date.now() + Math.max(0, Math.min(100, Number(wait) || 0)) * 1000;
    for (;;) {
      const now = await page(unit, 'agentRead', own.id, account);
      if (now.state !== 'working' || Date.now() >= end) return { session: own.id, folder: own.folder, ...now };
      await sleep(400);
    }
  }

  async function call(command, { fromOutside = false } = {}) {
    if (fromOutside && !outside()) throw new Error(OFF);
    const op = command.op || 'list';
    if (op === 'options') return { ...(await page(await chatIn(''), 'agentOptions')), permissions: PERMISSIONS };
    if (op === 'list') {
      const out = [];
      for (const own of started().slice(-20).reverse()) {
        const hit = (() => { try { return find(own.id); } catch { return null; } })();
        out.push({ session: own.id, folder: own.folder, mode: own.mode, started: own.at, title: hit?.entry?.name || hit?.entry?.first?.[0]?.slice(0, 80) || own.title });
      }
      return { sessions: out };
    }
    if (op === 'start') {
      const message = textOf(command.message), folder = command.folder;
      if (typeof folder !== 'string' || !path.isAbsolute(folder) || !isDir(folder)) throw new Error('folder must be the whole path of a folder on this PC. Action options lists the ones in Work Chat.');
      const permission = command.permissions || 'ask';
      if (!PERMISSIONS.includes(permission)) throw new Error('permissions must be ask, acceptEdits or auto.');
      const unit = await chatIn(path.resolve(folder));
      const { id, mode } = await page(unit, 'agentStart', { message, permission, mode: command.mode || '' });
      state.write({ agentSessions: [...started(), { id, folder: unit.workspace || path.resolve(folder), mode, at: new Date().toISOString(), title: message.slice(0, 80) }].slice(-KEPT) });
      if (command.show === true) openChat(unit, { session: id });
      return command.wait ? read(ownOf(id), command.wait) : { session: id, folder: unit.workspace, mode, permissions: permission, state: 'working', note: 'In Work Chat\'s sidebar, under its folder.' };
    }
    if (!['send', 'read', 'show'].includes(op)) throw new Error('action must be options, list, start, send, read or show.');
    const own = ownOf(command.session);
    if (op === 'show') { openChat(await unitOf(own), { session: own.id }); return { session: own.id, shown: true }; }
    if (op === 'send') {
      const sent = await page(await unitOf(own), 'agentSend', own.id, textOf(command.message), accountOf(own.id));
      return command.wait ? read(own, command.wait) : { session: own.id, ...sent };
    }
    return read(own, command.wait);
  }

  return { call, outside, setOutside(on) { state.write({ agentSessionsOutside: on === true }); return outside(); } };
}

module.exports = { createAgentSessions, OFF };
