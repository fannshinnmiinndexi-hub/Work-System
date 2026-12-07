'use strict';
const { pathToFileURL } = require('node:url');

function isWebUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && Boolean(url.hostname)
      && !url.username && !url.password;
  } catch {
    return false;
  }
}

// A file on this computer (file:///C:/…): no host, so no network share.
function isFileUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'file:' && !url.hostname;
  } catch {
    return false;
  }
}

// Local text files that Chromium would otherwise download (it has no type for them): shown as
// plain text, as common browsers do. Markdown, logs, data and source files.
const PLAIN_TEXT = /\.(md|markdown|mdown|mkd|txt|text|log|csv|tsv|ya?ml|toml|ini|cfg|conf|env|jsonc?|cjs|mjs|jsx?|tsx?|py|ps1|psm1|sh|bash|bat|cmd|c|h|cc|cpp|hpp|cs|go|rs|java|kt|rb|php|sql|lua|swift|tex|bib)$/i;
const isPlainTextFile = (value) => isFileUrl(value) && PLAIN_TEXT.test(new URL(value).pathname);

// What a tab can show: a website, or a local file (a preview).
const isPageUrl = (value) => isWebUrl(value) || isFileUrl(value);

function resolveAddress(value) {
  if (typeof value !== 'string' || value.length > 8192) {
    throw new Error('Please enter a shorter address.');
  }
  const input = value.trim();
  if (!input) return null;

  // Hostnames with ports are addresses, not custom URL schemes.
  const localAddress = /^(localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(?::\d+)?(?:[/?#]|$)/i;
  if (localAddress.test(input) && !/\s/.test(input)) {
    const url = `http://${input}`;
    if (isWebUrl(url)) return new URL(url).href;
  }

  if (/^[^:/\s]+\.[^:/\s]+:\d+(?:[/?#]|$)/.test(input)) {
    const url = `https://${input}`;
    if (isWebUrl(url)) return new URL(url).href;
  }

  // A local file: a file:/// address or a Windows path such as C:\notes\page.html.
  if (/^[a-z]:[\\/]/i.test(input)) return pathToFileURL(input).href;
  if (/^file:/i.test(input)) {
    if (!isFileUrl(input)) throw new Error('Open a file on this computer, such as file:///C:/notes/page.html.');
    return new URL(input).href;
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(input)) {
    if (!isWebUrl(input)) throw new Error('Use an http or https website address.');
    return new URL(input).href;
  }

  if (!/\s/.test(input) && input.split(/[/?#]/)[0].includes('.')) {
    const url = `https://${input}`;
    if (isWebUrl(url)) return new URL(url).href;
  }

  throw new Error('Enter a website address, such as example.com.');
}

module.exports = { isWebUrl, isFileUrl, isPageUrl, isPlainTextFile, resolveAddress };
