'use strict';
// Sandboxed, isolated DOM observer. No Node or application API is exposed to pages.
const { ipcRenderer } = require('electron');
let submitted = false, queued = false, last = '', offered = false;
const visible = input => input.getClientRects().length > 0 && !input.disabled;
const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
const named = (input, re) => re.test(`${input.name || ''} ${input.id || ''} ${input.getAttribute('aria-label') || ''} ${input.placeholder || ''}`);
// A field's autocomplete name, without its section and billing/shipping words: "billing postal-code" → "postal-code".
const ac = input => (input.getAttribute('autocomplete') || '').trim().toLowerCase().split(/\s+/).pop() || '';
// A card form's fields, by their autocomplete names first, else by their names.
function cardFields(root = document) {
  const inputs = all(root, 'input,select');
  const find = (name, re) => inputs.find(i => ac(i) === name) || (re && inputs.find(i => !ac(i).startsWith('cc-') && named(i, re)));
  const number = find('cc-number', /card.?num|cc.?num|cardnumber|card.?no\b/i);
  if (!number) return null;
  return { number, name: find('cc-name', /name.?on.?card|card.?holder|cc.?name/i), exp: find('cc-exp', /^(?!.*(month|year|mm|yy)).*exp/i),
    month: find('cc-exp-month', /exp.*(month|mm)|(month|mm).*exp/i), year: find('cc-exp-year', /exp.*(year|yy)|(year|yy).*exp/i),
    csc: find('cc-csc', /cvc|cvv|csc|security.?code/i) };
}
const isCardField = (input, card) => !!card && Object.values(card).includes(input);
// An address form's fields; on a page with billing and shipping, the billing ones.
const ADDRESS = { name: ['name', /full.?name|^\s*name\b/i], line1: ['address-line1', /address.?(line)?.?1|street|^\s*address\b/i],
  line2: ['address-line2', /address.?(line)?.?2|apartment|suite|apt/i], city: ['address-level2', /city|town/i],
  region: ['address-level1', /state|province|region|county/i], postal: ['postal-code', /zip|postal|post.?code/i],
  country: ['country-name', /country/i], phone: ['tel', /phone|mobile|tel\b/i] };
function addressFields(root = document) {
  let inputs = all(root, 'input,select').filter(i => !ac(i).startsWith('cc-') && i.type !== 'password' && i.type !== 'email');
  const billing = inputs.filter(i => /\bbilling\b/i.test(i.getAttribute('autocomplete') || '') || named(i, /bill/i));
  if (billing.length) inputs = billing;
  const out = {};
  for (const [key, [name, re]] of Object.entries(ADDRESS)) {
    out[key] = inputs.find(i => ac(i) === name || (key === 'line1' && ac(i) === 'street-address') || (key === 'country' && ac(i) === 'country'))
      || inputs.find(i => !ac(i) && named(i, re) && !Object.values(out).includes(i));
  }
  return out.line1 && (out.city || out.postal) ? out : null;
}
function emailField(root = document) {
  return all(root, 'input').find(i => i.type === 'email' || ac(i) === 'email' || (i.type === 'text' && named(i, /e-?mail/i)));
}
function fields(root = document) {
  const card = cardFields(root);
  const password = all(root, 'input[type="password"]').find(i => !isCardField(i, card) && !named(i, /cvc|cvv|csc|security.?code|pin\b/i));
  const form = password?.form || document;
  const username = all(form, 'input').find(input => ac(input) === 'username' || input.type === 'email')
    || all(form, 'input[type="text"],input:not([type])').find(i => !isCardField(i, card));
  return { password, username };
}
function report() {
  queued = false;
  const { password } = fields();
  const failed = [...document.querySelectorAll('[role="alert"],.error,.error-message,[aria-invalid="true"]')]
    .some(node => node.getClientRects().length && /incorrect|invalid|failed|wrong|denied|error/i.test(node.textContent || ''));
  const hasEmail = !!emailField(), hasCard = !!cardFields(), hasAddress = !!addressFields();
  const value = JSON.stringify([!!password, failed, hasEmail, hasCard, hasAddress]);
  if (value !== last || submitted) { last = value; ipcRenderer.send('browser:login-page', { hasPassword: !!password, failed, hasEmail, hasCard, hasAddress }); }
  if (!password) submitted = false;
}
window.addEventListener('DOMContentLoaded', () => {
  report();
  new MutationObserver(() => { if (!queued) { queued = true; setTimeout(report, 200); } }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
});
const addressOf = a => Object.fromEntries(Object.entries(a).map(([k, input]) => [k, input ? (input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent.trim() || '' : input.value) : '']));
document.addEventListener('submit', event => {
  const form = event.target;
  // A card form: its card (and billing address) are offered to save, and nothing in it is taken for a password.
  const card = cardFields(form), address = addressFields(form);
  const send = (kind, value) => { ipcRenderer.send('browser:form-submit', { kind, value }); submitted = true; };
  if (card) {
    const exp = card.exp?.value || (card.month?.value && card.year?.value ? `${card.month.value}/${card.year.value}` : '');
    if (card.number.value) send('card', { number: card.number.value, name: card.name?.value || '', exp });
  }
  if (address && address.line1.value) send('address', addressOf(address));
  const passwords = all(form, 'input[type="password"]').filter(i => !isCardField(i, card));
  if (card || !passwords.length) {
    const email = emailField(form);
    if (email?.value && !passwords.length) send('email', email.value);
    if (submitted) setTimeout(report, 300);
    return;
  }
  if (passwords.length !== 1 || passwords[0].autocomplete === 'new-password' || !passwords[0].value) return;
  const { username } = fields(form);
  submitted = true;
  ipcRenderer.send('browser:login-submit', { username: username?.value || '', password: passwords[0].value });
  setTimeout(report, 300);
}, true);
document.addEventListener('pointerdown', event => { if (event.isTrusted) ipcRenderer.send('browser:page-activity'); }, true);
// A click into a field something saved can fill brings up the fill list, once a page; the page keeps the typing.
document.addEventListener('focusin', event => {
  const input = event.target;
  if (offered || !(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return;
  const card = cardFields(), address = addressFields(), { password, username } = fields();
  const kind = isCardField(input, card) ? 'card' : address && Object.values(address).includes(input) ? 'address'
    : input === password || (password && input === username) ? 'login' : input === emailField() || input.type === 'email' ? 'email' : null;
  if (!kind) return;
  offered = true;
  ipcRenderer.send('browser:fill-focus', { kind });
}, true);
const set = (input, value) => {
  if (!input || value === undefined || value === '') return;
  if (input.tagName === 'SELECT') {
    const want = String(value).toLowerCase();
    const option = [...input.options].find(o => o.value === value || o.value === String(+value) || o.textContent.trim() === value)
      || [...input.options].find(o => o.value.toLowerCase() === want || o.textContent.trim().toLowerCase() === want);
    if (!option) return; input.value = option.value;
  } else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
};
ipcRenderer.on('browser:login-fill', (_event, login) => {
  if (location.origin !== login.origin) return;
  offered = true; // filled: the list doesn't come up again on this page
  const { password, username } = fields(); if (!password || password.autocomplete === 'new-password') return;
  set(username, login.username); set(password, login.password); password.focus();
});
ipcRenderer.on('browser:form-fill', (_event, fill) => {
  if (location.origin !== fill.origin) return;
  offered = true;
  if (fill.kind === 'email') {
    const field = document.activeElement?.matches?.('input') && document.activeElement === emailField(document.activeElement.form || document) ? document.activeElement : emailField();
    set(field, fill.value); field?.focus();
    return;
  }
  if (fill.kind === 'address') {
    const a = addressFields(); if (!a) return;
    for (const key of Object.keys(ADDRESS)) set(a[key], fill.value[key]);
    a.line1.focus();
    return;
  }
  const card = cardFields(); if (!card) return;
  const [mm, yy] = (fill.value.exp || '/').split('/');
  set(card.number, fill.value.number); set(card.name, fill.value.name);
  if (fill.value.exp) {
    set(card.exp, fill.value.exp);
    set(card.month, mm);
    if (card.year) set(card.year, card.year.maxLength === 2 || [...(card.year.options || [])].some(o => o.value === yy) ? yy : '20' + yy);
  }
  (card.csc || card.number).focus();
});
