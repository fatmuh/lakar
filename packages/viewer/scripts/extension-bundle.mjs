// Bundel satu skrip ekstensi Lakar Capture (`extension/src/<entry>.ts`) menjadi satu file IIFE. Dipakai pembangun
// (`build-extension.mjs`) dan tes (`tests/capture-extension.test.ts`).
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SNAPSHOT_FN } from '@lakar/codegen/html-snapshot';
import { build } from 'vite';

export const EXTENSION_DIR = fileURLToPath(new URL('../extension', import.meta.url));

// CSP ekstensi melarang `eval`, jadi skrip snapshot (string) ditulis sebagai modul.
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
      // Ekstensi bisa diperiksa pengguna sebelum dipasang; ukurannya kecil.
      minify: false,
      lib: { entry: join(EXTENSION_DIR, 'src', `${entry}.ts`), formats: ['iife'], name: 'LakarCapture', fileName: () => (entry === 'page' ? 'page-capture.js' : `${entry}.js`) },
    },
  });
}
