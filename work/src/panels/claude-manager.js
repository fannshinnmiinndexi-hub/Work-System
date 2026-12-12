import { h, icon, popupMenu, leave } from '../icons.js';

// Claude Code manager: everything a full Claude Code session loads, as ticks, launched in a new terminal tab.
// The data and launch come from window.cw.claudeManager:
//   load()           -> { catalog, presets }   what a full session has, and the saved modes
//   launch(config, size) -> starts Claude with the ticks in a new tab
//   savePreset(p)    -> saves a set of ticks as a new mode
//   replaceMode(p)   -> puts a set of ticks in place of the custom mode p.id (p.preset: the mode they started from)
//   commands()       -> the names already in the command folder, to catch clashes
//   createCommand({ preset, names }) -> writes <name>.cmd files in the command folder for that mode;
//                       names: [{ name, kind: 'full' | 'short', deepseek, account: 'claudee' | undefined }]
// Modes are editable only if custom; commands are editable only if made here. Each returns load():
//   renameMode({ from, to, commands: [{ from, to }] })   commands: the mode's commands renamed with it
//   deleteMode({ id })                                    removes the mode folder and its commands
//   renameCommand({ from, to }), deleteCommand({ name })  one of a mode's managed commands
//   createPrompt({ id })  makes modes\<id>\system-prompt.md, empty; returns load()'s result plus file (its full path)
// load()'s presets carry custom (true for saved modes) and commands: [{ name, kind, deepseek, account }], the commands
// made here for that mode (bundled modes too); load() also gives modesDir. Deleting sends files to the Recycle Bin.
// The sample below is for renderer-only previews.

const COMMAND_DIR = '%USERPROFILE%\\.local\\bin';
const SAMPLE_COMMANDS = ['claude', 'claude-d', 'claude-d-ds', 'claude-deepseek', 'claude-deepseek-env', 'claude-dreaming',
  'claude-dreaming-deepseek', 'claude-ds', 'claude-l', 'claude-l-ds', 'claude-lite', 'claude-lite-deepseek', 'claude-m',
  'claude-m-ds', 'claude-minimal', 'claude-minimal-deepseek', 'claudee', 'claudee-deepseek', 'dreaming'];
const NAME_OK = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BUNDLED = ['full']; // lite, minimal and dreaming are the user's own since 2.6.24
const isCustom = (p) => p.custom === true || (p.custom == null && !BUNDLED.includes(p.id));
// claude-lite -> claudee-lite: the same mode on the second account (~/.claudee).
const claudeeName = (n) => (n.startsWith('claude-') ? 'claudee-' + n.slice(7) : 'claudee-' + n);

const SAMPLE_CATALOG = {
  tools: [
    ['Read', 'Read files'], ['Edit', 'Exact edits to a file'], ['Write', 'Write a whole file'],
    ['Grep', 'Search inside files'], ['Glob', 'Find files by name'], ['Bash', 'Run commands'],
    ['WebSearch', 'Search the web (billed per search)'], ['WebFetch', 'Read a web page'],
    ['ToolSearch', 'Load deferred tools when needed'], ['Task', 'Start sub-agents'],
    ['TodoWrite', 'Task list'], ['NotebookEdit', 'Edit Jupyter notebooks'],
  ].map(([id, note]) => ({ id, note })),
  mcp: [
    { id: 'lite', note: 'shell and web_fetch (lite-tools.cjs)' },
    { id: 'work-browser', note: "Work's browser panel" },
    { id: 'chrome', note: 'Claude in Chrome, 20 tools' },
    { id: 'connectors', note: 'Account connectors: Gmail, Drive, Docs' },
  ],
  plugins: [
    { id: 'context-meter@fangxin-mods', note: 'Costs no context' },
    { id: 'usage-meter@fangxin-mods' }, { id: 'effort-control@fangxin-mods' },
    { id: 'market-researcher@claude-for-financial-services' }, { id: 'equity-research@claude-for-financial-services' },
    { id: 'prompt-design@synced' },
  ],
  skills: [
    ...['call-agents', 'diary', 'dream', 'localize', 'localize-music-digest', 'localize-video-digest', 'milestones',
      'music-digest', 'people', 'profile', 'summarize', 'video-digest', 'wake-up', 'wrap-up'].map((id) => ({ id, group: 'Yours' })),
    ...['deep-research', 'design', 'slides', 'dataviz', 'whiteboard', 'code-review', 'simplify', 'debug', 'verify',
      'batch', 'loop', 'schedule', 'claude-api', 'update-config', 'doctor'].map((id) => ({ id, group: 'Bundled' })),
    ...['docx', 'pdf', 'pptx', 'xlsx', 'computer-use', 'chrome-browser', 'skill-creator'].map((s) => ({ id: 'anthropic-skills:' + s, group: 'Anthropic' })),
  ],
  prompts: [
    { id: 'full', label: "Claude Code's own (full)" },
    { id: 'lite', label: 'lite', path: 'modes/lite/system-prompt.md' },
    { id: 'minimal', label: 'minimal', path: 'modes/minimal/system-prompt.md' },
    { id: 'dreaming', label: 'dreaming', path: 'modes/dreaming/system-prompt.md' },
  ],
  models: ['Default', 'opus', 'sonnet', 'haiku'],
};

const userOnly = ['dream', 'milestones', 'profile', 'summarize', 'wrap-up'];
const SAMPLE_PRESETS = [
  { id: 'full', label: 'full session', tools: '*', mcp: '*', plugins: ['context-meter@fangxin-mods', 'usage-meter@fangxin-mods', 'market-researcher@claude-for-financial-services', 'equity-research@claude-for-financial-services', 'prompt-design@synced'], skills: '*', prompt: 'full' },
  { id: 'lite', label: 'lite', tools: ['Read', 'Grep', 'Edit', 'Write', 'WebSearch', 'ToolSearch'], mcp: ['lite'], plugins: ['context-meter@fangxin-mods'], skills: {}, prompt: 'lite' },
  { id: 'minimal', label: 'minimal', tools: ['Read'], mcp: [], plugins: ['context-meter@fangxin-mods'], skills: {}, prompt: 'minimal' },
  { id: 'dreaming', label: 'dreaming', tools: ['Bash', 'Read', 'Write', 'Edit'], mcp: [], plugins: ['context-meter@fangxin-mods'], skills: Object.fromEntries(userOnly.map((s) => [s, 'user'])), prompt: 'dreaming' },
];

const SKILL_STATES = [['on', 'On'], ['user', 'Only by /name'], ['off', 'Off']];

// A preset's ticks, spelled out against the catalog.
function expand(p, cat) {
  const pick = (list, v) => new Set(v === '*' ? list.map((x) => x.id) : v);
  const skills = {};
  for (const s of cat.skills) skills[s.id] = p.skills === '*' ? 'on' : (p.skills[s.id] || 'off');
  return { preset: p.id, tools: pick(cat.tools, p.tools), mcp: pick(cat.mcp, p.mcp), plugins: new Set(p.plugins), skills,
    prompt: p.prompt, model: p.model || 'Default', deepseek: p.deepseek === true };
}

// A saved mode as launch() takes it, unchanged (Chat's New starts one without the dialog).
export function presetConfig(p, cat) {
  const c = expand(p, cat);
  return { ...c, tools: [...c.tools], mcp: [...c.mcp], plugins: [...c.plugins] };
}

// The command the ticks stand for, so the preview shows what a launch would run.
function commandFor(c, cat, preset) {
  const parts = ['claude'];
  const matches = (set, list) => Array.isArray(list) && set.size === list.length && list.every(id => set.has(id));
  const full = c.preset === 'full';
  const inheritTools = (full || preset?.inheritTools) && c.tools.size === cat.tools.length;
  const inheritMcp = (full || preset?.inheritMcp) && matches(c.mcp, preset?.mcp);
  const inheritSettings = (full || preset?.inheritSettings) && matches(c.plugins, preset?.plugins)
    && Object.entries(c.skills).every(([id, state]) => preset.skills[id] === state);
  const selected = [...c.tools].filter(t => !c.deepseek || t !== 'ToolSearch');
  if (!inheritTools) parts.push('--tools ' + (selected.join(',') || '""'));
  const servers = [...c.mcp].filter((m) => m !== 'chrome' && m !== 'connectors');
  if (!inheritMcp) {
    parts.push('--strict-mcp-config');
    if (servers.length) parts.push('--mcp-config <' + servers.join(', ') + '>');
    parts.push(c.mcp.has('chrome') ? '--chrome' : '--no-chrome');
  }
  if (!inheritSettings) parts.push('--settings <made for this launch>');
  if (c.deepseek) parts.push('--permission-mode default');
  const pr = cat.prompts.find((x) => x.id === c.prompt);
  if (pr?.path) parts.push('--system-prompt-file ' + pr.path);
  if (c.model !== 'Default') parts.push('--model ' + c.model);
  const env = [];
  if (!inheritMcp && !c.mcp.has('connectors')) env.push('ENABLE_CLAUDEAI_MCP_SERVERS=false');
  if (c.deepseek) env.push('DeepSeek environment');
  return (env.length ? env.join(', ') + '\n' : '') + parts.join(' ');
}

// launchTab(config): Launch, in a new terminal tab. launchUI(config): Launch in UI, a new Work Chat
// conversation with these ticks (her ask, 2026-12-10). Either may be missing; both show as buttons.
export async function openClaudeManager(app, launchTab, launchUI = null) {
  const api = window.cw?.claudeManager;
  const report = e => app.toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': Error: /, ''));
  let data = null;
  try { data = await api?.load?.(); } catch (e) { report(e); return; }
  let cat = data?.catalog || SAMPLE_CATALOG;
  let presets = data?.presets || [...SAMPLE_PRESETS];
  const commandDir = data?.commandDir || COMMAND_DIR;
  const readOnly = data?.readOnly === true;
  // DeepSeek and claudee choices only on a PC that has them (claude-deepseek-env.cmd, ~/.claudee); the preview has both.
  const hasDeepSeek = !data || data.deepseek !== false, hasClaudee = !data || data.claudee !== false;
  const sample = !data;

  let c = expand(presets[1] || presets[0], cat);
  let changed = false;
  let filter = '';

  const presetRow = h('div.ccm-presets');
  const sections = h('div.ccm-sections');
  const cmd = h('pre.ccm-cmd');
  const search = h('input.ccm-search', { placeholder: 'Filter', spellcheck: 'false' });
  search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); draw(); });

  const touch = () => { changed = true; draw(); };
  const matches = (it) => !filter || it.id.toLowerCase().includes(filter) || (it.note || '').toLowerCase().includes(filter);

  function tickSection(title, key, items) {
    const set = c[key];
    const shown = items.filter(matches);
    const all = h('button.ccm-link', { type: 'button', onclick: () => { items.forEach((i) => set.add(i.id)); touch(); } }, 'All');
    const none = h('button.ccm-link', { type: 'button', onclick: () => { items.forEach((i) => set.delete(i.id)); touch(); } }, 'None');
    const body = h('div.ccm-items', null, shown.map((it) => {
      const box = h('input', { type: 'checkbox' }); box.checked = set.has(it.id);
      box.addEventListener('change', () => { box.checked ? set.add(it.id) : set.delete(it.id); touch(); });
      return h('label.ccm-item', null, box, h('span.ccm-name', { text: it.id }), it.note ? h('span.ccm-note', { text: it.note }) : null);
    }));
    return section(title, `${items.filter((i) => set.has(i.id)).length} of ${items.length}`, [all, none], body, shown.length);
  }

  function skillSection() {
    const shown = cat.skills.filter(matches);
    const count = cat.skills.filter((s) => c.skills[s.id] !== 'off').length;
    const setAll = (v) => { cat.skills.forEach((s) => (c.skills[s.id] = v)); touch(); };
    const groups = [...new Set(shown.map((s) => s.group))];
    const body = h('div', null, groups.map((g) => h('div.ccm-group', null, h('div.ccm-group-title', { text: g }),
      h('div.ccm-items', null, shown.filter((s) => s.group === g).map((s) => {
        const sel = h('select.ccm-select', null, SKILL_STATES.map(([v, l]) => h('option', { value: v, text: l })));
        sel.value = c.skills[s.id];
        sel.addEventListener('change', () => { c.skills[s.id] = sel.value; touch(); });
        return h('div.ccm-item' + (c.skills[s.id] === 'off' ? '.off' : ''), null, h('span.ccm-name', { text: s.id }), sel);
      })))));
    const links = [h('button.ccm-link', { type: 'button', onclick: () => setAll('on') }, 'All on'), h('button.ccm-link', { type: 'button', onclick: () => setAll('off') }, 'All off')];
    return section('Skills', `${count} of ${cat.skills.length} available`, links, body, shown.length);
  }

  function promptSection() {
    const body = h('div.ccm-items', null, cat.prompts.map((p) => {
      const r = h('input', { type: 'radio', name: 'ccm-prompt' }); r.checked = c.prompt === p.id;
      r.addEventListener('change', () => { c.prompt = p.id; touch(); });
      return h('label.ccm-item', null, r, h('span.ccm-name', { text: p.label }), p.path ? h('span.ccm-note', { text: p.path }) : null);
    }));
    const label = cat.prompts.find((p) => p.id === c.prompt)?.label || '';
    const add = h('button.ccm-link', { type: 'button', title: 'New system prompt: a folder in modes with an empty system-prompt.md, to write by hand', onclick: newPrompt, disabled: readOnly }, '+ New');
    return section('System prompt', label, [add], body, 1);
  }

  // A new prompt to write by hand: modes\<name>\system-prompt.md, empty, opened in Files and picked here.
  async function newPrompt() {
    const id = (await app.prompt('Name for the new system prompt (its folder in modes)', ''))?.trim();
    if (!id) return;
    if (!NAME_OK.test(id)) return app.toast('Use lowercase letters, digits and -.');
    if (cat.prompts.some((p) => p.id === id) || presets.some((p) => p.id === id)) return app.toast(`"${id}" already exists.`);
    let file = `${modesDir}\\${id}\\system-prompt.md`;
    if (api?.createPrompt) {
      try { const d = await api.createPrompt({ id }); file = d.file || file; applyLoad(d); }
      catch (e) { return report(e); }
    } else {
      cat.prompts.push({ id, label: id, path: `${id}/system-prompt.md` });
      app.toast('No files were made in this preview.');
    }
    c.prompt = id; touch();
    if (api?.createPrompt && app.files?.openFile) {
      if (!app.api.getPanel('files')) app.addPanel('files');
      await app.files.openFile(file, undefined, true);
      app.toast(`Created ${file}. It's open in Files.`);
    }
  }

  function optionsSection() {
    const model = h('select.ccm-select', null, cat.models.map((m) => h('option', { value: m, text: m })));
    model.value = c.model;
    model.addEventListener('change', () => { c.model = model.value; touch(); });
    const ds = h('input', { type: 'checkbox' }); ds.checked = c.deepseek;
    ds.addEventListener('change', () => { c.deepseek = ds.checked; touch(); });
    const body = h('div.ccm-items', null,
      h('div.ccm-item', null, h('span.ccm-name', { text: 'Model' }), model),
      hasDeepSeek || c.deepseek ? h('label.ccm-item', null, ds, h('span.ccm-name', { text: 'On DeepSeek' }), h('span.ccm-note', { text: 'Asks before each action there' })) : null,
      h('div.ccm-item', null, h('span.ccm-name', { text: 'Folder' }), h('span.ccm-note.ccm-path', { text: app.workspace || 'The current folder' })));
    return section('Session', c.model + (c.deepseek ? ' · DeepSeek' : ''), [], body, 1);
  }

  // A new manager opens collapsed; manual expansion only lasts until it closes.
  const openSections = new Set();
  function section(title, summary, links, body, shown) {
    const isOpen = filter ? shown > 0 : openSections.has(title);
    const head = h('div.ccm-head', { onclick: () => {
      if (openSections.has(title)) openSections.delete(title);
      else openSections.add(title);
      draw();
    } },
      icon(isOpen ? 'chevron-down' : 'chevron-right', 15), h('span.ccm-title', { text: title }), h('span.ccm-summary', { text: summary }),
      h('span.ccm-links', { onclick: (e) => e.stopPropagation() }, links));
    return h('div.ccm-section', null, head, isOpen ? body : null);
  }

  // In her order, as she dragged them in Chat's start page (chat.js orderedModes, cw.chat.modeOrder).
  const inOrder = (list) => {
    let order = [];
    try { order = JSON.parse(localStorage.getItem('cw.chat.modeOrder') || '[]'); } catch {}
    if (!Array.isArray(order)) order = [];
    const at = (p) => { const i = order.indexOf(p.id); return i < 0 ? order.length : i; };
    return list.map((p, i) => [p, i]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map(([p]) => p);
  };

  function draw() {
    presetRow.replaceChildren(...inOrder(presets).map((p) => h('button.ccm-preset' + (c.preset === p.id ? '.on' : ''), {
      type: 'button', onclick: () => { c = expand(p, cat); changed = false; draw(); },
      oncontextmenu: (e) => modeMenu(e, p), title: 'Right click: folder, rename, delete, commands',
    }, p.label + (c.preset === p.id && changed ? ' (changed)' : ''))));
    const top = sections.scrollTop;
    sections.replaceChildren(
      tickSection('Built-in tools', 'tools', cat.tools),
      tickSection('MCP and connectors', 'mcp', cat.mcp),
      tickSection('Plugins', 'plugins', cat.plugins),
      skillSection(), promptSection(), optionsSection());
    sections.scrollTop = top;
    const from = presets.find((p) => p.id === c.preset), own = from && isCustom(from);
    replaceBtn.disabled = readOnly || !presets.some(isCustom) || (own && !changed);
    replaceBtn.title = own ? (changed ? `Put these ticks in place of "${from.id}"` : `Change some ticks to replace "${from.id}" with them`) : 'Put these ticks in place of one of your modes';
    cmd.textContent = commandFor(c, cat, presets.find(p => p.id === c.preset));
  }

  const done = () => { overlay.fitWatch?.disconnect(); leave(overlay); document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape' && !e.target.closest?.('select') && !document.querySelector('.ccm-sub, .prompt-overlay:not(.ccm-overlay)')) { e.stopPropagation(); done(); } };

  const config = () => ({ ...c, tools: [...c.tools], mcp: [...c.mcp], plugins: [...c.plugins] });

  async function save(name) {
    const p = { ...config(), id: name, label: name };
    if (api?.savePreset) { const d = await api.savePreset(p); ({ catalog: cat, presets } = d); app.chat?.modesChanged(d); }
    else presets.push(p);
    c = expand(presets.find(p => p.id === name), cat);
    changed = false; draw();
  }

  // What replacing mode p with these ticks changes in it, a line for each kind.
  function changesTo(p) {
    const was = expand(p, cat), lines = [];
    const line = (label, before, now) => {
      const diff = [...[...now].filter((x) => !before.has(x)).map((x) => '+ ' + x), ...[...before].filter((x) => !now.has(x)).map((x) => '− ' + x)];
      if (diff.length) lines.push(`${label}: ${diff.length > 8 ? diff.slice(0, 7).join(', ') + `, and ${diff.length - 7} more` : diff.join(', ')}`);
    };
    const skills = (x) => new Set(cat.skills.filter((s) => x.skills[s.id] !== 'off').map((s) => s.id + (x.skills[s.id] === 'user' ? ' (only by /name)' : '')));
    line('Built-in tools', was.tools, c.tools);
    line('MCP and connectors', was.mcp, c.mcp);
    line('Plugins', was.plugins, c.plugins);
    line('Skills', skills(was), skills(c));
    if (was.prompt !== c.prompt) lines.push(`System prompt: ${was.prompt} → ${c.prompt}`);
    if (was.model !== c.model) lines.push(`Model: ${was.model} → ${c.model}`);
    if (was.deepseek !== c.deepseek) lines.push(`DeepSeek: ${c.deepseek ? 'on' : 'off'}`);
    return lines;
  }

  async function replaceMode(p) {
    const changes = changesTo(p);
    if (!changes.length) return app.toast(`"${p.id}" already has these ticks.`);
    const pick = await app.choose({ title: `Replace the mode "${p.id}" with these ticks?`,
      text: 'Its name and commands stay. The mode as it was goes to the Recycle Bin.', detail: changes.join('\n'), buttons: ['Cancel', 'Replace'] });
    if (pick !== 1) return;
    if (api?.replaceMode) {
      try { const d = await api.replaceMode({ ...config(), id: p.id }); c.preset = p.id; applyLoad(d); }
      catch (e) { return report(e); }
    } else Object.assign(p, config(), { id: p.id, label: p.label });
    c = expand(presets.find((x) => x.id === p.id), cat);
    changed = false; draw();
    app.toast(api?.replaceMode ? `Replaced "${p.id}".` : `"${p.id}" replaced for this preview only.`);
  }

  // Replace…: the mode the ticks started from; from a full session, which stays as it is, one picked from a list.
  function replacePreset(e) {
    const p = presets.find((x) => x.id === c.preset);
    if (p && isCustom(p)) return replaceMode(p);
    const at = e.currentTarget.getBoundingClientRect();
    const menu = popupMenu(e.currentTarget, inOrder(presets).filter(isCustom).map((x) => ({ label: x.label, icon: 'sliders', action: () => replaceMode(x) })));
    if (!menu) return;
    menu.style.zIndex = '1600'; // above the manager
    if (at.bottom + 4 + menu.offsetHeight > window.innerHeight - 8) menu.style.top = `${Math.max(8, at.top - menu.offsetHeight - 4)}px`; // no room under the button: over it
  }

  async function savePreset() {
    const name = await app.prompt('Save these ticks as a mode', '');
    if (!name) return;
    try {
      await save(name.trim());
      app.toast(api?.savePreset ? `Saved "${name.trim()}".` : `"${name.trim()}" kept for this preview only.`);
    } catch (e) { report(e); }
  }

  // Long and short commands for these ticks, like claude-lite and claude-l; DeepSeek ones add -deepseek and -ds.
  async function createCommand() {
    let taken = SAMPLE_COMMANDS;
    try { taken = (await api?.commands?.()) || taken; } catch (e) { report(e); return; }
    const preset = presets.find((p) => p.id === c.preset);
    let mode = changed || !preset ? '' : preset.id;
    const base = (mode && mode !== 'full') ? mode : 'new-mode';
    const full = h('input.prompt-input', { value: 'claude-' + base, spellcheck: 'false' });
    const short = h('input.prompt-input', { value: 'claude-' + base[0], spellcheck: 'false' });
    const ds = h('input', { type: 'checkbox' });
    const ee = h('input', { type: 'checkbox' });
    const list = h('div.ccm-files');
    const note = h('div.choose-text');
    const ok = h('button.btn.primary', { type: 'button' }, 'Create');

    const names = () => {
      const out = [];
      const f = full.value.trim(), s = short.value.trim();
      if (f) out.push({ name: f, kind: 'full', deepseek: false });
      if (s) out.push({ name: s, kind: 'short', deepseek: false });
      if (ds.checked) { if (f) out.push({ name: f + '-deepseek', kind: 'full', deepseek: true }); if (s) out.push({ name: s + '-ds', kind: 'short', deepseek: true }); }
      if (ee.checked) { if (f) out.push({ name: claudeeName(f), kind: 'full', deepseek: false, account: 'claudee' }); if (s) out.push({ name: claudeeName(s), kind: 'short', deepseek: false, account: 'claudee' }); }
      return out;
    };
    let busy = false;
    const check = () => {
      const ns = names();
      let bad = !ns.length || (!mode && !NAME_OK.test(full.value.trim().replace(/^claude-/, '')));
      list.replaceChildren(...ns.map((n) => {
        const why = !NAME_OK.test(n.name) ? 'use lowercase letters, digits and -' : taken.includes(n.name) ? 'already exists' : ns.filter((m) => m.name === n.name).length > 1 ? 'used twice' : '';
        if (why) bad = true;
        const what = [n.account === 'claudee' ? 'on claudee' : '', n.deepseek ? 'on DeepSeek' : '', n.kind === 'short' ? 'short name' : ''].filter(Boolean).join(', ');
        return h('div.ccm-file' + (why ? '.bad' : ''), null, h('span.ccm-name', { text: n.name + '.cmd' }), h('span.ccm-note', { text: why || what }));
      }));
      note.textContent = mode
        ? `Runs the ${mode} mode. Goes in ${commandDir}, so it works in any terminal.`
        : `First saves these ticks as the mode "${full.value.trim().replace(/^claude-/, '') || '…'}", then makes the commands in ${commandDir}, so they work in any terminal.`;
      ok.disabled = busy || bad;
    };
    [full, short].forEach((i) => i.addEventListener('input', check));
    ds.addEventListener('change', check);
    ee.addEventListener('change', check);

    const close = () => { leave(sub); document.removeEventListener('keydown', key2, true); };
    const key2 = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } if (e.key === 'Enter' && !ok.disabled) { e.preventDefault(); ok.click(); } };
    ok.addEventListener('click', async () => {
      const ns = names();
      busy = true; check();
      try {
        if (!mode) {
          const id = full.value.trim().replace(/^claude-/, '');
          await save(id);
          mode = id;
        }
        if (api?.createCommand) {
          await api.createCommand({ preset: mode, names: ns });
          applyLoad(await api.load());
          app.toast(`Created ${ns.map((n) => n.name).join(', ')}.`);
        } else app.toast('No files were written in this preview.');
        close();
      } catch (e) { report(e); }
      finally { busy = false; check(); }
    });

    const sub = h('div.prompt-overlay.ccm-sub', null, h('div.prompt-box.choose-box', { role: 'dialog', 'aria-label': 'Create command' },
      h('div.prompt-title', { text: 'Create command' }), note,
      h('div.ccm-field', null, h('span.ccm-label', { text: 'Full name' }), full),
      h('div.ccm-field', null, h('span.ccm-label', { text: 'Short name' }), short),
      hasDeepSeek ? h('label.ccm-item', null, ds, h('span', { text: 'DeepSeek versions too' }), h('span.ccm-note', { text: '-deepseek and -ds' })) : null,
      hasClaudee ? h('label.ccm-item', null, ee, h('span', { text: 'claudee versions too' }), h('span.ccm-note', { text: 'the second account' })) : null,
      list,
      h('div.prompt-actions', null, h('button.btn', { type: 'button', onclick: close }, 'Cancel'), ok)));
    sub.addEventListener('mousedown', (e) => { if (e.target === sub) close(); });
    document.addEventListener('keydown', key2, true);
    document.body.append(sub);
    check();
    full.focus(); full.select();
  }

  // Custom modes and their commands: rename and delete. Full, the one bundled mode, stays as it is.
  function applyLoad(d, rename) {
    if (!d?.presets) return;
    cat = d.catalog; presets = d.presets;
    app.chat?.modesChanged(d);
    if (rename?.from === c.preset) c.preset = rename.to;
    if (rename?.from === c.prompt) c.prompt = rename.to;
    const still = presets.find((p) => p.id === c.preset);
    if (!still) { c = expand(presets.find((p) => p.id === 'full') || presets[0], cat); changed = false; }
    else if (!cat.prompts.some(p => p.id === c.prompt)) { c.prompt = still.prompt; }
    draw();
  }

  async function run(fn, req, sampleChange, rename) {
    if (!fn) { sampleChange?.(); app.toast('No files were changed in this preview.'); return true; }
    try { applyLoad(await fn(req), rename); return true; } catch (e) { report(e); return false; }
  }

  const modesDir = data?.modesDir || '%USERPROFILE%\\.claude\\modes';
  const modeFolder = (p) => (p.id === 'full' ? null : `${modesDir}\\${p.id}`);
  const describe = (x) => [x.account === 'claudee' ? 'claudee' : '', x.deepseek ? 'DeepSeek' : '', x.kind === 'short' ? 'short' : ''].filter(Boolean).join(', ');

  async function renameMode(p) {
    const to = (await app.prompt(`Rename the mode "${p.id}"`, p.id))?.trim();
    if (!to || to === p.id) return;
    if (!NAME_OK.test(to)) return app.toast('Use lowercase letters, digits and -.');
    if (presets.some((x) => x.id === to)) return app.toast(`"${to}" already exists.`);
    const cmds = (p.commands || []).filter((x) => x.name.includes(p.id)).map((x) => ({ from: x.name, to: x.name.replace(p.id, to) }));
    let commands = [];
    if (cmds.length) {
      const pick = await app.choose({ title: 'Rename its commands too?', detail: cmds.map((x) => `${x.from}  →  ${x.to}`).join('\n'), buttons: ['Cancel', 'Keep their names', 'Rename them too'] });
      if (pick == null || pick === 0) return;
      if (pick === 2) commands = cmds;
    }
    const wasCurrent = c.preset === p.id;
    await run(api?.renameMode, { from: p.id, to, commands }, () => {
      p.id = p.label = to;
      for (const x of commands) { const k = p.commands.find((y) => y.name === x.from); if (k) k.name = x.to; }
    }, { from: p.id, to });
    if (wasCurrent && presets.some((x) => x.id === to)) c.preset = to;
    draw();
  }

  async function deleteMode(p) {
    const files = [`${modeFolder(p)}\\  (the mode's folder)`, ...(p.commands || []).map((x) => `${commandDir}\\${x.name}.cmd`)];
    const pick = await app.choose({ title: `Delete the mode "${p.id}"?`, text: 'These go to the Recycle Bin. Its commands go with it, as they would no longer work:', detail: files.join('\n'), buttons: ['Cancel', 'Delete'] });
    if (pick !== 1) return;
    await run(api?.deleteMode, { id: p.id }, () => { presets = presets.filter((x) => x !== p); if (c.preset === p.id) { c = expand(presets[1] || presets[0], cat); changed = false; } });
    draw();
  }

  async function renameCommand(x) {
    const to = (await app.prompt(`Rename the command "${x.name}"`, x.name))?.trim();
    if (!to || to === x.name) return false;
    if (!NAME_OK.test(to)) { app.toast('Use lowercase letters, digits and -.'); return false; }
    return run(api?.renameCommand, { from: x.name, to }, () => { x.name = to; });
  }

  async function deleteCommand(p, x) {
    const pick = await app.choose({ title: `Delete the command "${x.name}"?`, text: 'It goes to the Recycle Bin.', detail: `${commandDir}\\${x.name}.cmd`, buttons: ['Cancel', 'Delete'] });
    if (pick !== 1) return false;
    return run(api?.deleteCommand, { name: x.name }, () => { p.commands = p.commands.filter((y) => y !== x); });
  }

  // Right click on a mode: open its folder; rename and delete for custom modes; its commands for any mode that has some.
  function modeMenu(e, p) {
    e.preventDefault();
    const custom = isCustom(p);
    const folder = modeFolder(p);
    const menu = popupMenu(e.currentTarget, [
      { label: 'Open mode folder', icon: 'folder-open', disabled: !folder, action: () => window.cw?.fs?.openExternal?.(folder) },
      '-',
      { label: 'Rename…', icon: 'file-text', disabled: !custom || readOnly, hint: custom ? '' : 'bundled', action: () => renameMode(p) },
      { label: 'Delete…', icon: 'trash', disabled: !custom || readOnly, hint: custom ? '' : 'bundled', action: () => deleteMode(p) },
      '-',
      { label: 'Edit commands…', icon: 'terminal', disabled: !p.commands?.length, hint: p.commands?.length ? String(p.commands.length) : 'none', action: () => editCommands(p) },
    ]);
    if (menu) menu.style.zIndex = '1600'; // above the manager
  }

  // The commands made here for one mode: rename and delete each.
  function editCommands(p) {
    const body = h('div.ccm-edit-list');
    const close = () => { leave(sub); document.removeEventListener('keydown', key3, true); };
    const key3 = (e) => { if (e.key === 'Escape' && !document.querySelector('.prompt-overlay:not(.ccm-overlay):not(.ccm-sub)')) { e.stopPropagation(); close(); } };
    const linkBtn = (label, onclick, danger) => h('button.ccm-link' + (danger ? '.danger' : ''), { type: 'button', onclick, disabled: readOnly }, label);
    // After a change, the mode comes back from load() as a new object.
    const current = () => presets.find((x) => x.id === p.id) || p;
    function paint() {
      const cmds = current().commands || [];
      body.replaceChildren(
        ...(cmds.length ? [] : [h('div.choose-text', { text: 'No commands left.' })]),
        ...cmds.map((x) => h('div.ccm-edit-row', null,
          h('span.ccm-name', { text: x.name }), h('span.ccm-note', { text: describe(x) }),
          h('span.ccm-links', null,
            linkBtn('Rename', async () => { await renameCommand(x); paint(); }),
            linkBtn('Delete', async () => { await deleteCommand(current(), x); paint(); }, true)))));
    }
    const sub = h('div.prompt-overlay.ccm-sub', null, h('div.prompt-box.choose-box.ccm-edit-box', { role: 'dialog', 'aria-label': 'Edit commands' },
      h('div.prompt-title', { text: `Commands for ${p.id}` }),
      h('div.choose-text', { text: `Made here, in ${commandDir}. Commands you made by hand are not listed.` }),
      readOnly ? h('div.ccm-sample', { text: 'Preview: renaming and deleting are disabled.' }) : null,
      body,
      h('div.prompt-actions', null, h('button.btn.primary', { type: 'button', onclick: close }, 'Done'))));
    sub.addEventListener('mousedown', (e) => { if (e.target === sub) close(); });
    document.addEventListener('keydown', key3, true);
    document.body.append(sub);
    paint();
  }

  async function launch(e, how = launchTab) {
    if (api?.launch) {
      const button = e.currentTarget;
      button.disabled = true;
      try { await how(config()); done(); }
      catch (error) { report(error); }
      finally { button.disabled = false; }
      return;
    }
    await app.choose({ title: 'Not connected yet', text: 'This is the command it would run:', detail: cmd.textContent, buttons: ['OK'] });
  }

  const replaceBtn = h('button.btn', { type: 'button', onclick: replacePreset }, 'Replace…');
  const overlay = h('div.prompt-overlay.ccm-overlay', null,
    h('div.prompt-box.ccm-box', { role: 'dialog', 'aria-label': 'Claude Code manager' },
      h('div.ccm-top', null, h('div.prompt-title', { text: 'Claude Code manager' }), search),
      sample ? h('div.ccm-sample', { text: 'Sample lists: no backend connected.' })
        : readOnly ? h('div.ccm-sample', { text: 'Preview: launching is available; saving modes and commands is disabled.' }) : null,
      h('div.ccm-label', { text: 'Start from' }), presetRow,
      sections,
      cmd,
      h('div.prompt-actions', null,
        h('button.btn', { type: 'button', onclick: savePreset, disabled: readOnly }, 'Save as mode…'),
        h('button.btn', { type: 'button', onclick: createCommand, disabled: readOnly }, 'Create command…'),
        h('span.ccm-spacer'),
        replaceBtn,
        launchUI ? h('button.btn' + (launchTab ? '' : '.primary'), { type: 'button', onclick: (e) => launch(e, launchUI),
          title: 'A new Work Chat conversation with these tools' }, 'Launch in UI') : null,
        launchTab ? h('button.btn.primary', { type: 'button', onclick: (e) => launch(e, launchTab),
          title: 'Claude Code in a new terminal tab' }, launchUI ? 'Launch in terminal' : 'Launch') : null)));
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) done(); });
  document.addEventListener('keydown', key, true);
  document.body.append(overlay);
  draw();
  // Too little height (a large zoom, a small window): the command line goes, so the buttons stay
  // inside the box. The lists shrink first (to their least); it comes back when there's room again.
  const box = overlay.querySelector('.ccm-box');
  const over = () => box.scrollHeight > box.clientHeight + 1;
  const fit = () => {
    cmd.hidden = false; sections.style.minHeight = '';
    if (over()) cmd.hidden = true;
    if (over()) sections.style.minHeight = '44px'; // then the lists, down to about a row (the buttons are pinned past that, styles.css)
  };
  const watch = new ResizeObserver(fit);
  watch.observe(overlay);
  watch.observe(sections);
  fit();
  overlay.fitWatch = watch; // stopped with the box (done)
}
