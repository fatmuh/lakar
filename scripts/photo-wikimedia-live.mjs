// Live check of the Wikimedia Commons photo provider (for the orchestrator, not a CI test): lakard at 127.0.0.1:7466 (or LAKAR_URL).
//   /opt/node-26/bin/node scripts/photo-wikimedia-live.mjs [output-dir] [--suffix <text>] [--delay <ms>]
// Runs ≥ 20 common English stock queries one after another through POST /photos/search (preview true). For each query it
// prints the provider, number of results, latency, and the top 3 licenses, then saves the first thumbnail to the output dir
// (default: <tmpdir>/lakar-wikimedia-live). Success = provider 'wikimedia' and ≥ 3 results. Exits non-zero when
// success < 80 %. `--suffix` is added to every query to avoid the daemon's search result cache (24 hours).
// `--delay` = pause between queries (default 4000 ms): the Wikimedia API rate-limits per client (HTTP 429 + Retry-After after
// ±10 searches in a row, measured 2026-11-18); this script respects that limit, it does not work around it. Latency is per query.
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = (process.env.LAKAR_URL || 'http://127.0.0.1:7466').replace(/\/+$/, '');
const QUERIES = [
  'coffee shop interior',
  'woman portrait smiling',
  'fresh salad bowl',
  'running shoes',
  'office team meeting',
  'man portrait outdoor',
  'hotel room',
  'pizza',
  'city skyline at night',
  'beach sunset',
  'mountain lake',
  'laptop on desk',
  'modern kitchen',
  'bicycle',
  'cup of coffee',
  'fruit market',
  'students in classroom',
  'living room interior',
  'wristwatch',
  'restaurant dining table',
  'dog',
  'headphones',
];
const MIN_RESULTS = 3;
const MIN_SUCCESS = 0.8;

const args = process.argv.slice(2);
let suffix = '';
let delayMs = 4000;
let outDir;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--suffix') suffix = args[++i] ?? '';
  else if (args[i] === '--delay') delayMs = Math.max(0, Number(args[++i]) || 0);
  else outDir ??= args[i];
}
outDir ??= join(tmpdir(), 'lakar-wikimedia-live');
mkdirSync(outDir, { recursive: true });

async function post(path, body, session) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(session ? { 'x-lakar-session': session } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  return r.json();
}

const status = (await (await fetch(`${BASE}/status`)).json()).data;
console.log(`info   lakard ${status.version} at ${BASE}, photos ${JSON.stringify(status.photos)}, output ${outDir}`);
const sid = (await post('/sessions', { client: 'photo-wikimedia-live' })).data.sessionId;

const ext = (mime) => (mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : mime === 'image/gif' ? 'gif' : 'jpg');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const times = [];
let ok = 0;
for (const [i, base] of QUERIES.entries()) {
  if (i > 0 && delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const query = suffix ? `${base} ${suffix}` : base;
  const t0 = performance.now();
  const j = await post('/photos/search', { query, limit: 6, preview: true }, sid);
  const ms = Math.round(performance.now() - t0);
  times.push(ms);
  if (!j.ok) {
    console.log(`FAIL   ${JSON.stringify(query)}: ${j.error.code} ${j.error.message} · ${ms} ms`);
    continue;
  }
  const d = j.data;
  const success = d.provider === 'wikimedia' && d.results.length >= MIN_RESULTS;
  if (success) ok++;
  const lic = d.results.slice(0, 3).map((r) => r.license).join(' | ');
  let saved = '';
  const t = d.thumbnails[0];
  if (t) {
    const file = join(outDir, `${slug(query)}.${ext(t.mimeType)}`);
    writeFileSync(file, Buffer.from(t.data, 'base64'));
    saved = ` · ${file}`;
  }
  console.log(
    `${success ? 'PASS  ' : 'FAIL  '} ${JSON.stringify(query)}: ${d.provider}${d.fallbackReason ? ` (${d.fallbackReason})` : ''}, ${d.results.length} results, ${ms} ms · ${lic}${saved}`,
  );
}

const sorted = [...times].sort((a, b) => a - b);
const pct = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const rate = ok / QUERIES.length;
console.log(`latency p50 ${pct(50)} ms, p95 ${pct(95)} ms`);
console.log(`RESULT: ${ok}/${QUERIES.length} succeeded (${(rate * 100).toFixed(0)} %, threshold ${MIN_SUCCESS * 100} %)`);
process.exit(rate >= MIN_SUCCESS ? 0 : 1);
