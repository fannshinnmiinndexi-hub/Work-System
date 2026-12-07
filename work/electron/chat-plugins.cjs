'use strict';
// Chat's Plugins and Connectors cards (work/src/chat): Claude Code's plugins and MCP servers, in
// the profile Chat's settings pick ('' for ~/.claude, 'claudee' for ~/.claudee).
//   installed(account)            her plugins: { id, name, marketplace, enabled, scope, description, version }
//   available(account)            the marketplaces' plugins: { id, name, marketplace, description, category, installed }
//   plugin(account, action, id)   enable, disable, install or uninstall, through Claude Code's own `claude plugin`
//   servers(account, cwd)         MCP servers: { name, scope, kind, detail, enabled }
//   setServer(account, cwd, name, on)  on or off in this folder, as Claude Code's /mcp does (disabledMcpServers)
// Changes are Claude Code's own settings, so they apply everywhere Claude Code runs (new sessions).
const fs = require('node:fs');
const { renameRetry } = require('../../src/rename-retry.cjs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PLUGIN_ID = /^[\w.-]{1,100}@[\w.-]{1,100}$/;
const SERVER = /^[\w.:-]{1,120}$/;

const readJson = (file, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return fallback; }
};

function createChatPlugins({ home, claude, readOnly = false }) {
  const configDir = (account) => path.join(home, account === 'claudee' ? '.claudee' : '.claude');
  // ~/.claude.json, or for claudee (CLAUDE_CONFIG_DIR) the one inside its folder.
  const userConfig = (account) => (account === 'claudee' ? path.join(home, '.claudee', '.claude.json') : path.join(home, '.claude.json'));
  const check = () => { if (readOnly) throw new Error('This preview isn’t connected to Claude Code.'); };

  // Claude Code's command line, on the profile: claudee as its commands run it; the main one with
  // no CLAUDE_CONFIG_DIR (Work may have inherited one).
  function run(account, args, timeout = 60e3) {
    // claude: a path, or claude-cli.cjs findClaude's { file, prefix }.
    let exe = typeof claude === 'function' ? claude() : claude;
    if (typeof exe === 'string') exe = { file: exe, prefix: [] };
    if (!exe) return Promise.reject(new Error('Claude Code isn’t installed on this PC.'));
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^CLAUDE_CONFIG_DIR$/i.test(k)) delete env[k];
    if (account === 'claudee') env.CLAUDE_CONFIG_DIR = configDir('claudee');
    return new Promise((resolve, reject) => {
      execFile(exe.file, [...exe.prefix, ...args], { env, cwd: home, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          const said = String(stderr || stdout || '').trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
          return reject(new Error((said || err.message).replace(/^[✘✗×]\s*/, '')));
        }
        resolve(String(stdout));
      });
    });
  }
  const lastJson = (out) => {
    const lines = out.trim().split(/\r?\n/).filter((l) => /^\s*[[{]/.test(l));
    for (let i = lines.length - 1; i >= 0; i--) { try { return JSON.parse(lines[i]); } catch {} }
    try { return JSON.parse(out); } catch { return null; }
  };

  const manifest = (dir) => readJson(path.join(dir, '.claude-plugin', 'plugin.json'), {}) || {};

  async function installed(account) {
    if (readOnly) return [];
    const r = lastJson(await run(account, ['plugin', 'list', '--json']));
    const list = Array.isArray(r) ? r : r?.installed || [];
    return list.filter((p) => typeof p?.id === 'string').map((p) => {
      const [name, marketplace] = p.id.split('@');
      const m = p.installPath ? manifest(p.installPath) : {};
      return { id: p.id, name, marketplace: marketplace || '', enabled: p.enabled !== false, scope: p.scope || 'user',
        version: p.version || m.version || '', description: typeof m.description === 'string' ? m.description : '' };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  // From the marketplaces Claude Code knows, read from their files (its own --available also asks
  // the network, and takes half a minute).
  function available(account) {
    const base = path.join(configDir(account), 'plugins');
    const known = readJson(path.join(base, 'known_marketplaces.json'), {}) || {};
    const have = new Set(Object.keys((readJson(path.join(base, 'installed_plugins.json'), {}) || {}).plugins || {}));
    const out = [];
    for (const [mk, info] of Object.entries(known)) {
      const at = info?.installLocation;
      if (typeof at !== 'string') continue;
      const m = readJson(path.join(at, '.claude-plugin', 'marketplace.json'));
      for (const p of m?.plugins || []) {
        if (typeof p?.name !== 'string') continue;
        const id = `${p.name}@${mk}`;
        out.push({ id, name: p.name, title: typeof p.displayName === 'string' ? p.displayName : '', marketplace: mk,
          description: typeof p.description === 'string' ? p.description : '', category: typeof p.category === 'string' ? p.category : '',
          installed: have.has(id) });
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async function plugin(account, action, id) {
    check();
    if (!['enable', 'disable', 'install', 'uninstall'].includes(action)) throw new Error('Unknown plugin action.');
    if (!PLUGIN_ID.test(String(id))) throw new Error('Not a plugin ID.');
    const args = ['plugin', action, id];
    if (action !== 'install') args.push('--json');
    await run(account, args, action === 'install' ? 300e3 : 60e3);
    return true;
  }

  // The folder's entry in .claude.json: Claude Code keys most with forward slashes; an older one
  // may use backslashes.
  const sameDir = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  const projectKey = (projects, cwd) => Object.keys(projects || {}).find((k) => sameDir(k, cwd)) || cwd.replace(/\\/g, '/');

  function servers(account, cwd) {
    const cfg = readJson(userConfig(account), {}) || {};
    const project = cfg.projects?.[projectKey(cfg.projects, cwd || home)] || {};
    const off = new Set(Array.isArray(project.disabledMcpServers) ? project.disabledMcpServers : []);
    const out = [];
    const add = (scope, all) => {
      for (const [name, s] of Object.entries(all || {})) {
        if (!SERVER.test(name) || out.some((x) => x.name === name)) continue;
        const kind = s?.type || (s?.url ? 'http' : 'stdio');
        const detail = s?.url ? String(s.url).replace(/^https?:\/\//, '').split('/')[0] : path.basename(String(s?.command || ''));
        out.push({ name, scope, kind, detail, enabled: !off.has(name) });
      }
    };
    add('local', project.mcpServers);
    if (cwd) add('project', readJson(path.join(cwd, '.mcp.json'), {})?.mcpServers);
    add('user', cfg.mcpServers);
    return out;
  }

  // Atomic: written to a temporary file and renamed, as Claude Code writes it; read just before.
  function setServer(account, cwd, name, on) {
    check();
    if (!SERVER.test(String(name))) throw new Error('Not a server name.');
    const file = userConfig(account);
    const cfg = readJson(file);
    if (!cfg || typeof cfg !== 'object') throw new Error('Claude Code’s settings file couldn’t be read.');
    cfg.projects ||= {};
    const key = projectKey(cfg.projects, cwd || home);
    const p = (cfg.projects[key] ||= {});
    const off = new Set(Array.isArray(p.disabledMcpServers) ? p.disabledMcpServers : []);
    if (on) off.delete(name); else off.add(name);
    p.disabledMcpServers = [...off];
    const tmp = `${file}.tmp.work.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    renameRetry(tmp, file);
    return true;
  }

  return { installed, available, plugin, servers, setServer };
}

module.exports = { createChatPlugins, PLUGIN_ID };
