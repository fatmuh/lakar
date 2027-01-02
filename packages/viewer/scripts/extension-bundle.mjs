// Bundle one Lakar Capture extension script (`extension/src/<entry>.ts`) into one IIFE file. Used by the builder
// (`build-extension.mjs`) and the tests (`tests/capture-extension.test.ts`).
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SNAPSHOT_FN } from '@lakar/codegen/html-snapshot';
import { build } from 'vite';

export const EXTENSION_DIR = fileURLToPath(new URL('../extension', import.meta.url));

// The extension CSP forbids `eval`, so the snapshot script (a string) is written as a module.
const snapshot = { name: 'lakar-snapshot', resolveId: (id) => (id === 'virtual:snapshot' ? '\0snapshot' : undefined), load: (id) => (id === '\0snapshot' ? `export default ${SNAPSHOT_FN};` : undefined) };

/** @param {'background' | 'content' | 'options' | 'page' | 'record'} entry @param {string} outDir */
export async function bundleEntry(entry, outDir) {
  await build({
    root: EXTENSION_DIR,
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    plugins: [snapshot],
    build: {
      outDir,
      emptyOutDir: false,
      target: 'chrome110',
      sourcemap: false,
      // Users can inspect the extension before installing it; it is small.
      minify: false,
      lib: { entry: join(EXTENSION_DIR, 'src', `${entry}.ts`), formats: ['iife'], name: 'LakarCapture', fileName: () => (entry === 'page' ? 'page-capture.js' : `${entry}.js`) },
    },
  });
}
