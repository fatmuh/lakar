// Bangun ekstensi Lakar Capture (`extension/`) → `dist/capture-extension/` (Load unpacked) dan `dist/lakar-capture.zip`
// (diunduh dari aplikasi di `/viewer/lakar-capture.zip`). Dijalankan sesudah `vite build`, yang mengosongkan `dist`.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOTION_CLOCK } from '@lakar/codegen/capture-motion/clock';
import { zipFiles } from '../src/zip.ts';
import { EXTENSION_DIR as src, bundleEntry } from './extension-bundle.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'dist', 'capture-extension');

mkdirSync(out, { recursive: true });
for (const entry of ['background', 'content', 'options', 'record']) await bundleEntry(entry, out);
// Runs in the page's own world, so it is a file of its own (the extension's CSP forbids `eval`).
writeFileSync(join(out, 'clock.js'), MOTION_CLOCK);
for (const f of ['manifest.json', 'options.css', 'icons']) cpSync(join(src, f), join(out, f), { recursive: true });
// Gambar yang sama dengan dialog pemasangan di aplikasi; ditanam supaya mengikuti warna terang/gelap halaman.
writeFileSync(join(out, 'options.html'), readFileSync(join(src, 'options.html'), 'utf8').replace('<!-- art.svg -->', () => readFileSync(join(src, 'art.svg'), 'utf8')));
const inter = dirname(createRequire(import.meta.url).resolve('@fontsource/inter/package.json'));
for (const w of [400, 500, 600]) cpSync(join(inter, 'files', `inter-latin-${w}-normal.woff2`), join(out, 'fonts', `inter-latin-${w}-normal.woff2`));
// Pembaca halaman untuk Import from URL (bukan bagian ekstensi) → `dist/page-capture.js`.
await bundleEntry('page', join(root, 'dist'));

const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name)).sort();
writeFileSync(join(root, 'dist', 'lakar-capture.zip'), zipFiles(files.map((f) => ({ path: `lakar-capture/${relative(out, f).replaceAll('\\', '/')}`, contents: new Uint8Array(readFileSync(f)) }))));
console.log(`lakar-capture.zip: ${files.length} berkas`);
