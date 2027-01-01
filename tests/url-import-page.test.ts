// Import from URL ujung ke ujung (spec-import-url-full-page): halaman contoh beserta CSS dan gambarnya diimpor lewat
// lakard dengan Chromium sungguhan dan pembaca hasil bundel. Jaringan dipalsukan di batas `fetch` daemon; setiap
// permintaan tercatat, jadi tes juga menjaga bahwa skrip halaman tidak jalan dan tidak ada jalan lain keluar.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { decodePng } from '../packages/daemon/src/png.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import { chromiumInstalled } from './support/browser.ts';
import { postJson } from './support/http.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;

const SITE = 'https://contoh.test';
const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40"><rect width="100" height="40" fill="${color}"/></svg>`;
const FILES: Record<string, [type: string, body: string]> = {
  [`${SITE}/gaya/utama.css`]: ['text/css', '@import "warna.css"; body{margin:0;font:16px/24px sans-serif} .hero{height:100px;background:#0044cc url(../latar.svg) 300px 0 no-repeat} .kartu{height:60px}'],
  [`${SITE}/gaya/warna.css`]: ['text/css', '.kartu{background:#00aa55}.tunda{background:#ffcc00;height:50px}'],
  [`${SITE}/latar.svg`]: ['image/svg+xml', svg('#cc0066')],
  'https://cdn.contoh.test/logo.svg': ['image/svg+xml', svg('#ff3300')],
  [`${SITE}/malas.svg`]: ['image/svg+xml', svg('#33ddff')],
};
const html = (local: string) => `<!doctype html><html><head><title>Situs contoh</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<link rel="preconnect" href="${local}"><link rel="stylesheet" href="/gaya/utama.css">
<script src="/jahat.js"></script><script>document.documentElement.dataset.jalan = '1'; document.title = 'Skrip jalan'; fetch('/bocor')</script></head>
<body><div class="hero"></div><div class="kartu" style="opacity:0;transform:translateY(40px);text-decoration:underline transparent">Muncul saat digulir</div>
<div id="isi"><!--$?--><template id="B:0"></template><p>Memuat</p><!--/$--></div>
<img src="https://cdn.contoh.test/logo.svg" width="100" height="40" style="display:block" onerror="fetch('/bocor')">
<img data-src="/malas.svg" width="100" height="40" style="display:block">
<img src="${local}/langsung.png" width="10" height="10" style="display:block"><iframe src="${local}/bingkai" style="display:none"></iframe>
<div hidden id="S:0"><div class="tunda">Bagian menyusul</div></div>
<script>document.body.innerHTML = '<p>Diganti skrip</p>'</script></body></html>`;

type Node = { id: string; type: string; name: string; children?: Node[] } & Record<string, unknown>;
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];

describe.skipIf(!chromiumInstalled(browsersPath))('Import from URL: halaman dengan CSS dan gambar', () => {
  let d: RunningDaemon;
  let tmp: string;
  let trap: Server;
  const touched: string[] = [];
  const asked: string[] = [];

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-import-url-'));
    await bundleEntry('page', join(tmp, 'viewer'));
    // Server lokal yang tidak boleh tersentuh Chromium: satu-satunya jalan ke jaringan adalah `fetch` daemon.
    trap = createServer((req, res) => (touched.push(req.url ?? ''), res.end('x')));
    trap.on('connection', () => touched.push('koneksi'));
    await new Promise<void>((r) => trap.listen(0, '127.0.0.1', () => r()));
    const local = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
    d = await startDaemon(
      { ...baseConfig, port: 0, dataDir: join(tmp, 'data'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'off' },
      {
        pageFetch: async () => ({ html: html(local), finalUrl: `${SITE}/`, status: 200, contentType: 'text/html', title: 'Situs contoh', bytes: 1 }),
        resourceFetch: async (url) => {
          asked.push(url.replace(local, 'lokal:'));
          const f = FILES[url];
          if (!f) throw new Error('diblokir');
          return { body: Buffer.from(f[1]), finalUrl: url, status: 200, contentType: f[0] };
        },
      },
    );
    await d.warmed;
  }, 90_000);

  afterAll(async () => {
    await d?.close();
    await new Promise((r) => trap?.close(r));
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  it('gaya, gambar, dan isi susulan ikut; skrip mati; semua berkas lewat fetch daemon', async () => {
    await postJson(d.url, '/viewer/docs', { name: 'impor-penuh' });
    const r = await postJson(d.url, '/viewer/docs/impor-penuh/import-url', { url: `${SITE}/`, width: 800 });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const doc = JSON.parse(await readFile(join(tmp, 'data', 'docs', 'impor-penuh.lakar.json'), 'utf8')) as { pages: { children: Node[] }[] };
    const board = doc.pages[0]!.children.find((n) => n.id === r.body.data.boardId)!;
    expect(board).toMatchObject({ type: 'board', name: 'Situs contoh', width: 800 });
    const texts = all(board).map((n) => n.content).filter(Boolean);
    expect(texts).toEqual(['Muncul saat digulir', 'Bagian menyusul']);
    expect(JSON.stringify(board)).not.toContain('underline');

    const shot = await fetch(`${d.url}/viewer/docs/impor-penuh/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boardId: board.id, scale: 1 }) });
    expect(shot.status).toBe(200);
    const png = decodePng(Buffer.from(await shot.arrayBuffer()));
    const at = (x: number, y: number) => `#${[0, 1, 2].map((k) => png.pixels[(y * png.width + x) * png.channels + k]!.toString(16).padStart(2, '0')).join('')}`;
    expect({ hero: at(700, 50), latar: at(350, 20), kartu: at(700, 130), susulan: at(700, 185), logo: at(50, 230), malas: at(50, 270) }).toEqual({
      hero: '#0044cc',
      latar: '#cc0066',
      kartu: '#00aa55',
      susulan: '#ffcc00',
      logo: '#ff3300',
      malas: '#33ddff',
    });

    expect(touched).toEqual([]);
    expect([...new Set(asked)].sort()).toEqual([...Object.keys(FILES), 'lokal:/langsung.png'].sort());
  }, 60_000);
});
