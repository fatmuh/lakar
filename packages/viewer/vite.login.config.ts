// Bundle login web (AD-C10): entry Vite kedua (`login.html` → `src/login/main.tsx`), disajikan api/gateway di
// `/oauth/ui/*` dengan placeholder `<!--LAKAR_LOGIN_BOOTSTRAP-->` diganti bootstrap JSON. Output `dist-login/`
// (`login.html` diganti nama jadi `index.html`). Font `tokens.css` (`/fonts/…`, disajikan lakard di desktop)
// di-alias ke file Fontsource sehingga ikut jadi aset ber-hash di `/oauth/ui/assets/`.
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const here = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = 'dist-login';

/** Folder `files/` paket Fontsource (pola sama dengan packages/web/scripts/build-assets.mjs). */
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
  // Root = folder config: outDir/publicDir/input resolve di sini apa pun cwd-nya (rename HTML memakai `here`).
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
