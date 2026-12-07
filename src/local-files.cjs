'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');

// A Windows capability for each group; kept in sync with installer.nsh by a test.
const FILE_GROUPS = [
  { name: 'Web pages', extensions: ['html', 'htm', 'xhtml'] },
  { name: 'PDF documents', extensions: ['pdf'] },
  { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg'] },
  { name: 'Read-only text and notes', extensions: ['txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini'] },
];
const extensions = new Set(FILE_GROUPS.flatMap(group => group.extensions));
const extension = file => path.win32.extname(file).slice(1).toLowerCase();
const localPath = file => typeof file === 'string' && file.length <= 8192 &&
  /^[a-z]:[\\/][^\\/]/i.test(file) && !/[\x00-\x1f"<>|?*:]/.test(file.slice(2));
const isOpenableFile = file => localPath(file) && extensions.has(extension(file));

async function localFileUrl(file) {
  if (!isOpenableFile(file)) throw new Error('Choose a local web page, PDF, image or text file.');
  let real;
  try {
    real = await fs.realpath(file);
    if (!isOpenableFile(real) || !(await fs.stat(real)).isFile()) throw new Error('Not a local file');
  } catch { throw new Error('This local file could not be opened.'); }
  return pathToFileURL(real).href;
}

const MAX_TEXT = 2 * 1024 * 1024;
const markdown = /\.(?:md|markdown|mdown|mkd)$/i;
const svg = /\.svg$/i;
const escape = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const RESTRICTED = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
let parser;

async function readText(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('Not a file');
    // Read a bounded preview even if the file grows after stat().
    const bytes = Buffer.alloc(Math.min(stat.size, MAX_TEXT + 1));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    return { text: new TextDecoder(encoding).decode(bytes.subarray(0, Math.min(bytesRead, MAX_TEXT))),
      truncated: bytesRead > MAX_TEXT };
  } finally { await handle.close(); }
}

async function previewText(url) {
  const file = fileURLToPath(url);
  const { text, truncated } = await readText(file);
  const render = markdown.test(file) && !truncated;
  let body;
  if (render) {
    parser ||= import('marked').then(({ Marked }) => new Marked({ renderer: {
      html: ({ text }) => escape(text),
      image: ({ text }) => escape(text),
      // A preview never requests local/remote images or navigates from Markdown.
      link({ tokens }) { return this.parser.parseInline(tokens); },
    } }));
    body = (await parser).parse(text);
  } else if (!truncated) return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': RESTRICTED } });
  else body = '<p>Preview limited to the first 2 MiB.</p><pre>' + escape(text) + '</pre>';

  return new Response('<!doctype html><meta charset="utf-8"><title>' + escape(path.basename(file)) + '</title>' +
    '<style>:root{color-scheme:light dark}body{margin:0 auto;max-width:52rem;padding:1.5rem;font:16px/1.55 system-ui;overflow-wrap:anywhere}pre{white-space:pre-wrap;padding:.65em;background:color-mix(in srgb,CanvasText 8%,Canvas)}blockquote{border-inline-start:.2em solid GrayText;margin-inline:0;padding-inline:1em}table{border-collapse:collapse}td,th{border:1px solid GrayText;padding:.2em .5em}</style>' + body,
    { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': RESTRICTED } });
}

async function previewSvg(url, forward) {
  const response = await forward();
  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', RESTRICTED);
  return new Response(response.body, { status: response.status, headers });
}

module.exports = { FILE_GROUPS, isOpenableFile, localFileUrl, previewText, previewSvg, isSvgFile: url => svg.test(new URL(url).pathname) };
