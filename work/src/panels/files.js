import { renderMarkdown as mdToHtml, spreadLines, showSourceLines } from '../md.js';
import DOMPurify from 'dompurify';
import { h, icon, iconButton, popupMenu } from '../icons.js';
import { middleClose } from '../tab-close.js';
import { resolvePath } from '../chat/paths.js';

const isMd = (p) => /\.(md|markdown|mdx)$/i.test(p);
const isImg = (p) => /\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(p);
const isPlayable = (p) => /\.(mp4|m4v|webm|ogv|mov|mp3|wav|ogg|oga|opus|m4a|aac|flac)$/i.test(p);
// What the files panel shows in place of text: 'image', 'video', 'audio', 'pdf' or null.
const mediaOf = (p) => (isImg(p) && !/\.svg$/i.test(p) ? 'image' : /\.(mp4|m4v|webm|ogv|mov)$/i.test(p) ? 'video'
  : isPlayable(p) ? 'audio' : /\.pdf$/i.test(p) ? 'pdf' : null);
// Through Work Remote, larger images and PDFs offer Download instead; video and audio stream.
const REMOTE_LIMITS = { image: 25 * 1024 * 1024, pdf: 100 * 1024 * 1024 };
const DRAG_TYPE = 'application/x-work-path';
const hasText = t => t != null && (t.model != null || t.text !== undefined);
const textOf = t => t.model?.getValue() ?? t.text;
const cleanError = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const toFileUrl = (p) => 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/').replace(/^([A-Za-z])%3A/, '$1:');

function fileIcon(name) {
  if (isMd(name)) return 'note';
  if (isImg(name)) return 'image';
  if (isPlayable(name)) return 'play';
  if (/\.json$/i.test(name)) return 'json';
  if (/\.(js|ts|jsx|tsx|py|ps1|sh|css|html|c|cpp|cs|go|rs|java|rb|php|lua)$/i.test(name)) return 'file-code';
  if (/\.(txt|log|csv)$/i.test(name)) return 'file-text';
  return 'file';
}

export class FilesPanel {
  constructor(app) {
    this.app = app;
    this.root = null;
    this.sep = '/';
    this.tabs = []; // {path, name, model, viewState, dirty, mode, binary}
    this.active = null;
    this.expanded = new Set();
    this.selected = null; // the entry in focus; this.selection holds every selected entry
    this.selection = new Set();
    this.anchor = null; // where a Shift+click range starts
    this.clip = null; // { mode: 'copy' | 'cut', paths }
    this.undoStack = []; // { label, run }
    this.allFiles = null;
    this.sidebarVisible = true;
    this.buildHeader();
    this.buildBody();
    window.cw.fs.onTabAction((action, path) => this.tabAction(action, path));
    window.cw.fs.onTreeAction((action, path) => this.treeAction(action, path));
    window.cw.fs.onChanged((type, path) => this.onDiskChange(type, path));
  }

  // ---------- DOM ----------
  buildHeader() {
    this.tabStrip = h('div.ptabs');
    this.headerEl = h('div.phead',
      null,
      iconButton('list', 'Toggle file tree', () => this.toggleSidebar(), { cls: 'sidebar-btn' }),
      this.tabStrip,
      h('div.phead-spacer'),
      iconButton('search', 'Search in files (?)', () => { this.showSidebar(true); this.filter.value = '?'; this.filter.focus(); this.onFilter(); }),
      iconButton('ellipsis', 'More', (_e, b) => this.menu(b)),
      this.maxBtn = iconButton('maximize', 'Maximize panel', () => this.app.toggleMaximize('files')),
      iconButton('x', 'Close panel', () => this.app.closePanelFaded('files')),
    );
  }

  buildBody() {
    this.filter = h('input.filter-input', { placeholder: 'Filter, ? to search in files, or a full path', spellcheck: 'false' });
    this.filter.addEventListener('input', () => this.onFilter());
    this.filter.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { this.filter.value = ''; this.onFilter(); }
      if (e.key === 'Enter') { const first = this.treeEl.querySelector('.tree-row'); first?.click(); }
    });
    this.treeEl = h('div.tree', { tabindex: '0' });
    this.treeEl.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey, key = e.key.toLowerCase();
      const run = (f) => { e.preventDefault(); f(); };
      if (mod && key === 'z') return run(() => this.undo());
      if (mod && key === 'v') return run(() => this.paste(this.selected || this.root));
      if (!this.selected) return;
      if (e.key === 'F2') run(() => this.rename(this.selected));
      else if (e.key === 'Delete') run(() => this.remove(this.targets(this.selected)));
      else if (mod && key === 'c') run(() => this.setClip('copy', this.targets(this.selected)));
      else if (mod && key === 'x') run(() => this.setClip('cut', this.targets(this.selected)));
    });
    // Right-click or drop on the empty part of the tree means the workspace folder.
    this.treeEl.addEventListener('contextmenu', (e) => { if (e.target === this.treeEl && this.root) { e.preventDefault(); this.treeMenu(e, this.root); } });
    this.dropTarget(this.treeEl, () => this.root);
    this.sidebar = h('div.files-sidebar', null,
      h('div.filter-wrap', null, icon('search', 15), this.filter),
      this.treeEl,
    );
    this.crumb = h('div.crumb');
    this.modeBtn = iconButton('code', 'Toggle source / preview', () => this.toggleMode());
    this.preview = h('div.md-preview');
    showSourceLines(this.preview);
    this.editorHost = h('div.editor-host');
    this.sourceLoading = h('div.tree-hint', { role: 'status', text: 'Opening the editor…' });
    this.imageView = h('div.image-view');
    this.empty = h('div.files-empty');
    this.editorArea = h('div.editor-area', null,
      h('div.editor-top', null, this.crumb, h('div.phead-spacer'), this.modeBtn),
      h('div.editor-stack', null, this.preview, this.editorHost, this.sourceLoading, this.imageView, this.empty),
    );
    // Side pane: a second .md shown beside the main one, each taking half. Drag a .md file
    // (from the tree or a tab) onto the right half of the editor to open it here.
    this.sideTitle = h('span.side-title');
    this.sidePreview = h('div.md-preview.side-preview');
    showSourceLines(this.sidePreview);
    this.sidePreview.addEventListener('click', (e) => this.onSideClick(e));
    this.sidePane = h('div.side-pane', { style: 'display:none' },
      h('div.editor-top', null, this.sideTitle, h('div.phead-spacer'), iconButton('x', 'Close side view', () => this.closeSide(), { size: 15 })),
      h('div.editor-stack', null, this.sidePreview),
    );
    this.sideDrop = h('div.side-drop');
    this.editorArea.append(this.sideDrop);
    this.initSideDrop();
    this.splitter = h('div.files-splitter');
    this.bodyEl = h('div.panel-body.files-body', null, this.sidebar, this.splitter, this.editorArea, this.sidePane);
    this.initSplitter();
    this.preview.addEventListener('click', (e) => this.onPreviewClick(e));
    this.installArrowScroll();
    this.renderEmpty();
    this.refreshView();
  }

  ensureEditor() {
    if (!this.editorReady) this.editorReady = import('../monaco.js').then(kit => {
      kit.themeEditor(...(this.sourceTheme || [false]));
      const { monaco } = kit;
      this.editorKit = kit;
      this.editor = monaco.editor.create(this.editorHost, {
        theme: kit.editorTheme(), automaticLayout: true, fontSize: this.sourceFontSize || 13, minimap: { enabled: false },
        fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, "DejaVu Sans Mono", monospace',
        scrollBeyondLastLine: false, wordWrap: 'on', renderLineHighlight: 'line', padding: { top: 12 },
        smoothScrolling: true, scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
      });
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.save());
    }).catch(e => { this.editorReady = null; throw e; });
    return this.editorReady;
  }

  setEditorTheme(dark, vars) {
    this.sourceTheme = [dark, vars];
    this.editorKit?.themeEditor(dark, vars);
  }

  // Up / Down scroll the reading views (Markdown preview, side view, image view) like a web page,
  // also when focus is still on the file tree. Text editors, the terminal and inputs keep their arrows.
  installArrowScroll() {
    const views = [this.preview, this.sidePreview, this.imageView];
    const shown = (el) => el.offsetParent !== null && el.scrollHeight > el.clientHeight;
    for (const el of views) {
      el.addEventListener('pointerdown', () => (this.lastView = el));
      el.addEventListener('pointerenter', () => (this.lastView = el));
    }
    // Motion by speed, not steps: a tap gives a push that eases out (about 100px); holding the key
    // speeds up gently to a steady pace and glides to a stop on release. Time-based, so it is
    // the same on any screen refresh rate, and key repeats don't cause jerks.
    const PUSH = 400, MAX = 900, ACCEL = 1500, EASE = 0.12; // px/s, px/s, px/s², seconds
    const s = (this.arrowScroll = { el: null, v: 0, hold: 0, pos: 0, last: 0, running: false });
    const frame = (t) => {
      const el = s.el, dt = Math.max(0, Math.min(0.05, (t - s.last) / 1000)); // a frame's time can precede the key press
      s.last = t;
      if (!el || !el.isConnected || el.offsetParent === null) { s.running = false; s.v = 0; return; }
      if (Math.abs(el.scrollTop - s.pos) > 2) s.pos = el.scrollTop; // moved by wheel or a link
      if (s.hold) s.v = s.hold * Math.min(MAX, Math.abs(s.v) + ACCEL * dt);
      else s.v *= Math.exp(-dt / EASE);
      const max = el.scrollHeight - el.clientHeight;
      s.pos += s.v * dt;
      if (s.pos <= 0 || s.pos >= max) { s.pos = Math.max(0, Math.min(max, s.pos)); s.v = 0; }
      el.scrollTop = s.pos;
      if (!s.hold && Math.abs(s.v) < 6) { s.running = false; s.v = 0; return; }
      requestAnimationFrame(frame);
    };
    const start = (el, dir) => {
      if (s.el !== el) { s.el = el; s.v = 0; s.pos = el.scrollTop; }
      if (!s.running) s.pos = el.scrollTop;
      s.v = Math.sign(s.v) === dir ? dir * Math.min(MAX, Math.abs(s.v) + PUSH * 0.6) : dir * PUSH;
      s.hold = dir;
      if (!s.running) { s.running = true; s.last = performance.now(); requestAnimationFrame(frame); }
    };
    const release = () => { s.hold = 0; };
    window.addEventListener('keyup', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') release(); });
    window.addEventListener('blur', release);
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      const a = document.activeElement;
      if (a && a.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], .monaco-editor, .xterm, webview')) return;
      const own = views.find((el) => el.contains(a));
      const el = [own, this.lastView, this.preview, this.sidePreview, this.imageView].find((x) => x && shown(x));
      if (!el) return;
      e.preventDefault();
      if (e.repeat && s.hold) return; // already moving at a steady pace
      start(el, e.key === 'ArrowDown' ? 1 : -1);
    });
  }

  // Is a single .md being dragged (a tab, or something from the tree, checked on drop)?
  dragMdPath(e) {
    if (this.draggedTab) return isMd(this.draggedTab.path);
    return e.dataTransfer.types.includes(DRAG_TYPE);
  }

  initSideDrop() {
    const onRight = (e) => { const r = this.editorArea.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
    const hide = () => this.sideDrop.classList.remove('on');
    this.editorArea.addEventListener('dragover', (e) => {
      if (!this.dragMdPath(e) || !onRight(e)) { hide(); return; }
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      this.sideDrop.classList.add('on');
    });
    this.editorArea.addEventListener('dragleave', (e) => { if (!this.editorArea.contains(e.relatedTarget)) hide(); });
    this.editorArea.addEventListener('drop', (e) => {
      hide();
      if (!this.dragMdPath(e) || !onRight(e)) return;
      e.preventDefault(); e.stopPropagation();
      let p = this.draggedTab?.path;
      if (!p) { try { const ps = JSON.parse(e.dataTransfer.getData(DRAG_TYPE)); if (ps.length === 1) p = ps[0]; } catch {} }
      this.draggedTab = null;
      if (!p || !isMd(p)) { this.app.toast('Drop one .md file to read it side by side'); return; }
      this.openSide(p);
    });
  }

  async openSide(p) {
    const t = this.tabs.find((x) => x.path === p && hasText(x));
    let text;
    if (t) text = textOf(t);
    else { try { const r = await window.cw.fs.read(p); if (r.binary) return; text = r.content; } catch (err) { this.app.toast(cleanError(err)); return; } }
    const keep = this.sidePath === p ? this.sidePreview.scrollTop : 0;
    this.sidePath = p;
    const name = p.split(/[\\/]/).pop();
    const dir = p.slice(0, p.length - name.length);
    this.sideTitle.textContent = name; this.sideTitle.title = p;
    const wrap = h('article.md-body', { html: DOMPurify.sanitize(mdToHtml(text)) });
    spreadLines(wrap);
    wrap.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src && !/^(https?:|data:|file:)/i.test(src)) img.src = toFileUrl(dir + decodeURIComponent(src));
    });
    this.sidePreview.replaceChildren(wrap);
    this.sidePane.style.display = '';
    this.sidePreview.scrollTop = keep;
    requestAnimationFrame(() => this.editor?.layout());
  }

  closeSide() {
    this.sidePath = null;
    this.sidePane.style.display = 'none';
    this.sidePreview.replaceChildren();
    requestAnimationFrame(() => this.editor?.layout());
  }

  onSideClick(e) {
    const a = e.target.closest('a'); if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') || '';
    if (/^https?:/i.test(href)) { this.app.openInBrowser(href); return; }
    if (href.startsWith('#')) { const id = decodeURIComponent(href.slice(1)); this.sidePreview.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView(); return; }
    const dir = this.sidePath.slice(0, this.sidePath.length - this.sidePath.split(/[\\/]/).pop().length);
    this.openSide((dir + decodeURIComponent(href.split('#')[0])).replace(/[\\/]+/g, this.sep));
  }

  initSplitter() {
    let startX, startW;
    const move = (e) => { const w = Math.max(140, Math.min(600, startW + e.clientX - startX)); this.sidebar.style.width = w + 'px'; };
    const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    this.splitter.addEventListener('pointerdown', (e) => {
      startX = e.clientX; startW = this.sidebar.offsetWidth; document.body.classList.add('resizing');
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up);
    });
  }

  toggleSidebar() { this.showSidebar(!this.sidebarVisible); }
  // Text zoom (the Aa button): the source editor's font follows it; the reading views use --text-zoom in CSS.
  setTextZoom(factor) {
    this.sourceFontSize = Math.round(13 * factor * 10) / 10;
    this.editor?.updateOptions({ fontSize: this.sourceFontSize });
  }

  // The tree shown or hidden by her (the list button, search, Ctrl+P): Work's choice in Work; in Chat,
  // her choice from then on, until the panel shows again (chatTree).
  showSidebar(v) {
    if (this.app.chatOn) this.chatTreeAuto = false;
    else this.workSidebar = v;
    this.setSidebar(v);
  }

  setSidebar(v) { this.sidebarVisible = v; this.sidebar.style.display = v ? '' : 'none'; this.splitter.style.display = v ? '' : 'none'; }

  // Chat's right side: with a file open the tree starts closed, the file taking the narrow panel;
  // with none, it's there to pick one. Each time the panel shows in Chat (main.js), and as files
  // open and close, until she shows or hides it herself. Work keeps its own (workSidebar).
  chatTree(shown = false) {
    if (!this.app.chatOn) return this.setSidebar(this.workSidebar ?? true);
    if (shown) this.chatTreeAuto = true;
    if (this.chatTreeAuto) this.setSidebar(!this.active);
  }

  menu(anchor) {
    const t = this.active;
    const phone = !!this.app.phoneUI; // the PC's folder, from the phone: no other folder, Explorer or apps of the PC
    popupMenu(anchor, [
      ...(phone ? [] : [{ label: 'Open folder…', icon: 'folder-open', action: () => this.pickFolder() }]),
      { label: 'New file…', icon: 'file-plus', action: () => this.newEntry(false), disabled: !this.root },
      { label: 'New folder…', icon: 'folder-plus', action: () => this.newEntry(true), disabled: !this.root },
      { label: 'Refresh tree', icon: 'refresh', action: () => this.refreshTree(), disabled: !this.root },
      { label: this.undoStack.length ? `Undo ${this.undoStack.at(-1).label}` : 'Undo', icon: 'refresh', hint: 'Ctrl+Z', action: () => this.undo(), disabled: !this.undoStack.length },
      '-',
      { label: 'Save', icon: 'save', hint: 'Ctrl+S', action: () => this.save(), disabled: !t || !t.dirty },
      ...(phone ? [
        { label: 'Download to the phone', icon: 'download', action: () => this.app.phoneUI.download([t.path]), disabled: !t },
        { label: 'Upload from the phone…', icon: 'upload', action: () => this.uploadInto(this.root), disabled: !this.root },
      ] : [{ label: 'Reveal in file manager', icon: 'external', action: () => window.cw.fs.reveal(t?.path || this.root), disabled: !this.root }]),
      { label: 'Open in browser panel', icon: 'globe', action: () => this.app.openInBrowser(toFileUrl(t.path)), disabled: !t },
      // The open file in a MiniBrowser tab; with no file open, MiniBrowser itself (as in the browser
      // menu). MiniBrowser and Dreaming stay out of Work Remote.
      ...(this.app.remote?.mode === 'remote' || this.app.info?.remoteOnly || phone ? [] : [
        t ? { label: 'Open in MiniBrowser', icon: 'app-window', action: () => this.app.browser.nativeCommand('open-mini', { file: t.path }) }
          : { label: 'Open MiniBrowser', icon: 'app-window', action: () => this.app.browser.nativeCommand('open-mini') },
        { label: 'Start Dreaming', icon: 'brain', action: () => window.cw.dreaming.open() },
        // Work as the default app for its file types (Markdown, code…): Windows lets only its own
        // Settings choose, so this opens Work's page there (her ask, 2026-12-05).
        { label: 'Set as default app…', icon: 'external', action: () => window.cw.app.defaultApps() },
      ]),
      '-',
      { label: 'Close all tabs', icon: 'x', action: () => [...this.tabs].forEach((x) => this.closeTab(x)), disabled: !this.tabs.length },
    ]);
  }

  // ---------- workspace ----------
  async pickFolder() {
    const p = await window.cw.fs.pickFolder();
    // Each window belongs to one folder: another folder opens in its own window.
    if (p && this.root) window.cw.app.openWindow(p);
    else if (p) this.openRoot(p);
  }

  async openRoot(p) {
    await window.cw.app.setState({ lastWorkspace: p });
    this.root = p;
    this.sep = p.includes('\\') ? '\\' : '/';
    this.expanded = new Set([p]);
    this.allFiles = null;
    window.cw.fs.watch(p);
    this.app.onWorkspaceChanged(p);
    await this.refreshTree();
    this.renderEmpty();
  }

  rel(p) { return this.root && p.startsWith(this.root) ? p.slice(this.root.length).replace(/^[\\/]/, '') : p; }
  join(...parts) { return parts.join(this.sep).replace(/[\\/]+/g, this.sep); }

  async newEntry(isDir, base = this.selected && this.expanded.has(this.selected) ? this.selected : this.root) {
    const name = await this.app.prompt(isDir ? 'New folder name' : 'New file name', '');
    if (!name) return;
    const full = this.join(base, name);
    try { await window.cw.fs.create(full, isDir); } catch (e) { this.app.toast(cleanError(e)); return; }
    this.pushUndo(isDir ? 'new folder' : 'new file', () => this.trashQuietly([full]));
    this.expanded.add(base);
    this.allFiles = null;
    await this.refreshTree();
    if (!isDir) this.openFile(full);
  }

  // ---------- file operations ----------
  parentOf(p) { return p.slice(0, Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))); }

  async treeAction(action, p) {
    if (action === 'rename') return this.rename(p);
    if (action === 'delete') return this.remove(this.targets(p));
    if (action === 'cut' || action === 'copy') return this.setClip(action, this.targets(p));
    if (action === 'paste') return this.paste(p);
    if (action === 'duplicate') return this.duplicate(this.targets(p));
    if (action === 'undo') return this.undo();
    if (action === 'new-file' || action === 'new-folder') return this.newEntry(action === 'new-folder', await this.folderOf(p));
  }

  async folderOf(p) { const [kind] = await window.cw.fs.kinds([p]); return kind === 'dir' ? p : this.parentOf(p); }

  // The entries an action applies to: the whole selection if p is part of it, else p alone.
  targets(p) { return this.selection.has(p) && this.selection.size > 1 ? [...this.selection] : [p]; }

  // Without the workspace folder itself, and without entries inside another one in the list.
  topLevel(paths) {
    const list = [...new Set(paths)].filter((p) => p && p !== this.root);
    return list.filter((p) => !list.some((q) => q !== p && p.startsWith(q + this.sep)));
  }

  menuInfo(p) { return { count: this.topLevel(this.targets(p)).length, canPaste: !!this.clip?.paths.length, undo: this.undoStack.at(-1)?.label || '' }; }

  // The tree's right-click menu. On the PC in control of another through Work Remote, the native
  // menu would act on this PC, so Work draws its own: the host's file actions, Download and Upload.
  treeMenu(event, p) {
    if (this.app.phoneUI) return this.app.phoneUI.treeMenu(this, { x: event.clientX, y: event.clientY }, p); // on the phone: its own
    const info = this.menuInfo(p);
    if (this.app.remote.mode !== 'remote') return window.cw.fs.contextMenu(p, this.root, info);
    const isRoot = p === this.root;
    const many = info.count > 1 ? ` ${info.count} items` : '';
    const act = (name) => () => this.treeAction(name, p);
    const copy = (text) => () => navigator.clipboard.writeText(text).catch(() => {});
    const entry = isRoot ? [] : [
      { label: `Cut${many}`, hint: 'Ctrl+X', action: act('cut') },
      { label: `Copy${many}`, icon: 'copy', hint: 'Ctrl+C', action: act('copy') },
    ];
    popupMenu({ x: event.clientX, y: event.clientY }, [
      ...(isRoot ? [] : [{ label: `Download${many} to this PC`, icon: 'download', action: () => this.downloadTargets(p) }]),
      { label: 'Upload from this PC…', icon: 'upload', action: () => this.uploadInto(p) },
      '-',
      { label: 'New file…', icon: 'file-plus', action: act('new-file') },
      { label: 'New folder…', icon: 'folder-plus', action: act('new-folder') },
      '-',
      ...entry,
      { label: 'Paste', hint: 'Ctrl+V', action: act('paste'), disabled: !info.canPaste },
      ...(isRoot ? [] : [
        { label: `Duplicate${many}`, action: act('duplicate') },
        '-',
        ...(many ? [] : [{ label: 'Rename…', hint: 'F2', action: act('rename') }]),
        { label: `Delete${many}`, icon: 'trash', hint: 'Delete', action: act('delete') },
      ]),
      { label: info.undo ? `Undo ${info.undo}` : 'Undo', hint: 'Ctrl+Z', action: act('undo'), disabled: !info.undo },
      '-',
      { label: 'Copy path', action: copy(p) },
      { label: 'Copy relative path', action: copy(this.rel(p) || '.') },
    ]);
  }

  // Download to this PC (Work Remote): the files among the entries; folders not yet.
  async downloadTargets(p) {
    const paths = this.topLevel(this.targets(p));
    let kinds;
    try { kinds = await window.cw.fs.kinds(paths); } catch (e) { this.app.toast(cleanError(e)); return; }
    const files = paths.filter((_, i) => kinds[i] === 'file');
    if (files.length < paths.length) this.app.toast(files.length ? 'Folders aren’t downloaded yet; only the files are.' : 'Folders can’t be downloaded yet. Download the files inside.');
    if (files.length) (this.app.phoneUI || this.app.remote).download(files);
  }

  // Upload from this PC (Work Remote): files chosen here go into the folder clicked, or the folder
  // of the file clicked, on the host.
  async uploadInto(p) {
    let folder;
    try { folder = await this.folderOf(p); } catch (e) { this.app.toast(cleanError(e)); return; }
    this.expanded.add(folder);
    await (this.app.phoneUI || this.app.remote).chooseUploads(folder);
    if (this.app.phoneUI) this.refreshTree();
  }

  // An image, video, audio or PDF. On this PC from the disk; on the PC in control of another,
  // from the host through Work Remote (work/electron/remote-preview.cjs), video and audio
  // streamed as they play.
  async showMedia(t, media, ticket) {
    let src = this.app.phoneUI ? this.app.phoneUI.fileUrl(t.path) : toFileUrl(t.path); // on the phone, from the PC (phone.cjs file)
    if (this.app.remote.mode === 'remote') {
      this.imageView.replaceChildren(h('div.tree-hint', { text: 'Loading from the host…' }));
      let size;
      try {
        [{ size }, src] = await Promise.all([window.cw.fs.readPiece(t.path, 0, 0), window.cw.remote.previewUrl(t.path)]);
      } catch (e) {
        if (this.viewTicket === ticket) this.imageView.replaceChildren(this.notShown(t, cleanError(e)));
        return;
      }
      if (this.viewTicket !== ticket) return;
      const limit = REMOTE_LIMITS[media];
      if (limit && size > limit) {
        this.imageView.replaceChildren(this.notShown(t, `${media === 'pdf' ? 'PDFs' : 'Images'} over ${limit / 1024 / 1024} MB aren’t shown through Work Remote.`));
        return;
      }
    }
    const failed = () => { if (this.viewTicket === ticket) this.imageView.replaceChildren(this.notShown(t, `Work can’t show this ${media === 'image' ? 'image' : 'file'}.`)); };
    const el = media === 'image' ? h('img', { src, alt: t.name })
      : media === 'video' ? h('video.media-view', { src, controls: true, preload: 'metadata' })
        : media === 'audio' ? h('audio.media-view', { src, controls: true, preload: 'metadata' })
          : h('iframe.pdf-view', { src, title: t.name });
    if (media !== 'pdf') el.addEventListener('error', failed);
    this.imageView.replaceChildren(el);
  }

  // Where a file can't be shown: on the PC in control, a button to download it instead.
  notShown(t, text) {
    const away = this.app.phoneUI || (this.app.remote.mode === 'remote' ? this.app.remote : null);
    return h('div.not-shown', null, h('div.tree-hint', { text }),
      away ? h('button.btn', { type: 'button', onclick: () => away.download([t.path]) }, icon('download', 15), this.app.phoneUI ? 'Download to the phone' : 'Download to this PC') : null);
  }

  async rename(p) {
    if (!this.root || p === this.root) return;
    const old = p.split(/[\\/]/).pop();
    const dot = old.lastIndexOf('.');
    const name = await this.app.prompt('Rename', old, dot > 0 ? dot : old.length);
    if (!name || name === old) return;
    let to;
    try { to = await window.cw.fs.rename(p, name); } catch (e) { this.app.toast(cleanError(e)); return; }
    this.relocate(p, to);
    this.pushUndo('rename', () => this.moveBack([[p, to]]));
    await this.refreshTree();
  }

  // Deleting goes to the Recycle Bin, so Undo can bring it back; tabs of the deleted files close first.
  async remove(paths) {
    paths = this.topLevel(paths);
    if (!paths.length) return;
    if (!confirm(`Move ${paths.length > 1 ? paths.length + ' items' : paths[0].split(/[\\/]/).pop()} to the Recycle Bin?`)) return;
    for (const p of paths) for (const t of this.tabs.filter((x) => x.path === p || x.path.startsWith(p + this.sep))) if (!this.closeTab(t)) return;
    const done = [];
    for (const p of paths) { try { await window.cw.fs.trash(p); done.push(p); } catch (e) { this.app.toast(cleanError(e)); } }
    if (done.length) this.pushUndo('delete', async () => {
      const back = await window.cw.fs.restore(done);
      if (back.length < done.length) this.app.toast(`${done.length - back.length} item(s) were not found in the Recycle Bin`);
    });
    done.forEach((p) => this.selection.delete(p));
    if (done.includes(this.selected)) this.selected = null;
    this.allFiles = null;
    await this.refreshTree();
  }

  // Move entries of the workspace into a folder, or copy entries there (paste, a drop from Explorer).
  async placeAll(paths, dir, copy) {
    const done = [];
    for (const from of this.topLevel(paths)) {
      let to;
      try { to = await window.cw.fs.place(from, dir, copy); } catch (e) { this.app.toast(cleanError(e)); continue; }
      if (to === from) continue;
      if (!copy) this.relocate(from, to);
      done.push([from, to]);
    }
    if (done.length) this.pushUndo(copy ? 'copy' : 'move', () => (copy ? this.trashQuietly(done.map(([, to]) => to)) : this.moveBack(done)));
    this.expanded.add(dir);
    this.allFiles = null;
    await this.refreshTree();
  }

  setClip(mode, paths) {
    paths = this.topLevel(paths);
    if (!paths.length) return;
    this.clip = { mode, paths };
    this.paintSelection();
    this.app.toast(`${mode === 'cut' ? 'Cut' : 'Copied'} ${paths.length > 1 ? paths.length + ' items' : paths[0].split(/[\\/]/).pop()}`);
  }

  // Paste into the folder, or next to the file, that was clicked. A cut pastes once, like Explorer.
  async paste(target) {
    if (!this.clip?.paths.length || !this.root) return;
    const { mode, paths } = this.clip;
    if (mode === 'cut') this.clip = null;
    await this.placeAll(paths, await this.folderOf(target), mode === 'copy');
  }

  async duplicate(paths) {
    const made = [];
    for (const p of this.topLevel(paths)) {
      try { made.push(await window.cw.fs.place(p, this.parentOf(p), true)); } catch (e) { this.app.toast(cleanError(e)); }
    }
    if (made.length) this.pushUndo('duplicate', () => this.trashQuietly(made));
    this.allFiles = null;
    await this.refreshTree();
  }

  // ---------- undo ----------
  pushUndo(label, run) { this.undoStack.push({ label, run }); if (this.undoStack.length > 50) this.undoStack.shift(); }

  async undo() {
    const last = this.undoStack.pop();
    if (!last) { this.app.toast('Nothing to undo'); return; }
    try { await last.run(); this.app.toast(`Undid ${last.label}`); } catch (e) { this.app.toast(cleanError(e)); }
    this.allFiles = null;
    await this.refreshTree();
  }

  // Undo of a move or rename: each entry goes back to its exact old path, last one first.
  async moveBack(pairs) {
    for (const [from, to] of [...pairs].reverse()) { await window.cw.fs.moveTo(to, from); this.relocate(to, from); }
  }

  // Undo of something created (new file, paste, duplicate): it goes to the Recycle Bin, without asking.
  async trashQuietly(paths) {
    for (const p of paths) {
      for (const t of this.tabs.filter((x) => x.path === p || x.path.startsWith(p + this.sep))) if (!this.closeTab(t)) return;
      await window.cw.fs.trash(p);
      this.selection.delete(p);
    }
  }

  // ---------- selection ----------
  select(p) { this.selection = new Set(p ? [p] : []); this.selected = this.anchor = p; }

  paintSelection() {
    const cut = new Set(this.clip?.mode === 'cut' ? this.clip.paths : []);
    this.treeEl.querySelectorAll('.tree-row[data-path]').forEach((x) => {
      x.classList.toggle('selected', this.selection.has(x.dataset.path));
      x.classList.toggle('cut', cut.has(x.dataset.path));
    });
  }

  // After a rename or move, open tabs, open folders, the selection and a pending cut follow the entry.
  relocate(from, to) {
    if (from === to) return;
    const moved = (x) => (x === from ? to : x.startsWith(from + this.sep) ? to + x.slice(from.length) : null);
    const follow = (x) => moved(x) || x;
    for (const t of this.tabs) { const n = moved(t.path); if (n) this.retarget(t, n); }
    this.expanded = new Set([...this.expanded].map(follow));
    this.selection = new Set([...this.selection].map(follow));
    if (this.selected) this.selected = follow(this.selected);
    if (this.anchor) this.anchor = follow(this.anchor);
    if (this.clip) this.clip.paths = this.clip.paths.map(follow);
    this.allFiles = null;
    this.renderTabs();
    this.refreshView();
  }

  // Drop on a folder, or on a file meaning its folder: a tree entry moves there, and files
  // dragged in from outside Work (Explorer) are copied there. On the PC in control of another
  // through Work Remote those are this PC's files, so they are uploaded to the host's folder.
  dropTarget(el, dirOf) {
    const kind = (e) => (e.dataTransfer.types.includes(DRAG_TYPE) ? 'move' : e.dataTransfer.types.includes('Files') ? 'copy' : null);
    el.addEventListener('dragover', (e) => {
      if (!this.root || !kind(e)) return;
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = kind(e);
      el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
    el.addEventListener('drop', async (e) => {
      el.classList.remove('drop-target');
      if (!this.root || !kind(e)) return;
      e.preventDefault(); e.stopPropagation();
      const dir = dirOf();
      const inner = e.dataTransfer.getData(DRAG_TYPE);
      if (inner) {
        let paths; try { paths = JSON.parse(inner); } catch { paths = [inner]; }
        return this.placeAll(Array.isArray(paths) ? paths : [inner], dir, false);
      }
      const outside = [...e.dataTransfer.files].map((f) => window.cw.fs.pathForFile(f)).filter(Boolean);
      if (!outside.length) return;
      if (this.app.remote.mode === 'remote') {
        this.expanded.add(dir);
        await this.app.remote.upload(outside, dir);
      } else await this.placeAll(outside, dir, true);
    });
  }

  // A renamed file keeps its tab, text and unsaved edits under the new name.
  retarget(t, path) {
    t.path = path;
    t.name = path.split(/[\\/]/).pop();
    if (!t.model) return;
    const value = t.model.getValue(), dirty = t.dirty;
    if (this.active === t && t.mode === 'source') t.viewState = this.editor.saveViewState();
    t.model.dispose();
    this.attachModel(t, value);
    if (dirty) { t.saved = -1; t.dirty = true; }
  }

  // ---------- watching ----------
  // Files changed on disk (by an agent, say) reload in their tabs, and new, removed or renamed
  // entries refresh the tree. Changes come in bursts, so both wait a moment, but never more than
  // a second: while agents keep writing somewhere in the folder, the quiet moment may not come.
  onDiskChange(type, p) {
    if (!p) return;
    if (this.sidePath && p && p.toLowerCase() === this.sidePath.toLowerCase()) setTimeout(() => this.sidePath && this.openSide(this.sidePath), 150);
    (this.changed ||= new Set()).add(p.toLowerCase());
    if (type === 'rename') (this.renamed ||= new Set()).add(p);
    clearTimeout(this.changeTimer);
    this.firstChange ||= Date.now();
    const wait = Math.max(0, Math.min(200, this.firstChange + 1000 - Date.now()));
    this.changeTimer = setTimeout(() => { this.firstChange = 0; this.applyDiskChanges(); }, wait);
  }

  async applyDiskChanges() {
    if (this.applyingDiskChanges) return;
    this.applyingDiskChanges = true;
    try {
      while (this.changed?.size) {
        const { changed, renamed } = this;
        this.changed = new Set(); this.renamed = new Set();
        for (const t of this.tabs) if (hasText(t) && changed.has(t.path.toLowerCase())) await this.reloadFromDisk(t);
        if (!renamed?.size) continue;
        this.allFiles = null;
        if (this.filter.value.startsWith('?')) continue;
        if (this.filter.value || this.treePending) await this.refreshTree();
        else await this.refreshBranches(renamed);
      }
    } finally { this.applyingDiskChanges = false; }
  }

  async reloadFromDisk(t) {
    const path = t.path;
    let r;
    try { r = await window.cw.fs.read(path); } catch { return; }
    if (r.binary || t.path !== path || !this.tabs.includes(t) || r.content === textOf(t)) return;
    // Unsaved edits win: say so once instead of overwriting them.
    if (t.dirty) { if (!t.warned) { t.warned = true; this.app.toast(`${t.name} changed on disk; your unsaved edits are kept`); } return; }
    const shown = this.active === t;
    const scroll = this.preview.scrollTop;
    if (shown && t.model && t.mode === 'source') t.viewState = this.editor.saveViewState();
    t.diskVersion = r.revision;
    this.setCleanText(t, r.content);
    if (!shown) return;
    if (t.mode === 'preview' && isMd(t.path)) { this.renderMarkdown(t); this.preview.scrollTop = scroll; }
    else if (t.viewState) this.editor.restoreViewState(t.viewState);
  }

  // ---------- tree ----------
  async refreshTree() {
    if (!this.root) { this.treeEl.replaceChildren(h('div.tree-empty', null, h('button.btn', { onclick: () => this.pickFolder() }, icon('folder-open', 16), ' Open folder'))); return; }
    if (this.filter.value) return this.onFilter();
    const ticket = this._ft = (this._ft || 0) + 1;
    this.treePending = ticket;
    const rootName = this.root.split(/[\\/]/).filter(Boolean).pop() || this.root;
    const root = this.row({ name: rootName, path: this.root, dir: true }, 0, true);
    try {
      const branch = await this.buildTreeBranch(this.root, 1, () => this._ft === ticket);
      if (this._ft !== ticket) return;
      this.treeEl.replaceChildren(root, branch);
      this.treeEl.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
    } finally { if (this.treePending === ticket) this.treePending = null; }
  }

  async readTreeEntries(dir) {
    try { return await window.cw.fs.readdir(dir); } catch { return []; }
  }

  async buildTreeBranch(dir, depth, current) {
    const branch = h('div.tree-branch', { 'data-tree-dir': dir, 'data-depth': depth });
    await this.updateTreeBranch(branch, current);
    return branch;
  }

  async updateTreeBranch(branch, current) {
    const depth = Number(branch.dataset.depth);
    const entries = await this.readTreeEntries(branch.dataset.treeDir);
    if (!current()) return;
    const old = new Map([...branch.children].map(node => [node.dataset.path, node]));
    const children = [];
    for (const e of entries) {
      let node = old.get(e.path);
      if (!node || node.classList.contains('tree-folder') !== e.dir) {
        const row = this.row(e, depth);
        node = e.dir ? h('div.tree-folder', { 'data-path': e.path }, row) : row;
        if (e.dir && this.expanded.has(e.path)) {
          node.append(await this.buildTreeBranch(e.path, depth + 1, current));
          if (!current()) return;
        }
      }
      children.push(node);
    }
    // Keep unchanged entries (including open subtrees) in place. Reorder only where needed.
    const keep = new Set(children);
    for (const node of old.values()) if (!keep.has(node)) node.remove();
    let next = branch.firstElementChild;
    for (const node of children) {
      if (node !== next) branch.insertBefore(node, next);
      next = node.nextElementSibling;
    }
  }

  async refreshBranches(renamed) {
    const ticket = this._ft, key = p => p.toLowerCase().replace(/[\\/]$/, '');
    const branches = new Map([...this.treeEl.querySelectorAll('[data-tree-dir]')].map(b => [key(b.dataset.treeDir), b]));
    if (!this.root || !branches.has(key(this.root))) return this.refreshTree();
    const dirty = new Set();
    for (const p of renamed) {
      for (const name of [p, this.parentOf(p)]) {
        const branch = branches.get(key(name));
        if (branch) dirty.add(branch);
      }
    }
    // A renamed folder may detach one of these branches; reconcile the parent first.
    for (const branch of [...dirty].sort((a, b) => a.dataset.depth - b.dataset.depth)) {
      const current = () => this._ft === ticket && this.treeEl.contains(branch);
      if (current()) await this.updateTreeBranch(branch, current);
    }
  }

  row(e, depth, isRoot = false, extra) {
    const open = this.expanded.has(e.path);
    const cut = this.clip?.mode === 'cut' && this.clip.paths.includes(e.path);
    const r = h('div.tree-row' + (this.selection.has(e.path) ? '.selected' : '') + (cut ? '.cut' : '') + (isRoot ? '.root' : ''), { title: e.path });
    r.dataset.path = e.path;
    r.style.paddingLeft = 8 + depth * 14 + 'px';
    if (e.dir) r.append(icon(open ? 'chevron-down' : 'chevron-right', 14), icon(open ? 'folder-open' : 'folder', 16));
    else r.append(h('span.chev-gap'), icon(fileIcon(e.name), 16));
    r.append(h('span.tree-name', { text: e.name }));
    if (extra) r.append(extra);
    if (!isRoot) {
      // Dragging moves the entry within the tree; a file dropped outside Work (on Explorer or
      // the desktop) is saved there as a copy.
      r.draggable = true;
      r.addEventListener('dragstart', (event) => {
        // Dragging an unselected entry drags it alone, like Explorer.
        if (!this.selection.has(e.path)) { this.select(e.path); this.paintSelection(); }
        const paths = this.topLevel(this.targets(e.path));
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
        if (!e.dir && paths.length === 1) event.dataTransfer.setData('DownloadURL', `application/octet-stream:${e.name}:${toFileUrl(e.path)}`);
        event.dataTransfer.effectAllowed = 'copyMove';
      });
    }
    this.dropTarget(r, () => (e.dir ? e.path : this.parentOf(e.path)));
    r.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!this.selection.has(e.path)) this.select(e.path);
      this.selected = e.path;
      this.paintSelection();
      this.treeMenu(event, e.path);
    });
    // Click selects and opens; Ctrl+click adds or removes one entry; Shift+click selects a range.
    r.addEventListener('click', async (ev) => {
      if (ev.ctrlKey || ev.metaKey) {
        this.selection.has(e.path) ? this.selection.delete(e.path) : this.selection.add(e.path);
        this.selected = this.anchor = e.path;
        this.paintSelection();
        return;
      }
      if (ev.shiftKey && this.anchor) {
        const rows = [...this.treeEl.querySelectorAll('.tree-row[data-path]')].map((x) => x.dataset.path);
        const a = rows.indexOf(this.anchor), b = rows.indexOf(e.path);
        if (a >= 0 && b >= 0) {
          this.selection = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1));
          this.selected = e.path;
          this.paintSelection();
          return;
        }
      }
      this.select(e.path);
      if (e.dir) { open ? this.expanded.delete(e.path) : this.expanded.add(e.path); await this.refreshTree(); }
      else { this.paintSelection(); this.openFile(e.path, e.line); }
    });
    return r;
  }

  async onFilter() {
    // A whole path in quotes, as Explorer's Copy as path gives it: the quotes go, in the box too, after
    // "?" as well (her ask, 2026-12-10: "E:\…\x.png" becomes E:\…\x.png).
    const quoted = this.filter.value.match(/^(\?\s*)?\s*(["'])((?:[A-Za-z]:[\\/]|\\\\|~[\\/])[^"']*)\2(:\d+(?::\d+)?)?\s*$/);
    if (quoted) this.filter.value = (quoted[1] || '') + quoted[3] + (quoted[4] || '');
    const q = this.filter.value;
    if (!this.root) return;
    if (!q) return this.refreshTree();
    const token = (this._ft = (this._ft || 0) + 1);
    if (q.startsWith('?')) {
      const term = q.slice(1).trim();
      if (!term) { this.treeEl.replaceChildren(h('div.tree-hint', { text: 'Type after “?” to search file contents' })); return; }
      clearTimeout(this._st);
      this._st = setTimeout(async () => {
        this.treeEl.replaceChildren(h('div.tree-hint', { text: 'Searching…' }));
        const res = await window.cw.fs.search(this.root, term);
        if (token !== this._ft) return;
        const frag = document.createDocumentFragment();
        if (!res.length) frag.append(h('div.tree-hint', { text: 'No results' }));
        let last = null;
        for (const m of res) {
          if (m.rel !== last) { last = m.rel; frag.append(h('div.search-file', null, icon(fileIcon(m.rel), 14), h('span', { text: m.rel }))); }
          const row = h('div.tree-row.search-hit', { title: `${m.rel}:${m.line}` }, h('span.hit-line', { text: m.line }), h('span.tree-name', { text: m.text }));
          row.addEventListener('click', () => this.openFile(m.path, m.line));
          row.addEventListener('contextmenu', (event) => { event.preventDefault(); this.select(m.path); this.treeMenu(event, m.path); });
          frag.append(row);
        }
        this.treeEl.replaceChildren(frag);
      }, 250);
      return;
    }
    // A whole path (her ask, 2026-12-10: "use an absolute path to open the file or folder directly"):
    // C:\…, \\server\…, ~\…, maybe in quotes (Explorer's Copy as path), maybe with :line. One row; Enter opens it.
    const whole = /^\s*["']?(?:[A-Za-z]:[\\/]|\\\\|~[\\/])/.test(q) ? resolvePath(q.trim(), this.root, this.app.info?.home) : null;
    if (whole) {
      const kind = (await window.cw.fs.kinds([whole.path]).catch(() => [null]))?.[0];
      if (token !== this._ft) return;
      if (!kind) { this.treeEl.replaceChildren(h('div.tree-hint', { text: 'No file or folder there' })); return; }
      const name = whole.path.split(/[\\/]/).filter(Boolean).pop() || whole.path;
      const row = h('div.tree-row.path-hit', { title: whole.path }, h('span.chev-gap'), icon(kind === 'dir' ? 'folder' : fileIcon(name), 16),
        h('span.tree-name', { text: name }), h('span.tree-dir', { text: whole.path.slice(0, whole.path.length - name.length).replace(/[\\/]$/, '') }));
      row.addEventListener('click', () => this.openWhole(whole, kind));
      this.treeEl.replaceChildren(row, h('div.tree-hint', { text: kind === 'dir' ? 'Enter opens this folder' : 'Enter opens this file' }));
      return;
    }
    if (!this.allFiles) {
      const files = await window.cw.fs.listAll(this.root);
      if (token !== this._ft) return;
      this.allFiles = files;
    }
    if (token !== this._ft) return;
    const ql = q.toLowerCase();
    const hits = this.allFiles.filter((f) => f.toLowerCase().includes(ql)).slice(0, 500);
    const frag = document.createDocumentFragment();
    if (!hits.length) frag.append(h('div.tree-hint', { text: 'No matching files' }));
    for (const rel of hits) {
      const name = rel.split(/[\\/]/).pop();
      const dirPart = rel.slice(0, rel.length - name.length).replace(/[\\/]$/, '');
      frag.append(this.row({ name, path: this.join(this.root, rel), dir: false }, 0, false, dirPart ? h('span.tree-dir', { text: dirPart }) : null));
    }
    this.treeEl.replaceChildren(frag);
  }

  // A whole path from the filter box: a file opens (at its line); a folder in this window's folder
  // opens in the tree, another folder in its own window (as Open folder does).
  async openWhole({ path, line }, kind) {
    const root = this.root || '';
    const low = (p) => p.toLowerCase().replace(/[\\/]+$/, '');
    const inside = root && (low(path) === low(root) || low(path).startsWith(low(root) + this.sep));
    if (kind === 'dir' && !inside) return window.cw.app.openWindow(path);
    const p = inside ? root + path.slice(root.length) : path; // the tree's own spelling
    this.filter.value = '';
    await this.refreshTree();
    if (kind === 'dir') {
      if (low(p) !== low(root)) { this.expanded.add(p); await this.revealInTree(p); }
      return;
    }
    await this.openFile(p, line);
    if (inside) this.revealInTree(p);
  }

  // ---------- tabs / editor ----------
  async openFile(path, line, keep = false) {
    let t = this.tabs.find((x) => x.path === path);
    if (!t) {
      const name = path.split(/[\\/]/).pop();
      const media = mediaOf(path);
      t = { path, name, dirty: false, kept: keep, mode: isMd(path) ? 'preview' : 'source', media, image: media === 'image' };
      if (!media) {
        let r;
        try { r = await window.cw.fs.read(path); }
        catch (e) {
          // Too large to open: the tab still opens, to say so (and, through Work Remote, to download it).
          if (!/File too large/.test(cleanError(e))) { this.app.toast(cleanError(e)); return; }
          r = { binary: true, large: true };
        }
        if (r.binary) { t.binary = true; if (r.large) t.large = true; }
        else { t.text = r.content; t.diskVersion = r.revision; }
      }
      if (!t.kept) {
        const previous = this.tabs.find((item) => !item.kept && !item.dirty);
        if (previous) this.closeTab(previous);
      }
      this.tabs.push(t);
    }
    if (keep) t.kept = true;
    if (line && hasText(t)) t.mode = 'source';
    const ready = this.activate(t);
    this.revealInTree(path);
    await ready;
    if (line && this.shown?.tab === t && this.shown.mode === 'source') {
      this.editor.revealLineInCenter(line); this.editor.setPosition({ lineNumber: line, column: 1 }); this.editor.focus();
    }
  }

  setCleanText(t, content) {
    if (t.model) {
      t.syncing = true;
      t.model.setValue(content);
      t.syncing = false;
      t.saved = t.model.getAlternativeVersionId();
    } else t.text = content;
    t.dirty = false;
    t.warned = false;
  }

  attachModel(t, content) {
    const { monaco, languageForPath } = this.editorKit;
    const uri = monaco.Uri.file(t.path);
    const model = (t.model = monaco.editor.getModel(uri) || monaco.editor.createModel(content, languageForPath(t.path), uri));
    const dirty = t.dirty;
    this.setCleanText(t, content);
    if (dirty) { t.dirty = true; t.saved = -1; }
    delete t.text;
    model.onDidChangeContent(() => {
      if (t.syncing || t.model !== model) return;
      t.dirty = model.getAlternativeVersionId() !== t.saved;
      if (t.dirty) t.kept = true;
      this.renderTabs();
    });
  }

  async tabAction(action, path) {
    const t = this.tabs.find((item) => item.path === path);
    if (!t) return;
    if (action === 'keep') { t.kept = true; this.renderTabs(); return; }
    if (action === 'release') { this.releaseTab(t); return; }
    if (action === 'close') return this.closeTab(t);
    if (action === 'close-others' || action === 'close-right' || action === 'close-all') {
      const index = this.tabs.indexOf(t);
      const targets = this.tabs.filter((item, i) => action === 'close-all' || (action === 'close-others' ? item !== t : i > index));
      for (const item of targets) if (!this.closeTab(item)) break;
      return;
    }
    if (!hasText(t)) return;
    if (action === 'copy-content') {
      try { await navigator.clipboard.writeText(textOf(t)); this.app.toast('File contents copied'); }
      catch (e) { this.app.toast(String(e.message || e)); }
    } else if (action === 'reload') {
      if (t.dirty && !confirm(`Discard unsaved changes and reload ${t.name}?`)) return;
      try {
        const r = await window.cw.fs.read(t.path);
        if (r.binary) throw new Error('File is no longer text');
        if (!this.tabs.includes(t)) return;
        t.diskVersion = r.revision;
        this.setCleanText(t, r.content);
        this.renderTabs(); if (this.active === t) this.refreshView();
      } catch (e) { this.app.toast(String(e.message || e)); }
    } else if (action === 'find') {
      t.mode = 'source'; await this.activate(t);
      if (this.shown?.tab === t && this.shown.mode === 'source') {
        this.editor.focus(); this.editor.getAction('actions.find').run();
      }
    }
  }

  async revealInTree(p) {
    if (!this.root || !p.startsWith(this.root) || this.filter.value) return;
    let changed = false;
    let dir = p.slice(0, p.length - p.split(/[\\/]/).pop().length - 1);
    while (dir.length >= this.root.length) {
      if (!this.expanded.has(dir)) { this.expanded.add(dir); changed = true; }
      const cut = dir.lastIndexOf(this.sep); if (cut <= 0) break; dir = dir.slice(0, cut);
    }
    this.select(p);
    if (changed) await this.refreshTree();
    else this.paintSelection();
    const sel = this.treeEl.querySelector('.tree-row.selected');
    sel?.scrollIntoView({ block: 'center' });
  }

  activate(t) {
    this.active = t;
    if (t) { this.select(t.path); this.paintSelection(); }
    if (this.app.phoneUI) { if (t) this.setSidebar(false); } // on the phone the tree and a file take the screen in turn
    else if (this.app.chatOn) this.chatTree();
    this.renderTabs();
    return this.refreshView();
  }

  closeTab(t) {
    if (t.dirty && !confirm(`${t.name} has unsaved changes. Close anyway?`)) return false;
    const i = this.tabs.indexOf(t);
    this.tabs.splice(i, 1);
    if (t.model) t.model.dispose();
    if (this.active === t) this.activate(this.tabs[i] || this.tabs[i - 1] || null);
    else this.renderTabs();
    return true;
  }

  // Back to the preview, which the next file opened replaces. There is one preview tab, so the one
  // there was closes; a file with unsaved edits stays kept.
  releaseTab(t) {
    if (!t.kept || t.dirty) return;
    const previous = this.tabs.find((item) => item !== t && !item.kept && !item.dirty);
    if (previous) this.closeTab(previous);
    t.kept = false;
    this.renderTabs();
  }

  renderTabs() {
    this.tabStrip.replaceChildren(...this.tabs.map((t) => {
      const el = h('div.ptab' + (t === this.active ? '.active' : '') + (t.dirty ? '.dirty' : '') + (!t.kept ? '.preview' : ''), { title: t.path },
        h('span.ptab-label', { text: t.name }),
        h('span.ptab-dot'),
      );
      const x = iconButton('x', 'Close', () => this.closeTab(t), { size: 15, cls: 'ptab-close' });
      el.append(x);
      el.draggable = true;
      el.addEventListener('dragstart', (e) => {
        e.stopPropagation();
        this.draggedTab = t;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', 'workspace-file-tab');
      });
      el.addEventListener('dragover', (e) => {
        if (!this.draggedTab || this.draggedTab === t) return;
        e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
      });
      el.addEventListener('drop', (e) => {
        if (!this.draggedTab || this.draggedTab === t) return;
        e.preventDefault(); e.stopPropagation();
        const dragged = this.draggedTab;
        const after = e.clientX > el.getBoundingClientRect().left + el.offsetWidth / 2;
        this.tabs.splice(this.tabs.indexOf(dragged), 1);
        this.tabs.splice(this.tabs.indexOf(t) + (after ? 1 : 0), 0, dragged);
        this.draggedTab = null;
        this.renderTabs();
      });
      el.addEventListener('dragend', () => { this.draggedTab = null; });
      el.addEventListener('click', () => this.activate(t));
      // A double-click keeps a preview open; on a kept tab, it makes it the preview again (as in Dreaming).
      el.addEventListener('dblclick', (e) => { if (e.target.closest('.ptab-close')) return; if (t.kept) this.releaseTab(t); else { t.kept = true; this.renderTabs(); } });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); window.cw.fs.tabMenu(t.path, this.root || '', hasText(t), !!t.kept, this.tabs.length, this.tabs.indexOf(t) < this.tabs.length - 1); });
      middleClose(el, () => this.closeTab(t));
      return el;
    }));
    this.tabStrip.querySelector('.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  toggleMode() {
    const t = this.active; if (!hasText(t)) return;
    t.mode = t.mode === 'preview' ? 'source' : 'preview';
    this.renderTabs();
    this.refreshView();
  }

  // Each tab keeps its own place: the preview's scroll and the editor's view state are saved
  // from whatever was on screen before the view changes, and put back when that tab shows again.
  rememberView() {
    const s = this.shown; if (!s) return;
    if (s.mode === 'preview') { if (this.preview.offsetParent) s.tab.previewTop = this.preview.scrollTop; }
    else if (s.mode === 'source' && s.tab.model && this.editor.getModel() === s.tab.model) s.tab.viewState = this.editor.saveViewState();
  }

  async refreshView() {
    const ticket = this.viewTicket = (this.viewTicket || 0) + 1;
    const t = this.active;
    this.rememberView();
    this.shown = null;
    const show = (el) => [this.preview, this.editorHost, this.sourceLoading, this.imageView, this.empty].forEach((x) => (x.style.display = x === el ? '' : 'none'));
    this.crumb.replaceChildren();
    this.modeBtn.style.visibility = hasText(t) && isMd(t.path) ? 'visible' : 'hidden';
    if (!t) { show(this.empty); return; }
    // The breadcrumb starts at the workspace folder, like `current \ handoff.md`.
    const parts = [...(this.root ? [this.root.split(/[\\/]/).pop()] : []), ...this.rel(t.path).split(/[\\/]/)];
    parts.forEach((p, i) => { if (i) this.crumb.append(h('span.crumb-sep', { text: ' \\ ' })); this.crumb.append(h('span.crumb-part' + (i === parts.length - 1 ? '.last' : ''), { text: p })); });
    this.modeBtn.replaceChildren(icon(t.mode === 'preview' ? 'code' : 'eye', 17));
    this.modeBtn.title = t.mode === 'preview' ? 'Show source' : 'Show preview';
    const media = t.media || (t.image ? 'image' : null);
    if (media) { show(this.imageView); this.showMedia(t, media, ticket); return; }
    if (t.binary) { show(this.imageView); this.imageView.replaceChildren(this.notShown(t, t.large ? 'Larger than 20 MB — not shown' : 'Binary file — not shown')); return; }
    if (t.mode === 'preview' && isMd(t.path)) {
      show(this.preview);
      this.renderMarkdown(t);
      this.preview.scrollTop = t.previewTop || 0;
      this.shown = { tab: t, mode: 'preview' };
    } else {
      if (!this.editor) {
        this.sourceLoading.textContent = 'Opening the editor…';
        show(this.sourceLoading);
        try { await this.ensureEditor(); }
        catch (error) {
          if (this.viewTicket === ticket) this.sourceLoading.textContent = 'Could not open the editor: ' + cleanError(error);
          return;
        }
        if (this.viewTicket !== ticket) return;
      }
      if (!t.model) this.attachModel(t, t.text);
      show(this.editorHost);
      this.editor.layout();
      this.editor.setModel(t.model);
      if (t.viewState) this.editor.restoreViewState(t.viewState);
      this.shown = { tab: t, mode: 'source' };
      requestAnimationFrame(() => this.editor.layout());
    }
  }

  renderMarkdown(t) {
    const dir = t.path.slice(0, t.path.length - t.name.length);
    const html = DOMPurify.sanitize(mdToHtml(textOf(t)));
    const wrap = h('article.md-body', { html });
    spreadLines(wrap);
    wrap.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src && !/^(https?:|data:|file:)/i.test(src)) img.src = toFileUrl(dir + decodeURIComponent(src));
    });
    const rail = h('nav.md-rail');
    this.preview.replaceChildren(rail, wrap);
    this.buildOutline(rail, wrap);
    this.linkPaths(t, wrap, dir);
  }

  // Outline rail: one dash per heading at the left, the current section in blue; click to jump.
  // Hovering the rail opens the outline as a list of the headings.
  buildOutline(rail, wrap) {
    const heads = [...wrap.querySelectorAll('h1, h2, h3')];
    if (heads.length < 2) return;
    const jump = (hd) => () => hd.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const dashes = heads.map((hd) => {
      const d = h('div.md-dash.l' + hd.tagName[1]);
      d.addEventListener('click', jump(hd));
      return d;
    });
    const items = heads.map((hd) => {
      const it = h('div.md-outline-item.l' + hd.tagName[1], null, h('span.md-outline-dash'), h('span.md-outline-text', { text: hd.textContent }));
      it.addEventListener('click', jump(hd));
      return it;
    });
    rail.append(h('div.md-rail-inner', null, ...dashes), h('div.md-outline', null, ...items));
    // The rail hides when the text column has no room left of it, so it never covers words.
    const fit = () => {
      const start = this.preview.getBoundingClientRect().left + parseFloat(getComputedStyle(this.preview).paddingLeft);
      rail.classList.toggle('no-room', wrap.getBoundingClientRect().left - start < 52);
    };
    this.railObserver?.disconnect();
    this.railObserver = new ResizeObserver(fit);
    this.railObserver.observe(this.preview);
    const spy = () => {
      const top = this.preview.getBoundingClientRect().top + 80;
      let i = 0;
      heads.forEach((hd, k) => { if (hd.getBoundingClientRect().top <= top) i = k; });
      dashes.forEach((d, k) => d.classList.toggle('on', k === i));
      items.forEach((it, k) => it.classList.toggle('on', k === i));
    };
    this.preview.onscroll = spy;
    spy();
  }

  // Inline code that names a real file or folder becomes a link. Paths are tried from the file's
  // folder and then from each folder above it, since notes often write paths from a project root.
  async linkPaths(t, wrap, dir) {
    const looksLikePath = (s) => !/\s/.test(s) && (/[\\/]/.test(s) || /\.[A-Za-z0-9]{1,8}$/.test(s)) && !/^[a-z]+:/i.test(s);
    const codes = [...wrap.querySelectorAll('code')].filter((c) => !c.closest('pre') && looksLikePath(c.textContent.trim()));
    if (!codes.length) return;
    const bases = [];
    for (let d = dir.replace(/[\\/]+$/, ''); d && bases.length < 6; d = d.slice(0, Math.max(d.lastIndexOf('\\'), d.lastIndexOf('/')))) {
      bases.push(d);
      if (!/[\\/]/.test(d)) break;
    }
    const norm = (p) => p.replace(/[\\/]+/g, this.sep).replace(/[\\/]$/, '');
    const tries = codes.map((c) => bases.map((b) => norm(b + this.sep + c.textContent.trim())));
    const kinds = await window.cw.fs.kinds(tries.flat());
    if (this.active !== t) return;
    codes.forEach((c, i) => {
      const j = tries[i].findIndex((_, k) => kinds[i * bases.length + k]);
      if (j < 0) return;
      const p = tries[i][j];
      c.replaceWith(h('a.md-path', { 'data-path': p, 'data-kind': kinds[i * bases.length + j], title: p, text: c.textContent }));
    });
  }

  onPreviewClick(e) {
    const a = e.target.closest('a'); if (!a) return;
    e.preventDefault();
    if (a.dataset.path) { if (a.dataset.kind === 'dir') this.revealInTree(a.dataset.path); else this.openFile(a.dataset.path); return; }
    const href = a.getAttribute('href') || '';
    if (/^https?:/i.test(href)) { this.app.openInBrowser(href); return; }
    if (href.startsWith('#')) { const id = decodeURIComponent(href.slice(1)); this.preview.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView(); return; }
    const t = this.active; if (!t) return;
    const dir = t.path.slice(0, t.path.length - t.name.length);
    const target = (dir + decodeURIComponent(href.split('#')[0])).replace(/[\\/]+/g, this.sep);
    this.openFile(target);
  }

  save() { return this.saveTab(this.active); }

  async compareDraft(t, disk, draft) {
    await this.ensureEditor();
    const { monaco } = this.editorKit;
    const host = h('div.conflict-diff');
    const close = h('button.btn', { text: 'Back' });
    const dialog = h('dialog.conflict-dialog', { 'aria-label': 'Compare changes' },
      h('div.prompt-title', { text: t.name + ' — On disk ↔ Your draft' }), host, close);
    document.body.append(dialog);
    const left = monaco.editor.createModel(disk, 'plaintext'), right = monaco.editor.createModel(draft, 'plaintext');
    const diff = monaco.editor.createDiffEditor(host, { readOnly: true, automaticLayout: true, minimap: { enabled: false } });
    try {
      diff.setModel({ original: left, modified: right });
      close.onclick = () => dialog.close();
      const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      dialog.showModal(); close.focus(); await closed;
    } finally { diff.dispose(); left.dispose(); right.dispose(); dialog.remove(); }
  }

  async writeDraft(t, file, content) {
    let expected = t.diskVersion;
    for (;;) {
      const result = await window.cw.fs.write(file, content, expected);
      if (!result.conflict) { t.diskVersion = result.revision; return true; }
      const disk = result.conflict;
      const buttons = ['Cancel', 'Overwrite', 'Save a copy'];
      if (!disk.binary && !disk.missing) buttons.push('Compare');
      const index = await this.app.choose({ title: 'File changed on disk', text: file,
        detail: disk.missing ? 'The file was deleted. Overwrite recreates it.' : 'Saving would replace changes made outside Work.', buttons });
      if (buttons[index] === 'Compare') { await this.compareDraft(t, disk.content, content); continue; }
      if (buttons[index] === 'Overwrite') { expected = disk.revision; continue; }
      if (buttons[index] === 'Save a copy') {
        const saved = await window.cw.fs.saveCopy(file, content);
        if (saved) this.app.toast('Saved copy: ' + saved);
      }
      return false; // Cancel and Save a copy both leave the original draft open.
    }
  }

  async saveTab(t) {
    if (!hasText(t) || (!t.dirty && !t.saving)) return true;
    const file = t.path, content = textOf(t);
    const model = t.model, version = model?.getAlternativeVersionId();
    if (t.saving && t.savingVersion === version) return t.saving.catch(() => false);
    t.savingVersion = version;
    const write = (t.saving || Promise.resolve()).catch(() => {}).then(async () => {
      if (this.app.remote.mode === 'remote') await this.app.remoteWorkspace.flush();
      return this.writeDraft(t, file, content);
    });
    t.saving = write;
    try {
      if (!await write) return false;
      if (model && t.model === model) {
        t.saved = version;
        t.dirty = model.getAlternativeVersionId() !== version;
      }
      t.warned = false;
      this.renderTabs();
      this.app.toast(`Saved ${t.name}`);
      return true;
    } catch (e) {
      this.app.toast('Save failed: ' + (e.message || e));
      return false;
    } finally {
      if (t.saving === write) delete t.saving;
    }
  }

  renderEmpty() {
    this.empty.replaceChildren(
      h('div.empty-card', null,
        icon('folder-open', 34, 1.2),
        h('h2', { text: this.root ? 'No file open' : 'Open a workspace folder' }),
        h('p', { text: this.root ? 'Pick a file from the tree, or type in the filter box. Prefix with ? to search contents.' : 'Everything stays on this computer. The terminal starts in the folder you pick.' }),
        this.root ? null : h('button.btn.primary', { onclick: () => this.pickFolder() }, icon('folder-open', 16), ' Open folder…'),
      ),
    );
    if (!this.root) this.refreshTree();
  }
}
