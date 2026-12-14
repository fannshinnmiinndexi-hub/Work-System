'use strict';
// Computer use, the parts without Electron: which windows count as apps, which apps can be
// approved and what each approval warns about, the display a screenshot shows, the mapping
// between pictures and the screen, key names, and the text the agent reads. computer.cjs does
// the rest.
const path = require('node:path');

const MAX_EDGE = 1280;
const LEVELS = ['look', 'use'];

// Never shown to an agent, whatever is approved: they hold passwords or guard the PC.
const DENIED = new Map(Object.entries({
  '1password.exe': 'a password manager', 'bitwarden.exe': 'a password manager', 'keepass.exe': 'a password manager',
  'keepassxc.exe': 'a password manager', 'dashlane.exe': 'a password manager', 'enpass.exe': 'a password manager',
  'nordpass.exe': 'a password manager', 'lastpass.exe': 'a password manager',
  'sechealthui.exe': 'Windows Security', 'securityhealthsystray.exe': 'Windows Security',
  'credentialuibroker.exe': 'a Windows sign-in prompt', 'consent.exe': 'a Windows permission prompt',
  'logonui.exe': 'the Windows sign-in screen', 'lockapp.exe': 'the lock screen',
}));

const BROWSERS = ['chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe', 'iexplore.exe'];

// What approving an app means beyond its own window, shown in the pop-up: to look, and to use.
const WARNINGS = [
  [['windowsterminal.exe', 'openconsole.exe', 'conhost.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe', 'wsl.exe', 'mintty.exe',
    'alacritty.exe', 'wezterm-gui.exe', 'code.exe', 'cursor.exe', 'windsurf.exe', 'devenv.exe', 'idea64.exe', 'pycharm64.exe',
    'webstorm64.exe', 'rider64.exe', 'sublime_text.exe', 'notepad++.exe', 'zed.exe'],
    'A terminal or code editor: it can show commands, code and keys.',
    'A terminal or code editor: it can run any command on this PC.'],
  [['explorer.exe'], 'File Explorer: also shows your desktop, taskbar and file names.',
    'File Explorer: it can open, move and delete any file, and use your desktop and taskbar.'],
  [BROWSERS, 'A browser: it shows whatever its tabs show, signed-in pages included.',
    'A browser: it can act on any page you are signed in to, mail, shops and banks included.'],
  [['weixin.exe', 'wechat.exe', 'qq.exe', 'tim.exe', 'telegram.exe', 'whatsapp.exe', 'signal.exe', 'discord.exe', 'slack.exe',
    'ms-teams.exe', 'teams.exe', 'outlook.exe', 'olk.exe', 'thunderbird.exe', 'dingtalk.exe', 'feishu.exe', 'lark.exe'],
    'Messages: it shows your chats or mail.', 'Messages: it can read and send your chats or mail.'],
  [['systemsettings.exe', 'control.exe', 'mmc.exe', 'regedit.exe', 'taskmgr.exe', 'msconfig.exe', 'rundll32.exe'],
    null, 'Windows settings: it can change how this PC works.'],
];

// Explorer's desktop and taskbar: not windows to pick, though they belong to File Explorer.
const SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);

const programOf = exe => path.win32.basename(String(exe || '')).toLowerCase();
const keyOf = exe => String(exe || '').toLowerCase();

// `own`: the program files she added in Agent tools (normalized by ownList).
function deniedReason(exe, own = []) {
  const program = programOf(exe);
  return DENIED.get(program) || (own.includes(program) ? 'your never-shared list' : null);
}
function warningFor(exe, level = 'look') {
  const program = programOf(exe);
  const found = WARNINGS.find(([programs]) => programs.includes(program));
  return found?.[level === 'use' ? 2 : 1] || null;
}
// Browsers are only looked at unless she lets them be used in Agent tools: web pages go through
// the work-browser tools.
function lookOnly(exe, browsersUsable = false) { return !browsersUsable && BROWSERS.includes(programOf(exe)); }

// Her never-shared list as saved: program files, lower case, with .exe, no folders, at most 100.
function ownList(list) {
  return [...new Set((Array.isArray(list) ? list : []).map(programName).filter(Boolean))].slice(0, 100);
}
// "WeChat", "Weixin.exe" or a full path to "weixin.exe"; null if it can't be a program file.
function programName(text) {
  let name = path.win32.basename(String(text ?? '').trim()).toLowerCase();
  if (!name) return null;
  if (!name.endsWith('.exe')) name += '.exe';
  return /^[^\\/:*?"<>|\x00-\x1f]{1,120}\.exe$/.test(name) && name !== '.exe' ? name : null;
}

// Windows a person would call an app's windows (roughly what Alt+Tab shows).
function isAppWindow(w) {
  if (w.clickThrough || w.invisible || SHELL_CLASSES.has(w.class)) return false;
  if (w.tool && !w.appWindow) return false;
  if (w.width < 40 || w.height < 40) return false;
  return !!w.title || (w.width >= 200 && w.height >= 100);
}

// The window that shows at a point of the screen: windows come topmost first.
function windowAt(windows, [x, y]) {
  return windows.find(w => !w.clickThrough && !w.invisible && !w.minimized && x >= w.x && x < w.x + w.width && y >= w.y && y < w.y + w.height) || null;
}

function displayOf(rect, displays) {
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  let best = 0, bestDistance = Infinity;
  displays.forEach((d, i) => {
    const dx = Math.max(d.x - cx, 0, cx - (d.x + d.width)), dy = Math.max(d.y - cy, 0, cy - (d.y + d.height));
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) { best = i; bestDistance = distance; }
  });
  return best + 1;
}

// list_windows: apps (by program file), their windows, the displays. Work's own windows are left out.
function listApps(windows, displays, { hostPid, approved, own = [] }) {
  const apps = new Map();
  for (const w of windows) {
    if (w.pid === hostPid || w.appPid === hostPid || !w.exe || !isAppWindow(w)) continue;
    const key = keyOf(w.exe);
    let app = apps.get(key);
    if (!app) {
      app = { app: w.app, program: path.win32.basename(w.exe), approved: approved.has(key), windows: [] };
      // `approved` is a Map of key to level in Work; a Set in the rules' own tests.
      if (app.approved && typeof approved.get === 'function') app.level = approved.get(key);
      const denied = deniedReason(w.exe, own);
      if (denied) app.neverShared = denied === 'your never-shared list' ? "It is on the user's never-shared list." : `This is ${denied}; Work never shares it.`;
      apps.set(key, app);
    }
    const entry = { id: w.hwnd };
    if (app.approved) entry.title = w.title;
    if (w.minimized) entry.minimized = true;
    else Object.assign(entry, { display: displayOf(w, displays), width: w.width, height: w.height });
    app.windows.push(entry);
  }
  return {
    displays: displays.map((d, i) => ({ display: i + 1, ...(d.primary ? { main: true } : {}), width: d.width, height: d.height, scale: Math.round(d.dpi / 96 * 100) + '%' })),
    apps: [...apps.values()],
    note: "Titles show only for approved apps; level is look or use. Approving File Explorer also shows the desktop and taskbar. Work's own windows are never available.",
  };
}

// request_access: each name (an app's name or program file) or window id, to running apps.
function resolveApps(requests, windows, hostPid) {
  const found = new Map(), notRunning = [], own = [];
  const candidates = windows.filter(w => w.exe && !SHELL_CLASSES.has(w.class));
  for (const raw of requests) {
    const wanted = String(raw ?? '').trim();
    if (!wanted) continue;
    const lower = wanted.toLowerCase();
    const id = /^\d+$/.test(wanted) ? Number(wanted) : null;
    const matches = candidates.filter(w => (id !== null && w.hwnd === id) || w.app.toLowerCase() === lower ||
      programOf(w.exe) === lower || programOf(w.exe) === lower + '.exe');
    if (!matches.length) { notRunning.push(wanted); continue; }
    if (matches.every(w => w.pid === hostPid || w.appPid === hostPid)) { own.push(wanted); continue; }
    for (const w of matches) {
      if (w.pid === hostPid || w.appPid === hostPid) continue;
      found.set(keyOf(w.exe), { key: keyOf(w.exe), app: w.app, exe: w.exe, program: path.win32.basename(w.exe) });
    }
  }
  return { found, notRunning, own };
}

// The display with most of the approved apps on it; the main one when none are showing.
function pickDisplay(displays, windows, approved, hostPid) {
  const area = displays.map(() => 0);
  for (const w of windows) {
    if (w.minimized || w.pid === hostPid || !approved.has(keyOf(w.exe))) continue;
    displays.forEach((d, i) => {
      const width = Math.min(w.x + w.width, d.x + d.width) - Math.max(w.x, d.x);
      const height = Math.min(w.y + w.height, d.y + d.height) - Math.max(w.y, d.y);
      if (width > 0 && height > 0) area[i] += width * height;
    });
  }
  const best = area.indexOf(Math.max(...area));
  return area[best] > 0 ? best + 1 : Math.max(1, displays.findIndex(d => d.primary) + 1);
}

// A picture's frame: what the screenshot showed, and how its pixels map to the screen.
function frameOf(kind, target, picture) {
  return { kind, ...target, x: picture.x, y: picture.y, frameWidth: picture.frameWidth, frameHeight: picture.frameHeight,
    regionX: picture.regionX, regionY: picture.regionY, scale: picture.scale, width: picture.width, height: picture.height };
}

// zoom's region, in the last screenshot's pixels, to the frame's own pixels.
function regionToFrame(region, frame) {
  if (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isFinite)) throw new Error('region is [x0, y0, x1, y1], four numbers.');
  let [x0, y0, x1, y1] = region;
  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 < y0) [y0, y1] = [y1, y0];
  const clamp = (v, max) => Math.max(0, Math.min(v, max));
  x0 = clamp(x0, frame.width); x1 = clamp(x1, frame.width); y0 = clamp(y0, frame.height); y1 = clamp(y1, frame.height);
  if (x1 - x0 < 2 || y1 - y0 < 2) throw new Error(`The region is empty or outside the last screenshot (${frame.width}×${frame.height}).`);
  return [frame.regionX + x0 / frame.scale, frame.regionY + y0 / frame.scale, frame.regionX + x1 / frame.scale, frame.regionY + y1 / frame.scale]
    .map((v, i) => i < 2 ? Math.floor(v) : Math.ceil(v));
}

// A screen rectangle [x, y, w, h] in the pixels of a picture of `frame`.
function toPicture([x, y, w, h], frame) {
  const s = frame.scale;
  return [Math.round((x - frame.x - frame.regionX) * s), Math.round((y - frame.y - frame.regionY) * s), Math.round(w * s), Math.round(h * s)];
}

const STATES = el => [
  el.toggle === 'On' ? 'checked' : el.toggle === 'Off' ? 'unchecked' : el.toggle === 'Indeterminate' ? 'mixed' : null,
  el.selected ? 'selected' : null,
  el.expanded ? el.expanded.toLowerCase() : null,
  el.range ? `${el.range.value} of ${el.range.min}–${el.range.max}` : null,
  el.password ? 'password, not shown' : null,
  el.readOnly && !['Document', 'Text'].includes(el.role) ? 'read-only' : null,
  el.disabled ? 'disabled' : null,
  el.focused ? 'focused' : null,
  el.offscreen ? 'offscreen' : null,
].filter(Boolean);

const quote = text => '"' + String(text).replace(/\s+/g, ' ').trim() + '"';

// Unnamed, stateless panes and groups only nest other things; leave them out of the text.
const quiet = el => ['Pane', 'Group', 'Custom'].includes(el.role) && !el.name && !el.value && !STATES(el).length;

// inspect's text: one line per control, indented by nesting, paged by line.
function formatInspect(elements, { offset = 0, limit = 300, position }) {
  const lines = [], shown = [];
  for (const el of elements) {
    shown.length = el.depth;
    shown[el.depth] = !quiet(el);
    if (!shown[el.depth]) continue;
    const depth = shown.slice(0, el.depth).filter(Boolean).length;
    const value = el.value !== undefined ? ' = ' + quote(el.role === 'Document' ? String(el.value).slice(0, 120) : el.value) : '';
    const states = STATES(el);
    const rect = el.rect ? position(el.rect) : null;
    lines.push('  '.repeat(Math.min(depth, 12)) + `[${el.ref}] ${el.role}${el.kind ? '/' + el.kind : ''}` +
      (el.name ? ' ' + quote(el.name) : '') + value + (states.length ? ` (${states.join(', ')})` : '') +
      (rect ? ` @${rect[0]},${rect[1]} ${rect[2]}x${rect[3]}` : ''));
  }
  const start = Math.max(0, Math.min(Number.isInteger(offset) ? offset : 0, lines.length));
  const page = lines.slice(start, start + limit);
  return { text: page.join('\n'), total: lines.length, next: start + limit < lines.length ? start + limit : null };
}

function formatStyles(name, result) {
  if (!result.supported) return `${name}: this app doesn't expose text styles for it.`;
  if (!result.runs.length) return `${name}: no text.`;
  const lines = result.runs.map(run => {
    const size = run.sizePx !== undefined ? `${run.sizePx}px (${run.sizePt}pt)` : run.sizePt !== undefined ? `${run.sizePt}pt` : null;
    const parts = [run.font, size, run.weight !== undefined ? 'weight ' + run.weight : null, run.italic ? 'italic' : null,
      run.colour ? (run.background ? `${run.colour} on ${run.background}` : run.colour) : null].filter(Boolean);
    return `${quote(run.text)}: ${parts.join(', ') || 'no style information'}`;
  });
  if (result.more) lines.push('(more runs not shown)');
  return lines.join('\n');
}

// A point [x, y] of the last screenshot to a screen pixel: the centre of that picture pixel.
function pointToScreen(coordinate, frame, name = 'coordinate') {
  if (!Array.isArray(coordinate) || coordinate.length !== 2 || !coordinate.every(Number.isFinite)) throw new Error(`${name} is [x, y], two numbers.`);
  const [x, y] = coordinate;
  if (x < 0 || y < 0 || x >= frame.width || y >= frame.height) throw new Error(`[${x}, ${y}] is outside the last screenshot (${frame.width}×${frame.height}).`);
  return [Math.floor(frame.x + frame.regionX + (x + 0.5) / frame.scale), Math.floor(frame.y + frame.regionY + (y + 0.5) / frame.scale)];
}

// A screen pixel to the last screenshot's pixels, or null when the picture doesn't show it.
function screenToPicture([sx, sy], frame) {
  const x = Math.floor((sx - frame.x - frame.regionX) * frame.scale), y = Math.floor((sy - frame.y - frame.regionY) * frame.scale);
  return x >= 0 && y >= 0 && x < frame.width && y < frame.height ? [x, y] : null;
}

// Key names as in xdotool (Anthropic's computer tool uses them), with common other spellings.
const VK = { shift: 0x10, ctrl: 0x11, alt: 0x12, win: 0x5b };
const MODIFIERS = { ctrl: VK.ctrl, control: VK.ctrl, ctl: VK.ctrl, shift: VK.shift, alt: VK.alt, option: VK.alt,
  super: VK.win, win: VK.win, windows: VK.win, meta: VK.win, cmd: VK.win, command: VK.win };
const KEYS = {
  return: 0x0d, enter: 0x0d, kp_enter: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, backspace: 0x08, back_space: 0x08,
  delete: 0x2e, del: 0x2e, insert: 0x2d, ins: 0x2d, home: 0x24, end: 0x23,
  page_up: 0x21, pageup: 0x21, prior: 0x21, pgup: 0x21, page_down: 0x22, pagedown: 0x22, next: 0x22, pgdn: 0x22,
  up: 0x26, arrowup: 0x26, down: 0x28, arrowdown: 0x28, left: 0x25, arrowleft: 0x25, right: 0x27, arrowright: 0x27,
  space: 0x20, menu: 0x5d, apps: 0x5d, contextmenu: 0x5d, pause: 0x13, capslock: 0x14, caps_lock: 0x14,
  numlock: 0x90, num_lock: 0x90, scrolllock: 0x91, scroll_lock: 0x91, print: 0x2c, printscreen: 0x2c, print_screen: 0x2c,
  kp_add: 0x6b, kp_subtract: 0x6d, kp_multiply: 0x6a, kp_divide: 0x6f, kp_decimal: 0x6e,
};
for (let n = 0; n <= 9; n++) KEYS['kp_' + n] = 0x60 + n;
for (let n = 1; n <= 24; n++) KEYS['f' + n] = 0x6f + n;
const CHARACTERS = { minus: '-', equal: '=', plus: '+', comma: ',', period: '.', slash: '/', backslash: '\\', semicolon: ';',
  apostrophe: "'", quotedbl: '"', grave: '`', bracketleft: '[', bracketright: ']', asterisk: '*', underscore: '_' };
const KEY_HELP = 'Use names like Return, Tab, Escape, BackSpace, Delete, Up, Page_Down, Home, F5, space or a single character, with ctrl, shift or alt joined by +, e.g. ctrl+shift+t; several are separated by spaces.';

function parseChord(part) {
  let names;
  if (part === '+') names = ['+'];
  else if (part.endsWith('++')) names = [...part.slice(0, -2).split('+'), '+'];
  else names = part.split('+');
  if (names.some(n => !n)) throw new Error(`Can't read the key "${part}". ${KEY_HELP}`);
  const keyName = names.pop();
  const mods = [];
  for (const name of names) {
    const vk = MODIFIERS[name.toLowerCase()];
    if (!vk) throw new Error(`"${name}" in "${part}" isn't ctrl, shift or alt. ${KEY_HELP}`);
    if (!mods.includes(vk)) mods.push(vk);
  }
  const lower = keyName.toLowerCase();
  if (MODIFIERS[lower]) return { name: part, mods, vk: MODIFIERS[lower] };
  if (KEYS[lower] !== undefined) return { name: part, mods, vk: KEYS[lower] };
  if (CHARACTERS[lower]) return { name: part, mods, char: CHARACTERS[lower] };
  if ([...keyName].length === 1) return { name: part, mods, char: mods.length ? lower : keyName };
  throw new Error(`Unknown key "${keyName}". ${KEY_HELP}`);
}

// "ctrl+a Delete" to chords for the helper. At most 16.
function parseKeys(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) throw new Error(`Name a key. ${KEY_HELP}`);
  if (parts.length > 16) throw new Error('At most 16 keys per call.');
  return parts.map(parseChord);
}

// Keys Windows itself acts on, whatever app is in front: never sent.
function systemKey({ mods, vk }) {
  const ctrl = mods.includes(VK.ctrl), alt = mods.includes(VK.alt);
  if (vk === VK.win || mods.includes(VK.win)) return 'The Windows key';
  if (vk === 0x2c) return 'Print Screen';
  if (alt && vk === 0x09) return 'Alt+Tab';
  if (alt && vk === 0x1b) return 'Alt+Esc';
  if (ctrl && vk === 0x1b) return 'Ctrl+Esc';
  if (ctrl && alt && vk === 0x2e) return 'Ctrl+Alt+Delete';
  return null;
}

// Whether a chord puts text into the focused field (refused in password fields): characters and
// space without ctrl or alt, and pasting.
function writesText({ mods, vk, char }) {
  const ctrl = mods.includes(VK.ctrl), alt = mods.includes(VK.alt), shift = mods.includes(VK.shift);
  if (ctrl && (char === 'v' || vk === 0x56)) return true;
  if (shift && vk === 0x2d) return true;
  if (ctrl || alt) return false;
  return char !== undefined || vk === 0x20 || (vk >= 0x60 && vk <= 0x6f);
}

// "shift" or "ctrl+shift": keys held during a click or scroll.
function parseModifiers(text) {
  if (text == null || text === '') return [];
  return String(text).split(/[+\s]+/).filter(Boolean).map(name => {
    const vk = MODIFIERS[name.toLowerCase()];
    if (!vk) throw new Error(`"${name}" isn't ctrl, shift or alt.`);
    if (vk === VK.win) throw new Error('The Windows key goes to Windows itself; Work does not send it.');
    return vk;
  });
}

// One control after act, as inspect writes it, without its position.
function formatControl(el) {
  return formatInspect([{ ...el, depth: 0, rect: undefined }], { position: () => null }).text;
}

module.exports = { MAX_EDGE, LEVELS, DENIED, programOf, keyOf, deniedReason, warningFor, lookOnly, ownList, programName, isAppWindow, displayOf, listApps,
  resolveApps, pickDisplay, windowAt, frameOf, regionToFrame, toPicture, pointToScreen, screenToPicture, parseKeys, systemKey, writesText,
  parseModifiers, formatInspect, formatControl, formatStyles };
