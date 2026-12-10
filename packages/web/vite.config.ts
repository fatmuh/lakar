// Web client `app.lakar.dev` (spec-web-client): SPA statis. Semua path diarahkan ke index.html oleh server
// statis (deploy lakar-cloud); font/ikon dari `generated/` (scripts/build-assets.mjs) menjadi publicDir.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/',
  publicDir: 'generated',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 4096 },
  server: { host: '127.0.0.1', port: 7470 },
});
