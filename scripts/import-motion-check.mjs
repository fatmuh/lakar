#!/usr/bin/env node
// How close does an imported board move to the real page? For each address: play and read the page as lakard does, import
// that recording, play the board, and compare where its layers are with where the page's elements were.
//
//   pnpm build && node scripts/import-motion-check.mjs [--width 1440] [--height 900] [--no-scripts] [--json file] <url or file.html…>
//
// Prints the mean and the worst error for each kind of motion (load, inView, scroll, hover, pointer; `~` = approximated),
// and which layers are further off than their label says: 3 px and 0.05 opacity when exact, 12 px or 5% when approximated. Site scripts run here
// without Chromium's process sandbox when the host has none, so only measure pages you trust.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from '../packages/daemon/dist/index.js';
import { CHROMIUM_ARGS } from '../packages/render/dist/index.js';
import { FontRegistry } from '../packages/daemon/dist/fonts.js';
import { genericFonts } from '../packages/daemon/dist/paste/generic-fonts.js';
import { fetchPageHtml, fetchPublic } from '../packages/daemon/dist/url-fetch.js';
import { bundles, compareMotion, recordPage } from './lib/motion-check.mjs';

const { values: opt, positionals: pages } = parseArgs({
  allowPositionals: true,
  options: { width: { type: 'string', default: '1440' }, height: { type: 'string', default: '900' }, 'no-scripts': { type: 'boolean' }, json: { type: 'string' }, details: { type: 'boolean' } },
});
if (!pages.length) {
  console.error('usage: node scripts/import-motion-check.mjs [--width 1440] [--height 900] [--no-scripts] [--details] [--json file] <url or file.html…>');
  process.exit(2);
}
const size = { width: Number(opt.width), height: Number(opt.height) };
const tmp = await mkdtemp(join(tmpdir(), 'lakar-motion-check-'));
const results = [];
let failed = 0;
try {
  await writeFile(join(tmp, 'config.toml'), '');
  process.env.PLAYWRIGHT_BROWSERS_PATH = loadConfig({ ...process.env, LAKAR_CONFIG: join(tmp, 'config.toml') }).browsersPath;
  const { chromium } = await import('playwright-core');
  const { reader, player } = await bundles();
  const registry = FontRegistry.load();
  const generics = genericFonts(registry);
  for (const at of pages) {
    const started = Date.now();
    let browser;
    try {
      const local = !/^https?:/.test(at);
      const page = local ? { html: await readFile(at, 'utf8'), url: 'https://motion.example.test/' } : await fetchPageHtml(at).then((p) => ({ html: p.html, url: p.finalUrl }));
      const fetch = local ? async () => { throw new Error('a local page has no files'); } : fetchPublic;
      const r = await recordPage({ chromium, page, fetch, reader, scripts: !opt['no-scripts'], ...size, generics, fonts: (family) => registry.entry(family) });
      browser = await chromium.launch({ args: [...CHROMIUM_ARGS] });
      const c = await compareMotion(browser, r, player, { ...size, registry });
      const { motion, live } = r.imported.report;
      console.log(`\n${at}  (played in ${(r.ms.play / 1000).toFixed(0)} s, ${((Date.now() - started) / 1000).toFixed(0)} s in all)`);
      console.log(`  ${motion.exact} exact, ${motion.approximated} approximated, ${motion.skipped.reduce((n, s) => n + s.count, 0)} skipped, ${live.length} live drawings`);
      console.log('  kind      layers samples  mean px  worst px  mean opacity  worst opacity  over the limit');
      for (const [kind, k] of Object.entries(c.kinds)) console.log(`  ${kind.padEnd(9)} ${String(k.layers).padStart(6)} ${String(k.samples).padStart(7)} ${k.meanPx.toFixed(2).padStart(8)} ${k.maxPx.toFixed(2).padStart(9)} ${k.meanOpacity.toFixed(3).padStart(13)} ${k.maxOpacity.toFixed(3).padStart(14)} ${String(k.over).padStart(15)}`);
      console.log(`  ${c.wrong.length} layers are further off than their label says`);
      if (opt.details) for (const w of c.wrong) console.log(`  wrong ${JSON.stringify(w)}`);
      if (opt.details) for (const s of c.sizes) console.log(`  width ${s.page} on the page, ${s.board} on the board: ${s.name ?? s.ref}`);
      if (c.moved.length) console.log(`  ${c.moved.length} layers rest more than 12 px from their place on the page`);
      if (opt.details) for (const m of c.moved) console.log(`  place ${m.by.join(' ')} px: ${m.name ?? m.ref}`);
      if (c.waiting.length) console.log(`  ${c.waiting.length} reveals never began`);
      if (c.missed.length) console.log(`  ${c.missed.length} moving elements have no animation`);
      if (opt.details) for (const m of c.missed) console.log(`  still ${m.kind} ${m.name ?? m.ref}`);
      for (const s of motion.skipped) console.log(`  skipped: ${s.name} ×${s.count}: ${s.reason}`);
      if (opt.details) for (const [kind, k] of Object.entries(c.kinds)) for (const w of k.worst) console.log(`  ${kind} ${JSON.stringify(w)}`);
      results.push({ page: at, ms: r.ms, motion, live: live.length, ...c });
    } catch (e) {
      failed++;
      console.error(`\n${at}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      await browser?.close();
    }
  }
  if (opt.json) await writeFile(opt.json, JSON.stringify(results, null, 2));
} finally {
  await rm(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
