'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FormStore, validEmail, validCard, validAddress, cardLabel, addressLabel } = require('../src/autofill.cjs');

const cipher = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value.split('').reverse().join('')), decryptString: value => value.toString().split('').reverse().join('') };

test('emails and cards are checked before they are offered', () => {
  assert.ok(validEmail('fangxin@example.com'));
  assert.ok(!validEmail('not an email') && !validEmail('a@b') && !validEmail(42));
  assert.deepEqual(validCard({ number: '4242 4242 4242 4242', name: ' Fangxin ', exp: '3/28' }), { number: '4242424242424242', name: 'Fangxin', exp: '03/28' });
  assert.equal(validCard({ number: '4242 4242 4242 4241' }), null, 'fails the Luhn check');
  assert.equal(validCard({ number: '1234' }), null);
  assert.equal(validCard({ number: '4242424242424242', exp: '13/28' }).exp, '', 'a month past 12 is dropped');
  assert.equal(validCard({ number: '4242424242424242', exp: '03/2028' }).exp, '03/28');
  assert.equal(cardLabel({ number: '4242424242424242', name: '', exp: '03/28' }), '•••• 4242 · 03/28');
});

test('an address needs a first line and a city or postal code; all of it is encrypted', () => {
  assert.equal(validAddress({ line1: '1 Sea Road' }), null);
  const a = validAddress({ name: ' Fangxin  Test ', line1: '1 Sea Road', city: 'Qingdao', country: 'China', extra: 'x' });
  assert.deepEqual(a, { name: 'Fangxin Test', line1: '1 Sea Road', line2: '', city: 'Qingdao', region: '', postal: '', country: 'China', phone: '' });
  assert.equal(addressLabel(a), '1 Sea Road, Qingdao, China');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-'));
  try {
    const store = new FormStore(root, cipher);
    const id = store.save('address', a);
    const file = fs.readFileSync(path.join(root, 'autofill.json'), 'utf8');
    assert.ok(!file.includes('Sea Road') && !file.includes('Qingdao'), 'nothing of it in the clear');
    assert.deepEqual(store.list('address'), [{ id, kind: 'address', label: '1 Sea Road, Qingdao, China' }]);
    assert.equal(store.candidate('address', { ...a, city: 'QINGDAO' }), null, 'the same address is not offered again');
    assert.ok(store.candidate('address', { ...a, line1: '2 Sea Road' }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('saved emails and cards are encrypted, listed by label only, and kept per profile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-'));
  try {
    const a = new FormStore(path.join(root, 'a'), cipher), b = new FormStore(path.join(root, 'b'), cipher);
    fs.mkdirSync(path.join(root, 'a')); fs.mkdirSync(path.join(root, 'b'));
    a.save('email', 'fangxin@example.com');
    const card = a.save('card', { number: '4242 4242 4242 4242', name: 'Fangxin', exp: '03/28', csc: '123' });
    const file = fs.readFileSync(path.join(root, 'a', 'autofill.json'), 'utf8');
    assert.ok(!file.includes('4242424242424242') && !file.includes('Fangxin'), 'only ciphertext on disk');
    assert.ok(!file.toLowerCase().includes('fangxin@example.com'));
    const legacy = JSON.parse(file);
    const email = legacy.find(e => e.kind === 'email');
    email.key = email.label = 'fangxin@example.com';
    fs.writeFileSync(a.file, JSON.stringify(legacy));
    const reopened = new FormStore(path.dirname(a.file), cipher);
    assert.equal(reopened.get(email.id).value, email.label);
    assert.equal(reopened.candidate('email', email.label.toUpperCase()), null);
    assert.ok(!fs.readFileSync(a.file, 'utf8').includes(email.label));
    assert.deepEqual(a.list().map(e => [e.kind, e.label]), [['email', 'fangxin@example.com'], ['card', '•••• 4242 · 03/28']]);
    assert.ok(a.list().every(e => !('value' in e) && !('encrypted' in e)));
    assert.deepEqual(new FormStore(path.join(root, 'a'), cipher).get(card).value, { number: '4242424242424242', name: 'Fangxin', exp: '03/28' });
    assert.deepEqual(b.list(), [], 'another profile sees none');
    assert.equal(a.candidate('email', 'FANGXIN@example.com'.toLowerCase()), null, 'an address saved is not offered again');
    assert.equal(a.candidate('card', { number: '4242424242424242', name: 'Fangxin', exp: '03/28' }), null, 'nor a card saved');
    assert.ok(a.candidate('card', { number: '5555555555554444', exp: '01/30' }), 'a new card is');
    a.save('card', { number: '4242424242424242', name: 'Fangxin', exp: '04/29' });
    assert.equal(a.list('card').length, 1, 'a new expiry updates the same card');
    a.delete(card); assert.deepEqual(a.list('card'), []);
    a.clear(); assert.deepEqual(a.list(), []);
    assert.throws(() => new FormStore(path.join(root, 'c'), { isEncryptionAvailable: () => false }).save('email', 'a@example.com'), /unavailable/);
    fs.writeFileSync(path.join(root, 'b', 'autofill.json'), '[{"id":1}]');
    const broken = new FormStore(path.join(root, 'b'), cipher);
    assert.ok(broken.readOnly && broken.notice);
    assert.throws(() => broken.save('email', 'a@example.com'));
    assert.equal(fs.readFileSync(path.join(root, 'b', 'autofill.json'), 'utf8'), '[{"id":1}]', 'an unreadable file is left as it is');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cards matching the same masked label and name keep distinct, encrypted numbers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autofill-collision-'));
  try {
    const a = { number: '4242424242424242', name: 'Preview Card Test', exp: '12/31' };
    const b = { ...a, number: '4000000000024242' };
    let store = new FormStore(root, cipher);
    const first = store.save('card', a);
    // Open existing data before adding the second card. The stored key still exposes only the suffix.
    store = new FormStore(root, cipher);
    const second = store.save('card', b);
    assert.notEqual(first, second);
    assert.deepEqual(store.list('card').map(c => c.label), ['•••• 4242 · 12/31 · Card 1', '•••• 4242 · 12/31 · Card 2']);
    assert.equal(store.candidate('card', b), null);
    assert.equal(store.save('card', { ...a, exp: '01/32' }), first);
    assert.equal(store.get(second).value.number, b.number);
    const file = fs.readFileSync(path.join(root, 'autofill.json'), 'utf8');
    assert.ok(!file.includes(a.number) && !file.includes(b.number));
  } finally { fs.rmSync(root, { recursive: true }); }
});
