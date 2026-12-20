// What agents do inside a browser page: read it in parts, list what can be clicked, click, fill, scroll.
// The page script runs in an isolated JavaScript world: it sees the same DOM as the page, but the page
// can't see or change its variables, so element refs can't be forged by the site.
const path = require('node:path');
const filePicker = require('./file-picker.cjs');

const WORLD = 1001;
const TEXT_CHUNK = 40000;
const ELEMENT_CHUNK = 300;
const REF_RANGE = 2 ** 20;
let nextRefBase = 0;

// Runs in the page (isolated world). Must not use anything from this file's scope.
function pageAgent(a) {
  const st = (window.__work ||= { refs: new Map(), ids: new WeakMap(), base: a.refBase, n: 0 });
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const isFrame = e => e.localName === 'iframe' || e.localName === 'frame';
  const viewOf = e => e.ownerDocument.defaultView;
  const styleOf = e => viewOf(e).getComputedStyle(e);
  // The isolated world can see same-origin documents and open shadow roots.
  // Keep normal CSS selector semantics within each root.
  let scopes;
  const allScopes = () => {
    if (scopes) return scopes;
    scopes = [];
    const visit = (scope, context) => {
      scopes.push({ scope, context });
      for (const e of scope.querySelectorAll('*')) {
        const shadow = e.shadowRoot, frame = isFrame(e) && e.contentDocument;
        if (!shadow && !frame?.body) continue;
        const name = e.localName + (e.id ? '#' + clean(e.id).slice(0, 60) : '');
        if (shadow) visit(shadow, [...context, 'shadow ' + name]);
        if (frame?.body) visit(frame, [...context, 'frame ' + name]);
      }
    };
    visit(document, []);
    return scopes;
  };
  // The text shown inside e's shadow roots and same-origin frames, which innerText leaves out (her report:
  // an opened QQ Mail message is in a shadow root, so neither inspect nor wait found its body).
  const boxed = e => styleOf(e).display === 'contents' ? (!e.parentElement || boxed(e.parentElement)) : !e.checkVisibility || e.checkVisibility();
  const shownParts = (scope) => [...scope.childNodes].map((n) => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent.trim();
    if (n.nodeType !== Node.ELEMENT_NODE || n.matches('style,script,noscript,template')) return '';
    if (n.localName === 'slot' && n.assignedNodes().length) return ''; // what fills it is the outer page's text
    if (styleOf(n).display === 'contents') return shownParts(n); // no box of its own: innerText would give hidden text too
    return boxed(n) ? (n.innerText || '').trim() : '';
  }).filter(Boolean).join('\n');
  const outerOf = scope => scope.host || scope.defaultView?.frameElement;
  const nestedText = (e) => allScopes().map(({ scope }) => {
    if (scope === document) return '';
    let within = false;
    for (let at = outerOf(scope); at; at = outerOf(at.getRootNode())) {
      if (isFrame(at) ? !visible(at) : !boxed(at)) return '';
      if (e.contains(at)) within = true;
    }
    return within ? (scope.host ? shownParts(scope) : (scope.body?.innerText || '').trim()) : '';
  }).filter(Boolean).join('\n\n');
  const queryAll = selector => allScopes().flatMap(({ scope }) => [...scope.querySelectorAll(selector)]);
  const activeElement = () => {
    let e = document.activeElement;
    while (e) {
      if (isFrame(e) && !e.contentDocument) return { unavailable: true };
      const nested = e.shadowRoot?.activeElement || (isFrame(e) && e.contentDocument?.activeElement);
      if (!nested) break;
      e = nested;
    }
    return { e };
  };
  const visible = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const view = viewOf(e);
    if (!view || (view !== window && (!view.frameElement || !visible(view.frameElement)))) return false;
    const s = styleOf(e);
    return s.visibility === 'visible' && Number(s.opacity) > 0.05 && (!e.checkVisibility ||
      e.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
  };
  // For a click: laid out, not hidden by CSS, in a shown frame. Opacity is left to the hit test, since
  // toolbars that fade in under the mouse (her report: QQ Mail's Preview, refused by ref as "not
  // visible" though on screen) show once the click's mouse moves there. The hit test still refuses covers.
  const rendered = (e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const view = viewOf(e);
    if (!view || (view !== window && (!view.frameElement || !rendered(view.frameElement)))) return false;
    return styleOf(e).visibility === 'visible' && (!e.checkVisibility || e.checkVisibility({ visibilityProperty: true }));
  };
  const label = (e) => clean(
    e.getAttribute('aria-labelledby')?.split(/\s+/).map(id => e.getRootNode().getElementById(id)?.textContent || '').join(' ').trim() ||
    e.getAttribute('aria-label') ||
    (e.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(e.type) ? e.value : '') ||
    (e.tagName === 'SELECT' ? e.selectedOptions[0]?.text : e.innerText || (e.tagName === 'OPTION' ? e.text : '')) ||
    e.labels?.[0]?.innerText || e.getAttribute('title') || e.getAttribute('alt') || e.getAttribute('placeholder') ||
    e.querySelector('img[alt]')?.alt || e.querySelector('svg title')?.textContent || '');
  const CONTROL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=combobox],[role=textbox],[contenteditable=""],[contenteditable=true]';
  const SEL = CONTROL + ',[onclick],[tabindex]:not([tabindex="-1"])';
  const ownText = e => clean([...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '));
  // A checkbox drawn with divs, no real one inside (her report: QQ Mail's mail list showed none). The
  // outermost small one counts; it is ticked when it or a part of it has a "checked" class.
  const BOXLIKE = '[class*="checkbox" i]:not(input)';
  const small = e => { const r = e.getBoundingClientRect(); return r.width <= 64 && r.height <= 64; };
  const boxLike = (e) => {
    if (!e.matches(BOXLIKE) || e.closest(CONTROL) || !small(e)) return false;
    const outer = e.parentElement?.closest(BOXLIKE);
    return !(outer && small(outer)) && visible(e) && ![...e.querySelectorAll(CONTROL)].some(visible);
  };
  const boxState = (e) => {
    const classes = [e, ...e.querySelectorAll('[class]')].map(x => String(x.getAttribute('class') || '')).join(' ').replace(/un-?checked/gi, '');
    if (/indeterminate|half-?checked|partial/i.test(classes)) return 'mixed';
    return /(^|[\s_-])(is-?)?checked(?![a-z])/i.test(classes) ? 'true' : 'false';
  };
  // What an element without text sits beside (a row's checkbox, an icon), so it can be told apart.
  const nearText = (e) => {
    for (let p = e.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
      const t = clean(p.innerText);
      if (t) return t.length > 60 ? t.slice(0, 60) + '…' : t;
    }
    return '';
  };
  const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
  const emailsIn = s => String(s || '').match(EMAIL) || [];
  const attrEmails = e => [...e.attributes].filter(x => x.name !== 'class' && x.name !== 'style').flatMap(x => emailsIn(x.value));
  const candidates = () => allScopes().flatMap(({ scope }) => [...scope.querySelectorAll(scope.nodeType === Node.DOCUMENT_NODE ? 'body *' : '*')]).filter(e => {
    if (e.matches('option')) return !!e.closest('select') && visible(e.closest('select')) && !e.hidden;
    if (e.matches('label') && !e.control) return false;
    if (e.matches(SEL) || typeof e.onclick === 'function') return visible(e);
    if (boxLike(e)) return true;
    // Delegated menus often use plain list items or spans with a pointer cursor.
    return !e.closest(CONTROL) && (e.matches('[aria-label],[title]') || ownText(e) || e.matches('li')) &&
      visible(e) && styleOf(e).cursor === 'pointer';
  });
  const refOf = (e) => {
    let id = st.ids.get(e);
    if (!id) {
      if (st.n >= a.refRange) { st.base = a.refBase; st.n = 0; }
      id = st.base + ++st.n;
      st.ids.set(e, id);
      st.refs.set(id, new WeakRef(e));
    }
    return id;
  };
  // What a short element holds beyond its shown text: its title, or text it hides (her report: QQ Mail's
  // "To" chip showed only a name; the address came after a click). So a recipient can be checked first.
  const fullOf = (e, shown) => {
    const t = clean(e.getAttribute('title'));
    const lower = clean(shown).toLowerCase();
    if (t && !lower.includes(t.toLowerCase())) return t.slice(0, 200);
    if (lower.length > 80 || e.matches('input,textarea,select')) return '';
    // An address kept in an attribute of it or its parts (data-*, aria-label, a mailto: link).
    const kept = [...new Set([e, ...e.querySelectorAll('*')].slice(0, 40).flatMap(attrEmails))].filter(m => !lower.includes(m.toLowerCase()));
    if (kept.length) return kept.slice(0, 3).join(', ');
    const parts = [], walk = e.ownerDocument.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!n.parentElement?.closest('svg,style,script,noscript,template')) parts.push(n.textContent);
    const all = clean(parts.join(' '));
    return all.length <= 200 && all.toLowerCase() !== lower && !lower.includes(all.toLowerCase()) ? all : '';
  };
  const disabled = e => e.matches(':disabled') || e.control?.matches(':disabled') || !!e.closest('[aria-disabled="true"],[inert],select:disabled');
  const describe = (e) => {
    const tag = e.tagName.toLowerCase();
    const type = tag === 'input' ? (e.type || 'text') : '';
    const drawnBox = !e.getAttribute('role') && e.matches(BOXLIKE) && !e.matches(CONTROL);
    const kind = e.getAttribute('role') || (drawnBox ? 'checkbox' : tag === 'a' ? 'link' : tag === 'input' ? `input:${type}` : tag);
    const parts = [`[${refOf(e)}] ${kind}`];
    const text = label(e);
    if (text) parts.push(JSON.stringify(text.length > 80 ? text.slice(0, 80) + '…' : text));
    else { const near = nearText(e); if (near) parts.push(`near ${JSON.stringify(near)}`); }
    if (drawnBox && e.getAttribute('aria-checked') == null) parts.push(`(checked=${boxState(e)})`);
    const full = fullOf(e, text);
    if (full) parts.push(`full=${JSON.stringify(full)}`);
    if (tag === 'a' && e.href && !/^javascript:/i.test(e.getAttribute('href') || '')) parts.push('→ ' + (e.href.length > 120 ? e.href.slice(0, 120) + '…' : e.href));
    if (['input', 'textarea', 'select'].includes(tag)) {
      if (e.name) parts.push(`name=${e.name}`);
      if (type !== 'password' && e.value) parts.push(`value=${JSON.stringify(String(e.value).slice(0, 40))}`);
      if (['checkbox', 'radio'].includes(type)) parts.push(e.checked ? '(checked)' : '(unchecked)');
    }
    if (disabled(e)) parts.push('(disabled)');
    for (const state of ['selected', 'checked', 'pressed', 'expanded', 'current']) {
      const v = state === 'selected' && tag === 'option' ? String(e.selected) : e.getAttribute('aria-' + state);
      if (v != null) parts.push(`(${state}=${v})`);
    }
    const r = e.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= viewOf(e)?.innerHeight || r.right <= 0 || r.left >= viewOf(e)?.innerWidth) parts.push('(off-screen)');
    const context = allScopes().find(({ scope }) => scope === e.getRootNode())?.context;
    if (context?.length) parts.push('in ' + context.join(' > '));
    return parts.join(' ');
  };
  // The element that scrolls the page: the document, or else the largest scrolling box (apps with a fixed shell).
  const root = document.scrollingElement || document.documentElement;
  const overflow = /^(auto|scroll|overlay)$/;
  const panes = () => [...document.querySelectorAll('body *')].filter(e => {
    if (e === root || !e.clientWidth || !e.clientHeight) return false;
    const v = e.scrollHeight > e.clientHeight + 2, h = e.scrollWidth > e.clientWidth + 2;
    if (!v && !h) return false;
    const s = getComputedStyle(e);
    return (v && overflow.test(s.overflowY) || h && overflow.test(s.overflowX)) && visible(e);
  });
  const scroller = () => {
    if (root.scrollHeight > root.clientHeight + 20) return root;
    return panes().filter(e => e.scrollHeight > e.clientHeight + 2)
      .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || root;
  };
  const scrollInfo = (s = scroller()) => {
    const y = Math.round(s.scrollTop), v = s.clientHeight || innerHeight;
    return { y, height: s.scrollHeight, viewport: v, atTop: y <= 2, atBottom: y + v >= s.scrollHeight - 2,
      x: Math.round(s.scrollLeft), width: s.scrollWidth, viewportWidth: s.clientWidth || innerWidth };
  };
  const byRef = (ref) => {
    const e = st.refs.get(Number(ref))?.deref();
    if (!e?.isConnected) return null;
    let doc = e.ownerDocument;
    while (doc !== document) {
      const frame = doc.defaultView?.frameElement;
      if (!frame?.isConnected || frame.contentDocument !== doc) return null;
      doc = frame.ownerDocument;
    }
    return e;
  };
  // Check the hit inside its root, then at every shadow host or frame boundary.
  // A covered embedded control must not dispatch a click to its cover.
  const hitAt = (e, x, y) => {
    const scope = e.getRootNode();
    const hit = scope.elementFromPoint(x, y);
    if (!hit || (hit !== e && !e.contains(hit))) return null;
    if (scope.host) return hitAt(scope.host, x, y);
    if (scope === document) return { x, y };
    const frame = scope.defaultView?.frameElement;
    if (!frame) return null;
    // Axis-aligned, untranslated frame coordinates only. Fail closed for CSS
    // transforms rather than risking a click on the wrong control.
    for (let at = frame; at; at = at.parentElement || at.getRootNode().host) {
      const s = styleOf(at);
      if ([s.transform, s.rotate, s.scale, s.translate, s.perspective].some(v => v && v !== 'none')) return null;
    }
    const b = frame.getBoundingClientRect(), s = styleOf(frame);
    const sx = b.width / frame.offsetWidth, sy = b.height / frame.offsetHeight;
    return hitAt(frame, b.left + (frame.clientLeft + (parseFloat(s.paddingLeft) || 0) + x) * sx,
      b.top + (frame.clientTop + (parseFloat(s.paddingTop) || 0) + y) * sy);
  };
  const pane = () => {
    if (a.paneRef != null) {
      const e = byRef(a.paneRef);
      return e && (e === root || visible(e)) ? { e } : { error: 'Pane ref is stale or hidden. Inspect again for scrollPanes.' };
    }
    if (a.paneSelector) {
      let list;
      try { list = [...document.querySelectorAll(a.paneSelector)].filter(visible); }
      catch { return { error: 'Invalid pane CSS selector.' }; }
      return list.length === 1 ? { e: list[0] } : { error: `Pane selector matched ${list.length} visible elements; use a unique selector.` };
    }
    return { e: scroller() };
  };
  // Prefer the exact control; never click the middle of a menu for matching a child's text.
  const byText = (t) => {
    const q = clean(t).toLowerCase();
    if (!q) return [];
    const list = candidates().filter(e => e.tagName !== 'OPTION');
    const ownHits = exact => {
      const hits = new Set();
      for (const { scope } of allScopes()) {
        const walker = document.createTreeWalker(scope.body || scope, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          const value = clean(n.textContent).toLowerCase();
          if (el && (exact ? value === q : value.includes(q)) && visible(el)) hits.add(el.closest(CONTROL) || el);
        }
      }
      return [...hits];
    };
    if (a.action !== 'locate' && a.action !== 'file-field') {
      const fields = list.filter(e => e.matches('input,textarea,select,[contenteditable],[role=textbox]'));
      const exact = fields.filter(e => label(e).toLowerCase() === q);
      return exact.length ? exact : fields.filter(e => label(e).toLowerCase().includes(q));
    }
    const exact = list.filter(e => label(e).toLowerCase() === q);
    const hits = exact.length ? exact : ownHits(true);
    const all = [...new Set(hits.length ? hits : [...list.filter(e => label(e).toLowerCase().includes(q)), ...ownHits(false)])];
    return all.flatMap(e => {
      // A composite match exposes its actionable descendants instead of a group hit.
      if (e.matches(CONTROL)) return [e];
      const children = list.filter(o => o !== e && e.contains(o));
      return children.length ? children : [e];
    }).filter((e, i, all) => all.indexOf(e) === i && !all.some(o => o !== e && e.contains(o)));
  };
  const resolve = () => {
    if (a.ref != null && a.ref !== '') {
      const e = byRef(a.ref);
      return e ? { e, count: 1 } : { error: `No element [${a.ref}] on this page any more. Inspect the page again for fresh refs.` };
    }
    let list;
    if (a.selector) {
      try { list = queryAll(a.selector); } catch { return { error: `Not a valid CSS selector: ${a.selector}` }; }
      const shown = list.filter(visible);
      if (shown.length) list = shown;
    } else if (a.text) list = byText(a.text);
    else return { error: 'Give a ref, a text or a selector.' };
    if (a.nth == null && list.length > 1) {
      const action = a.action === 'locate' ? { clicked: null } : a.action === 'file-field' ? { attached: null } : a.action === 'fill' ? { filled: null } : { pressed: null, typed: null };
      return { ...action, matches: list.length, candidates: list.slice(0, 30).map(describe),
        reason: 'Several elements match. No input was sent. Use a ref or nth.' };
    }
    const nth = a.nth ?? 0;
    if (!Number.isInteger(nth) || nth < 0) return { error: 'nth must be a nonnegative integer.' };
    if (!list[nth]) return { error: list.length ? `Only ${list.length} match(es); nth ${nth} is out of range.` : 'Element not found.' };
    return { e: list[nth], count: list.length };
  };

  // The recipients of a message being written (her report: QQ Mail's To chip showed only a name, with
  // no title and nothing hidden). A To, Cc or Bcc label with a field to type in: each recipient's
  // shown text and its address, from the text, the chip's attributes or text it hides. One found
  // nowhere is marked (data-work-recipient) for the page's own data (frameworkAddresses), then null.
  const FIELD = /^(to|cc|bcc|收件人|抄送|密送|抄送人|密送人)\s*[:：]?$/i;
  const NOT_RECIPIENT = /^(to|cc|bcc|收件人|抄送|密送|抄送人|密送人|send individually|分别发送|群发单显|add|添加|\+|[,;，；])\s*[:：]?$/i;
  const EDITABLE = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]),textarea,[contenteditable=""],[contenteditable=true]';
  const fieldKind = s => /^(bcc|密送)/i.test(s) ? 'bcc' : /^(cc|抄送)/i.test(s) ? 'cc' : 'to';
  // A box named for Subject, or for another recipient field than this one.
  const otherField = (e, name) => {
    const own = label(e);
    return /^(subject|主题|主旨)\s*[:：]?$/i.test(own) || (FIELD.test(own) && fieldKind(own) !== fieldKind(name));
  };
  const recipients = () => {
    const out = [], rows = [];
    let mark = 0;
    for (const { scope } of allScopes()) {
      const walker = document.createTreeWalker(scope.body || scope, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const name = clean(n.textContent), label = n.parentElement;
        if (!FIELD.test(name) || !label || !visible(label) || rows.some(r => r.contains(label))) continue;
        const leavesOf = r => [...r.querySelectorAll('*')].filter(e => !e.matches(EDITABLE) && !e.closest(EDITABLE) && e !== label &&
          visible(e) && clean(e.innerText) && ![...e.children].some(c => clean(c.innerText)) && !NOT_RECIPIENT.test(clean(e.innerText)));
        let row = label;
        for (let i = 0; i < 5 && row && !row.querySelector(EDITABLE); i++) row = row.parentElement;
        if (!row?.querySelector(EDITABLE)) continue;
        // QQ Mail takes the To box away once its chip is made and Subject has the focus: the first box
        // above is then another field's, and the row is the smallest part under it that holds a recipient.
        if ([...row.querySelectorAll(EDITABLE)].some(e => otherField(e, name))) {
          const form = row;
          row = label.parentElement;
          while (row && row !== form && !leavesOf(row).length) row = row.parentElement;
          if (!row || row === form) continue;
        }
        if (clean(row.innerText).length > 600) continue;
        rows.push(row);
        const field = name.replace(/\s*[:：]$/, '');
        const list = [];
        for (const leaf of leavesOf(row)) {
          let chip = leaf;
          const shown = clean(leaf.innerText);
          while (chip.parentElement && chip.parentElement !== row && clean(chip.parentElement.innerText) === shown) chip = chip.parentElement;
          const inText = emailsIn(shown);
          const prev = list[list.length - 1];
          // "Name" then "<name@example.com>": one recipient.
          if (inText.length && shown.replace(EMAIL, '').replace(/[<>()\s]/g, '') === '' && prev && !prev.address && !prev.el.contains(chip)) {
            prev.address = inText[0];
            continue;
          }
          const lowered = shown.toLowerCase();
          const kept = [...new Set([...[chip, ...chip.querySelectorAll('*')].slice(0, 40).flatMap(attrEmails), ...emailsIn(chip.textContent)])];
          const address = inText[0] || kept.find(m => m.toLowerCase().split('@')[0] === lowered || lowered.includes(m.toLowerCase())) ||
            (kept.length === 1 ? kept[0] : null);
          list.push({ el: chip, field, shown, address });
        }
        // Typed but not yet made a recipient: what is in the field.
        for (const box of row.querySelectorAll('input,textarea')) {
          for (const part of String(box.value || '').split(/[;,，；]/).map(clean).filter(Boolean)) list.push({ field, shown: part, address: emailsIn(part)[0] || null, typed: true });
        }
        for (const r of list) {
          const entry = { field: r.field, shown: r.shown.slice(0, 120), address: r.address };
          if (r.typed) entry.typed = true;
          else if (!r.address) { entry.probe = String(++mark); r.el.setAttribute('data-work-recipient', entry.probe); }
          out.push(entry);
        }
      }
    }
    return out.slice(0, 50);
  };
  if (a.action === 'unmark') {
    for (const e of queryAll('[data-work-recipient]')) e.removeAttribute('data-work-recipient');
    return { ok: true };
  }

  if (a.action === 'inspect') {
    const found = recipients();
    const inner = document.body ? nestedText(document.body) : '';
    const text = (document.body?.innerText || '') + (inner ? '\n\n' + inner : '');
    const offset = Math.max(0, Number(a.offset) || 0);
    const part = text.slice(offset, offset + a.chunk);
    const all = candidates();
    const from = Math.max(0, Number(a.elementOffset) || 0);
    const next = document.querySelector('link[rel~="next"][href], a[rel~="next"][href]');
    // Shown elements outside the list whose title says more than their text (chips, names, short labels).
    const listed = new Set(all);
    const titled = allScopes().flatMap(({ scope }) => [...scope.querySelectorAll('[title]')])
      .filter(e => !listed.has(e) && !e.closest('svg') && visible(e))
      .map(e => { const shown = clean(e.innerText); const full = shown && shown.length <= 80 && fullOf(e, shown); return full ? `"${shown}" full=${JSON.stringify(full)}` : null; })
      .filter(Boolean).slice(0, 100);
    return {
      title: document.title, url: location.href,
      text: part, textOffset: offset, textLength: text.length,
      nextTextOffset: offset + part.length < text.length ? offset + part.length : null,
      scroll: scrollInfo(),
      scrollPanes: panes().slice(0, 80).map(e => ({ ref: refOf(e), label: label(e).slice(0, 100) || e.id || null,
        role: e.getAttribute('role') || e.tagName.toLowerCase(), ...scrollInfo(e) })),
      nextPageLink: next ? next.href : null,
      ...(titled.length ? { titles: titled } : {}),
      ...(found.length ? { recipients: found } : {}),
      elements: all.slice(from, from + a.elementChunk).map(describe),
      elementOffset: from, elementsTotal: all.length,
      nextElementOffset: from + a.elementChunk < all.length ? from + a.elementChunk : null,
    };
  }
  if (a.action === 'locate') {
    const r = resolve();
    if (!r.e) return r;
    const e = r.e;
    if (e.tagName === 'OPTION') return { error: 'For a native option, use browser_fill on its select with the option label or value.' };
    if (disabled(e)) return { error: 'The element is disabled.' };
    if (!rendered(e)) return { error: 'The element is not visible (hidden, or not laid out). Inspect the page again.' };
    if (!innerWidth || !innerHeight) return { needsViewport: true };
    e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const b = e.getBoundingClientRect();
    const view = viewOf(e);
    const left = Math.max(0, b.left), right = Math.min(view.innerWidth, b.right);
    const top = Math.max(0, b.top), bottom = Math.min(view.innerHeight, b.bottom);
    if (right > left && bottom > top) {
      const y = (top + bottom) / 2;
      // Try the visible center and two alternatives; a sticky edge may cover only one.
      for (const fraction of [0.5, 0.25, 0.75]) {
        const x = left + (right - left) * fraction;
        const point = hitAt(e, x, y);
        if (point) {
          // Listens for the press, so a click that never arrives fails loudly (click).
          globalThis.__workClickHeard = false;
          view.addEventListener('mousedown', () => { globalThis.__workClickHeard = true; }, { capture: true, once: true });
          // box: the part of it in view, like the point from the corner of the whole page's view.
          return { desc: describe(e), count: r.count, ...point, box: [point.x - (x - left), point.y - (y - top), right - left, bottom - top] };
        }
      }
    }
    return { error: 'The element is covered or outside the viewport. Inspect the page or take a screenshot before retrying.' };
  }
  // The file field for browser_upload: the element given, the one its label is for, or the only one in it;
  // with nothing given, the page's only one. It is asked to open its picker, which Work holds back
  // (file-picker.cjs). { button } for anything else: that is clicked.
  if (a.action === 'file-field') {
    const isFile = e => e?.localName === 'input' && e.type === 'file';
    let e;
    if ((a.ref == null || a.ref === '') && !a.selector && !a.text) {
      const all = queryAll('input[type=file]');
      if (!all.length) return { error: 'This page shows no file field. Give the button that asks for the file (ref, text or selector).' };
      if (all.length > 1) return { attached: null, matches: all.length, candidates: all.slice(0, 30).map(describe), reason: 'Several file fields. Nothing was attached. Use a ref, or selector "input[type=file]" with nth.' };
      e = all[0];
    } else {
      const r = resolve();
      if (!r.e) return r;
      const inside = [...r.e.querySelectorAll('input[type=file]')];
      e = isFile(r.e) ? r.e : isFile(r.e.closest('label')?.control) ? r.e.closest('label').control : inside.length === 1 ? inside[0] : null;
      if (!e) return { button: describe(r.e) };
    }
    if (disabled(e)) return { error: 'The file field is disabled.' };
    const desc = describe(e);
    if (a.open) { try { e.showPicker(); } catch { e.click(); } }
    return { field: desc, accept: e.accept || undefined };
  }
  if (a.action === 'fill') {
    const r = resolve();
    if (!r.e) return r;
    const e = r.e;
    const doc = e.ownerDocument, view = viewOf(e);
    if (e.type === 'password') return { error: 'Password fields are not filled by the connector. Ask the user to type it.' };
    if (disabled(e) || e.readOnly) return { error: 'The field is disabled or read-only.' };
    e.scrollIntoView({ block: 'center', behavior: 'instant' });
    e.focus();
    const value = String(a.value ?? '');
    if (e.isContentEditable) {
      doc.getSelection().selectAllChildren(e);
      doc.execCommand('insertText', false, value);
    } else if (e.tagName === 'SELECT') {
      const opt = [...e.options].find((o) => o.value === value) || [...e.options].find((o) => clean(o.text).toLowerCase() === clean(value).toLowerCase());
      if (!opt) return { error: `No option "${value}". Options: ${[...e.options].map((o) => clean(o.text)).slice(0, 30).join(' | ')}` };
      e.value = opt.value;
    } else if ('value' in e) {
      // The prototype's setter, so frameworks that watch the value (React) see the change.
      const proto = e.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(e, value);
    } else return { error: `${describe(e)} is not a text field.` };
    e.dispatchEvent(new view.Event('input', { bubbles: true, composed: true }));
    e.dispatchEvent(new view.Event('change', { bubbles: true }));
    return { filled: describe(e), count: r.count };
  }
  if (a.action === 'scroll') {
    if (!innerWidth || !innerHeight) return { needsViewport: true };
    const p = pane();
    if (p.error) return p;
    const s = p.e, before = scrollInfo(s);
    if (a.ref != null && a.ref !== '') {
      const e = byRef(a.ref);
      if (!e) return { error: `No element [${a.ref}] on this page any more. Inspect the page again for fresh refs.` };
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    } else {
      const pages = 0.85 * Math.max(0.1, Number(a.pages) || 1);
      const step = (s.clientHeight || innerHeight) * pages, across = (s.clientWidth || innerWidth) * pages;
      const dir = a.direction || 'down';
      if (dir === 'top') s.scrollTo({ top: 0, behavior: 'instant' });
      else if (dir === 'bottom') s.scrollTo({ top: s.scrollHeight, behavior: 'instant' });
      else if (dir === 'up') s.scrollBy({ top: -step, behavior: 'instant' });
      else if (dir === 'down') s.scrollBy({ top: step, behavior: 'instant' });
      else if (dir === 'left' || dir === 'right') s.scrollBy({ left: dir === 'left' ? -across : across, behavior: 'instant' });
      else return { error: 'direction is down, up, top, bottom, left or right.' };
    }
    return { before, ref: refOf(s) };
  }
  if (a.action === 'focus') {
    // Keys go to the focused element: this one (found like a click's), or whatever has focus now.
    const r = resolve();
    if (!r.e) return r;
    if (disabled(r.e)) return { error: 'The element is disabled.' };
    if (r.e.type === 'password') return { error: 'Password fields are not typed in by the connector. Ask the user to type it.' };
    r.e.scrollIntoView({ block: 'center', behavior: 'instant' });
    r.e.focus();
    if (activeElement().e !== r.e) return { error: 'The requested element could not receive focus.' };
    return { focused: describe(r.e) };
  }
  if (a.action === 'focused') {
    const { e, unavailable } = activeElement();
    return { unavailable, password: e?.type === 'password', desc: e && e !== e.ownerDocument.body ? describe(e) : null };
  }
  if (a.action === 'has') {
    const matches = e => {
      // A password field reads as empty: matching its text one guess at a time would spell it out.
      const text = clean(e.matches('input,textarea,select') ? (e.type === 'password' ? '' : e.value) : e.innerText);
      const wanted = clean(a.text).toLowerCase();
      return (!a.text || text.toLowerCase().includes(wanted) ||
        (!e.matches('input,textarea,select') && clean(nestedText(e)).toLowerCase().includes(wanted))) &&
        (a.changedFrom == null || (text && text !== clean(a.changedFrom)));
    };
    if (a.selector) {
      try {
        const shown = queryAll(a.selector).filter(visible);
        if (a.changedFrom != null && shown.length > 1) return { error: 'For changedFrom, use a selector that matches a single visible element.' };
        return { found: shown.some(matches) };
      }
      catch { return { error: `Not a valid CSS selector: ${a.selector}` }; }
    }
    return { found: !!document.body && matches(document.body) };
  }
  // A sign-in the page asks for (her ask: say clearly when a profile tab lands on a login page):
  // a shown password field, a one-time code (2FA), or an address that is a sign-in page.
  if (a.action === 'sign-in') {
    const shown = (sel) => { try { return queryAll(sel).filter(visible); } catch { return []; } };
    // A check that a human is here (her report: Cloudflare's "Just a moment..." and its checkbox, the
    // reCAPTCHA demo came back with nothing): a whole-page challenge, or a shown widget. Only the user
    // can do it. Invisible ones (reCAPTCHA v3's badge, size=invisible) are left out.
    const challengePage = /^(just a moment|one more step|attention required|verify you are human|请稍候)/i.test(clean(document.title)) ||
      !!document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running, #challenge-stage, script[src*="/cdn-cgi/challenge-platform/"]');
    const widgets = [
      ['Cloudflare', 'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [data-sitekey][class*="turnstile"]'],
      ['reCAPTCHA', 'iframe[src*="/recaptcha/api2/anchor"], iframe[src*="/recaptcha/enterprise/anchor"], iframe[src*="/recaptcha/api2/bframe"], iframe[title*="recaptcha" i]'],
      ['hCaptcha', 'iframe[src*="hcaptcha.com"], .h-captcha'],
    ].map(([name, sel]) => [name, shown(sel).filter(e => !e.closest('.grecaptcha-badge') && !/[?&#]size=invisible/.test(e.getAttribute('src') || '') && e.getBoundingClientRect().height > 20)])
      .find(([, list]) => list.length);
    if (challengePage || widgets) {
      const what = widgets ? `a ${widgets[0]} check` : 'a security check (the whole page)';
      return { needed: true, kind: 'verification', reason: `The page asks to verify a human is here: ${what}. Only the user can do it.` };
    }
    if (shown('input[type="password"]').length) return { needed: true, kind: 'password', reason: 'The page asks for a password.' };
    const code = shown('input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i], input[name*="totp" i], input[name*="2fa" i], input[id*="2fa" i], input[name*="verification" i][inputmode="numeric"]');
    if (code.length) return { needed: true, kind: 'code', reason: 'The page asks for a verification code (two-step sign-in).' };
    let where = '';
    try { where = location.hostname + location.pathname; } catch {}
    if (/(^|[./-])(log-?in|sign-?in|signon|sso|oauth2?|auth(orize)?|session\/new|accounts?\.[^/]+\/(v\d\/)?(signin|login|servicelogin))([./?#-]|$)/i.test(where)) {
      return { needed: true, kind: 'page', reason: 'The address is a sign-in page.' };
    }
    return { needed: false };
  }
  if (a.action === 'scroll-info' || a.action === 'pane-rect') {
    const p = pane();
    if (p.error) return p;
    if (a.action === 'scroll-info') return scrollInfo(p.e);
    let { left, top, right, bottom } = p.e.getBoundingClientRect();
    for (let e = p.e.parentElement; e; e = e.parentElement) {
      if (e === root || e === document.body) continue;
      const s = getComputedStyle(e), b = e.getBoundingClientRect();
      if (s.overflowX !== 'visible') { left = Math.max(left, b.left); right = Math.min(right, b.right); }
      if (s.overflowY !== 'visible') { top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom); }
    }
    const x = Math.max(0, left), y = Math.max(0, top);
    const width = Math.min(innerWidth, right) - x, height = Math.min(innerHeight, bottom) - y;
    return width > 0 && height > 0 ? { x, y, width, height, viewportWidth: innerWidth, viewportHeight: innerHeight }
      : { error: 'The pane is outside the viewport. Scroll it into view first.' };
  }
  if (a.action === 'quiet') {
    // Resolves once the page has gone 400 ms without changes (at most 4 s).
    return new Promise((done) => {
      let t;
      const finish = () => { ob.disconnect(); clearTimeout(t); clearTimeout(max); done(true); };
      const ob = new MutationObserver(() => { clearTimeout(t); t = setTimeout(finish, 400); });
      ob.observe(document, { subtree: true, childList: true, characterData: true });
      t = setTimeout(finish, 400);
      const max = setTimeout(finish, 4000);
    });
  }
  return { error: 'Unknown page action' };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withTimeout(p, ms, fallback) {
  let timer;
  try { return await Promise.race([p, new Promise(resolve => { timer = setTimeout(resolve, ms, fallback); })]); }
  finally { clearTimeout(timer); }
}

// `gesture`: the page takes it for a press of hers (a file field opens its picker only then).
function inPage(target, args, gesture = false) {
  // Every document gets a distinct numeric range, even after a reload or a tab change.
  const refBase = ++nextRefBase * REF_RANGE;
  const code = `(${pageAgent.toString()})(${JSON.stringify({ chunk: TEXT_CHUNK, elementChunk: ELEMENT_CHUNK, refBase, refRange: REF_RANGE, ...args })})`;
  return target.executeJavaScriptInIsolatedWorld(WORLD, [{ code }], gesture);
}

async function inPageOrThrow(target, args, gesture) {
  const r = await inPage(target, args, gesture);
  if (r && r.error) throw new Error(r.error);
  return r;
}

function untilStopped(target, ms) {
  if (!target.isLoading()) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); target.removeListener('did-stop-loading', done); resolve(); };
    const timer = setTimeout(done, ms);
    target.once('did-stop-loading', done);
  });
}

// Run an action, then wait for what it set off: a page load (up to 15 s), then the page going quiet.
async function settled(target, run) {
  let navigated = false;
  const onNav = (e, url, inPlace, mainFrame) => {
    const d = e && typeof e === 'object' && 'isMainFrame' in e ? e : { isMainFrame: mainFrame, isSameDocument: inPlace };
    if (d.isMainFrame && !d.isSameDocument) navigated = true;
  };
  target.on('did-start-navigation', onNav);
  try {
    const result = await run();
    await sleep(250);
    for (let round = 0; round < 2; round++) {
      if (navigated || target.isLoading()) await untilStopped(target, 15000);
      await withTimeout(inPage(target, { action: 'quiet' }).catch(() => {}), 5000);
      if (!target.isLoading()) break;
    }
    return { result, navigated };
  } finally { target.removeListener('did-start-navigation', onNav); }
}

// After a load: a page that sends itself on (a script's redirect, like a sign-in's "jump" page) is
// followed, so the address returned is where it landed (her report: QQ Mail's open came back on
// login_jump.html). Waits `quiet` ms for a next hop after each load, at most `max` ms in all.
async function arrived(target, { quiet = 1000, max = 12000 } = {}) {
  const until = Date.now() + max;
  let hops = 0;
  while (!target.isDestroyed() && Date.now() < until) {
    const moved = target.isLoading() || await new Promise((resolve) => {
      const onNav = (e, url, inPlace, mainFrame) => {
        const d = e && typeof e === 'object' && 'isMainFrame' in e ? e : { isMainFrame: mainFrame, isSameDocument: inPlace };
        if (d.isMainFrame && !d.isSameDocument) finish(true);
      };
      const finish = (value) => { clearTimeout(timer); target.removeListener('did-start-navigation', onNav); resolve(value); };
      const timer = setTimeout(() => finish(false), Math.min(quiet, Math.max(0, until - Date.now())));
      target.on('did-start-navigation', onNav);
    });
    if (!moved || target.isDestroyed()) break;
    hops++;
    await settled(target, async () => {});
  }
  return hops;
}

const signInState = (target) => withTimeout(inPage(target, { action: 'sign-in' }).catch(() => null), 3000, null);
const pageState = async (target) => {
  const [scroll, signIn] = await Promise.all([withTimeout(inPage(target, { action: 'scroll-info' }).catch(() => null), 5000, null), signInState(target)]);
  // Only when one is asked for: "signIn": { needed, kind (password, code, page), reason }.
  return { url: target.getURL(), title: target.getTitle(), scroll, ...(signIn?.needed ? { signIn } : {}) };
};

function sendInput(target, signal) {
  const connection = target.debugger;
  if (!connection.isAttached()) connection.attach('1.3');
  return (event, params) => {
    signal.throwIfAborted();
    // Marked while it is on its way, so it isn't taken for hers (main.cjs watchUser). A page's dialog can
    // hold the answer up: the mark goes after a second then.
    target.workAgentSending = (target.workAgentSending || 0) + 1;
    let marked = true;
    const done = () => { if (marked) { marked = false; target.workAgentSending--; } };
    setTimeout(done, 1000);
    return connection.sendCommand('Input.' + event, params).finally(done);
  };
}

// `aim(hit)`: shows her where it's about to press (agent-bridge.cjs); true if that took a moment, in
// which the page may have moved: the control is found again.
async function click(page, command, aim) {
  const target = page.content;
  const before = target.getURL();
  const { result: spot, navigated } = await settled(target, () => page.withSurface(async signal => {
    const locate = () => inPageOrThrow(target, { action: 'locate', ref: command.ref, text: command.text, selector: command.selector, nth: command.nth });
    let hit = await locate();
    if (hit.desc && await aim?.(hit)) { signal.throwIfAborted(); hit = await locate(); }
    if (!hit.desc) return hit;
    const send = sendInput(target, signal);
    const point = { x: hit.x, y: hit.y };
    await send('dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await send('dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
    await send('dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
    return hit;
  }));
  // After the surface is given back (a link may move the page meanwhile); a page that navigated
  // has a fresh world, and counts as reached.
  if (spot.desc && !target.isDestroyed() && await target.executeJavaScriptInIsolatedWorld(WORLD, [{ code: 'globalThis.__workClickHeard === false' }]).catch(() => false)) {
    spot.notDelivered = true;
  }
  if (spot.notDelivered) throw new Error(`The click on ${spot.desc} did not reach the page (something held the mouse back). Nothing was clicked.`);
  if (spot.needsViewport) return spot;
  if (!spot.desc) return { ...spot, ...(await pageState(target)) };
  const after = await pageState(target);
  return { clicked: spot.desc, how: 'mouse', matches: spot.count, pageChanged: navigated || after.url !== before, ...after };
}

async function fill(target, command) {
  const r = await inPageOrThrow(target, { action: 'fill', ref: command.ref, text: command.label, selector: command.selector, nth: command.nth, value: command.value });
  return r;
}

// Files given to a page without Windows' file picker (her ask, 2026-12-20): to a file field, to the one a
// button asks with, or dropped on an element. Runs while the page's picker is held back (file-picker.cjs).
async function upload(page, command, aim) {
  const target = page.content, { files } = command;
  const at = { ref: command.ref, text: command.text, selector: command.selector, nth: command.nth };
  const given = at.ref != null || !!at.text || !!at.selector;
  const before = target.getURL();
  const finish = async (into, run) => {
    const { navigated } = await settled(target, run);
    const after = await pageState(target);
    return { attached: files.map(file => path.basename(file)), into, pageChanged: navigated || after.url !== before, ...after,
      note: 'The page has the files. Some pages send them at once, others after a button: check that it shows them.' };
  };
  if (command.drop) {
    if (!given) throw new Error('drop needs the element to drop the files on (ref, text or selector).');
    const spot = await page.withSurface(async signal => {
      const hit = await inPageOrThrow(target, { action: 'locate', ...at });
      if (!hit.desc) return hit;
      const send = sendInput(target, signal), data = { items: [], files, dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop']) await send('dispatchDragEvent', { type, x: hit.x, y: hit.y, data });
      return hit;
    });
    if (spot.needsViewport) return spot;
    if (!spot.desc) { const { clicked: _none, ...rest } = spot; return { attached: null, ...rest }; }
    return finish(spot.desc, async () => {});
  }
  let field = given ? null : filePicker.pending(target), into = 'the field the page asked with';
  if (!field) {
    filePicker.forget(target);
    const found = await inPageOrThrow(target, { action: 'file-field', open: true, ...at }, true);
    if (found.candidates) return found;
    into = found.field;
    if (found.button) {
      const clicked = await click(page, command, aim);
      if (clicked.needsViewport) return clicked;
      if (!clicked.clicked) { const { clicked: _none, ...rest } = clicked; return { attached: null, ...rest }; }
      into = clicked.clicked;
    }
    field = await filePicker.next(target, 3000);
    if (!field) {
      if (found.button) return { attached: null, clicked: into, ...(await pageState(target)), reason: 'It was clicked, but asked for no file. It may have opened a menu or a dialog: inspect the page and give the control that asks for the file, or use drop: true on the area that takes dropped files.' };
      throw new Error('The file field did not take files. Inspect the page, and give the button that asks for the file.');
    }
  }
  if (files.length > 1 && !field.multiple) throw new Error('This field takes one file at a time. Nothing was attached; give it one (no target needed now).');
  filePicker.forget(target);
  return finish(into, () => filePicker.give(target, field, files).catch(() => { throw new Error('The page changed, and that file field is gone. Inspect it and try again.'); }));
}

async function scroll(target, command) {
  if (command.ref != null && (command.paneRef != null || command.paneSelector)) throw new Error('Use a ref to reveal an element or a pane to scroll, not both.');
  const { result } = await settled(target, () => inPageOrThrow(target, { ...command, action: 'scroll' }));
  if (result.needsViewport) return result;
  const after = await inPage(target, { action: 'scroll-info', paneRef: result.ref });
  return { before: result.before, after: after.error ? null : after,
    grew: after.error ? null : after.height > result.before.height || after.width > result.before.width };
}

async function paneRect(target, { paneRef, paneSelector }) {
  const rect = await withTimeout(inPageOrThrow(target, { action: 'pane-rect', paneRef, paneSelector }), 5000, null);
  if (!rect) throw new Error('The page did not report its pane bounds in time.');
  return rect;
}

// Runs in the page's own world, where a framework keeps a chip's data (Vue's __vueParentComponent and
// __vnode, Vue 2's __vue__, React's __reactProps$ and __reactFiber$): for each marked recipient, an
// address kept beside its shown name, or whose name part is the shown text. Only such a match counts,
// never just any address nearby (that might be the sender's). Reads only; returns strings.
function frameworkAddresses() {
  const EMAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
  const KEY = /^(__vue|__vnode|_vnode|__react|__preact|__ng|__svelte)/i;
  const tidy = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const out = {};
  for (const el of document.querySelectorAll('[data-work-recipient]')) {
    const shown = tidy(el.innerText);
    let match = null;
    for (let node = el, up = 0; node && up < 4 && !match; node = node.parentElement, up++) {
      let names;
      try { names = Object.getOwnPropertyNames(node).filter(k => KEY.test(k)); } catch { continue; }
      const queue = [];
      for (const k of names) { try { queue.push([node[k], 0]); } catch { /* a getter that throws */ } }
      const seen = new Set();
      for (let budget = 400; queue.length && budget > 0 && !match; budget--) {
        const [v, depth] = queue.shift();
        if (!v || typeof v !== 'object' || seen.has(v) || v instanceof Node || v === window) continue;
        seen.add(v);
        let keys;
        try { keys = Object.keys(v).slice(0, 60); } catch { continue; }
        const strings = [];
        for (const k of keys) {
          let x;
          try { x = v[k]; } catch { continue; }
          if (typeof x === 'string') { if (x.length < 300) strings.push(x); }
          else if (x && typeof x === 'object' && depth < 5) queue.push([x, depth + 1]);
        }
        const emails = strings.map(s => EMAIL.exec(s)?.[0]).filter(Boolean);
        if (!emails.length || !shown) continue;
        const own = emails.find(m => m.toLowerCase().split('@')[0] === shown);
        match = own || (strings.some(s => tidy(s) === shown && !EMAIL.test(s)) ? emails[0] : null);
      }
    }
    out[el.getAttribute('data-work-recipient')] = match;
  }
  return out;
}

const ADDRESS = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
async function inspect(target, command) {
  const r = await inPage(target, { action: 'inspect', offset: command.offset, elementOffset: command.elementOffset });
  if (!r?.recipients) return r;
  if (r.recipients.some(x => x.probe)) {
    const found = await withTimeout(target.executeJavaScript(`(${frameworkAddresses.toString()})()`).catch(() => null), 3000, null);
    await withTimeout(inPage(target, { action: 'unmark' }).catch(() => null), 3000, null);
    r.recipients = r.recipients.map(({ probe, ...x }) => {
      const m = probe && found && typeof found === 'object' ? found[probe] : null;
      return typeof m === 'string' && ADDRESS.test(m) ? { ...x, address: m } : x;
    });
  }
  const unknown = r.recipients.filter(x => !x.address);
  if (unknown.length) {
    r.recipientsNote = `${unknown.map(x => `"${x.shown}" (${x.field})`).join(', ')}: the page shows only a name and its address could not be read here. Before sending, check who it is: ask the user, or open the recipient's card and inspect again.`;
  }
  return r;
}

function httpUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP(S) URLs are supported.');
  return url.href;
}

async function navigate(target, command) {
  const h = target.navigationHistory;
  if (command.url === 'back' || command.url === 'forward') {
    const can = command.url === 'back' ? h.canGoBack() : h.canGoForward();
    if (!can) throw new Error(`Nothing to go ${command.url} to.`);
    await settled(target, async () => (command.url === 'back' ? h.goBack() : h.goForward()));
    return pageState(target);
  }
  const url = httpUrl(command.url);
  await settled(target, () => target.loadURL(url).catch((e) => { if (e.code !== 'ERR_ABORTED') throw e; }));
  await arrived(target);
  return pageState(target);
}

// Chromium's modifier bits and the standard DOM/Windows codes for named keys.
const MODIFIERS = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const KEYS = {
  backspace: ['Backspace', 8], tab: ['Tab', 9], enter: ['Enter', 13], escape: ['Escape', 27], space: [' ', 32, 'Space'],
  pageup: ['PageUp', 33], pagedown: ['PageDown', 34], end: ['End', 35], home: ['Home', 36],
  arrowleft: ['ArrowLeft', 37], arrowup: ['ArrowUp', 38], arrowright: ['ArrowRight', 39], arrowdown: ['ArrowDown', 40],
  delete: ['Delete', 46],
};
const ALIASES = { return: 'enter', esc: 'escape', del: 'delete', up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright' };
const SHIFTED_DIGITS = ')!@#$%^&*(';
const SYMBOLS = [
  ['`~', 192, 'Backquote'], ['-_', 189, 'Minus'], ['=+', 187, 'Equal'], ['[{', 219, 'BracketLeft'],
  [']}', 221, 'BracketRight'], ['\\|', 220, 'Backslash'], [';:', 186, 'Semicolon'], ["'\"", 222, 'Quote'],
  [',<', 188, 'Comma'], ['.>', 190, 'Period'], ['/?', 191, 'Slash'],
];

function parseKey(spec) {
  const value = spec === ' ' ? 'Space' : String(spec).trim();
  const parts = value === '+' ? ['+'] : value.endsWith('++') ? [...value.slice(0, -2).split('+'), '+'] : value.split('+');
  const last = parts.pop().trim();
  if (!last) throw new Error('Give a key, like "Enter", "Escape", "ArrowDown" or "Control+A".');
  let modifiers = 0;
  for (const part of parts) {
    const modifier = part.trim().toLowerCase();
    if (!Object.hasOwn(MODIFIERS, modifier)) throw new Error(`Unknown modifier "${part}": use Control, Shift, Alt or Meta.`);
    modifiers |= MODIFIERS[modifier];
  }
  const lower = last.toLowerCase();
  const name = Object.hasOwn(ALIASES, lower) ? ALIASES[lower] : lower;
  const shift = (modifiers & MODIFIERS.shift) !== 0;
  let key = last, code = '', windowsVirtualKeyCode = 0;
  if (Object.hasOwn(KEYS, name)) {
    [key, windowsVirtualKeyCode, code = key] = KEYS[name];
  } else if (/^f([1-9]|1[0-2])$/.test(name)) {
    code = key = last.toUpperCase();
    windowsVirtualKeyCode = 111 + Number(name.slice(1));
  } else if (/^[a-z]$/.test(lower)) {
    const upper = last.toUpperCase();
    code = 'Key' + upper;
    windowsVirtualKeyCode = upper.charCodeAt(0);
    key = shift ? upper : lower;
  } else if (last.length === 1 && (/^\d$/.test(last) || SHIFTED_DIGITS.includes(last))) {
    const digit = /^\d$/.test(last) ? last : String(SHIFTED_DIGITS.indexOf(last));
    code = 'Digit' + digit;
    windowsVirtualKeyCode = digit.charCodeAt(0);
    if (shift) key = SHIFTED_DIGITS[Number(digit)];
  } else {
    const symbol = SYMBOLS.find(([chars]) => chars.includes(last) && last.length === 1);
    if (symbol) {
      const [chars, vk, physical] = symbol;
      code = physical;
      windowsVirtualKeyCode = vk;
      if (shift) key = chars[1];
    } else if (Array.from(last).length !== 1) throw new Error(`Unknown key "${last}".`);
  }
  const printable = Array.from(key).length === 1 || key === 'Enter';
  const text = printable && (modifiers & ~MODIFIERS.shift) === 0 ? (key === 'Enter' ? '\r' : key) : '';
  return { key, code, windowsVirtualKeyCode, modifiers, text };
}

// Press a key (with modifiers), or type text, into the focused element or the one given.
async function press(page, command) {
  const target = page.content;
  const keys = command.key ? parseKey(command.key) : null;
  const before = target.getURL();
  const { result, navigated } = await settled(target, () => page.withSurface(async signal => {
    let focused = null;
    if (command.ref != null || command.selector || command.label) {
      const r = await inPageOrThrow(target, { action: 'focus', ref: command.ref, text: command.label, selector: command.selector, nth: command.nth });
      if (!r.focused) return r;
      focused = r.focused;
    } else {
      const f = await inPageOrThrow(target, { action: 'focused' });
      if (f?.unavailable) throw new Error('The focused frame is cross-origin. Choose a control in an accessible document.');
      if (f?.password) throw new Error('The focused field is a password field. Ask the user to type it.');
      focused = f?.desc || null;
    }
    const send = sendInput(target, signal);
    if (command.text) await send('insertText', { text: String(command.text) });
    if (keys) {
      const { text, ...key } = keys;
      await send('dispatchKeyEvent', { ...key, type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text });
      await send('dispatchKeyEvent', { ...key, type: 'keyUp' });
    }
    return { focused };
  }));
  if (result.candidates) return result;
  const after = await pageState(target);
  return { pressed: command.key || null, typed: command.text ? String(command.text).length + ' characters' : null, into: result.focused, pageChanged: navigated || after.url !== before, ...after };
}

// Wait until text (as shown) or an element is on the page, up to `timeout` seconds (default 10, at most 60).
function validateWait(command) {
  if (!command || [command.text, command.selector].some(v => v != null && (typeof v !== 'string' || !v.trim())) ||
      (!command.text && !command.selector)) throw new Error('Give the text or the CSS selector to wait for.');
  if (command.changedFrom != null && (!command.selector || typeof command.changedFrom !== 'string')) throw new Error('changedFrom requires a selector and a previous text value.');
}

async function wait(target, command) {
  validateWait(command);
  const limit = Math.min(60, Math.max(0.5, Number(command.timeout) || 10)) * 1000;
  const start = Date.now(), deadline = start + limit;
  for (;;) {
    if (target.isDestroyed()) return { found: false, reason: 'The tab closed.' };
    const remaining = deadline - Date.now();
    const r = remaining > 0 ? await withTimeout(inPage(target, {
      action: 'has', text: command.text, selector: command.selector, changedFrom: command.changedFrom,
    }).catch(() => null), remaining, null) : null;
    if (r?.error) throw new Error(r.error);
    if (target.isDestroyed()) return { found: false, reason: 'The tab closed.' };
    if (r?.found) return { found: true, after: Math.round((Date.now() - start) / 100) / 10 + ' s', url: target.getURL(), title: target.getTitle() };
    if (Date.now() >= deadline) return { found: false, waited: limit / 1000 + ' s', url: target.getURL(), title: target.getTitle() };
    await sleep(Math.min(300, deadline - Date.now()));
  }
}

module.exports = { inspect, click, fill, upload, scroll, navigate, httpUrl, press, wait, validateWait, paneRect, settled, arrived, pageState };
