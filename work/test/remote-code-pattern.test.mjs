// The login form's code check (work/src/remote/code-pattern.js) accepts exactly what the
// main process's parseCode accepts, so the form never rejects a valid code or lets a bad one through.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { CODE_MAX, isCode } from '../src/remote/code-pattern.js';

const require = createRequire(import.meta.url);
const { parseCode } = require('../electron/remote-wire.cjs');

test('the renderer code pattern agrees with parseCode', () => {
  const route = 'A'.repeat(26) + '_';
  const account = 'abcdefghijk-2345';
  const codes = [];
  for (const version of ['WR1', 'WR2', 'WR3', 'wr1', '']) {
    for (const r of [route, route.slice(1), route + 'x', route.replace('A', '.'), route.replace('A', '+')]) {
      for (const a of [account, account.slice(1), account + 'x', account.replace('a', '=')]) {
        codes.push([version, r, a].join('.'));
        for (const label of ['a', 'a1-b2', 'x'.repeat(63), 'x'.repeat(64), 'A', '-a', 'a-', 'a_b', 'a.b', '', 'a:1', 'a/b']) {
          codes.push([version, r, a, label].join('.'));
        }
      }
    }
  }
  codes.push(` WR1.${route}.${account} `, `WR1.${route}.${account}\n`, `WR1..${route}.${account}`, null, undefined, 42);
  let accepted = 0;
  for (const code of codes) {
    const expected = !!parseCode(code);
    accepted += expected;
    assert.equal(isCode(code), expected, JSON.stringify(code));
  }
  assert(accepted >= 6, 'the corpus should contain valid codes of both versions');
  assert.equal(CODE_MAX, 112);
  assert.equal(isCode(`WR2.${route}.${account}.${'x'.repeat(63)}`), true);
});
