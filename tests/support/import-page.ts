// The sample site for Import from URL: served to lakard through its injectable `fetch`, or by a local server for the
// extension. Regular and bold come from the repo's own DM Sans files.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { solidPng } from '../../packages/daemon/src/assets.ts';

export const SITE = 'https://site.example.test';
export const CDN = 'https://cdn.example.test';
const DIR = fileURLToPath(new URL('../fixtures/import-page/', import.meta.url));
const require = createRequire(new URL('../../packages/daemon/package.json', import.meta.url));
const SANS = join(dirname(require.resolve('@fontsource/dm-sans/metadata.json')), 'files');

const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', woff2: 'font/woff2', png: 'image/png' };
const PATHS: Record<string, string> = {
  '/': 'index.html',
  '/site.css': 'site.css',
  '/fonts.css': 'fonts.css',
  '/site.js': 'site.js',
  '/remote.css': 'remote.css',
  '/fonts/variable.woff2': 'fonts/variable.woff2',
  '/fonts/icons.woff2': 'fonts/icons.woff2',
  '/fonts/regular.woff2': join(SANS, 'dm-sans-latin-400-normal.woff2'),
  '/fonts/bold.woff2': join(SANS, 'dm-sans-latin-700-normal.woff2'),
};

/** One file of the site by path; undefined = not found. */
export async function siteFile(path: string): Promise<{ type: string; body: Buffer } | undefined> {
  if (path === '/photo.png') return { type: 'image/png', body: solidPng(80, 80, [15, 118, 110]) };
  const file = PATHS[path];
  if (!file) return undefined;
  return { type: TYPES[file.split('.').pop()!]!, body: await readFile(file.startsWith('/') ? file : join(DIR, file)) };
}
