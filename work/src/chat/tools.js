// How a folded tool call reads in Chat: one line per call, and one line for a run of calls
// ("Ran 2 commands, read a file"), as the Claude Code app shows them.

const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
const one = (s, max = 140) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s; };

// [kind, singular, plural(n)] for the group line.
const KINDS = {
  Bash: ['command', 'Ran a command', (n) => `Ran ${n} commands`],
  PowerShell: ['command', 'Ran a command', (n) => `Ran ${n} commands`],
  Read: ['read', 'Read a file', (n) => `Read ${n} files`],
  Edit: ['edit', 'Edited a file', (n) => `Edited ${n} files`],
  MultiEdit: ['edit', 'Edited a file', (n) => `Edited ${n} files`],
  Write: ['write', 'Wrote a file', (n) => `Wrote ${n} files`],
  NotebookEdit: ['edit', 'Edited a file', (n) => `Edited ${n} files`],
  Grep: ['search', 'Searched the code', (n) => `Searched the code ${n} times`],
  Glob: ['search', 'Searched the code', (n) => `Searched the code ${n} times`],
  WebSearch: ['web', 'Searched the web', (n) => `Searched the web ${n} times`],
  WebFetch: ['fetch', 'Fetched a page', (n) => `Fetched ${n} pages`],
  Task: ['agent', 'Ran an agent', (n) => `Ran ${n} agents`],
  Agent: ['agent', 'Ran an agent', (n) => `Ran ${n} agents`],
  TodoWrite: ['todo', 'Updated the to-do list', () => 'Updated the to-do list'],
  TaskCreate: ['todo', 'Updated the to-do list', () => 'Updated the to-do list'],
  TaskUpdate: ['todo', 'Updated the to-do list', () => 'Updated the to-do list'],
  AskUserQuestion: ['ask', 'Asked a question', (n) => `Asked ${n} questions`],
};

// AskUserQuestion: [question, her answer or ''] for each question.
export function questions(t) {
  const qs = Array.isArray(t.input?.questions) ? t.input.questions : [];
  return qs.map((q) => [String(q?.question || ''), String(t.answers?.[q?.question] ?? '')]);
}
const other = ['tool', 'Used a tool', (n) => `Used ${n} tools`];

// "mcp__work-browser__browser_click" -> ["work-browser", "browser_click"]
const mcpParts = (name) => { const m = /^mcp__(.+?)__(.+)$/.exec(name); return m ? [m[1], m[2]] : null; };

export function toolLine(t) {
  const i = t.input || {};
  switch (t.name) {
    case 'Bash': case 'PowerShell': return one(i.description || i.command);
    case 'Read': return `Read ${base(i.file_path)}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Edited ${base(i.file_path || i.notebook_path)}`;
    case 'Write': return `Wrote ${base(i.file_path)}`;
    case 'Grep': return `Searched for ${one(i.pattern, 80)}${i.path ? ' in ' + base(i.path) : ''}`;
    case 'Glob': return `Found files matching ${one(i.pattern, 80)}`;
    case 'WebSearch': return `Searched the web for ${one(i.query, 100)}`;
    case 'WebFetch': { try { const u = new URL(i.url); return `Fetched ${u.host}${u.pathname === '/' ? '' : u.pathname}`; } catch { return `Fetched ${one(i.url)}`; } }
    case 'Task': case 'Agent': return one(i.description || i.prompt || 'Agent');
    case 'TodoWrite': return 'Updated the to-do list';
    case 'TaskCreate': return `Added to the to-do list: ${one(i.subject, 100)}`;
    case 'TaskUpdate': return i.status === 'completed' ? `Done: task ${one(i.taskId, 10)}` : 'Updated the to-do list';
    case 'AskUserQuestion': {
      const qs = questions(t);
      if (qs.length !== 1) return qs.length ? `Asked ${qs.length} questions` : 'Asked a question';
      return qs[0][1] ? `${one(qs[0][0], 90)} → ${one(qs[0][1], 60)}` : `Asked: ${one(qs[0][0], 110)}`;
    }
  }
  const mcp = mcpParts(t.name);
  if (mcp) return `${mcp[1].replace(/_/g, ' ')} (${mcp[0]})`;
  const first = Object.values(i).find((v) => typeof v === 'string' && v.trim());
  return first ? `${t.name}: ${one(first)}` : t.name;
}

// The line for a run of calls: counts per kind, in the order they first came.
// running: how many of them started a background task still going ("…, 1 still running", as the app).
export function groupLine(tools, running = 0) {
  const line = groupCounts(tools);
  return running ? `${line}, ${running} still running` : line;
}

function groupCounts(tools) {
  const counts = new Map();
  for (const t of tools) {
    const k = KINDS[t.name] || other;
    const c = counts.get(k[0]) || { k, n: 0 };
    c.n++;
    counts.set(k[0], c);
  }
  const parts = [...counts.values()].map(({ k, n }) => (n === 1 ? k[1] : k[2](n)));
  return parts.map((p, i) => (i ? p[0].toLowerCase() + p.slice(1) : p)).join(', ');
}

// The to-do list Claude keeps in the turn going on (since her last message): TodoWrite's latest
// list, or what Claude Code's task tools made of it (TaskCreate, TaskUpdate). [{ text, status }]
// with status pending | in_progress | completed, or null. The current one reads as it's being done.
export function todoList(entries) {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) if ((entries[i].kind === 'user' || entries[i].kind === 'paste') && !entries[i].mid) { start = i + 1; break; }
  let list = null;
  const tasks = new Map();
  for (const e of entries.slice(start)) {
    if (e.kind !== 'tool') continue;
    const i = e.input || {};
    if (e.name === 'TodoWrite' && Array.isArray(i.todos)) {
      list = i.todos.map((t) => ({ text: String((t?.status === 'in_progress' && t.activeForm) || t?.content || ''), status: t?.status || 'pending' }));
    } else if (e.name === 'TaskCreate' && i.subject) {
      const id = /#(\d+)/.exec(e.result?.text || '')?.[1] || String(tasks.size + 1);
      tasks.set(id, { text: String(i.subject), active: i.activeForm, status: 'pending' });
    } else if (e.name === 'TaskUpdate' && i.taskId != null) {
      const id = String(i.taskId), t = tasks.get(id);
      if (!t) continue;
      if (i.status === 'deleted') { tasks.delete(id); continue; }
      if (i.status) t.status = i.status;
      if (i.subject) t.text = String(i.subject);
      if (i.activeForm) t.active = i.activeForm;
    }
  }
  if (tasks.size) list = [...tasks.values()].map((t) => ({ text: t.status === 'in_progress' && t.active ? String(t.active) : t.text, status: t.status }));
  return list?.length ? list : null;
}

// What an open call shows: its input, as the agent sent it.
export function toolInput(t) {
  const i = t.input || {};
  switch (t.name) {
    case 'Bash': case 'PowerShell': return { kind: 'shell', text: i.command || '' };
    case 'Edit': return { kind: 'diff', path: i.file_path, old: i.old_string || '', new: i.new_string || '' };
    case 'MultiEdit': return { kind: 'diff', path: i.file_path, old: (i.edits || []).map((e) => e.old_string).join('\n…\n'), new: (i.edits || []).map((e) => e.new_string).join('\n…\n') };
    case 'Write': return { kind: 'file', path: i.file_path, text: i.content || '' };
    case 'Read': return { kind: 'path', text: i.file_path + (i.offset ? `  (from line ${i.offset}${i.limit ? `, ${i.limit} lines` : ''})` : '') };
    case 'AskUserQuestion': return { kind: 'ask', questions: questions(t) };
  }
  return { kind: 'json', text: JSON.stringify(i, null, 2) };
}
