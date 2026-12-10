// File paths in Claude's replies (paths.js): which text is a path, and where it leads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { textPaths, codePath, resolvePath, splitLine, BROWSER_FILE } from '../src/chat/paths.js';

const found = (text) => textPaths(text).map((x) => x.raw);

test('paths in running text: absolute, home, relative with a name.ext or a folder\'s slash, with a line', () => {
  assert.deepEqual(found('See E:\\MDFX03\\Work-Optimization-Plan.md.'), ['E:\\MDFX03\\Work-Optimization-Plan.md']);
  assert.deepEqual(found('Edit work/src/chat/chat.js:1952 and work/electron/ then ~/notes.md, ./a.js or ../b/c.py:3:4'),
    ['work/src/chat/chat.js:1952', 'work/electron/', '~/notes.md', './a.js', '../b/c.py:3:4']);
  assert.deepEqual(found('(C:/Users/x/file.txt), \\\\server\\share\\doc.pdf'), ['C:/Users/x/file.txt', '\\\\server\\share\\doc.pdf']);
  assert.deepEqual(found('src/app/main.cjs#L12 is it'), ['src/app/main.cjs#L12']);
});

test('not paths: URLs, dates, and/or, fractions, branches, e-mail', () => {
  assert.deepEqual(found('https://example.com/a/b.html and www.x.com/y.js'), []);
  assert.deepEqual(found('on 12/10/2026, and/or TCP/IP, w/o, 1/2.5, N/A, 50/50'), []);
  assert.deepEqual(found('push origin/main; mail me@x.com/a.md'), []);
});

test('inline code: a whole path, a known file name, a folder path', () => {
  assert.equal(codePath('AGENTS.md'), 'AGENTS.md');
  assert.equal(codePath('work/src/chat'), 'work/src/chat');
  assert.equal(codePath('C:\\Program Files\\Work\\Work.exe'), 'C:\\Program Files\\Work\\Work.exe');
  assert.equal(codePath('work/src/chat/chat.js:12'), 'work/src/chat/chat.js:12');
  for (const no of ['chat.read', 'window.cw', 'origin/main', '@types/node', 'npm run build', 'https://x.com/a.js', 'a b.md', '/c/x']) assert.equal(codePath(no), null, no);
});

test('where a path leads: from the conversation\'s folder, from home, . and .. taken out', () => {
  assert.deepEqual(resolvePath('work/src/a.js:12', 'E:\\Work', 'C:\\Users\\me'), { path: 'E:\\Work\\work\\src\\a.js', line: 12 });
  assert.deepEqual(resolvePath('~/notes.md', 'E:\\Work', 'C:\\Users\\me'), { path: 'C:\\Users\\me\\notes.md', line: undefined });
  assert.deepEqual(resolvePath('../b/./c.py', 'E:\\Work\\x', ''), { path: 'E:\\Work\\b\\c.py', line: undefined });
  assert.deepEqual(resolvePath('E:/a/b/', 'C:\\x', ''), { path: 'E:\\a\\b', line: undefined });
  assert.deepEqual(resolvePath('E:\\', '', ''), { path: 'E:\\', line: undefined });
  assert.equal(resolvePath('a.md', '', ''), null);
  assert.deepEqual(splitLine('x.js#L3-L9'), { path: 'x.js', line: 3 });
});

test('pages, PDFs and pictures open in the browser panel', () => {
  for (const f of ['a.html', 'b.PDF', 'c.png', 'd.svg']) assert.ok(BROWSER_FILE.test(f), f);
  for (const f of ['a.md', 'b.js', 'c.txt']) assert.ok(!BROWSER_FILE.test(f), f);
});

test('bare file names in text and a lone folder in code; Windows paths keep their backslashes through Markdown', async () => {
  const { protectPaths } = await import('../src/chat/paths.js');
  assert.deepEqual(found('see page.html and README.md, then www.example.com or e.g. 3.5 v2.6.45'), ['page.html', 'README.md']);
  assert.equal(codePath('sub/'), 'sub/');
  assert.equal(codePath('/'), null);
  assert.equal(protectPaths('At E:\\MDFX03\\.infra, `E:\\x\\.y`\n```\nC:\\a\\.b\n```\n'), 'At E:\\\\MDFX03\\\\.infra, `E:\\x\\.y`\n```\nC:\\a\\.b\n```\n');
  assert.equal(protectPaths('no paths here'), 'no paths here');
});
