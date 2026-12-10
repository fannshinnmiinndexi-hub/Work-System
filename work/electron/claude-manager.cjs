'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { replaceFile, transaction } = require('./claude-manager-files.cjs');
const defaults = require('./manager-modes.json');
// Work's own list of Claude Code's tools, with what each does; Claude Code adds the ones it reports (toolList).
const builtinTools = require('./claude-tools.cjs');
const { spawn } = require('child_process');

const models = ['Default', 'opus', 'sonnet', 'haiku'];
const special = ['chrome', 'connectors'];
const nameOk = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const states = { on: 'on', user: 'user-invocable-only', off: 'off' };
const promptFile = 'system-prompt.md';
const writeNew = (file, bytes) => fs.writeFileSync(file, bytes, { flag: 'wx' });
const object = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const has = (o, k) => Object.hasOwn(o, k);
const json = v => JSON.stringify(v, null, 2) + '\n';
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
const exists = p => { try { fs.lstatSync(p); return true; } catch (e) { if (e.code !== 'ENOENT') throw e; return false; } };
function readJson(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error('Could not read ' + file + ': ' + (e.code || 'invalid JSON'));
  }
}
function entries(dir) {
  try { return fs.readdirSync(dir).sort(); }
  catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; return []; }
}
function checkName(name) {
  if (typeof name !== 'string' || name.length > 64 || !nameOk.test(name) || reserved.test(name)) {
    throw new Error('Use lowercase letters, digits and hyphens in a mode or command name (up to 64 characters).');
  }
  return name;
}
const cliSkill = v => v === 'user-invocable-only' ? 'user' : v === 'off' ? 'off' : 'on';
const ps = s => "'" + s.replaceAll("'", "''") + "'";
const cmdPath = s => '"' + s.replaceAll('%', '%%') + '"';
const fingerprint = bytes => createHash('sha256').update(bytes).digest('hex');

function buildLaunch(config, { settings, mcp, prompt }) {
  const args = [];
  const env = { CLAUDE_CODE_NO_FLICKER: '1' };
  const deepseek = config.deepseek;
  const selected = deepseek ? config.tools.filter(t => !defaults.deepseek.dropTools.includes(t)) : config.tools;
  if (!config.inheritTools) args.push('--tools', selected.join(','));
  if (!config.inheritMcp) {
    args.push('--strict-mcp-config');
    if (mcp?.length) args.push('--mcp-config', ...mcp);
    args.push(config.mcp.includes('chrome') ? '--chrome' : '--no-chrome');
    env.ENABLE_CLAUDEAI_MCP_SERVERS = String(config.mcp.includes('connectors'));
  }
  if (deepseek || !config.inheritTools) env.ENABLE_TOOL_SEARCH = String(!deepseek && selected.includes('ToolSearch'));
  if (deepseek) args.push('--permission-mode', defaults.deepseek.permissionMode);
  if (settings) args.push('--settings', settings);
  if (prompt) args.push('--system-prompt-file', prompt);
  if (config.model !== 'Default') args.push('--model', config.model);
  return { args, env };
}

// Existing DeepSeek shims own the provider environment, including credentials.
// Scripts only call the shim; neither Work nor the renderer reads its contents.
function powershell(plain, deepseek, interactive = false) {
  const envLines = e => Object.entries(e).map(([k, v]) => '$env:' + k + ' = ' + ps(v)).join('\n');
  const argv = a => '@(' + a.map(ps).join(', ') + ')';
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    "$claude = Get-Command claude.exe -CommandType Application | Select-Object -First 1",
    ...(interactive ? [] : [
      "if ($env:ANTHROPIC_BASE_URL -match '^https://api\\.deepseek\\.com(?:/|$)') {",
      envLines(deepseek.env), '$flags = ' + argv(deepseek.args), '} else {',
    ]),
    envLines(plain.env), '$flags = ' + argv(plain.args), ...(interactive ? [] : ['}']),
    // Windows PowerShell's legacy native argument passing drops empty arguments.
    "if ($PSVersionTable.PSVersion.Major -lt 7) { $flags = @($flags | ForEach-Object { if ($_ -eq '') { '\"\"' } else { $_ } }) }",
    '& $claude.Source @flags @args', 'exit $LASTEXITCODE', '',
  ];
  return lines.join('\n');
}
function commandFile({ script, deepseek, accountDir, executable = 'claude.exe' }) {
  return [
    '@echo off', 'setlocal DisableDelayedExpansion',
    ...(accountDir ? ['set ' + cmdPath('CLAUDE_CONFIG_DIR=' + accountDir)] : []),
    ...(deepseek ? ['call "%~dp0claude-deepseek-env.cmd"', 'if errorlevel 1 exit /b 1', 'set "ENABLE_TOOL_SEARCH=false"'] : []),
    script ? 'pwsh -NoProfile -File ' + cmdPath(script) + ' %*'
      : executable + (deepseek ? ' --permission-mode default' : '') + ' %*',
    'exit /b %errorlevel%', '',
  ].join('\r\n');
}

function createManager({ workData, home = os.homedir(), modes = path.join(home, '.claude', 'modes'),
  commandDir = path.join(home, '.local', 'bin'), userSettings = path.join(home, '.claude', 'settings.json'),
  userConfig = path.join(home, '.claude.json'), skillDir = path.join(home, '.claude', 'skills'),
  installedPlugins = path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
  accountDir = path.join(home, '.claudee'), trashItem, env = process.env, readOnly = false, probeTools = askClaudeCode } = {}) {
  // Shipped defaults stay in the app. The sidecar owns custom modes and only the commands we write.
  const manifest = path.join(modes, 'manager-modes.json');
  const deepseekShim = path.join(commandDir, 'claude-deepseek-env.cmd');
  const local = rel => path.join(modes, rel);

  const bundled = new Set(defaults.modes.map(m => m.id));
  const modeScript = id => 'claude-' + id + '.ps1';
  const modeReadme = id => '# ' + id + '\n\nSaved by Work. Run with pwsh -File ' + modeScript(id) + '.\n';
  const commandPath = name => path.join(commandDir, name + '.cmd');

  function commandSpec(n) {
    if ((n.kind !== undefined && n.kind !== 'full' && n.kind !== 'short') ||
        (n.account !== undefined && n.account !== 'claudee') ||
        (n.deepseek !== undefined && typeof n.deepseek !== 'boolean')) {
      throw new Error('Invalid command options.');
    }
    if (n.account && n.deepseek) throw new Error('A claudee command cannot also use DeepSeek.');
    return { name: checkName(n.name), kind: n.kind || 'full', deepseek: n.deepseek === true,
      ...(n.account ? { account: n.account } : {}) };
  }

  function readManifest() {
    const data = readJson(manifest, { version: 1, saved: [] });
    if (![1, 2].includes(data.version) || !Array.isArray(data.saved) ||
        (data.version === 2 && !Array.isArray(data.commands)) ||
        (data.lean !== undefined && !Array.isArray(data.lean))) throw new Error('Unsupported manager-modes.json format.');
    const lean = data.lean ? data.lean.map(leanSpec) : userLean();
    const ids = new Set(bundled);
    for (const p of [...lean, ...data.saved]) {
      const id = checkName(p.id);
      if (ids.has(id)) throw new Error('Duplicate mode: ' + id);
      ids.add(id);
    }
    const names = new Set();
    const commands = (data.version === 2 ? data.commands : []).map(n => {
      const spec = commandSpec(n);
      if (!ids.has(n.mode) || names.has(spec.name) || !/^[a-f0-9]{64}$/.test(n.hash)) {
        throw new Error('Invalid command ownership in manager-modes.json.');
      }
      names.add(spec.name);
      return { ...spec, mode: n.mode, hash: n.hash };
    });
    return { version: 2, lean, saved: data.saved, commands };
  }

  // The user's own modes that run from a folder of hers as it is (its settings, prompt, MCP files and
  // launcher), as lite, minimal and dreaming did when Work shipped them (until 2.6.23). A folder
  // written before has no "lean" list: those of the three it still has are hers, unchanged.
  function userLean() {
    return (defaults.former || []).filter(m => exists(local(m.settings)) && exists(local(m.prompt))).map(m => ({ ...m }));
  }
  function leanSpec(m) {
    const rel = v => {
      if (typeof v !== 'string' || !v || path.isAbsolute(v) || v.split(/[\\/]/).includes('..')) throw new Error('Invalid mode file: ' + v);
      return v;
    };
    if (!m || typeof m !== 'object' || !Array.isArray(m.tools) || !Array.isArray(m.mcp ?? [])) throw new Error('Invalid mode: ' + m?.id);
    return { id: checkName(m.id), tools: m.tools.map(String), mcp: (m.mcp || []).map(rel),
      ...(m.optionalMcp ? { optionalMcp: Object.fromEntries(Object.entries(object(m.optionalMcp)).map(([k, v]) => [k, rel(v)])) } : {}),
      settings: rel(m.settings), prompt: rel(m.prompt), script: rel(m.script) };
  }
  const modeDefs = index => [...defaults.modes, ...index.lean];

  // Claude Code's tools: what it reports at start (asked once per claude.exe, in the background;
  // kept in Work's data), and from Work's list the ones it reports only in an interactive session
  // (AskUserQuestion, plan mode, Bash on Windows…), so a tool that comes with a new Claude Code shows
  // without a new Work.
  const toolCache = path.join(workData || home, 'claude-manager', 'tools.json');
  let probing = null;
  function claudeExe() {
    const file = path.join(commandDir, 'claude.exe');
    try { const s = fs.statSync(file); return { file, key: s.size + ':' + s.mtimeMs }; } catch { return null; }
  }
  function toolList() {
    const exe = claudeExe();
    const cached = readJson(toolCache, null);
    const reported = exe && cached?.key === exe.key && Array.isArray(cached.tools) ? cached.tools : null;
    if (exe && !reported && !probing && !readOnly) {
      probing = Promise.resolve().then(() => probeTools(exe.file, env)).then(list => {
        if (!Array.isArray(list) || !list.length) return;
        fs.mkdirSync(path.dirname(toolCache), { recursive: true });
        fs.writeFileSync(toolCache, json({ key: exe.key, tools: list }));
      }).catch(() => {}).finally(() => { probing = null; });
    }
    if (!reported) return builtinTools;
    const known = new Map(builtinTools.map(t => [t.id, t]));
    const names = new Set([...builtinTools.map(t => t.id),
      ...reported.map(id => (id === 'Task' ? 'Agent' : id)).filter(id => /^[A-Za-z][A-Za-z0-9_]*$/.test(id))]);
    return [...names].sort((a, b) => a.localeCompare(b)).map(id => known.get(id) || { id, note: 'Reported by Claude Code' });
  }
  const toolsReady = () => probing || Promise.resolve();

  function publish(data) { replaceFile(manifest, json(data)); }

  // A name alone isn't ownership: a hand-made replacement is never rewritten or trashed.
  function ownedBytes(entry) {
    const file = commandPath(entry.name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 32768) return undefined;
      const bytes = fs.readFileSync(file);
      return fingerprint(bytes) === entry.hash ? bytes : undefined;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  function snapshot(cwd, index = readManifest()) {
    const byId = new Map();
    const normalMcp = new Set();
    const addServers = (servers, note, normal = false) => {
      for (const [id, config] of Object.entries(object(servers))) {
        if (special.includes(id) || !config || typeof config !== 'object') continue;
        byId.set(id, { id, config, note });
        if (normal) normalMcp.add(id);
      }
    };
    const modeFiles = new Map();
    const modeServers = new Map();
    for (const rel of [...entries(modes).filter(n => n.endsWith('.json') && n !== 'manager-modes.json'),
      ...modeDefs(index).flatMap(m => [...(m.mcp || []), ...Object.values(m.optionalMcp || {})])]) {
      const servers = object(readJson(local(rel)).mcpServers);
      modeFiles.set(rel, Object.keys(servers));
      modeServers.set(rel, servers);
      addServers(servers, rel);
    }
    const records = index.saved;
    for (const p of records) {
      const rel = path.join(p.id, 'mcp.json');
      const servers = object(readJson(local(rel)).mcpServers);
      modeServers.set(rel, servers);
      for (const [id, config] of Object.entries(servers)) if (!special.includes(id) && !byId.has(id)) {
        byId.set(id, { id, config, note: p.id + ' (saved MCP)' });
      }
    }
    const user = readJson(userConfig);
    addServers(user.mcpServers, 'User MCP', true);
    if (cwd) {
      const normalized = p => path.resolve(p).toLowerCase();
      const projects = object(user.projects);
      const project = projects[cwd.replaceAll('\\', '/')] ?? Object.entries(projects).find(([p]) => normalized(p) === normalized(cwd))?.[1];
      addServers(readJson(path.join(cwd, '.mcp.json')).mcpServers, 'Project MCP', true);
      addServers(project?.mcpServers, 'Local MCP', true);
      for (const id of project?.disabledMcpServers || []) normalMcp.delete(id);
    }
    byId.set('chrome', { id: 'chrome', note: 'Claude in Chrome' });
    byId.set('connectors', { id: 'connectors', note: 'Claude account connectors' });
    if (user.claudeInChromeDefaultEnabled === true) normalMcp.add('chrome');
    if (env.ENABLE_CLAUDEAI_MCP_SERVERS !== 'false') normalMcp.add('connectors');

    const tools = toolList();
    const global = readJson(userSettings);
    const installed = object(readJson(installedPlugins).plugins);
    const lean = modeDefs(index).filter(m => !m.inherit && exists(local(m.settings)) && exists(local(m.prompt))).map(m => ({
      ...m, settingsData: readJson(local(m.settings)),
    }));
    const plugins = [...new Set([
      ...Object.keys(installed), ...Object.keys(object(global.enabledPlugins)),
      ...lean.flatMap(m => Object.keys(object(m.settingsData.enabledPlugins))),
    ])].sort().map(id => ({ id }));

    const skills = new Map();
    const addSkills = (dir, group, prefix = '') => {
      for (const name of entries(dir)) if (exists(path.join(dir, name, 'SKILL.md'))) {
        const id = prefix + name;
        skills.set(id, { id, group, ...(prefix ? { plugin: group === 'Anthropic' ? undefined : group } : {}) });
      }
    };
    addSkills(skillDir, 'Yours');
    if (cwd) addSkills(path.join(cwd, '.claude', 'skills'), 'Project');
    for (const [id, installs] of Object.entries(installed)) {
      const root = id.split('@')[0];
      for (const { installPath } of Array.isArray(installs) ? installs : []) {
        if (typeof installPath === 'string' && path.isAbsolute(installPath)) {
          addSkills(path.join(installPath, 'skills'), root === 'anthropic-skills' ? 'Anthropic' : id, root + ':');
        }
      }
    }
    for (const settings of [global, ...lean.map(m => m.settingsData)]) {
      for (const id of Object.keys(object(settings.skillOverrides))) if (!skills.has(id)) {
        skills.set(id, { id, group: id.startsWith('anthropic-skills:') ? 'Anthropic' : id.includes(':') ? id.split(':')[0] : 'Bundled' });
      }
    }
    const prompts = [{ id: 'full', label: "Claude Code's own (full)" }];
    for (const mode of lean) prompts.push({ id: mode.id, label: mode.id, path: mode.prompt });
    for (const dir of entries(modes)) {
      if (prompts.some(p => p.id === dir)) continue;
      const file = path.join(dir, 'system-prompt.md');
      if (exists(local(file))) prompts.push({ id: dir, label: dir, path: file });
    }
    const pluginState = s => plugins.filter(({ id }) => s.enabledPlugins?.[id] ?? global.enabledPlugins?.[id]).map(p => p.id);
    const skillState = s => Object.fromEntries([...skills.values()].map(({ id, group, plugin }) => [
      id, ((s.disableBundledSkills ?? global.disableBundledSkills) && group === 'Bundled')
        || (plugin && !(s.enabledPlugins?.[plugin] ?? global.enabledPlugins?.[plugin])) ? 'off'
        : cliSkill(s.skillOverrides?.[id] ?? global.skillOverrides?.[id]),
    ]));
    const presets = [
      { id: 'full', label: defaults.modes.find(m => m.inherit).label, tools: '*', mcp: [...normalMcp],
        plugins: pluginState(global), skills: skillState(global), prompt: 'full' },
      ...lean.map(m => ({
        id: m.id, label: m.id, tools: m.tools,
        mcp: [...new Set([...m.mcp, ...Object.entries(m.optionalMcp || {}).filter(([key]) => env[key] === '1').map(([, rel]) => rel)]
          .flatMap(rel => modeFiles.get(rel)))],
        plugins: pluginState(m.settingsData), skills: skillState(m.settingsData), prompt: m.id,
      })),
    ];
    for (const p of records) {
      presets.push({ ...p, tools: p.inheritTools ? '*' : p.tools, mcp: p.inheritMcp ? [...normalMcp] : p.mcp,
        ...(p.inheritSettings ? { plugins: pluginState(global), skills: skillState(global) } : {}) });
    }
    const catalog = {
      tools, mcp: [...byId.values()].map(({ id, note }) => ({ id, note })), plugins, skills: [...skills.values()], prompts, models,
    };
    return { catalog, presets, byId, records, lean, modeFiles, modeServers };
  }

  function load(cwd) {
    const index = readManifest();
    const { catalog, presets } = snapshot(cwd, index);
    return { catalog, presets: presets.map(p => ({
      ...p, custom: !bundled.has(p.id),
      commands: index.commands.filter(c => c.mode === p.id && ownedBytes(c))
        .map(({ mode, hash, ...spec }) => spec),
    })), commandDir, modesDir: modes, readOnly,
      // What this PC has: the DeepSeek and claudee choices show only then.
      deepseek: exists(deepseekShim), claudee: exists(accountDir) };
  }

  function normalize(raw, data) {
    const { catalog, presets, records } = data;
    const select = (key, choices) => {
      if (!Array.isArray(raw[key]) || raw[key].some(id => typeof id !== 'string' || !choices.some(x => x.id === id))) {
        throw new Error('Invalid or stale ' + key + ' selection. Reopen the manager.');
      }
      return [...new Set(raw[key])];
    };
    const base = presets.find(p => p.id === raw.preset);
    const record = records.find(p => p.id === raw.preset);
    const tools = select('tools', catalog.tools), mcp = select('mcp', catalog.mcp), plugins = select('plugins', catalog.plugins);
    const input = object(raw.skills);
    const skills = Object.fromEntries(catalog.skills.map(({ id }) => {
      const state = has(input, id) ? input[id] : 'off';
      if (!has(states, state)) throw new Error('Invalid skill state.');
      return [id, state];
    }));
    const model = raw.model ?? 'Default', prompt = catalog.prompts.find(p => p.id === raw.prompt);
    if (!models.includes(model) || !prompt) throw new Error('Invalid model or prompt.');
    const full = base?.id === 'full';
    return { tools, mcp, plugins, skills, model, prompt: prompt.id, deepseek: raw.deepseek === true,
      inheritTools: !!((full || record?.inheritTools) && sameSet(tools, catalog.tools.map(t => t.id))),
      inheritMcp: !!((full || record?.inheritMcp) && sameSet(mcp, base.mcp)),
      inheritSettings: !!((full || record?.inheritSettings) && sameSet(plugins, base.plugins)
        && Object.entries(skills).every(([id, s]) => base.skills[id] === s)) };
  }

  // A launch from Chat whose ticks no longer match this folder's lists (her report: "Not sent: Invalid
  // or stale tools selection. Reopen the manager."): Chat keeps the modes it loaded for the window's
  // folder, so a conversation in another folder (its project MCP servers, skills), or a plugin or MCP
  // server added or removed since, sent a list this folder doesn't have. Claude Code starts anyway: a
  // saved mode (raw.saved, Chat's modeFor) as the mode is now here; ticks of her own with those that
  // still exist.
  function current(raw, data) {
    const { catalog, presets } = data;
    const p = raw.saved === true && presets.find(x => x.id === raw.preset);
    const has = (list, id) => typeof id === 'string' && list.some(x => x.id === id);
    const keep = (key, list) => (Array.isArray(raw[key]) ? raw[key] : []).filter(id => has(list, id));
    if (!p) return { ...raw, tools: keep('tools', catalog.tools), mcp: keep('mcp', catalog.mcp), plugins: keep('plugins', catalog.plugins) };
    const all = (v, list) => (v === '*' ? list.map(x => x.id) : (Array.isArray(v) ? v : []).filter(id => has(list, id)));
    const skills = Object.fromEntries(catalog.skills.map(({ id }) => [id, p.skills === '*' ? 'on' : (p.skills?.[id] || 'off')]));
    return { ...raw, tools: all(p.tools, catalog.tools), mcp: all(p.mcp, catalog.mcp), plugins: all(p.plugins, catalog.plugins), skills,
      prompt: p.prompt, model: p.model || raw.model || 'Default' };
  }

  function filesFor(config, data, dir, preset, persistent = false, write = writeNew) {
    const settings = config.inheritSettings ? undefined : path.join(dir, 'settings.json');
    const lean = data.lean.find(m => m.id === preset);
    const base = data.presets.find(p => p.id === preset);
    const baseSettings = lean && sameSet(config.plugins, base.plugins)
      && Object.entries(config.skills).every(([id, state]) => base.skills[id] === state);
    // A stock lean mode keeps its exact settings when neither of these groups was changed.
    if (settings) write(settings, json(baseSettings ? lean.settingsData : {
      enabledPlugins: Object.fromEntries(data.catalog.plugins.map(({ id }) => [id, config.plugins.includes(id)])),
      disableBundledSkills: !data.catalog.skills.some(({ id, group }) => group === 'Bundled' && config.skills[id] !== 'off'),
      skillOverrides: Object.fromEntries(Object.entries(config.skills).map(([id, state]) => [id, states[state]])),
    }));
    const servers = config.inheritMcp ? [] : config.mcp.filter(id => !special.includes(id));
    const modeSources = lean ? [...lean.mcp, ...Object.values(lean.optionalMcp || {})] : preset ? [path.join(preset, 'mcp.json')] : [];
    const originalFiles = modeSources.filter(rel => data.modeFiles.get(rel)?.length
      && data.modeFiles.get(rel).every(id => servers.includes(id)));
    const originalIds = [...new Set(originalFiles.flatMap(rel => data.modeFiles.get(rel)))];
    let mcp = [];
    if (!persistent && sameSet(servers, originalIds)) mcp = originalFiles.map(local);
    else if (servers.length) {
      const file = path.join(dir, 'mcp.json');
      const definition = id => modeSources.map(rel => data.modeServers.get(rel)).find(m => m && has(m, id))?.[id] ?? data.byId.get(id).config;
      write(file, json({ mcpServers: Object.fromEntries(servers.map(id => [id, definition(id)])) }));
      mcp = [file];
    }
    const prompt = data.catalog.prompts.find(p => p.id === config.prompt)?.path;
    return { settings, mcp, prompt: prompt && local(prompt) };
  }

  // session (Chat): { id, resume, model, effort, account, provider ('deepseek') }, checked by the caller (main.cjs). A new
  // conversation gets --session-id, so Chat knows which transcript to read; a past one --resume.
  // account 'claudee': Claude Code runs on that profile (CLAUDE_CONFIG_DIR), as a claudee command does.
  function prepareLaunch(raw, cwd, alertHelper, session) {
    const data = snapshot(cwd);
    let config;
    try { config = normalize(raw, data); }
    catch (error) {
      if (!session || !/^Invalid or stale /.test(error.message)) throw error;
      config = normalize(current(raw, data), data);
    }
    // Chat's Model setting on DeepSeek: the mode runs as its DeepSeek command would (the shim's
    // environment, from DEEPSEEK_API_KEY; Work never reads the key).
    if (session?.provider === 'deepseek') config.deepseek = true;
    if (config.deepseek && !exists(deepseekShim)) throw new Error('Cannot find claude-deepseek-env.cmd in ' + commandDir);
    if (config.deepseek && session?.account) throw new Error('A claudee conversation cannot also use DeepSeek.');
    const parent = path.join(workData, 'claude-manager');
    fs.mkdirSync(parent, { recursive: true });
    const dir = fs.mkdtempSync(path.join(parent, 'launch-'));
    const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
    try {
      const files = filesFor(config, data, dir, raw.preset);
      if (alertHelper && exists(alertHelper)) {
        // Work's pop-ups, at once: when Claude asks to use a tool (PermissionRequest; the
        // permission_prompt notification waits about 6 s of no typing), when it finishes a reply
        // (Stop; idle_prompt waits 60 s), and for MCP forms. Exec form needs no shell, so it also
        // works where Git Bash is missing. The terminal skips the pop-up while it's being watched.
        const settings = files.settings ? readJson(files.settings) : {};
        const alert = kind => ({ type: 'command', command: alertHelper, args: ['--terminal-alert', kind], timeout: 5 });
        const add = (event, entry) => [...(settings.hooks?.[event] || []), entry];
        settings.hooks = { ...settings.hooks,
          PermissionRequest: add('PermissionRequest', { hooks: [alert('permission')] }),
          Stop: add('Stop', { hooks: [alert('reply')] }),
          Notification: add('Notification', { matcher: 'elicitation_dialog|elicitation_url_dialog', hooks: [alert('permission')] }),
        };
        files.settings = path.join(dir, 'settings.json');
        fs.writeFileSync(files.settings, json(settings));
      }
      const built = buildLaunch(config, files);
      if (session?.forkFrom) built.args.push('--resume', session.forkFrom, '--fork-session', '--session-id', session.id);
      else if (session?.id) built.args.push(session.resume ? '--resume' : '--session-id', session.id);
      if (session?.model) {
        const at = built.args.indexOf('--model');
        if (at >= 0) built.args.splice(at, 2);
        built.args.push('--model', session.model);
      }
      if (session?.effort) built.args.push('--effort', session.effort);
      for (const dir of session?.addDirs || []) built.args.push('--add-dir', dir);
      // Chat's mode picker; a DeepSeek mode keeps its own (no auto mode there).
      if (session?.permissionMode && !(config.deepseek && session.permissionMode === 'auto')) {
        const at = built.args.indexOf('--permission-mode');
        if (at >= 0) built.args.splice(at, 2);
        built.args.push('--permission-mode', session.permissionMode);
      }
      if (session?.account === 'claudee') built.env.CLAUDE_CONFIG_DIR = accountDir;
      if (!config.deepseek) return { file: 'claude.exe', args: built.args, env: built.env, cleanup };
      const script = path.join(dir, 'launch.ps1');
      fs.writeFileSync(script, '\uFEFF' + powershell(built, built, true), { flag: 'wx' });
      const wrapper = path.join(dir, 'launch.cmd');
      fs.writeFileSync(wrapper, ['@echo off', 'setlocal DisableDelayedExpansion',
        'call "%WORK_CLAUDE_PROVIDER%"', 'if errorlevel 1 exit /b 1',
        'powershell.exe -NoLogo -NoProfile -File "%~dp0launch.ps1"', 'exit /b %errorlevel%', ''].join('\r\n'), { flag: 'wx' });
      return { file: 'cmd.exe', args: '/d /v:off /s /c ""%WORK_CLAUDE_LAUNCH%""',
        env: { WORK_CLAUDE_LAUNCH: wrapper, WORK_CLAUDE_PROVIDER: deepseekShim }, cleanup };
    } catch (err) { cleanup(); throw err; }
  }

  let mutating = false;
  function mutate(fn) {
    if (readOnly) throw new Error('This preview does not write to your Claude modes, prompts or commands.');
    if (mutating) throw new Error('A Claude mode, prompt or command is already being changed.');
    mutating = true;
    try {
      const result = fn();
      if (result?.then) return result.finally(() => { mutating = false; });
      mutating = false;
      return result;
    } catch (error) { mutating = false; throw error; }
  }

  function createPrompt({ id }, cwd) {
    checkName(id);
    const index = readManifest();
    const dir = local(id);
    if (bundled.has(id) || index.lean.some(p => p.id === id) || index.saved.some(p => p.id === id) || entries(modes).some(n => n.toLowerCase() === id)) {
      throw new Error('A mode or prompt with that name already exists: ' + id);
    }
    fs.mkdirSync(modes, { recursive: true });
    fs.mkdirSync(dir);
    const file = path.resolve(dir, promptFile);
    try { transaction(tx => tx.create(file, '')); }
    catch (error) {
      // Remove only the directory we made, and only if it's still empty.
      try { fs.rmdirSync(dir); } catch {}
      throw error;
    }
    return { ...load(cwd), file };
  }

  function savePreset(raw, cwd) {
    const id = checkName(raw.id);
    const index = readManifest();
    const data = snapshot(cwd, index);
    if (modeDefs(index).some(p => p.id === id) || data.records.some(p => p.id === id)) throw new Error('Mode already exists: ' + id);
    const config = normalize(raw, data);
    const dir = local(id);
    const prompt = path.join(dir, promptFile);
    fs.mkdirSync(modes, { recursive: true });
    const reusePrompt = exists(dir);
    if (reusePrompt) {
      if (!fs.lstatSync(dir).isDirectory() || !sameSet(entries(dir), [promptFile]) || !fs.lstatSync(prompt).isFile()) {
        throw new Error('Mode folder already exists and is not prompt-only: ' + id);
      }
      if (![id, 'full'].includes(config.prompt)) {
        throw new Error('Select the existing "' + id + '" prompt, or save the mode under a different name.');
      }
    } else {
      fs.mkdirSync(dir);
    }

    try {
      transaction(tx => {
        const files = filesFor(config, data, dir, raw.preset, true, tx.create);
        if (files.prompt) {
          if (!reusePrompt) tx.create(prompt, fs.readFileSync(files.prompt));
          files.prompt = prompt;
        }
        const plain = buildLaunch({ ...config, deepseek: false }, files);
        const ds = buildLaunch({ ...config, deepseek: true }, files);
        tx.create(path.join(dir, modeScript(id)), '\uFEFF' + powershell(plain, ds));
        tx.create(path.join(dir, 'README.md'), modeReadme(id));
        index.saved.push({ ...config, prompt: files.prompt ? id : 'full', id, label: id });
        publish(index);
      });
    } catch (err) {
      // The transaction removes only files created by this save.
      if (!reusePrompt) { try { fs.rmdirSync(dir); } catch {} }
      throw err;
    }
    return load(cwd);
  }

  function commands() {
    return [...new Set(entries(commandDir).filter(n => /\.(cmd|exe|bat|com|ps1)$/i.test(n))
      .map(n => n.replace(/\.[^.]+$/, '').toLowerCase()))];
  }
  function launcher(id, index = readManifest()) {
    if (id === 'full') return undefined;
    return local(modeDefs(index).find(p => p.id === id)?.script || path.join(id, modeScript(id)));
  }

  function commandBody(spec) {
    const executable = exists(path.join(commandDir, 'claude.exe')) ? '"%~dp0claude.exe"' : 'claude.exe';
    const { deepseek, mode, account } = spec;
    let body = commandFile({ script: launcher(mode), deepseek, executable,
      accountDir: account === 'claudee' ? accountDir : undefined });
    if (deepseek && ['minimal', 'dreaming'].includes(mode)) {
      body = body.replace(' %*\r\n', ' --permission-mode default %*\r\n');
    }
    return body;
  }

  function reserve(taken, name) {
    if (taken.has(name)) throw new Error('Command already exists: ' + name);
    taken.add(name);
  }

  function createCommand({ preset, names }, cwd) {
    const index = readManifest();
    const data = snapshot(cwd, index);
    if (!data.presets.some(p => p.id === preset)) throw new Error('Unknown mode.');
    if (!Array.isArray(names) || !names.length || names.length > 6) throw new Error('Choose one to six commands.');
    const target = launcher(preset);
    if (target && !exists(target)) throw new Error('Cannot find launcher for ' + preset);
    const specs = names.map(commandSpec);
    if (specs.some(n => n.deepseek) && !exists(deepseekShim)) throw new Error('Cannot find claude-deepseek-env.cmd in ' + commandDir);
    const taken = new Set(commands());
    const plans = specs.map(spec => {
      reserve(taken, spec.name);
      const body = commandBody({ ...spec, mode: preset });
      return { body, spec: { ...spec, mode: preset, hash: fingerprint(body) } };
    });
    const created = new Set(specs.map(s => s.name));
    // A manager command that was removed outside Work can be created again.
    index.commands = index.commands.filter(c => !created.has(c.name));
    fs.mkdirSync(modes, { recursive: true });
    fs.mkdirSync(commandDir, { recursive: true });
    return transaction(tx => {
      const written = plans.map(({ body, spec }) => {
        const file = commandPath(spec.name);
        tx.create(file, body);
        index.commands.push(spec);
        return file;
      });
      publish(index);
      return written;
    });
  }

  function customMode(index, id) {
    checkName(id);
    if (bundled.has(id)) throw new Error('Bundled modes cannot be renamed or deleted.');
    const p = index.saved.find(p => p.id === id) || index.lean.find(p => p.id === id);
    if (!p) throw new Error('Unknown custom mode: ' + id);
    const dir = local(id);
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Not a custom mode folder: ' + dir);
    return p;
  }

  function renameMode({ from, to, commands: moves = [] }, cwd) {
    const index = readManifest();
    const mode = customMode(index, from);
    checkName(to);
    if (bundled.has(to) || index.lean.some(p => p.id === to) || index.saved.some(p => p.id === to) || entries(modes).some(n => n.toLowerCase() === to)) {
      throw new Error('Mode already exists: ' + to);
    }
    const isLean = index.lean.includes(mode);
    if (!Array.isArray(moves)) throw new Error('Invalid command renames.');
    const targetScript = path.join(local(from), modeScript(to));
    if (exists(targetScript)) throw new Error('Launcher already exists: ' + targetScript);
    const sourceScript = launcher(from, index);
    if (!fs.lstatSync(sourceScript).isFile()) throw new Error('Not a custom mode launcher: ' + sourceScript);
    const original = fs.readFileSync(sourceScript);
    const updated = ['settings.json', 'mcp.json', 'system-prompt.md'].reduce((s, filename) =>
      s.replaceAll(ps(path.join(local(from), filename)), ps(path.join(local(to), filename))), original.toString('utf8'));
    const readmePath = path.join(local(from), 'README.md');
    const readme = exists(readmePath) && fs.lstatSync(readmePath).isFile() && fs.readFileSync(readmePath);

    const owned = new Map(index.commands.filter(n => n.mode === from).map(n => [n.name, { spec: n, bytes: ownedBytes(n) }]));
    const names = new Map(), taken = new Set(commands());
    for (const move of moves) {
      if (!owned.get(move.from)?.bytes || names.has(move.from)) throw new Error('Not an owned command for this mode: ' + move.from);
      const name = checkName(move.to);
      if (move.from !== name) reserve(taken, name);
      names.set(move.from, name);
    }
    const plans = [...owned.values()].filter(n => n.bytes).map(({ spec, bytes }) => {
      const command = { ...spec, mode: to, name: names.get(spec.name) ?? spec.name };
      const body = commandBody(command);
      command.hash = fingerprint(body);
      return { command, bytes, body, from: spec.name };
    });

    transaction(tx => {
      tx.moveDirectory(local(from), local(to));
      tx.create(local(path.join(to, modeScript(to))), updated);
      tx.remove(path.join(local(to), modeScript(from)), original);
      if (readme && readme.toString('utf8') === modeReadme(from)) {
        tx.replace(path.join(local(to), 'README.md'), readme, modeReadme(to));
      }
      for (const plan of plans) {
        const { from, command, bytes, body } = plan;
        if (from === command.name) tx.replace(commandPath(from), bytes, body);
        else {
          tx.create(commandPath(command.name), body);
          tx.remove(commandPath(from), bytes);
        }
      }
      if (isLean) {
        // Its files moved with its folder; its launcher took the new name.
        const moved = rel => rel.split(/[\\/]/)[0] === from ? path.join(to, rel.slice(from.length + 1)) : rel;
        mode.id = to;
        mode.mcp = mode.mcp.map(moved);
        if (mode.optionalMcp) mode.optionalMcp = Object.fromEntries(Object.entries(mode.optionalMcp).map(([k, v]) => [k, moved(v)]));
        mode.settings = moved(mode.settings); mode.prompt = moved(mode.prompt);
        mode.script = path.join(to, modeScript(to));
      } else {
        mode.label = mode.id = to;
        if (mode.prompt === from) mode.prompt = to;
      }
      const rewritten = new Set(plans.map(p => p.command.name));
      index.commands = index.commands.filter(c => c.mode !== from && !rewritten.has(c.name)).concat(plans.map(p => p.command));
      publish(index);
    });
    return load(cwd);
  }

  function findOwned(index, name) {
    checkName(name);
    const spec = index.commands.find(c => c.name === name);
    const bytes = spec && ownedBytes(spec);
    if (!bytes) throw new Error('Not a manager-owned command: ' + name);
    return { spec, bytes };
  }

  function renameCommand({ from, to }, cwd) {
    const index = readManifest();
    const { spec, bytes } = findOwned(index, from);
    checkName(to);
    if (from === to) return load(cwd);
    reserve(new Set(commands()), to);
    transaction(tx => {
      tx.create(commandPath(to), bytes);
      tx.remove(commandPath(from), bytes);
      index.commands = index.commands.filter(c => c.name !== to);
      spec.name = to;
      publish(index);
    });
    return load(cwd);
  }

  async function recycle(file) {
    if (!trashItem) throw new Error('The Recycle Bin is unavailable.');
    await trashItem(file);
  }

  async function deleteCommand({ name }, cwd) {
    const index = readManifest();
    findOwned(index, name);
    await recycle(commandPath(name));
    index.commands = index.commands.filter(c => c.name !== name);
    publish(index);
    return load(cwd);
  }

  async function deleteMode({ id }, cwd) {
    const index = readManifest();
    customMode(index, id);
    // The Recycle Bin isn't transactional. Record each successful move; on a
    // failure leave the mode available to retry without touching other files.
    for (const entry of index.commands.filter(c => c.mode === id)) {
      if (ownedBytes(entry)) await recycle(commandPath(entry.name));
      index.commands = index.commands.filter(c => c !== entry);
      publish(index);
    }
    customMode(index, id);
    await recycle(local(id));
    index.saved = index.saved.filter(p => p.id !== id);
    index.lean = index.lean.filter(p => p.id !== id);
    publish(index);
    return load(cwd);
  }

  const write = fn => (...args) => mutate(() => fn(...args));
  return { load, prepareLaunch, commands, hasDeepSeek: () => exists(deepseekShim), createPrompt: write(createPrompt), savePreset: write(savePreset), createCommand: write(createCommand),
    renameMode: write(renameMode), renameCommand: write(renameCommand), toolsReady,
    deleteMode: write(deleteMode), deleteCommand: write(deleteCommand) };
}

// What Claude Code says it has: its start-up message (print mode, stream-json) lists its tools. It's
// pointed at an address that doesn't answer, so nothing reaches Anthropic; with no settings (so no hooks
// run), no MCP servers and no session saved; stopped once it has said.
function askClaudeCode(exe, env = process.env, ms = 30000) {
  return new Promise((resolve, reject) => {
    const cwd = fs.mkdtempSync(path.join(require('os').tmpdir(), 'work-claude-tools-'));
    const child = spawn(exe, ['-p', 'hi', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
      '--setting-sources', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], {
      cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...env, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }, // its own feature settings still load, as at any start (some tools depend on them)
    });
    let out = '', done = false;
    const end = (error, list) => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { child.kill(); } catch {}
      setTimeout(() => fs.rm(cwd, { recursive: true, force: true }, () => {}), 2000);
      error ? reject(error) : resolve(list);
    };
    const timer = setTimeout(() => end(new Error('Claude Code did not say its tools.')), ms);
    child.stdout.on('data', chunk => {
      out += chunk;
      for (let i; (i = out.indexOf('\n')) >= 0;) {
        const line = out.slice(0, i); out = out.slice(i + 1);
        try {
          const m = JSON.parse(line);
          if (m.type === 'system' && m.subtype === 'init' && Array.isArray(m.tools)) return end(null, m.tools.filter(t => typeof t === 'string' && !t.startsWith('mcp__')));
        } catch {}
      }
    });
    child.on('error', end);
    child.on('exit', () => end(new Error('Claude Code ended before saying its tools.')));
  });
}

module.exports = { createManager, buildLaunch, commandFile, askClaudeCode };
