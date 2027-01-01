// Import from URL end to end (spec-import-url-full-page): a sample page with its CSS and images is imported through
// lakard with a real Chromium and the bundled result reader. The network is faked at the daemon's `fetch` boundary; every
// request is recorded, so the test also guards that page scripts do not run and there is no other way out.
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

const SITE = 'https://sample.test';
const svg = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40" viewBox="0 0 100 40"><rect width="100" height="40" fill="${color}"/></svg>`;
const FILES: Record<string, [type: string, body: string]> = {
  [`${SITE}/styles/main.css`]: ['text/css', '@import "color.css"; body{margin:0;font:16px/24px sans-serif} .hero{height:100px;background:#0044cc url(../bg.svg) 300px 0 no-repeat} .card{height:60px}'],
  [`${SITE}/styles/color.css`]: ['text/css', '.card{background:#00aa55}.late{background:#ffcc00;height:50px}'],
  [`${SITE}/bg.svg`]: ['image/svg+xml', svg('#cc0066')],
  'https://cdn.sample.test/logo.svg': ['image/svg+xml', svg('#ff3300')],
  [`${SITE}/lazy.svg`]: ['image/svg+xml', svg('#33ddff')],
};
const html = (local: string) => `<!doctype html><html><head><title>Sample site</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<link rel="preconnect" href="${local}"><link rel="stylesheet" href="/styles/main.css">
<script src="/evil.js"></script><script>document.documentElement.dataset.ran = '1'; document.title = 'Script ran'; fetch('/leak')</script></head>
<body><div class="hero"></div><div class="card" style="opacity:0;transform:translateY(40px);text-decoration:underline transparent">Appears on scroll</div>
<div id="content"><!--$?--><template id="B:0"></template><p>Loading</p><!--/$--></div>
<img src="https://cdn.sample.test/logo.svg" width="100" height="40" style="display:block" onerror="fetch('/leak')">
<img data-src="/lazy.svg" width="100" height="40" style="display:block">
<img src="${local}/direct.png" width="10" height="10" style="display:block"><iframe src="${local}/frame" style="display:none"></iframe>
<div hidden id="S:0"><div class="late">Late section</div></div>
<script>document.body.innerHTML = '<p>Replaced by script</p>'</script></body></html>`;

type Node = { id: string; type: string; name: string; children?: Node[] } & Record<string, unknown>;
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];

describe.skipIf(!chromiumInstalled(browsersPath))('Import from URL: a page with CSS and images', () => {
  let d: RunningDaemon;
  let tmp: string;
  let trap: Server;
  const touched: string[] = [];
  const asked: string[] = [];

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-import-url-'));
    await bundleEntry('page', join(tmp, 'viewer'));
    // A local server that Chromium must not touch: the only way to the network is the daemon's `fetch`.
    trap = createServer((req, res) => (touched.push(req.url ?? ''), res.end('x')));
    trap.on('connection', () => touched.push('connection'));
    await new Promise<void>((r) => trap.listen(0, '127.0.0.1', () => r()));
    const local = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
    d = await startDaemon(
      { ...baseConfig, port: 0, dataDir: join(tmp, 'data'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'off' },
      {
        pageFetch: async () => ({ html: html(local), finalUrl: `${SITE}/`, status: 200, contentType: 'text/html', title: 'Sample site', bytes: 1 }),
        resourceFetch: async (url) => {
          asked.push(url.replace(local, 'local:'));
          const f = FILES[url];
          if (!f) throw new Error('blocked');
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

  it("styles, images and streamed content come along; scripts are off; every file goes through the daemon's fetch", async () => {
    await postJson(d.url, '/viewer/docs', { name: 'full-import' });
    const r = await postJson(d.url, '/viewer/docs/full-import/import-url', { url: `${SITE}/`, width: 800 });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const doc = JSON.parse(await readFile(join(tmp, 'data', 'docs', 'full-import.lakar.json'), 'utf8')) as { pages: { children: Node[] }[] };
    const board = doc.pages[0]!.children.find((n) => n.id === r.body.data.boardId)!;
    expect(board).toMatchObject({ type: 'board', name: 'Sample site', width: 800 });
    const texts = all(board).map((n) => n.content).filter(Boolean);
    expect(texts).toEqual(['Appears on scroll', 'Late section']);
    expect(JSON.stringify(board)).not.toContain('underline');

    const shot = await fetch(`${d.url}/viewer/docs/full-import/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ boardId: board.id, scale: 1 }) });
    expect(shot.status).toBe(200);
    const png = decodePng(Buffer.from(await shot.arrayBuffer()));
    const at = (x: number, y: number) => `#${[0, 1, 2].map((k) => png.pixels[(y * png.width + x) * png.channels + k]!.toString(16).padStart(2, '0')).join('')}`;
    expect({ hero: at(700, 50), bg: at(350, 20), card: at(700, 130), late: at(700, 185), logo: at(50, 230), lazy: at(50, 270) }).toEqual({
      hero: '#0044cc',
      bg: '#cc0066',
      card: '#00aa55',
      late: '#ffcc00',
      logo: '#ff3300',
      lazy: '#33ddff',
    });

    expect(touched).toEqual([]);
    expect([...new Set(asked)].sort()).toEqual([...Object.keys(FILES), 'local:/direct.png'].sort());
  }, 60_000);
});
