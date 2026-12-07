// Rendered Markdown carries the source lines it came from (shown as "line 12" under the mouse).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/md.js';

const lines = (html) => [...html.matchAll(/<([a-z0-9]+) data-line="(\d+)" data-line-end="(\d+)"/g)].map((m) => `${m[1]}:${m[2]}-${m[3]}`);

test('blocks carry their source lines, with Windows line endings too', () => {
  const src = ['# Title', '', 'First paragraph', 'wraps here.', '', '- one', '- two', '  more', '- three', '', '| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |', '', 'Note[^1].', '', '[^1]: The note.', '', '```js', 'x()', '```', '', '> quote', '> two'].join('\r\n');
  const html = renderMarkdown(src);
  assert.deepEqual(lines(html), ['h1:1-1', 'p:3-4', 'ul:6-9', 'table:11-14', 'p:16-16', 'div:18-18', 'pre:20-22', 'blockquote:24-25']);
  assert.match(html, /data-item-lines="6-6,7-8,9-9"/);
  assert.match(html, /data-row-lines="13,14"/);
  assert.match(html, /<sup class="fn-ref">/, 'footnotes still link up when blocks are rendered one by one');
});

test('single line breaks: kept for Chat (breaks), standard Markdown otherwise', () => {
  const src = '1\n2\n3\n\n```\na\nb\n```\n\n- x\n- y\n\nNote[^n].\n\n[^n]: Here.';
  const chat = renderMarkdown(src, { breaks: true });
  assert.match(chat, /<p[^>]*>1<br>2<br>3<\/p>/);
  assert.match(chat, /<code>a\nb\n<\/code>/, 'code keeps its own lines, no <br>');
  assert.match(chat, /<li>x<\/li>/);
  assert.match(chat, /<sup class="fn-ref">/, 'footnotes still work');
  assert.match(renderMarkdown(src), /<p[^>]*>1\n2\n3<\/p>/, 'Files and Dreaming keep standard Markdown');
});

test('reference links still resolve', () => {
  assert.match(renderMarkdown('See [the site][s].\n\n[s]: https://example.com\n'), /href="https:\/\/example.com"/);
});
