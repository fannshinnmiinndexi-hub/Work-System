'use strict';
// Computer use's rules without Windows or Electron (work/electron/computer-policy.cjs): which
// windows count as apps, what can be approved and what it warns about, displays, the mapping
// between pictures and the screen, and the text the agent reads.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const policy = require('../work/electron/computer-policy.cjs');

const HOST = 4000;
const win = (over) => ({ hwnd: 100, pid: 10, appPid: 10, exe: 'C:\\Apps\\Notes\\notes.exe', app: 'Notes', title: 'Plan.txt - Notes',
  class: 'NotesWindow', x: 100, y: 100, width: 800, height: 600, minimized: false, tool: false, appWindow: false,
  clickThrough: false, invisible: false, owner: 0, ...over });
const displays = [
  { primary: true, x: 0, y: 0, width: 2560, height: 1440, dpi: 144 },
  { primary: false, x: 2560, y: 0, width: 1920, height: 1080, dpi: 96 },
];

test('only app windows are listed; Work, the shell and helpers are left out', () => {
  assert.equal(policy.isAppWindow(win()), true);
  assert.equal(policy.isAppWindow(win({ tool: true })), false);
  assert.equal(policy.isAppWindow(win({ tool: true, appWindow: true })), true);
  assert.equal(policy.isAppWindow(win({ class: 'Shell_TrayWnd' })), false);
  assert.equal(policy.isAppWindow(win({ clickThrough: true })), false);
  assert.equal(policy.isAppWindow(win({ width: 30 })), false);
  assert.equal(policy.isAppWindow(win({ title: '', width: 150 })), false);
  const listed = policy.listApps([
    win(),
    win({ hwnd: 101, title: 'Other.txt - Notes', minimized: true }),
    win({ hwnd: 200, pid: HOST, appPid: HOST, exe: 'C:\\Work\\Work.exe', app: 'Work', title: 'Work' }),
    win({ hwnd: 300, pid: 30, appPid: 30, exe: 'C:\\Chat\\Weixin.exe', app: 'Weixin', title: 'A private chat', x: 2700 }),
    win({ hwnd: 400, pid: 40, appPid: 40, exe: 'C:\\Vault\\Bitwarden.exe', app: 'Bitwarden', title: 'My vault' }),
  ], displays, { hostPid: HOST, approved: new Set(['c:\\apps\\notes\\notes.exe']) });
  assert.deepEqual(listed.displays.map(d => [d.display, !!d.main, d.scale]), [[1, true, '150%'], [2, false, '100%']]);
  assert.deepEqual(listed.apps.map(a => a.app), ['Notes', 'Weixin', 'Bitwarden'], "Work's own window is not listed");
  const [notes, chat, vault] = listed.apps;
  assert.equal(notes.approved, true);
  assert.deepEqual(notes.windows, [{ id: 100, title: 'Plan.txt - Notes', display: 1, width: 800, height: 600 }, { id: 101, title: 'Other.txt - Notes', minimized: true }]);
  assert.equal(chat.approved, false);
  assert.deepEqual(chat.windows, [{ id: 300, display: 2, width: 800, height: 600 }], 'No title for an app not approved');
  assert.match(vault.neverShared, /password manager/);
});

test('apps are found by name, program file or window id; Work itself and missing apps are named', () => {
  const windows = [win(), win({ hwnd: 300, pid: 30, appPid: 30, exe: 'C:\\Chat\\Weixin.exe', app: 'Weixin' }),
    win({ hwnd: 200, pid: HOST, appPid: HOST, exe: 'C:\\Work\\Work.exe', app: 'Work' })];
  const { found, notRunning, own } = policy.resolveApps(['notes', 'WEIXIN.EXE', '300', 'Work', 'Paint', ''], windows, HOST);
  assert.deepEqual([...found.keys()], ['c:\\apps\\notes\\notes.exe', 'c:\\chat\\weixin.exe']);
  assert.deepEqual(found.get('c:\\chat\\weixin.exe'), { key: 'c:\\chat\\weixin.exe', app: 'Weixin', exe: 'C:\\Chat\\Weixin.exe', program: 'Weixin.exe' });
  assert.deepEqual(notRunning, ['Paint']);
  assert.deepEqual(own, ['Work']);
  assert.deepEqual([...policy.resolveApps(['weixin'], windows, HOST).found.keys()], ['c:\\chat\\weixin.exe'], 'Program file without .exe');
});

test('password managers and Windows prompts are never shared; broad apps carry a warning', () => {
  assert.match(policy.deniedReason('C:\\Program Files\\KeePassXC\\KeePassXC.exe'), /password manager/);
  assert.match(policy.deniedReason('C:\\Windows\\System32\\consent.exe'), /permission prompt/);
  assert.equal(policy.deniedReason('C:\\Windows\\notepad.exe'), null);
  assert.match(policy.warningFor('C:\\Windows\\explorer.exe'), /desktop, taskbar/);
  assert.match(policy.warningFor('C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'), /commands, code and keys/);
  assert.match(policy.warningFor('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), /signed-in pages/);
  assert.match(policy.warningFor('D:\\Weixin\\Weixin.exe'), /chats or mail/);
  assert.equal(policy.warningFor('C:\\Windows\\notepad.exe'), null);
});

test('warnings depend on the level asked for; browsers are only looked at', () => {
  assert.match(policy.warningFor('C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'use'), /run any command/);
  assert.match(policy.warningFor('C:\\Windows\\explorer.exe', 'use'), /delete any file/);
  assert.match(policy.warningFor('D:\\Weixin\\Weixin.exe', 'use'), /send your chats/);
  assert.match(policy.warningFor('C:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe', 'use'), /change how this PC works/);
  assert.equal(policy.warningFor('C:\\Windows\\ImmersiveControlPanel\\SystemSettings.exe', 'look'), null);
  assert.equal(policy.lookOnly('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), true);
  assert.equal(policy.lookOnly('C:\\Windows\\notepad.exe'), false);
  const listed = policy.listApps([win()], displays, { hostPid: HOST, approved: new Map([['c:\\apps\\notes\\notes.exe', 'use']]) });
  assert.equal(listed.apps[0].level, 'use');
  assert.equal(policy.lookOnly('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', true), false, 'Unless she lets browsers be used');
  assert.match(policy.warningFor('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'use'), /signed in to, mail, shops and banks/);
});

test('her never-shared list: program files only, and they are never shared', () => {
  assert.deepEqual(policy.ownList(['WeChat', 'D:\\Weixin\\Weixin.exe', 'weixin.exe', '', 'a/b?.exe', 42, '.exe']), ['wechat.exe', 'weixin.exe', '42.exe']);
  assert.deepEqual(policy.ownList('notes.exe'), [], 'A list, not a string');
  assert.equal(policy.deniedReason('C:\\Apps\\Notes\\notes.exe', ['notes.exe']), 'your never-shared list');
  assert.equal(policy.deniedReason('C:\\Apps\\Notes\\notes.exe', []), null);
  const listed = policy.listApps([win()], displays, { hostPid: HOST, approved: new Set(), own: ['notes.exe'] });
  assert.match(listed.apps[0].neverShared, /never-shared list/);
  const { found } = policy.resolveApps(['notes'], [win()], HOST);
  assert.ok(found.size === 1, 'Found, so request_access can say it is never shared');
});

test('points of a screenshot map to screen pixels and back', () => {
  const frame = policy.frameOf('display', { display: 2 }, { x: 2560, y: 0, frameWidth: 1920, frameHeight: 1080,
    regionX: 0, regionY: 0, scale: 0.5, width: 960, height: 540 });
  assert.deepEqual(policy.pointToScreen([100, 50], frame), [2761, 101], 'The centre of the picture pixel');
  assert.deepEqual(policy.screenToPicture([2761, 101], frame), [100, 50]);
  assert.equal(policy.screenToPicture([100, 100], frame), null, 'Off the picture');
  assert.throws(() => policy.pointToScreen([960, 10], frame), /outside the last screenshot \(960×540\)/);
  assert.throws(() => policy.pointToScreen([1, 2, 3], frame), /two numbers/);
  const window = policy.frameOf('window', { hwnd: 9 }, { x: 500, y: 300, frameWidth: 800, frameHeight: 600, regionX: 0, regionY: 0, scale: 1, width: 800, height: 600 });
  assert.deepEqual(policy.pointToScreen([20, 40], window), [520, 340]);
});

test('key names read as xdotool writes them; keys for Windows itself are named', () => {
  const keys = policy.parseKeys('ctrl+shift+t Return A ctrl++ F5 Page_Down kp_5 minus');
  assert.deepEqual(keys.map(({ mods, vk, char }) => ({ mods, vk, char })), [
    { mods: [0x11, 0x10], vk: undefined, char: 't' }, { mods: [], vk: 0x0d, char: undefined }, { mods: [], vk: undefined, char: 'A' },
    { mods: [0x11], vk: undefined, char: '+' }, { mods: [], vk: 0x74, char: undefined }, { mods: [], vk: 0x22, char: undefined },
    { mods: [], vk: 0x65, char: undefined }, { mods: [], vk: undefined, char: '-' }]);
  assert.deepEqual(policy.parseKeys('ctrl+T')[0].char, 't', 'A letter with ctrl is the key, not a capital');
  assert.throws(() => policy.parseKeys('hyper+x'), /isn't ctrl, shift or alt/);
  assert.throws(() => policy.parseKeys('Launch_Rocket'), /Unknown key/);
  assert.throws(() => policy.parseKeys(''), /Name a key/);
  const system = text => policy.systemKey(policy.parseKeys(text)[0]);
  assert.equal(system('super+r'), 'The Windows key');
  assert.equal(system('alt+Tab'), 'Alt+Tab');
  assert.equal(system('ctrl+shift+Escape'), 'Ctrl+Esc');
  assert.equal(system('ctrl+alt+Delete'), 'Ctrl+Alt+Delete');
  assert.equal(system('Print'), 'Print Screen');
  assert.equal(system('alt+F4'), null, "Closing the app is the app's");
  const writes = text => policy.writesText(policy.parseKeys(text)[0]);
  assert.deepEqual(['a', 'space', 'ctrl+v', 'shift+Insert', 'Tab', 'ctrl+a', 'Return'].map(writes), [true, true, true, true, false, false, false]);
  assert.deepEqual(policy.parseModifiers('ctrl+shift'), [0x11, 0x10]);
  assert.throws(() => policy.parseModifiers('win'), /Windows key/);
});

test('a screenshot shows the display with most of the approved apps, else the main one', () => {
  const approved = new Set(['c:\\apps\\notes\\notes.exe']);
  assert.equal(policy.pickDisplay(displays, [win({ x: 2600, width: 1200 })], approved, HOST), 2);
  assert.equal(policy.pickDisplay(displays, [win({ x: 2400, width: 300 })], approved, HOST), 1, 'More of it on display 1');
  assert.equal(policy.pickDisplay(displays, [win({ minimized: true, x: 2600 })], approved, HOST), 1);
  assert.equal(policy.pickDisplay(displays, [], approved, HOST), 1);
  assert.equal(policy.displayOf({ x: 3000, y: 200, width: 100, height: 100 }, displays), 2);
  assert.equal(policy.displayOf({ x: -900, y: 200, width: 100, height: 100 }, displays), 1, 'Off-screen goes to the nearest');
});

test('zoom regions and control positions map between pictures and the screen', () => {
  const frame = policy.frameOf('display', { display: 1 }, { x: 0, y: 0, frameWidth: 2560, frameHeight: 1440,
    regionX: 0, regionY: 0, scale: 0.5, width: 1280, height: 720 });
  assert.deepEqual(policy.regionToFrame([100, 50, 300, 150], frame), [200, 100, 600, 300]);
  assert.deepEqual(policy.regionToFrame([300, 150, 100, 50], frame), [200, 100, 600, 300], 'Corners in either order');
  assert.deepEqual(policy.regionToFrame([1200, 700, 1400, 900], frame), [2400, 1400, 2560, 1440], 'Clamped to the picture');
  assert.throws(() => policy.regionToFrame([2000, 900, 2100, 950], frame), /outside the last screenshot/);
  assert.throws(() => policy.regionToFrame([1, 2, 3], frame), /four numbers/);
  const window = policy.frameOf('window', { hwnd: 9 }, { x: 500, y: 300, frameWidth: 800, frameHeight: 600, regionX: 0, regionY: 0, scale: 1, width: 800, height: 600 });
  assert.deepEqual(policy.toPicture([520, 340, 100, 30], window), [20, 40, 100, 30]);
  assert.deepEqual(policy.toPicture([520, 340, 100, 30], frame), [260, 170, 50, 15]);
});

test('inspect text: quiet panes left out, states named, pages by line', () => {
  const elements = [
    { ref: 0, depth: 0, role: 'Window', name: 'Notes', rect: [100, 100, 800, 600] },
    { ref: 1, depth: 1, role: 'Pane', rect: [100, 130, 800, 570] },
    { ref: 2, depth: 2, role: 'Button', name: 'Save', invoke: true, rect: [110, 140, 80, 30] },
    { ref: 3, depth: 2, role: 'CheckBox', name: 'Wrap', toggle: 'On', focused: true },
    { ref: 4, depth: 2, role: 'Edit', name: 'Password', password: true },
    { ref: 5, depth: 2, role: 'Edit', name: 'Title', value: 'Plan', disabled: true },
    { ref: 6, depth: 2, role: 'ComboBox', name: 'Size', expanded: 'Collapsed', readOnly: true },
    { ref: 7, depth: 3, role: 'ListItem', name: '12 pt', selected: true, offscreen: true },
  ];
  const position = rect => [rect[0] - 100, rect[1] - 100, rect[2], rect[3]];
  const { text, total, next } = policy.formatInspect(elements, { position });
  assert.equal(total, 7);
  assert.equal(next, null);
  assert.equal(text, [
    '[0] Window "Notes" @0,0 800x600',
    '  [2] Button "Save" @10,40 80x30',
    '  [3] CheckBox "Wrap" (checked, focused)',
    '  [4] Edit "Password" (password, not shown)',
    '  [5] Edit "Title" = "Plan" (disabled)',
    '  [6] ComboBox "Size" (collapsed, read-only)',
    '    [7] ListItem "12 pt" (selected, offscreen)',
  ].join('\n'));
  const paged = policy.formatInspect(elements, { offset: 2, limit: 2, position });
  assert.equal(paged.text.split('\n')[0], '  [3] CheckBox "Wrap" (checked, focused)');
  assert.equal(paged.next, 4);
});

test('text styles read like CSS', () => {
  assert.equal(policy.formatStyles('Heading', { supported: true, more: false, runs: [
    { text: 'Fixture heading', font: 'Georgia', sizePt: 21, sizePx: 28, weight: 600, colour: '#d97757', background: '#f4efe6' },
    { text: 'Plain', font: 'Segoe UI', sizePt: 12, sizePx: 16, weight: 400, italic: true, colour: '#333333' }] }),
  '"Fixture heading": Georgia, 28px (21pt), weight 600, #d97757 on #f4efe6\n"Plain": Segoe UI, 16px (12pt), weight 400, italic, #333333');
  assert.match(policy.formatStyles('Box', { supported: false }), /doesn't expose text styles/);
});

test('the window that shows at a point: topmost first, click-through and minimized ones aside', () => {
  const at = (hwnd, x, more) => ({ hwnd, x, y: 0, width: 100, height: 100, ...more });
  const windows = [at(1, 0, { clickThrough: true }), at(2, 0, { minimized: true }), at(3, 50), at(4, 0)];
  assert.deepEqual([[10, 10], [60, 10], [60, 150]].map(point => policy.windowAt(windows, point)?.hwnd), [4, 3, undefined]);
});
