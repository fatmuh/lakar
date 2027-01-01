// Web login bundle (AD-C10): second Vite entry (`login.html` → `src/login/main.tsx`), served by api/gateway at
// `/oauth/ui/*` with the `<!--LAKAR_LOGIN_BOOTSTRAP-->` placeholder replaced by the JSON bootstrap. Output `dist-login/`
// (`login.html` is renamed to `index.html`). `tokens.css` fonts (`/fonts/…`, served by lakard on desktop)
// are aliased to Fontsource files so they become hashed assets in `/oauth/ui/assets/`.
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const here = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = 'dist-login';

/** The Fontsource package `files/` folder (same pattern as packages/web/scripts/build-assets.mjs). */
const fontsourceFiles = (id: string) => join(dirname(fileURLToPath(import.meta.resolve(`@fontsource/${id}/unicode.json`))), 'files');

/** `dist-login/login.html` → `dist-login/index.html` (server menyajikan `index.html`). */
function renameHtml(): Plugin {
  return {
    name: 'lakar-login-rename-html',
    apply: 'build',
    writeBundle() {
      const from = join(here, OUT_DIR, 'login.html');
      if (existsSync(from)) renameSync(from, join(here, OUT_DIR, 'index.html'));
    },
  };
}

export default defineConfig({
  // Root = config folder: outDir/publicDir/input resolve here whatever the cwd (the HTML rename uses `here`).
  root: here,
  base: '/oauth/ui/',
  publicDir: 'public',
  plugins: [react(), renameHtml()],
  resolve: {
    alias: [
      { find: /^\/fonts\/inter\/(.*)$/, replacement: `${fontsourceFiles('inter')}/$1` },
      { find: /^\/fonts\/jetbrains-mono\/(.*)$/, replacement: `${fontsourceFiles('jetbrains-mono')}/$1` },
    ],
  },
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: { input: join(here, 'login.html') },
  },
  server: { host: '127.0.0.1' },
});
