'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');

test('address bar never turns plain text into a search request', async () => {
  const { normalizeUrl } = await import('../src/panels/browser-address.mjs');
  for (const input of ['weather', 'find my draft', 'example.com weather', 'https://', 'javascript:alert(1)']) {
    assert.equal(normalizeUrl(input), null, input);
  }
  assert.equal(normalizeUrl('example.com/path?q=test'), 'https://example.com/path?q=test');
  assert.equal(normalizeUrl('localhost:5173'), 'http://localhost:5173/');
  assert.equal(normalizeUrl('[::1]:8000'), 'http://[::1]:8000/');
  assert.equal(normalizeUrl('E:\\a.html'), 'file:///E:/a.html');
  assert.equal(normalizeUrl(''), 'about:blank');
});
