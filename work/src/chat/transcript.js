// Claude Code transcripts (~/.claude/projects/<folder>/<session>.jsonl) as a list of entries for
// Chat. Only this file knows Claude's format; the view reads the entries.
//
// Which lines to skip and how a user turn splits come from memory-system/memsys/records.py
// (parse_claude_lines, split_user_text). Unlike memory, Chat keeps each tool call's input and
// its result, so a folded call can open.
//
// Entry kinds:
//   user      what she typed (uuid groups the parts of one turn)
//   paste     text she pasted
//   command   a slash command (/model opus) or a shell command (! git status)
//   image     an image she attached: { src }
//   agent     a reply, Markdown
//   thinking  the agent's thinking, folded
//   peer      a message to Claude from another agent, not from her: a subagent's report, another
//             session's or a teammate's message, a channel's ({ from, label }), folded
//   tool      { id, name, input, result: null | { text, isError, images } }
//   note      a line from the harness, such as "Interrupted"

// Harness text inside her turn that she didn't type.
const DROP_TAGS = new Set([
  'system-reminder', 'local-command-caveat', 'local-command-stdout', 'local-command-stderr',
  'command-message', 'command-args', 'command-contents', 'bash-stdout', 'bash-stderr',
  'ide_opened_file', 'ide_selection', 'ide_diagnostics', 'user-prompt-submit-hook',
  'task-notification', 'side-sessions-event', 'ci-monitor-event', 'user-memory-input',
  'tools-used-before-summary', 'previous-conversation', 'fork-boilerplate',
]);
// Messages to Claude from other agents, in her turn's place (her 2026-12-10 report: a deep
// research's subagent reports showed as messages she sent). Newer Claude Code also marks them by
// origin (peerEntry); these tags catch older lines and ones without it.
//   <agent-message from="a1b3…">           a subagent's hand-back (its report)
//   <cross-session-message from="…" from-name="…">  another Claude Code session
//   <teammate-message teammate_id="…">     a teammate in an agent team
//   <channel source="…">                   a channel (an MCP server pushing events)
const PEER_TAGS = new Set(['agent-message', 'cross-session-message', 'teammate-message', 'channel']);
const INTERRUPTED = new Map([
  ['[Request interrupted by user]', 'Interrupted'],
  ['[Request interrupted by user for tool use]', 'Interrupted'],
]);
const TAG = /<([A-Za-z][\w-]*)(\s[^<>]*)?>([\s\S]*?)<\/\1(?:\s[^<>]*)?>/g;
const attr = (attrs, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs || '')?.[1] || '';

// A subagent's hand-back starts with Claude Code's frame for Claude ("[Subagent hand-back] The text
// below is the final report… The report follows:") and indents the report: only the report shows.
function peerText(body) {
  const t = newlines(body).replace(/^\n+|\n+$/g, '');
  const m = /^\[Subagent hand-back\][^\n]*\n([\s\S]*)$/.exec(t);
  if (!m) return t;
  const lines = m[1].split('\n');
  return (lines.every((l) => !l || l.startsWith('  ')) ? lines.map((l) => l.slice(2)) : lines).join('\n').trim();
}

// Who a peer message is from, by its tag: the label Chat shows on its fold.
function peerLabel(tag, attrs, name) {
  if (tag === 'agent-message') { const t = name || attr(attrs, 'from'); return t ? `Report from ${t}` : 'Report from an agent'; }
  if (tag === 'cross-session-message') return `Message from ${name || attr(attrs, 'from-name') || 'another session'}`;
  if (tag === 'teammate-message') return `Message from ${name || attr(attrs, 'teammate_id') || 'a teammate'}`;
  if (tag === 'channel') return `From ${name || attr(attrs, 'source') || 'a channel'}`;
  return `Message from ${name || 'an agent'}`;
}

// A whole message from another agent, by its origin (Claude Code 2.1.3xx: { kind: 'peer', name,
// from, handbackReportText }; 'coordinator' for a coordinator's): entries for it, or null when it's hers.
function peerEntries(origin, text) {
  if (!origin || typeof origin !== 'object' || !origin.kind || origin.kind === 'human' || origin.kind === 'task-notification') return null;
  const name = typeof origin.name === 'string' ? origin.name.trim() : '';
  const out = [];
  for (const m of newlines(text || '').matchAll(TAG)) {
    if (PEER_TAGS.has(m[1])) out.push({ kind: 'peer', label: peerLabel(m[1], m[2], name), text: m[1] === 'agent-message' && typeof origin.handbackReportText === 'string' ? origin.handbackReportText.trim() : peerText(m[3]) });
  }
  if (!out.length) {
    const t = typeof origin.handbackReportText === 'string' ? origin.handbackReportText : peerText(String(text || '').replace(TAG, (w, tag) => (DROP_TAGS.has(tag) ? '' : w)));
    if (t.trim()) out.push({ kind: 'peer', label: origin.kind === 'coordinator' ? 'Message from the coordinator' : peerLabel('', '', name), text: t.trim() });
  }
  return out;
}

const newlines = (s) => s.replace(/\r\n?/g, '\n');
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

// A background task's end, as Claude Code shows it: its summary ("Background command "…"
// completed (exit code 0)"); failed or killed as an error.
function taskEnds(text, meta, push, base) {
  for (const m of (text || '').matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const tag = (t) => new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(m[1])?.[1].trim() || '';
    const summary = tag('summary');
    const task = meta.tasks?.[tag('task-id')] || Object.values(meta.tasks || {}).find((x) => x.tool && x.tool === tag('tool-use-id'));
    if (task) { task.status = tag('status') || 'completed'; task.ended = base.ts; }
    if (summary) push({ kind: /^(?:failed|killed|error)$/i.test(tag('status')) ? 'error' : 'note', text: newlines(summary), ...base });
  }
}

// What a command printed that Chat keeps: the model and effort it set.
//   "Set model to `Opus 5.5` and saved as your default…", "Set model to Opus 5.5"
//   "Set effort level to xhigh (saved as your default…): …"
function commandOutput(text, meta) {
  const out = text.replace(ANSI, '');
  // "Set model to Opus 5.5", maybe followed by " · Fast mode ON" or " · Draws from usage credits".
  const model = /Set model to `?([^`\n(·]+?)`?(?:\s+and\b|\s*\(|\s*·|\s*$)/m.exec(out);
  if (model) meta.modelLabel = model[1].trim();
  const effort = /Set effort level to (low|medium|high|xhigh|max|auto)\b/.exec(out);
  if (effort) { meta.effort = effort[1] === 'auto' ? '' : effort[1]; meta.effortAt = meta.lines; } // at which line: a start at another effort since wins (chat.js shownModel)
  // /effort ultracode on|off (2.1.336): "Ultracode on (this session only): …", "Ultracode off. Effort
  // stays …"; another effort level turns it off: "Set effort level to high…: … · Ultracode off".
  const ultra = /\bUltracode (on|off)\b/.exec(out);
  if (ultra) meta.ultracode = ultra[1] === 'on';
  const fast = /Fast mode (ON|OFF)\b/.exec(out); // /fast (Opus 5.5)
  if (fast) meta.fast = fast[1] === 'ON';
}

// A command that failed, from what it printed: its stderr, or stdout that says so ("Not enough
// messages to compact.", "Couldn't install…", "/memory isn't available in this environment.",
// "Ultracode needs dynamic workflows turned on…", "Fast mode requires usage credits…"). Null if
// it went through. Shown as Claude Code's errors are (Chat's amber line).
const FAILED = /^(?:Error\b|Failed\b|Not enough\b|Unknown (?:command|option)\b|Cannot\b|Can't\b|Couldn't\b|Could not\b|Invalid\b|Nothing to\b|No MCP servers loaded\b)|isn't available\b|needs .+ turned on\b|requires usage credits\b|You've hit your\b|limit reached\b/i;
export function commandFailure(text) {
  const r = commandResult(text);
  return r?.kind === 'error' ? r.text : null;
}
// What a command printed, as Claude Code shows it under the command: { kind: 'error' | 'note', text },
// or null for nothing (or for /context's report, which Chat shows in its own Context card).
export function commandResult(text) {
  const pick = (tag) => newlines(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)?.[1] || '').replace(ANSI, '').trim();
  const err = pick('local-command-stderr');
  if (err) return { kind: 'error', text: err };
  const out = pick('local-command-stdout');
  if (!out || out === '(no content)' || /^(?:## )?Context Usage\b/i.test(out)) return null;
  if (/^Compacted\b/.test(out)) return null; // /compact's own: the compaction line already says it
  return { kind: FAILED.test(out) ? 'error' : 'note', text: out };
}

// Her turn's text as [kind, text] parts, in order.
export function splitUserText(text) {
  text = newlines(text);
  const parts = [];
  let typed = '';
  const flush = () => {
    const lines = typed.trim().split('\n');
    typed = '';
    const kept = [];
    for (const line of lines) {
      const note = INTERRUPTED.get(line.trim());
      if (note) {
        if (kept.join('\n').trim()) parts.push(['user', kept.join('\n').trim()]);
        kept.length = 0;
        parts.push(['note', note]);
      } else kept.push(line);
    }
    const chunk = kept.join('\n').trim();
    if (chunk) parts.push(['user', chunk]);
  };
  let pos = 0;
  for (const m of text.matchAll(TAG)) {
    const [whole, tag, attrs, body] = m;
    typed += text.slice(pos, m.index);
    pos = m.index + whole.length;
    if (tag.startsWith('pasted_content')) {
      flush();
      if (body.trim()) parts.push(['paste', body.replace(/^\n+|\n+$/g, '')]);
    } else if (tag === 'command-name') {
      flush();
      const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text.slice(pos))?.[1].trim();
      // /context and /usage are the panels' own (chat.js refreshContext, refreshUsageLive), run unseen
      // at each opening: not turns.
      if (!['/context', '/usage'].includes(body.trim())) parts.push(['command', body.trim() + (args ? ' ' + args : '')]);
    } else if (tag === 'bash-input') {
      flush();
      parts.push(['command', '! ' + body.trim()]);
    } else if (PEER_TAGS.has(tag)) {
      flush();
      const t = peerText(body);
      if (t) parts.push(['peer', t, peerLabel(tag, attrs, '')]);
    } else if (!DROP_TAGS.has(tag)) {
      typed += whole; // an unknown tag stays as typed: she may write markup herself
    }
  }
  typed += text.slice(pos);
  flush();
  return parts;
}

// Quotes in her message: Markdown "> " lines, as Chat sends them and the Claude app does (the app
// puts a marker before each, "<!-- reply 1 -->" or "<!-- attach -->", which isn't shown). Returns
// [{ kind: 'quote' | 'text', text }] in order.
const QUOTE_MARK = /^<!-- (?:reply \d+|attach) -->$/;
export function quoteParts(text) {
  const runs = [];
  let cur = null;
  for (const line of newlines(text).split('\n')) {
    if (QUOTE_MARK.test(line.trim())) { cur = null; continue; }
    const q = /^>\s?(.*)$/.exec(line);
    const kind = q ? 'quote' : 'text';
    if (cur?.kind === kind) cur.lines.push(q ? q[1] : line);
    else runs.push(cur = { kind, lines: [q ? q[1] : line] });
  }
  return runs.map((r) => ({ kind: r.kind, text: r.lines.join('\n').replace(/^\s*\n|\n\s*$/g, '').trimEnd() })).filter((r) => r.text.trim());
}

// What she wrote herself, without the quotes (for titles); the quote if that's all there is.
export function typedText(text) {
  const parts = quoteParts(text);
  const own = parts.filter((p) => p.kind === 'text').map((p) => p.text).join('\n');
  return own || parts.map((p) => p.text).join('\n');
}

// Claude Code's answer when she says no to a step (Deny, Esc on its question).
export const DECLINED = /^The user doesn't want to proceed with this tool use/;

// "claude-opus-5-5" -> "Opus 5.5", as memory names agents (records.py agent_name).
export function modelName(model) {
  if (!model) return '';
  if (/^deepseek-/i.test(model)) return /pro/i.test(model) ? 'DeepSeek V4 Pro' : /flash/i.test(model) ? 'DeepSeek Flash' : model.replace(/\[1m\]$/i, '');
  let m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?/.exec(model);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}`;
  m = /^claude-(\d)-(\d)-(opus|sonnet|haiku)/.exec(model);
  if (m) return `${m[3][0].toUpperCase()}${m[3].slice(1)} ${m[1]}.${m[2]}`;
  return model;
}

const imageSrc = (block) => {
  const s = block?.source;
  if (s?.type === 'base64' && /^image\/(png|jpeg|gif|webp)$/.test(s.media_type) && typeof s.data === 'string') return `data:${s.media_type};base64,${s.data}`;
  return null;
};

function resultOf(block) {
  const c = block.content;
  let text = '';
  const images = [];
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    for (const b of c) {
      if (b?.type === 'text') text += (text ? '\n' : '') + (b.text || '');
      else if (b?.type === 'image') { const src = imageSrc(b); if (src) images.push(src); }
    }
  }
  return { text: newlines(text), isError: block.is_error === true, images };
}

// Reads a transcript as it grows. feed() takes any chunk of the file and parses only whole
// lines, so a line still being written is never shown half.
export class Transcript {
  constructor() {
    this.entries = [];
    this.tools = new Map(); // tool_use id -> entry
    this.rest = '';
    // modelLabel: the model shown ("Opus 5.5"), from the last reply or a /model since.
    // effort: from an /effort in this session ('' if none). context: the last /context report.
    // turnEnd: when Claude Code last said a turn finished. lastUser: when she last wrote.
    // permissionMode: as of her last message (Claude Code writes it with each turn).
    this.meta = { title: '', named: false, cwd: '', sessionId: '', model: '', modelLabel: '', effort: '', effortAt: 0, lines: 0, usage: null, version: '', context: null, turnEnd: '', lastUser: '', permissionMode: '' };
  }

  // Returns { added, updated, cut }: new entries, earlier tool entries that got their result, and
  // whether entries were taken away (a rewind: see branch()).
  feed(chunk) {
    const text = this.rest + chunk;
    const lines = text.split('\n');
    this.rest = lines.pop();
    const added = [], updated = [];
    this.wasCut = false;
    for (const line of lines) this.line(line, added, updated);
    if (this.hold && this.applyHold()) this.wasCut = true;
    return { added, updated, cut: this.wasCut };
  }

  line(raw, added, updated) {
    raw = raw.trim();
    if (!raw) return;
    let obj;
    try { obj = JSON.parse(raw); } catch { return; }
    const own = !obj.isSidechain && typeof obj.uuid === 'string';
    this.meta.lines++; // lines read so far: where an /effort was, against a start (chat.js keepEffort)
    if (own) this.branch(obj);
    this.take(obj, added, updated);
    // Where each line left the conversation, so a later line can go back to it.
    if (own) { (this.marks ||= new Map()).set(obj.uuid, this.entries.length); this.last = obj.uuid; }
  }

  // A rewind: Claude Code writes nothing for it, but her next message hangs on an earlier line
  // (its parentUuid), leaving the turns after it as a dead branch. Those go. Only a message of
  // hers does this, and only when it drops one of hers, so a side chain can't cut a turn.
  branch(obj) {
    const p = obj.parentUuid;
    if (obj.type !== 'user' || obj.isMeta || !p || p === this.last || !this.marks?.has(p)) return;
    const c = obj.message?.content;
    if (Array.isArray(c) && c.some((b) => b?.type === 'tool_result')) return;
    const at = this.marks.get(p);
    if (this.hold && at >= this.entries.length) { this.hold = null; return; } // Chat's own rewind, now Claude Code's
    if (!this.entries.slice(at).some((e) => e.kind === 'user' || e.kind === 'paste')) return;
    this.entries.length = at;
    this.hold = null;
    this.wasCut = true;
  }

  // Chat's own rewind (or a fork's), before Claude Code's next message shows it: hide her message
  // with that uuid and what came after.
  rewindTo(uuid) { this.hold = uuid; return this.applyHold(); }

  applyHold() {
    const i = this.entries.findIndex((e) => e.uuid === this.hold);
    if (i < 0) return false;
    this.entries.length = i;
    return true;
  }

  take(obj, added, updated) {
    const meta = this.meta;
    if (obj.type === 'summary' && typeof obj.summary === 'string') { if (!meta.named) meta.title = obj.summary; return; }
    // Claude Code's name for the session (the app's title); the last one wins.
    if (obj.type === 'agent-name' && typeof obj.agentName === 'string') { if (obj.agentName.trim()) { meta.title = obj.agentName.trim(); meta.named = true; } return; }
    if (obj.type === 'permission-mode' && typeof obj.permissionMode === 'string') { meta.permissionMode = obj.permissionMode; return; }
    // /color: the session's color, drawn on Chat's message box edge as on Claude Code's prompt bar ('' for default).
    if (obj.type === 'agent-color' && typeof obj.agentColor === 'string') { meta.color = obj.agentColor === 'default' ? '' : obj.agentColor.toLowerCase(); return; }
    if (obj.type === 'system' && !obj.isSidechain) return this.system(obj, added);
    // A message she sent while Claude worked: Claude Code gives it to Claude with the next step and
    // writes it as an attachment, not as a message of hers. mid: it can't be rewound to.
    const a = obj.attachment;
    // With a picture, its prompt is a list of blocks (text, image), not a string: read both (her
    // 2026-12-04 message with a screenshot, sent while Claude worked, stayed at "Sending…" for good).
    // Another agent's message, queued for Claude's next step the way hers are: not hers.
    if (obj.type === 'attachment' && !obj.isSidechain && a?.type === 'queued_command' && a.commandMode !== 'task-notification') {
      const text = typeof a.prompt === 'string' ? a.prompt : Array.isArray(a.prompt) ? a.prompt.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
      const peers = peerEntries(a.origin, text);
      if (peers) {
        for (const p of peers) { const e = { ...p, ts: a.timestamp || obj.timestamp || '', uuid: obj.uuid || '' }; this.entries.push(e); added.push(e); }
        return;
      }
    }
    if (obj.type === 'attachment' && !obj.isSidechain && a?.type === 'queued_command' && a.commandMode === 'prompt' && (typeof a.prompt === 'string' || Array.isArray(a.prompt))) {
      const ts = a.timestamp || obj.timestamp || '';
      const parts = typeof a.prompt === 'string' ? [{ type: 'text', text: a.prompt }] : a.prompt;
      const out = [];
      for (const b of parts) {
        if (b?.type === 'text' && typeof b.text === 'string') for (const [kind, text, label] of splitUserText(b.text)) out.push(kind === 'peer' ? { kind, text, label } : { kind, text });
        else if (b?.type === 'image') { const src = imageSrc(b); if (src) out.push({ kind: 'image', src }); }
      }
      if (!out.some((e) => e.kind !== 'note' && (e.src || e.text?.trim()))) return;
      if (out.some((e) => e.kind !== 'peer' && e.kind !== 'note')) meta.lastUser = ts || meta.lastUser;
      for (const p of out) { const e = { ...p, ts, uuid: obj.uuid || '', ...(p.kind === 'peer' ? {} : { mid: true }) }; this.entries.push(e); added.push(e); }
      return;
    }
    // A background task that ended while Claude worked: its notification goes to Claude with the
    // next step, written as an attachment (not as a message of hers).
    if (obj.type === 'attachment' && !obj.isSidechain && a?.type === 'queued_command' && a.commandMode === 'task-notification' && typeof a.prompt === 'string') {
      taskEnds(a.prompt, meta, (e) => { this.entries.push(e); added.push(e); }, { ts: obj.timestamp || '', uuid: obj.uuid || '' });
      return;
    }
    // A background task as Claude Code tells Claude of it (after a compaction or a resume, say).
    if (obj.type === 'attachment' && !obj.isSidechain && a?.type === 'task_status' && a.taskId) {
      const task = ((meta.tasks ||= {})[a.taskId] ||= { id: a.taskId, tool: '', kind: /agent/i.test(a.taskType || '') ? 'agent' : 'shell', ts: obj.timestamp || '', command: a.shell?.command || '', output: a.outputFilePath || '' });
      task.title = a.description || task.title || a.taskId;
      if (a.status) task.status = a.status;
      return;
    }
    // Ultracode turned on or off, however it was (Chat's menu, Claude Code's own picker, a skill).
    if (obj.type === 'attachment' && !obj.isSidechain && (a?.type === 'ultra_effort_enter' || a?.type === 'ultra_effort_exit')) { meta.ultracode = a.type === 'ultra_effort_enter'; return; }
    // A hook that failed (Claude Code's terminal says so): "SessionStart:startup hook: python: The term…".
    if (obj.type === 'attachment' && !obj.isSidechain && a?.type === 'hook_non_blocking_error') {
      const why = String(a.stderr || a.stdout || '').replace(ANSI, '').replace(/^Failed with non-blocking status code:\s*/, '').trim().split(/\r?\n/)[0];
      const e = { kind: 'error', text: `${a.hookName || a.hookEvent || 'A hook'} hook failed${why ? `: ${why}` : ''}`, ts: obj.timestamp || '', uuid: obj.uuid || '' };
      this.entries.push(e); added.push(e);
      return;
    }
    if (obj.type !== 'user' && obj.type !== 'assistant') return;
    if (obj.isSidechain) return;
    if (obj.type === 'user' && typeof obj.permissionMode === 'string') meta.permissionMode = obj.permissionMode;
    // /context's report comes as a hidden message of hers.
    if (obj.isMeta && obj.type === 'user') {
      const c = obj.message?.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
      if (/^\s*## Context Usage/.test(text)) meta.context = { text: newlines(text).trim(), ts: obj.timestamp || '' };
      return;
    }
    if (obj.isMeta || obj.isCompactSummary || obj.isVisibleInTranscriptOnly) return;
    if (obj.cwd && !meta.cwd) meta.cwd = obj.cwd;
    if (obj.sessionId && !meta.sessionId) meta.sessionId = obj.sessionId;
    if (obj.version) meta.version = obj.version;
    const msg = obj.message || {};
    const content = msg.content;
    const base = { ts: obj.timestamp || '', uuid: obj.uuid || '' };
    const push = (e) => { this.entries.push(e); added.push(e); };

    if (obj.type === 'user') {
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
      // Another agent's message as a turn of its own (by origin): not hers.
      const peers = blocks.some((b) => b?.type === 'tool_result') ? null
        : peerEntries(obj.origin, blocks.filter((b) => b?.type === 'text').map((b) => b.text || '').join('\n'));
      if (peers) { for (const p of peers) push({ ...p, ...base }); taskEnds(blocks.filter((b) => b?.type === 'text').map((b) => b.text || '').join('\n'), meta, push, base); return; }
      for (const b of blocks) {
        if (b?.type === 'tool_result') {
          const tool = this.tools.get(b.tool_use_id);
          if (tool) {
            tool.result = resultOf(b);
            // Started in the background (a shell's run_in_background, an async agent): a task, running
            // until its <task-notification> says how it ended (meta.tasks, Chat's Background tasks).
            // An MCP tool still going after its time (lite's shell after 120 s) is moved there too:
            // "…was moved to the background as task ksggh2l20…", timed from the call.
            const r = obj.toolUseResult && !Array.isArray(obj.toolUseResult) ? obj.toolUseResult : null;
            // An edit's change as Claude Code worked it out: hunks of " " (kept), "-" and "+" lines, with
            // where each starts in the old and new file (Edit, MultiEdit, Write over a file).
            if (Array.isArray(r?.structuredPatch) && r.structuredPatch.length) {
              tool.result.patch = r.structuredPatch.filter((k) => k && Array.isArray(k.lines))
                .map((k) => ({ oldStart: Number(k.oldStart) || 1, newStart: Number(k.newStart) || 1, lines: k.lines.filter((l) => typeof l === 'string') }));
            }
            // Only Claude Code's own notice, at the start of an MCP tool's result: the same words quoted in a
            // tool's output (a search of a transcript, this file read) are no task.
            const moved = /^mcp__/.test(tool.name || '') ? /^MCP tool "[^"]+" is still running after [^\n]*?moved to the background as task (\w+)/.exec(tool.result.text || '')?.[1] : undefined;
            const bg = r?.backgroundTaskId || (r?.isAsync && r?.agentId) || moved;
            // A task stopped (TaskStop, Claude Code's own stop): no <task-notification> follows, so its
            // stop's result is its end.
            const killed = tool.name === 'TaskStop' && !tool.result.isError && typeof r?.task_id === 'string' ? meta.tasks?.[r.task_id] : null;
            if (killed) { killed.status = 'killed'; killed.ended = base.ts; }
            if (bg && !meta.tasks?.[bg]) { // one seen already keeps its state (an ended one stays ended)
              (meta.tasks ||= {})[bg] = { id: bg, tool: tool.id, kind: r?.agentId ? 'agent' : 'shell', status: 'running', ts: moved ? tool.ts || base.ts : base.ts,
                title: tool.input.description || r?.description || String(tool.input.command || tool.input.prompt || tool.name).split('\n')[0],
                command: String(tool.input.command || ''), output: r?.backgroundOutputPath || '', ...(moved ? { mcp: true } : {}) }; // mcp: not in Claude Code's /tasks (chat.js renderTasks)
            }
            if (DECLINED.test(tool.result.text)) tool.result.declined = true;
            // AskUserQuestion: her answers, question -> answer.
            const answers = obj.toolUseResult?.answers;
            if (answers && typeof answers === 'object') tool.answers = answers;
            updated.push(tool);
          }
        } else if (b?.type === 'text') {
          if ((b.text || '').includes('<local-command-stdout>')) commandOutput(b.text, meta);
          for (const [kind, text, label] of splitUserText(b.text || '')) {
            if (kind !== 'note' && kind !== 'peer') meta.lastUser = base.ts || meta.lastUser;
            // The harness also says so in a tool result; one note is enough.
            if (kind === 'note' && this.entries.at(-1)?.kind === 'note') continue;
            push(kind === 'peer' ? { kind, text, label, ...base } : { kind, text, ...base });
          }
          const result = /<local-command-std(?:out|err)>/.test(b.text || '') ? commandResult(b.text) : null;
          if (result) push({ ...result, ...base });
          taskEnds(b.text, meta, push, base);
        } else if (b?.type === 'image') {
          const src = imageSrc(b);
          if (src) push({ kind: 'image', src, ...base });
        }
      }
      return;
    }

    // Claude Code's own error in place of a reply (a <synthetic> one): "You've hit your 5-hour limit ·
    // resets 2:20pm (…)", "API Error: Connection lost…", "Not logged in · Please run /login". It ends the turn.
    if (obj.isApiErrorMessage) {
      const text = (Array.isArray(content) ? content.map((b) => (b?.type === 'text' ? b.text || '' : '')).join('\n') : String(content || '')).trim();
      if (text) push({ kind: 'error', text: newlines(text), limit: obj.apiError === 'usage_limit_reached', ...base });
      if (base.ts > meta.turnEnd) meta.turnEnd = base.ts;
      return;
    }
    if (msg.model === '<synthetic>') return;
    if (msg.model) { meta.model = msg.model; meta.modelLabel = modelName(msg.model); }
    if (msg.usage) meta.usage = msg.usage;
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content || '' }];
    for (const b of blocks) {
      if (b?.type === 'text' && (b.text || '').trim()) push({ kind: 'agent', text: newlines(b.text).replace(/^\n+|\n+$/g, ''), model: msg.model || '', ...base });
      else if (b?.type === 'thinking' && (b.thinking || '').trim()) push({ kind: 'thinking', text: newlines(b.thinking).trim(), model: msg.model || '', ...base });
      else if (b?.type === 'tool_use') {
        const tool = { kind: 'tool', id: b.id, name: b.name || 'tool', input: b.input || {}, result: null, ...base };
        this.tools.set(b.id, tool);
        push(tool);
      }
    }
  }

  // Lines from the harness. Newer Claude Code writes her slash commands and what they printed
  // here (subtype local_command), and a line when a turn ends (turn_duration).
  system(obj, added) {
    const meta = this.meta;
    const ts = obj.timestamp || '';
    if (obj.subtype === 'turn_duration' || obj.subtype === 'stop_hook_summary') { if (ts > meta.turnEnd) meta.turnEnd = ts; return; }
    // A request failed and Claude Code is trying again: its working line says so until the retry
    // answers (chat.js verb). "Connection dropped (ECONNRESET) · retrying, attempt 1 of 10".
    if (obj.subtype === 'api_error' && obj.retryAttempt) {
      const why = String(obj.error?.formatted || obj.error?.message || 'API error').split('\n')[0];
      meta.retry = { text: `${why.length > 90 ? why.slice(0, 89).trimEnd() + "…" : why} · retrying, attempt ${obj.retryAttempt} of ${obj.maxRetries || '?'}`, ts };
      return;
    }
    // Claude Code's notices (2.1.336), written nowhere else: "Unknown command: /batch. Did you mean
    // /branch?", "Usage limit reached · continuing automatically at 3:10pm · esc to cancel",
    // "Autocompact set to 300k tokens for Opus 5.5 · …". Warnings (and an unknown command) as errors.
    if (obj.subtype === 'informational' && typeof obj.content === 'string' && obj.content.trim() && !obj.isMeta) {
      const text = newlines(obj.content).trim();
      // A command it won't run: "Unknown command: /x…", "Skill "x" is disabled via skillOverrides…".
      const unknown = (/^Unknown command: \/(\S+?)(?:\.\s|\.?$)/.exec(text) || /^Skill "([^"]+)" is disabled\b/.exec(text))?.[1].toLowerCase();
      const e = { kind: obj.level === 'warning' || unknown ? 'error' : 'note', text, ts, uuid: obj.uuid || '', ...(unknown ? { answers: unknown } : {}) };
      this.entries.push(e);
      added.push(e);
      if (unknown && ts > meta.turnEnd) meta.turnEnd = ts; // nothing more comes for it
      return;
    }
    // What Claude Code's terminal keeps in its scrollback: "Conversation compacted", and the recap
    // it writes when she's been away ("… (turn off recaps in /config)").
    const note = (text) => { const e = { kind: 'note', text, ts, uuid: obj.uuid || '' }; this.entries.push(e); added.push(e); };
    if (obj.subtype === 'compact_boundary') return note(obj.compactMetadata?.trigger === 'auto' ? 'Conversation compacted automatically' : 'Conversation compacted');
    if (obj.subtype === 'away_summary' && typeof obj.content === 'string' && obj.content.trim()) {
      return note('Recap: ' + obj.content.replace(/\s*\((?:turn off|disable) recaps in \/config\)\s*$/, '').trim());
    }
    if (obj.subtype !== 'local_command' || typeof obj.content !== 'string') return;
    if (obj.content.includes('<local-command-stdout>')) commandOutput(obj.content, meta);
    for (const [kind, text] of splitUserText(obj.content)) {
      if (kind !== 'command') continue;
      const e = { kind, text, ts, uuid: obj.uuid || '' };
      this.entries.push(e);
      added.push(e);
      meta.lastUser = ts || meta.lastUser;
    }
    const result = commandResult(obj.content);
    if (result) { const e = { ...result, ts, uuid: obj.uuid || '' }; this.entries.push(e); added.push(e); }
  }

  // The title: Claude Code's name for it, else the summary, else the start of her first message.
  title() {
    if (this.meta.title) return this.meta.title;
    const first = this.entries.find((e) => e.kind === 'user' || e.kind === 'command');
    if (!first) return 'New conversation';
    const t = (first.kind === 'user' ? typedText(first.text) : first.text).replace(/\s+/g, ' ').trim();
    return t.length > 60 ? t.slice(0, 57).trimEnd() + '…' : t;
  }

  // Tokens the last reply was given: what the context holds now.
  contextTokens() {
    const u = this.meta.usage;
    if (!u) return 0;
    return (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0);
  }
}

export function parseTranscript(text) {
  const t = new Transcript();
  t.feed(text.endsWith('\n') ? text : text + '\n');
  return t;
}
