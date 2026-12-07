'use strict';

// https://code.claude.com/docs/en/tools-reference and the local 2.1.332 launchers.
// The CLI's --help describes --tools but does not enumerate it. Some of these
// tools depend on model, platform, account or other features; Full lets Claude
// decide rather than passing this list back as a tool allowlist.
module.exports = Object.entries({
  Agent: 'Start a subagent',
  AskUserQuestion: 'Ask the user to choose',
  Bash: 'Run shell commands',
  Edit: 'Edit a file',
  EnterPlanMode: 'Start planning',
  EnterWorktree: 'Open an isolated Git worktree',
  ExitPlanMode: 'Ask to proceed with the plan',
  ExitWorktree: 'Leave an isolated Git worktree',
  Glob: 'Find files by name',
  Grep: 'Search inside files',
  ListAgents: 'List agents available for messaging',
  ListMcpResourcesTool: 'List MCP resources',
  ListPlugins: 'List account plugins',
  ListSkills: 'List account skills',
  LSP: 'Query a language server',
  Monitor: 'Watch a process',
  NotebookEdit: 'Edit a Jupyter notebook',
  PowerShell: 'Run PowerShell commands (when available)',
  Read: 'Read files',
  ReadMcpResourceTool: 'Read an MCP resource',
  SendMessage: 'Message another agent',
  Skill: 'Invoke a skill',
  TaskCreate: 'Create a task',
  TaskGet: 'Read a task',
  TaskList: 'List tasks',
  TaskStop: 'Stop a background task',
  TaskUpdate: 'Update a task',
  TodoWrite: 'Manage a task checklist (when available)',
  ToolSearch: 'Load deferred tools',
  WaitForMcpServers: 'Wait for MCP connections',
  WebFetch: 'Read a web page',
  WebSearch: 'Search the web',
  Write: 'Write a file',
}).map(([id, note]) => ({ id, note }));
