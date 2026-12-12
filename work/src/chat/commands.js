// The "/" list: Claude Code's commands and skills (2.1.334: its SDK "initialize" list, plus the
// commands only its terminal has), then hers and her plugins' (read from disk by the main process,
// chat-sessions.cjs). Left out: what has nothing behind it in Work (cloud, IDE, GitHub and Slack
// apps, sign-in), what would pull the terminal away from Chat (/resume, /rewind, /cd, /exit), and
// Claude Code's internals.
//
// term: 'always' Claude Code answers with a screen in its terminal; 'bare' only without arguments
// (a picker); '' its answer comes into the conversation. Chat shows the terminal for a screen, and
// for any other command (listed or not) when Claude Code's box gives way to a screen (chat.js
// watchScreen). A bare command Chat has a UI for opens that instead (chat.js chatUi).

const C = (name, hint, desc, term = '', aliases = []) => ({ name, hint, desc, term, aliases, source: 'claude' });

export const CLAUDE_COMMANDS = [
  C('add-dir', '<path>', 'Add a working directory', 'bare'),
  C('advisor', '', 'Let Claude consult a stronger model at key moments'),
  C('autocompact', '[auto|<tokens>]', 'Set how full the context gets before auto-summarizing', 'bare'),
  C('auto-mode-setup', '', 'Teach auto mode about your environment, plus optional rule tweaks', 'always'),
  C('batch', '<instruction>', 'Plan a large change, then run it in parallel across worktree agents that each open a PR'),
  C('code-review', '[low|medium|high|xhigh|max] [--fix] [<pr#>|<branch>|<path>]', 'Review the current diff, or a PR, branch or path, for correctness bugs'),
  C('color', '[red|blue|green|yellow|purple|orange|pink|cyan|default]', 'Set the prompt bar color for this session', 'bare'),
  C('compact', '<optional custom summarization instructions>', 'Free up context by summarizing the conversation so far'),
  C('config', '', 'Open settings', 'bare'),
  C('copy', '[n]', 'Copy the last response to clipboard (/copy 2 for the one before)'), // bare: Chat copies it (chat.js chatUi)
  C('debug', '[issue description]', 'Enable debug logging for this session and help diagnose issues'),
  C('deep-research', '', 'Fan-out web searches, fetch sources, verify claims, write a cited report'),
  C('doctor', '', 'Health-check your Claude Code setup and fix issues', '', ['checkup']),
  C('exit', '', 'Exit Claude Code: the conversation stays, and the next message resumes it', '', ['quit']), // Chat ends it (chat.js exitClaude)
  C('export', '[filename]', 'Export this session to a file or clipboard', 'bare'),
  C('fast', '[on|off]', 'Toggle fast mode (Opus 5.5)', 'bare'),
  C('feedback', '', 'Send feedback to Anthropic or report a bug', 'always', ['bug']),
  C('fewer-permission-prompts', '', 'Find common read-only tool calls in your transcripts and allow them for this project'),
  C('focus', '[on|off]', 'Toggle focus view: just your prompt, summary, and response'),
  C('goal', '', 'Set a goal: keep working until the condition is met'),
  C('help', '', 'Show help and available commands', 'always'),
  C('hooks', '', 'View hook configurations for tool events', 'always'),
  C('import', '', 'Import config from another AI coding agent', 'always'),
  C('init', '', 'Initialize a new CLAUDE.md file with codebase documentation'),
  C('insights', '', 'Generate a report analyzing your Claude Code sessions'),
  C('keybindings', '', 'Open your keyboard shortcuts file'),
  C('list-agents', '', 'List subagents, teammates, and other Claude sessions you can message', '', ['peers']),
  C('loop', '[interval] [prompt]', 'Run a prompt or slash command on a recurring interval (e.g. /loop 5m /foo)'),
  C('mcp', '[reconnect|enable|disable [<server>|all]]', 'Manage MCP servers', 'bare'),
  C('memory', '', 'Edit CLAUDE.md files and memory settings', 'always'),
  C('output-style', '[style]', 'List output styles or switch to one', 'bare'),
  C('permissions', '', 'Manage allow and deny tool permission rules', 'always', ['allowed-tools']),
  C('plan', '', 'Turn on plan mode or view the plan'),
  C('plugin', '', 'Manage Claude Code plugins', 'always', ['plugins', 'marketplace']),
  C('recap', '', 'Generate a one-line session recap now'),
  C('release-notes', '', 'View release notes', 'always'),
  C('reload-plugins', '[--force]', 'Activate pending plugin changes in the current session'),
  C('reload-skills', '', 'Pick up skills added or changed on disk during this session'),
  C('resume', '', 'Pick up another conversation', '', ['continue']), // bare: Chat's Search (chat.js chatUi)
  C('rewind', '', 'Restore earlier code, conversation, or both', 'always', ['checkpoint', 'undo']),
  C('run', '', 'Launch and drive this project’s app to see a change working'),
  C('security-review', '', 'Complete a security review of the pending changes on the current branch'),
  C('simplify', '[<target>]', 'Review the changed code for reuse, simplification and efficiency, then apply the fixes'),
  C('skill-doctor', '', 'Show which loaded skills are unused and costing context'),
  C('skills', '', 'List available skills', 'always'),
  C('status', '', 'Show version, account, model, MCP servers, and setup warnings', 'always'),
  C('statusline', '', 'Set up the status line'),
  C('subtask', '', 'Send a subagent off with your full context; its result comes back here'),
  C('tasks', '', 'View and manage this session’s background work', 'always', ['bashes']),
  C('team-onboarding', '', 'Help teammates ramp on Claude Code with a guide from your usage'),
  C('theme', '', 'Change the theme', 'always'),
  C('usage-credits', '', 'Configure usage credits or request them from your admin when you hit a limit', '', ['extra-usage']),
  C('verify', '', 'Check that a change does what it should by driving it end to end'),
  C('version', '', 'Print the version this session is running'),
];

// Chat's own, where Chat has a better way than Claude Code's screen: chosen from the list, Chat
// does it (chat.js gives each its action); typed in full and sent, they go to Claude Code as usual.
export const CHAT_COMMANDS = [
  { name: 'model', hint: '<model>', desc: 'Choose the model', term: 'bare' },
  { name: 'effort', hint: '<low|medium|high|xhigh|max|auto>', desc: 'Set the model’s effort level', term: 'bare' },
  { name: 'context', hint: '', desc: 'Show what fills the context', term: '' },
  { name: 'usage', hint: '', desc: 'Show your plan’s usage', term: 'always', aliases: ['cost', 'stats'] },
  { name: 'rename', hint: '[name]', desc: 'Rename the conversation', term: '', aliases: ['name'] },
  { name: 'fork', hint: '', desc: 'Copy this conversation into a new one and go on there', term: '', aliases: ['branch'] },
  { name: 'btw', hint: '<question>', desc: 'Ask a side question without interrupting Claude', term: '' },
  { name: 'clear', hint: '', desc: 'Start a new conversation', term: '' },
].map((c) => ({ aliases: [], ...c, source: 'chat' }));

// The command a message starts with: { name, args } or null.
export function slashOf(text) {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
  return m ? { name: m[1].toLowerCase(), args: (m[2] || '').trim() } : null;
}

// What a mode turns off, so the "/" list leaves it out (Claude Code answers "Unknown command" for
// it): its skills and command files not ticked (bundled ones like batch too), and the commands of
// plugins it leaves off ("equity-research:earnings" when equity-research@… isn't on). One read from
// disk (source 'user', 'project', 'plugin') that the ticks don't know is new since, so off too, as it
// is at launch (claude-manager.cjs); a full session as it is (preset) has everything, new ones too.
// config: a launch config (claude-manager presetConfig, or one picked in the manager); catalog and
// preset (the mode the ticks started from): claudeManager.load()'s.
export function commandsOff(config, catalog, preset = null) {
  const skills = new Map(Object.entries(config?.skills || {}).map(([id, s]) => [id.toLowerCase(), s]));
  const root = (id) => String(id).split('@')[0].toLowerCase();
  const on = new Set((config?.plugins || []).map(root));
  const offPlugins = new Set((catalog?.plugins || []).map((p) => root(p.id)).filter((id) => !on.has(id)));
  const followsFull = !!preset && (preset.id === 'full' || preset.inheritSettings === true)
    && Object.entries(config?.skills || {}).every(([id, s]) => (preset.skills === '*' ? 'on' : preset.skills?.[id] || 'off') === s);
  return { has: (name, source = '') => {
    if (skills.get(name) === 'off') return true;
    const plugin = name.includes(':') ? name.split(':')[0] : '';
    if (source === 'plugin') return offPlugins.has(plugin) || (!followsFull && !on.has(plugin));
    if (source === 'user' || source === 'project') return !followsFull && !skills.has(name);
    return !!plugin && offPlugins.has(plugin);
  } };
}

// A text in pieces, [isCommand, text], for drawing slash commands in blue as the Claude app does:
// a "/name" at the start or after a space or line break, whose name (lowercase) is in known.
// "a/b", "/path/to/file" and names not known stay plain.
export function slashPieces(text, known) {
  const out = [];
  let at = 0;
  for (const m of String(text || '').matchAll(/(^|\s)(\/([\w:.-]+))(?=$|[\s,.;:!?)])/g)) {
    const name = m[3].replace(/[.:]+$/, '').toLowerCase();
    if (!known.has(name)) continue;
    const start = m.index + m[1].length, end = start + 1 + name.length;
    if (start > at) out.push([false, text.slice(at, start)]);
    out.push([true, text.slice(start, end)]);
    at = end;
  }
  if (at < String(text || '').length) out.push([false, text.slice(at)]);
  return out;
}

// Whether Claude Code answers this message with a screen in its terminal (so Chat shows it).
export function opensScreen(text) {
  const s = slashOf(text);
  if (!s) return false;
  const c = [...CHAT_COMMANDS, ...CLAUDE_COMMANDS].find((x) => x.name === s.name || x.aliases.includes(s.name));
  return !!c && (c.term === 'always' || (c.term === 'bare' && !s.args));
}

// The list for what she typed after "/": names that start with it first, then a word in the name
// (code-review for "rev"), then anywhere in the name, then (3 letters or more) the description;
// otherwise in the given order.
export function matchCommands(all, typed) {
  const q = String(typed || '').toLowerCase();
  if (!q) return all.slice();
  const scored = [];
  all.forEach((c, i) => {
    const n = c.name.toLowerCase();
    let s = n.startsWith(q) ? 0
      : n.split(/[:._-]/).some((w) => w.startsWith(q)) || (c.aliases || []).some((a) => a.startsWith(q)) ? 1
        : n.includes(q) ? 2
          : q.length >= 3 && String(c.desc || '').toLowerCase().includes(q) ? 3 : -1;
    if (s >= 0) scored.push([s, i, c]);
  });
  return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

// One line of a long description: its first sentence, at most `max` characters.
export function shortDesc(text, max = 110) {
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  const end = one.search(/[.!?](\s|$)/);
  const first = end > 20 ? one.slice(0, end + 1) : one;
  return first.length > max ? first.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : first;
}
