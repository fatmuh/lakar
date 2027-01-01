// Viewer component/DOM tests (spec-viewer-dom-harness): only `src/**/*.dom.test.tsx`, in jsdom, with global stubs from
// src/test/setup.ts. Pure viewer logic tests (`*.test.ts`) stay in the root `node` project.
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    name: 'viewer-dom',
    include: ['src/**/*.dom.test.tsx'],
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
