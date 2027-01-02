// `app.lakar.dev` web client (spec-web-client): static SPA. All paths are routed to index.html by the static
// server (lakar-cloud deploy); fonts/icons from `generated/` (scripts/build-assets.mjs) become publicDir.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/',
  publicDir: 'generated',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 4096 },
  server: { host: '127.0.0.1', port: 7470 },
});
