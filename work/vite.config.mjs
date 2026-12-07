import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

export default defineConfig({
  plugins: [{
    name: 'development-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace("default-src 'self'", "connect-src 'self' ws://127.0.0.1:5173; default-src 'self'");
    },
  }],
  base: './',
  root: fileURLToPath(new URL('.', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../.cache/vite/work', import.meta.url)),
  // The repository and node_modules, wherever it really is: a second worktree links to the main folder's.
  server: { fs: { allow: [fileURLToPath(new URL('..', import.meta.url)), realpathSync(fileURLToPath(new URL('../node_modules', import.meta.url)))] } },
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 8000,
    target: 'chrome120',
  },
  worker: { format: 'es' },
});
