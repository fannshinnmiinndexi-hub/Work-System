import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

self.MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

monaco.editor.defineTheme('cw-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editorLineNumber.foreground': '#b8b8b4',
    'editorLineNumber.activeForeground': '#555550',
    'editor.lineHighlightBackground': '#f7f7f5',
    'editor.lineHighlightBorder': '#00000000',
    'editorIndentGuide.background1': '#eeeeec',
    'scrollbarSlider.background': '#c9c9c566',
  },
});

// The source editor in the shared colour theme: its background, cursor and selection.
let currentTheme = 'cw-light';
export function themeEditor(dark, vars) {
  if (vars) {
    // Monaco takes #rrggbb only; the built CSS may shorten colours to #rgb.
    const long = (c) => /^#[0-9a-f]{3}$/i.test(c) ? '#' + [...c.slice(1)].map((x) => x + x).join('') : c;
    const v = (name, alpha = '') => (/^#[0-9a-f]{6}$/i.test(long(vars[name] || '')) ? long(vars[name]) : '#888888') + alpha;
    monaco.editor.defineTheme('cw-theme', {
      base: dark ? 'vs-dark' : 'vs', inherit: true, rules: [],
      colors: {
        'editor.background': v('--bg'), 'editorLineNumber.foreground': v('--faint'), 'editorLineNumber.activeForeground': v('--muted'),
        'editor.lineHighlightBackground': v('--hover'), 'editor.lineHighlightBorder': '#00000000', 'editorCursor.foreground': v('--accent'),
        'editor.selectionBackground': v('--accent', '40'), 'editorIndentGuide.background1': v('--line'), 'scrollbarSlider.background': v('--scroll-thumb', '66'),
        'editorWidget.background': v('--surface'), 'minimap.background': v('--bg'),
      },
    });
    currentTheme = 'cw-theme';
  } else currentTheme = dark ? 'vs-dark' : 'cw-light';
  monaco.editor.setTheme(currentTheme);
}
export const editorTheme = () => currentTheme;

export function languageForPath(p) {
  const ext = (p.split('.').pop() || '').toLowerCase();
  const byExt = {
    md: 'markdown', markdown: 'markdown', js: 'javascript', cjs: 'javascript', mjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript', json: 'json', css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html',
    py: 'python', ps1: 'powershell', psm1: 'powershell', sh: 'shell', bash: 'shell', yml: 'yaml', yaml: 'yaml',
    xml: 'xml', svg: 'xml', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', go: 'go', rs: 'rust', rb: 'ruby',
    php: 'php', sql: 'sql', toml: 'ini', ini: 'ini', bat: 'bat', cmd: 'bat', lua: 'lua', kt: 'kotlin', swift: 'swift',
  };
  return byExt[ext] || 'plaintext';
}

export { monaco };
