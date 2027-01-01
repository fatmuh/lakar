#!/usr/bin/env node
// How close is Import from URL to the real page? For each address: read the page as lakard does, photograph it while it is
// still frozen as it was read, import that same reading, photograph the board, and compare the two pictures.
//
//   pnpm build && node scripts/import-fidelity.mjs [--width 1440] [--height 900] [--dark] [--no-scripts] [--out dir] <url…>
//
// Writes <host>-original.png and <host>-import.png, and prints the share of pixels that differ. Site scripts run here
// without Chromium's process sandbox when the host has none, so only measure pages you trust.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, startDaemon } from '../packages/daemon/dist/index.js';
import { FontRegistry } from '../packages/daemon/dist/fonts.js';
import { genericFonts } from '../packages/daemon/dist/paste/generic-fonts.js';
import { ISOLATED_BROWSER_ARGS, capturePage } from '../packages/daemon/dist/paste/page-capture.js';
import { decodePng } from '../packages/daemon/dist/png.js';
import { fetchPageHtml, fetchPublic } from '../packages/daemon/dist/url-fetch.js';
import { CHROMIUM_ARGS } from '../packages/render/dist/index.js';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';

const { values: opt, positionals: urls } = parseArgs({
  allowPositionals: true,
  options: { width: { type: 'string', default: '1440' }, height: { type: 'string', default: '900' }, dark: { type: 'boolean' }, 'no-scripts': { type: 'boolean' }, out: { type: 'string', default: 'import-fidelity' } },
});
if (!urls.length) {
  console.error('usage: node scripts/import-fidelity.mjs [--width 1440] [--height 900] [--dark] [--no-scripts] [--out dir] <url…>');
  process.exit(2);
}
const out = resolve(opt.out);
/** A channel may be this far off before a pixel counts as different (antialiasing, color rounding). */
const SAME = 16;

/** Percent of pixels that differ over the area of the larger picture, and the mean difference (0–100). */
function compare(a, b) {
  const [w, h] = [Math.max(a.width, b.width), Math.max(a.height, b.height)];
  let off = 0;
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x >= a.width || x >= b.width || y >= a.height || y >= b.height) {
        off++;
        sum += 255;
        continue;
      }
      const i = (y * a.width + x) * a.channels;
      const j = (y * b.width + x) * b.channels;
      const d = Math.max(Math.abs(a.pixels[i] - b.pixels[j]), Math.abs(a.pixels[i + 1] - b.pixels[j + 1]), Math.abs(a.pixels[i + 2] - b.pixels[j + 2]));
      if (d > SAME) off++;
      sum += d;
    }
  }
  return { different: (off / (w * h)) * 100, mean: (sum / (w * h) / 255) * 100 };
}

const tmp = await mkdtemp(join(tmpdir(), 'lakar-fidelity-'));
// An empty config, so the user's own settings and files stay out of it.
await writeFile(join(tmp, 'config.toml'), '');
const config = { ...loadConfig({ ...process.env, LAKAR_CONFIG: join(tmp, 'config.toml') }), port: 0, dataDir: join(tmp, 'data') };
let daemon;
let failed = 0;
try {
  await mkdir(out, { recursive: true });
  await bundleEntry('page', tmp);
  const reader = await readFile(join(tmp, 'page-capture.js'), 'utf8');
  daemon = await startDaemon(config);
  process.env.PLAYWRIGHT_BROWSERS_PATH = config.browsersPath;
  const { chromium } = await import('playwright-core');
  const generics = genericFonts(FontRegistry.load());
  const post = async (path, body) => {
    const r = await fetch(daemon.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${path}: ${(await r.text()).slice(0, 300)}`);
    return r;
  };
  for (const [n, url] of urls.entries()) {
    const name = `${new URL(url).hostname}${urls.length > 1 ? `-${n + 1}` : ''}`;
    try {
      const page = await fetchPageHtml(url);
      // A page may be read twice (with and without scripts); only the picture of the kept reading counts.
      const pictures = new Map();
      const payload = await capturePage(() => chromium.launch({ headless: true, args: [...CHROMIUM_ARGS, ...ISOLATED_BROWSER_ARGS] }), { html: page.html, url: page.finalUrl }, {
        width: Number(opt.width),
        height: Number(opt.height),
        colorScheme: opt.dark ? 'dark' : 'light',
        reader,
        fetch: fetchPublic,
        scripts: !opt['no-scripts'],
        generics,
        onRead: async (tab, read) => {
          pictures.set(read, await tab.screenshot({ fullPage: true, animations: 'allow' }));
        },
      });
      const original = pictures.get(payload);
      const slug = `page-${n + 1}`;
      await post('/viewer/docs', { name: slug });
      const doc = await (await fetch(`${daemon.url}/viewer/docs/${slug}`)).json();
      const pasted = (await (await post(`/viewer/docs/${slug}/paste`, { kind: 'capture', content: payload, parentId: doc.data.doc.pages[0].id })).json()).data;
      const shot = Buffer.from(await (await post(`/viewer/docs/${slug}/export`, { boardId: pasted.nodeId, scale: 1 })).arrayBuffer());
      await Promise.all([writeFile(join(out, `${name}-original.png`), original), writeFile(join(out, `${name}-import.png`), shot), writeFile(join(out, `${name}-report.json`), JSON.stringify(pasted.report, null, 2))]);
      const [a, b] = [decodePng(original), decodePng(shot)];
      const d = compare(a, b);
      console.log(`${url}\n  ${d.different.toFixed(2)}% of pixels differ (mean ${d.mean.toFixed(2)}%), ${a.width}×${a.height} → ${b.width}×${b.height}, ${pasted.report.layers} layers, ${pasted.report.components ? `${pasted.report.components.masters} components with ${pasted.report.components.instances} instances, ` : ''}${pasted.report.dropped.length} report lines`);
    } catch (e) {
      failed++;
      console.log(`${url}\n  failed: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    }
  }
  console.log(`Pictures: ${out}`);
} finally {
  await daemon?.close();
  await rm(tmp, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
