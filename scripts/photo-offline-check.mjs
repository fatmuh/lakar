// Live check of stock photos (for the orchestrator, not a CI test): lakard at 127.0.0.1:7466 (or LAKAR_URL).
//   /opt/node-26/bin/node scripts/photo-offline-check.mjs [query]
// 1. photo_search ("kamar hotel" for Pexels, "hotel room" for Wikimedia Commons/Openverse) through the daemon's HTTP API;
// 2. test doc `photo-check`: execute a card with the first candidate photo, then a daemon screenshot; 3. a separate
// Playwright (Lakar's Chromium, page.route aborts every host except 127.0.0.1) loads /render/page, renders the same board,
// and takes another screenshot; 4. compare them (pixel difference ≤ 1 %), print the outside requests seen (must be 0) and
// the asset metadata path; check the metadata (provider, attribution, size). The document and metadata are read from dataDir read-only.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = (p) => import(pathToFileURL(join(root, p)).href);
const { decodePng } = await dist('packages/daemon/dist/png.js');
const { FontRegistry, DAEMON_BROWSER_ARGS } = await dist('packages/daemon/dist/index.js');
const { CHROMIUM_ARGS, NODE_ATTR, fontRequests } = await dist('packages/render/dist/index.js');
const { resolveDocument, findBoard } = await dist('packages/schema/dist/index.js');

const BASE = (process.env.LAKAR_URL || 'http://127.0.0.1:7466').replace(/\/+$/, '');
// Default: 'kamar hotel' for Pexels (locale id-ID); Wikimedia Commons/Openverse are practically English only → 'hotel room'.
let QUERY = process.argv[2];
const SLUG = 'photo-check';
const MAX_DIFF = 0.01;
let failed = 0;
const pass = (m) => console.log(`PASS   ${m}`);
const fail = (m) => {
  console.log(`FAIL   ${m}`);
  failed++;
};
const info = (m) => console.log(`info   ${m}`);

async function post(path, body, session) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(session ? { 'x-lakar-session': session } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(`${path}: ${j.error.code} ${j.error.message} (hint: ${j.error.hint})`);
  return j.data;
}

const status = (await (await fetch(`${BASE}/status`)).json()).data;
info(`lakard ${status.version} at ${BASE}, data ${status.dataDir}, photos ${JSON.stringify(status.photos)}`);
const sid = (await post('/sessions', { client: 'photo-offline-check' })).sessionId;
QUERY ||= status.photos?.provider === 'pexels' ? 'kamar hotel' : 'hotel room';

// 1. Search.
const t0 = performance.now();
const search = await post('/photos/search', { query: QUERY, orientation: 'landscape', limit: 6 }, sid);
const searchMs = Math.round(performance.now() - t0);
info(`photo_search ${JSON.stringify(QUERY)}: provider ${search.provider}${search.fallbackReason ? ` (fallback ${search.fallbackReason})` : ''}, ${search.results.length} results, ${search.thumbnails.length} thumbnails, ${searchMs} ms`);
const complete = search.results.filter((r) => r.creator && r.license && r.sourcePageUrl && r.credit);
complete.length >= 3 ? pass(`≥ 3 candidates with attribution (${complete.length})`) : fail(`candidates with attribution ${complete.length} < 3`);
search.thumbnails.length >= Math.min(3, search.results.length) ? pass('preview thumbnails present') : fail('not enough thumbnails');
const first = search.results[0];
if (!first) {
  fail('no candidates');
  process.exit(1);
}
info(`first candidate: ${first.ref} · ${first.creator} · ${first.license} · ${first.credit}`);

// 2. Execute a card with the photo + daemon screenshot.
await post('/docs/open', { slug: SLUG }, sid);
const code = [
  'const pos = place(390, 844);',
  "const b = add(null, {type:'board', name:'Photo Check / Card · mobile', x:pos.x, y:pos.y, width:390, height:844, screen:'mobile', fills:[{type:'solid', color:'#F6F7F9'}]});",
  `const p = photo('${first.ref}');`,
  "const k = add(b, {type:'frame', name:'Card', layout:'column', gap:12, padding:16, width:'fill', radius:12, fills:[{type:'solid', color:'#FFFFFF'}]});",
  "add(k, {type:'rect', name:'Image / Room', width:'fill', height:220, radius:8, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});",
  "add(k, {type:'text', name:'Title', content:'Deluxe Room', size:20, lineHeight:28, weight:600, color:'#101828'});",
  "add(k, {type:'text', name:'Credit', content:'Stock photo: ' + p.license, size:12, lineHeight:16, color:'#667085'});",
  '({board: b, photo: p})',
].join('\n');
const t1 = performance.now();
const ex = await post('/execute', { code, description: 'check the photo card offline' }, sid);
info(`execute (including import) ${Math.round(performance.now() - t1)} ms, rev ${ex.rev}`);
const boardId = ex.value.board;
const photo = ex.value.photo;
const shot = await post('/screenshot', { boardId }, sid);
const daemonPng = Buffer.from(shot.png, 'base64');

// 3. Render again in a separate Playwright, with every host except 127.0.0.1 aborted.
const doc = resolveDocument(JSON.parse(readFileSync(join(status.dataDir, 'docs', `${SLUG}.lakar.json`), 'utf8')));
const board = findBoard(doc, boardId);
const fonts = FontRegistry.load().resolveFaces(fontRequests(board));
process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.LAKAR_BROWSERS_PATH || join(homedir(), '.cache', 'lakar', 'ms-playwright');
const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ headless: true, args: [...CHROMIUM_ARGS, ...DAEMON_BROWSER_ARGS] });
const external = [];
let replayPng;
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    external.push(url.toString());
    return route.abort();
  });
  await page.goto(`${BASE}/render/page`);
  await page.waitForFunction('window.__lakarReady === true');
  await page.setViewportSize({ width: Math.ceil(board.width), height: Math.ceil(board.height) });
  const res = await page.evaluate(({ doc, boardId, fonts }) => window.__lakarRender(doc, boardId, fonts, [], []), { doc, boardId, fonts });
  if (!res.ok) throw new Error(`second render failed: ${res.code} ${res.message}`);
  replayPng = await page.locator(`[${NODE_ATTR}="${boardId}"]`).screenshot({ type: 'png', animations: 'disabled', caret: 'hide' });
} finally {
  await browser.close();
}

// 4. Compare.
const a = decodePng(daemonPng);
const b = decodePng(replayPng);
if (a.width !== b.width || a.height !== b.height) fail(`sizes differ: daemon ${a.width}×${a.height}, second render ${b.width}×${b.height}`);
else {
  let diff = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(a.pixels[i * a.channels + c] - b.pixels[i * b.channels + c]) > 8) {
        diff++;
        break;
      }
    }
  }
  const frac = diff / (a.width * a.height);
  frac <= MAX_DIFF ? pass(`offline second render matches: difference ${(frac * 100).toFixed(3)} % (≤ 1 %)`) : fail(`difference ${(frac * 100).toFixed(3)} % > 1 %`);
}
// The photo really shows: the center pixel of the image box is not a white/gray background.
const bounds = ex.bounds?.[Object.keys(ex.bounds).find((id) => ex.created.some((c) => c.id === id && c.name === 'Image / Room'))];
if (bounds) {
  const [x, y, w, h] = bounds;
  const px = (x + w / 2) | 0;
  const py = (y + h / 2) | 0;
  const at = [...a.pixels.subarray((py * a.width + px) * a.channels, (py * a.width + px) * a.channels + 3)];
  const plain = at.every((v) => v >= 0xf0);
  plain ? fail(`the center of the photo box is plain ${JSON.stringify(at)}`) : pass(`the photo shows on the card (center pixel ${JSON.stringify(at)})`);
}
external.length === 0 ? pass('0 outside requests from the render page') : fail(`outside requests: ${external.join(', ')}`);
console.log(`external_requests=${JSON.stringify(external)}`);
const metaPath = join(status.dataDir, 'assets', 'meta', `${photo.assetId}.json`);
console.log(`meta=${metaPath}`);
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
info(`meta: provider ${meta.provider}, ${meta.width}×${meta.height}, ${meta.bytes} bytes, ${meta.license}, ${meta.attribution}`);
search.provider === status.photos?.provider ? pass(`photo_search used the main provider ${search.provider}`) : fail(`photo_search fell back to ${search.provider} (${search.fallbackReason ?? '-'}), not ${status.photos?.provider}`);
meta.provider === search.provider ? pass(`meta provider ${meta.provider}`) : fail(`meta provider ${meta.provider} ≠ ${search.provider}`);
const missing = ['creator', 'license', 'sourcePageUrl', 'attribution', ...(meta.provider === 'wikimedia' ? ['licenseUrl'] : [])].filter((k) => !meta[k]);
missing.length ? fail(`meta is missing ${missing.join(', ')}`) : pass('meta has creator, license, sourcePageUrl, attribution' + (meta.provider === 'wikimedia' ? ', licenseUrl' : ''));
if (meta.provider === 'wikimedia') {
  Math.max(meta.width, meta.height) >= 1200 ? pass(`long side ${Math.max(meta.width, meta.height)} ≥ 1200`) : fail(`long side ${Math.max(meta.width, meta.height)} < 1200`);
}
console.log(`index=${join(status.dataDir, 'photos', 'index.json')}`);
console.log(failed ? `RESULT: ${failed} checks failed` : 'RESULT: all checks passed');
process.exit(failed ? 1 : 0);
