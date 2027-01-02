// Playable import (plan-import-exact-playable), row by row, on local pages: each is played and read as lakard does, its
// board is played again, and every moving layer is compared with where the page had it. Limits are the plan's: 3 px and
// 0.05 opacity. The routes, the two boards of `both` and the undo step run through a real lakard.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Browser, BrowserType } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CaptureData } from '../packages/codegen/src/capture.ts';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { importCapture } from '../packages/daemon/src/paste/capture.ts';
import { withComponents } from '../packages/daemon/src/paste/components.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import { bundles, compareMotion, recordPage, type Recorded } from '../scripts/lib/motion-check.mjs';
import { chromiumInstalled } from './support/browser.ts';
import { postJson } from './support/http.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const fixture = (name: string) => readFile(new URL(`./fixtures/import-motion/${name}.html`, import.meta.url), 'utf8');
const SITE = 'https://motion.example.test/';

type Anim = { keyframesRef: string; trigger?: string; durationMs?: number; delayMs?: number; easing?: unknown; iterations?: unknown; direction?: string; revert?: boolean; hoverUp?: number; scroll?: { source: string; range: [number, number]; smoothMs?: number }; pointer?: { axis: string; area: string; smoothMs?: number }; composition?: string };
type Node = { id: string; type: string; name: string; children?: Node[]; animations?: Anim[] } & Record<string, unknown>;
type Step = { offset: number; props: Record<string, unknown>; easing?: unknown };
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];

/** Animations of a layer, each with its steps. */
function reader(r: { imported: Recorded['imported'] }) {
  const layers = all(r.imported.node as unknown as Node);
  return (name: string) =>
    layers.filter((n) => n.name === name).flatMap((n) => (n.animations ?? []).map((a) => ({ ...a, trigger: a.trigger ?? 'load', steps: (r.imported.keyframes![a.keyframesRef] as { steps: Step[] }).steps })));
}
const sets = (list: { steps: Step[] }[], prop: string) => list.filter((a) => a.steps.some((s) => prop in s.props));

describe.skipIf(!chromiumInstalled(browsersPath))('Import with motion', () => {
  let chromium: BrowserType;
  let browser: Browser;
  let code: Awaited<ReturnType<typeof bundles>>;
  const play = (html: string, more: object = {}) => recordPage({ chromium, page: { html, url: SITE }, fetch: async () => Promise.reject(new Error('no files')), reader: code.reader, ...more });
  async function within(r: Recorded, kinds: string[]) {
    const c = await compareMotion(browser, r, code.player);
    expect(c.missed).toEqual([]);
    expect(c.waiting).toEqual([]);
    for (const k of kinds) expect(c.kinds[k], k).toBeDefined();
    for (const [k, v] of Object.entries(c.kinds)) {
      expect(v!.maxPx, `${k} ${JSON.stringify(v!.worst[0])}`).toBeLessThanOrEqual(3);
      expect(v!.maxOpacity, `${k} ${JSON.stringify(v!.worst[0])}`).toBeLessThanOrEqual(0.05);
    }
  }

  beforeAll(async () => {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
    ({ chromium } = await import('playwright-core'));
    code = await bundles();
    browser = await chromium.launch({ headless: true });
  }, 90_000);
  afterAll(() => browser?.close());

  it('copies CSS animations, script animations and hover rules', async () => {
    const r = await play(await fixture('css'));
    const on = reader(r);
    expect(r.imported.report.motion).toMatchObject({ approximated: 0, skipped: [] });
    // The page's scroll moves `duo` too, through another property; `inner` measures its move by its content box.
    expect(on('duo').find((a) => a.trigger === 'load')!.steps.map((s) => s.props.translate)).toEqual([[0, 32], [0, 0]]);
    expect(on('inner')[0]!.steps.map((s) => s.props.translate)).toEqual([[0, 8.8], [0, 0]]);
    expect(on('rise')).toMatchObject([{ trigger: 'load', durationMs: 800, delayMs: 200, steps: [{ offset: 0, easing: { cubicBezier: [0.16, 1, 0.3, 1] } }, { offset: 1 }] }]);
    expect(on('spin')).toMatchObject([{ durationMs: 4000, iterations: 'infinite' }]);
    expect(on('tint')).toMatchObject([{ iterations: 2, direction: 'alternate', delayMs: 300 }]);
    // A pseudo-element that became a layer keeps its motion.
    expect(on('After')).toMatchObject([{ durationMs: 1500, iterations: 'infinite' }]);
    expect(sets(on('line'), 'trim')).toHaveLength(1);
    expect(on('waapi')).toMatchObject([{ durationMs: 700, delayMs: 100 }]);
    const icon = on('Icon').find((a) => a.trigger === 'hover');
    expect(icon).toMatchObject({ revert: true, hoverUp: 1, durationMs: 250, delayMs: 50, easing: { cubicBezier: [0.4, 0, 0.2, 1] } });
    expect(sets(on('card'), 'shadows')).toMatchObject([{ trigger: 'hover', durationMs: 300 }]);
    await within(r, ['load', 'hover']);
  }, 90_000);

  it('measures what scripts do: entrances, reveals, loops, scrubbing, pinned parts, hover', async () => {
    const r = await play(await fixture('script'));
    const on = reader(r);
    expect(r.imported.report.motion!.approximated).toBe(0);
    for (const a of (r.imported.keyframes ? Object.values(r.imported.keyframes) : []) as { steps: Step[] }[]) expect(a.steps.length).toBeLessThanOrEqual(12);
    // The tween waits 0.2 s; its easing is found again.
    const [tween] = on('tween');
    expect(tween).toMatchObject({ trigger: 'load' });
    expect(tween!.delayMs! + tween!.durationMs!).toBeGreaterThan(950);
    expect(tween!.delayMs! + tween!.durationMs!).toBeLessThan(1160);
    expect(sets(on('spring'), 'translate')).toMatchObject([{ trigger: 'load' }]);
    expect(sets(on('wheel'), 'rotate')).toMatchObject([{ iterations: 'infinite', durationMs: 4000 }]);
    // A marquee is one straight loop.
    expect(on('track')).toMatchObject([{ iterations: 'infinite', durationMs: 6000, direction: 'normal', easing: 'linear' }].map(({ direction: _d, ...x }) => x));
    expect(on('track')[0]!.steps).toHaveLength(2);
    expect(on('Reveal').every((a) => a.trigger === 'inView')).toBe(true);
    expect(on('Masked')).toMatchObject([{ trigger: 'inView' }]);
    expect(on('scrub')).toMatchObject([{ trigger: 'scroll' }]);
    expect(on('fadein')).toMatchObject([{ trigger: 'scroll', scroll: { source: 'view' } }]);
    expect(on('smooth')[0]!.scroll!.smoothMs).toBeGreaterThan(200);
    expect(on('bar')).toMatchObject([{ trigger: 'scroll', scroll: { source: 'page' } }]);
    expect(on('jshover')).toMatchObject([{ trigger: 'hover', revert: true }]);
    await within(r, ['load', 'inView', 'scroll', 'hover']);
  }, 120_000);

  it('finds rows that only run while they are on screen, with repeated content or with items that jump ahead', async () => {
    const r = await play(`<!doctype html><title>T</title><style>*{box-sizing:border-box}body{margin:0;height:3200px;position:relative}
      .cut{position:absolute;left:100px;width:800px;height:80px;overflow:hidden}ul{display:flex;gap:10px;margin:0;padding:0;list-style:none;width:max-content}
      li{width:300px;height:80px;background:#04c}li:nth-child(2n){background:#0a6}</style>
      <div class="cut" style="top:1300px"><ul id="logos"><li>A</li><li>B</li><li>C</li><li>A</li><li>B</li><li>C</li></ul></div>
      <div class="cut" style="top:2200px"><ul id="ring"><li>1</li><li>2</li><li>3</li><li>4</li></ul></div><script>
      const on = new Set(); const io = new IntersectionObserver((l) => l.forEach((e) => e.isIntersecting ? on.add(e.target) : on.delete(e.target)));
      const [logos, ring] = ['logos', 'ring'].map((i) => document.getElementById(i)); io.observe(logos); io.observe(ring);
      let a = 0, b = 0, last = performance.now();
      const step = () => { const n = performance.now(), dt = (n - last) / 1000; last = n;
        if (on.has(logos)) { a = (a + 120 * dt) % 930; logos.style.transform = 'translateX(' + -a + 'px)'; }
        if (on.has(ring)) { b = (b + 90 * dt) % 1240; ring.style.transform = 'translateX(' + -b + 'px)'; [...ring.children].forEach((li, i) => { li.style.transform = b > i * 310 + 300 ? 'translateX(1240px)' : 'none'; }); }
        requestAnimationFrame(step); };
      requestAnimationFrame(step);</script>`);
    const on = reader(r);
    expect(r.imported.report.motion).toMatchObject({ approximated: 0, skipped: [] });
    // 930 px at 120 px a second, 1240 px at 90.
    for (const [name, far, ms] of [['logos', 930, 7750], ['List', 1240, 13_778]] as const) {
      const [run, ...more] = on(name);
      expect(more).toEqual([]);
      expect(run).toMatchObject({ trigger: 'inView', iterations: 'infinite' });
      expect(Math.abs(run!.durationMs! - ms)).toBeLessThan(40);
      expect(run!.steps.map((s) => (s.props.translate as number[])[0])).toEqual([0, -far]);
    }
    // Each item of the second row jumps once in every lap, one after the other.
    const ring = all(r.imported.node as unknown as Node).find((n) => n.name === 'List')!;
    const turns = ring.children!.map((li) => li.animations!.map((a) => (r.imported.keyframes![a.keyframesRef] as { steps: Step[] }).steps.map((s) => [s.offset, (s.props.translate as number[])[0]])));
    expect(turns.map((t) => t.map((s) => s.map((x) => x[1])))).toEqual(turns.map(() => [[0, 1240, 1240]]));
    expect(new Set(turns.map((t) => t[0]![1]![0])).size).toBe(4);
    await within(r, ['inView']);
  }, 90_000);

  it('begins reveals that start cut away, pushed out of their box or without a height', async () => {
    const r = await play(`<!doctype html><title>T</title><style>body{margin:0;height:2600px;position:relative}.w{position:absolute;top:1400px;width:200px;height:120px}
      .w div{width:200px;height:120px;background:#04c;transition:clip-path .5s,transform .5s,height .5s}#clip{clip-path:inset(0 100% 0 0)}#out{transform:translateY(94%)}#grow{height:0}
      .in #clip{clip-path:inset(0)}.in #out{transform:none}.in #grow{height:120px}</style>
      <div class="w" style="left:40px"><div id="clip"></div></div><div class="w" style="left:300px;overflow:hidden"><div id="out"></div></div><div class="w" style="left:560px"><div id="grow"></div></div>
      <script>const io = new IntersectionObserver((l) => l.forEach((e) => e.isIntersecting && e.target.classList.add('in')));document.querySelectorAll('.w').forEach((w) => io.observe(w))</script>`);
    for (const name of ['clip', 'out', 'Frame']) expect(reader(r)(name), name).toMatchObject([{ trigger: 'inView', durationMs: 500 }]);
    await within(r, ['inView']);
  }, 90_000);

  it('plays the cards of a page that became components, each with its own delay', async () => {
    const card = (i: number) => `<article class="card" style="animation-delay:${i * 150}ms;left:${40 + i * 280}px"><i class="icon"></i><h3>Card ${i + 1}</h3><p>Words about card ${i + 1}</p></article>`;
    const r = await play(`<!doctype html><title>T</title><style>body{margin:0;position:relative;height:700px}@keyframes up{from{opacity:0;transform:translateY(40px)}}@keyframes turn{to{transform:rotate(360deg)}}
      .card{position:absolute;top:80px;width:240px;height:200px;padding:20px;box-sizing:border-box;background:#eef;animation:up .6s ease-out both}h3,p{margin:8px 0;font:16px/24px sans-serif}
      .icon{display:block;width:40px;height:40px;background:#04c;animation:turn 3s linear infinite}.card p{transition:transform .2s}.card:hover p{transform:translateX(12px)}</style>${[0, 1, 2].map(card).join('')}`);
    const made = withComponents(r.imported);
    expect((made.report as { components?: unknown }).components).toEqual({ masters: 1, instances: 2 });
    const parts = all(made.node as unknown as Node).filter((n) => n.type === 'instance');
    expect(parts.map((n) => n.animations![0]!.delayMs)).toEqual([150, 300]);
    // The player gets the same tree whether a card is an instance or not, and it moves as the page did.
    const c = await compareMotion(browser, { ...r, imported: made }, code.player, { whole: r.imported.node });
    expect([c.wrong, c.missed, c.waiting]).toEqual([[], [], []]);
    const whole = await compareMotion(browser, r, code.player);
    for (const k of ['load', 'hover'] as const) expect(c.kinds[k], k).toMatchObject({ layers: whole.kinds[k]!.layers, over: 0 });
  }, 90_000);

  it('follows the pointer on both axes', async () => {
    const r = await play(await fixture('pointer'));
    const on = reader(r);
    expect(on('follow').map((a) => [a.pointer!.axis, a.pointer!.area, a.composition])).toEqual([['x', 'board', 'add'], ['y', 'board', 'add']]);
    expect(on('follow')[0]!.pointer!.smoothMs).toBeGreaterThan(100);
    // Two turns on one layer do not add up in browsers, so they arrive as matrices.
    expect(sets(on('tilt'), 'matrix')).toHaveLength(2);
    expect(on('tilt').every((a) => a.pointer!.area === 'self')).toBe(true);
    await within(r, ['pointer']);
  }, 90_000);

  it('reads declared scroll timelines, added animations, missing keyframes, and names what it cannot animate', async () => {
    const r = await play(`<!doctype html><title>T</title><style>
      body{margin:0;height:3000px}div{width:200px;height:100px;background:#04c}
      @keyframes right{to{transform:translateX(300px)}} #page{animation:right linear both;animation-timeline:scroll()}
      @keyframes in{from{opacity:0}} #view{margin-top:900px;animation:in linear both;animation-timeline:view();animation-range:entry 0% entry 100%}
      @keyframes up{0%{opacity:0;transform:translateY(48px)}} #start{animation:up .5s .1s ease-out backwards}
      @keyframes odd{from{mix-blend-mode:multiply;column-gap:3px;opacity:.2}} #odd{animation:odd 1s both}
      </style><div id="page"></div><div id="start"></div><div id="odd"></div><div id="view"></div>`, { scripts: false });
    const on = reader(r);
    expect(on('page')).toMatchObject([{ trigger: 'scroll', scroll: { source: 'page' } }]);
    expect(on('view'), JSON.stringify(r.imported.report.motion)).toMatchObject([{ trigger: 'scroll' }]);
    // The end is not written down: it is the layer's own look.
    expect(on('start')).toMatchObject([{ trigger: 'load', durationMs: 500, delayMs: 100, steps: [{ props: { opacity: 0, translate: [0, 48] } }, { props: { opacity: 1, translate: [0, 0] } }] }]);
    expect(r.imported.report.motion!.skipped.map((s) => s.name)).toEqual(expect.arrayContaining(['column-gap']));
    await within(r, ['load', 'scroll']);
  }, 90_000);

  it('finishes on a page with a script that waits in a loop and a canvas that never stops, and lists the canvas', async () => {
    const r = await play(`<!doctype html><title>T</title><style>body{margin:0}#mover{width:100px;height:100px;background:#04c}</style><canvas id="c" width="1200" height="700"></canvas><div id="mover"></div><script>
      const end = performance.now() + 30; while (performance.now() < end);
      const g = c.getContext('2d'); const draw = () => { for (let i = 0; i < 400; i++) { g.fillStyle = 'rgb(' + i % 255 + ',90,90)'; g.beginPath(); g.arc(Math.random() * 1200, Math.random() * 700, 90, 0, 7); g.fill(); } requestAnimationFrame(draw); }; draw();
      mover.animate([{ transform: 'translateX(-90px)' }, { transform: 'none' }], 400);</script>`);
    expect(r.imported.report.live).toMatchObject([{ kind: 'canvas', x: 0, y: 0, width: 1200, height: 700 }]);
    expect(reader(r)('mover')).toMatchObject([{ trigger: 'load', durationMs: 400 }]);
    // Canvases get a picture, not an empty box.
    expect(r.imported.assets.length).toBeGreaterThan(0);
  }, 90_000);

  it('does not click, submit or leave the page while it looks for hover motion', async () => {
    const r = await play(`<!doctype html><title>T</title><style>a,button{display:block;width:200px;height:60px;background:#ddd;transition:transform .2s}</style>
      <a id="link" href="https://elsewhere.test/">Link</a><form action="/send"><button id="b">Send</button></form><p id="log">calm</p><script>
      for (const t of ['click','submit','keydown','mousedown','pointerdown']) addEventListener(t, () => (log.textContent = t), true);
      link.addEventListener('mouseenter', () => { link.style.transform = 'translateX(10px)'; location.href = 'https://elsewhere.test/hover'; }); link.addEventListener('mouseleave', () => (link.style.transform = ''));</script>`);
    expect(all(r.imported.node as unknown as Node).some((n) => n.content === 'calm')).toBe(true);
    expect(reader(r)('link')).toMatchObject([{ trigger: 'hover', revert: true, durationMs: 200 }]);
  }, 90_000);

  it('a page whose script throws its content away is not taken for a playable one', async () => {
    const words = 'These words were in the page that the server sent. '.repeat(4);
    await expect(play(`<!doctype html><title>T</title><p>${words}</p><script>document.body.textContent = '';</script>`)).rejects.toThrow('lost its content');
    const r = await play(`<!doctype html><title>T</title><p>Hello</p><nav style="display:none">${words}</nav><script></script>`);
    expect(all(r.imported.node as unknown as Node).some((n) => n.content === 'Hello')).toBe(true);
  }, 90_000);

  describe('what a capture says is not trusted', () => {
    let payload: string;
    const change = async (f: (d: CaptureData & { recording: any; motion: any }) => void) => {
      const d = JSON.parse(gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));
      f(d);
      return importCapture(gzipSync(JSON.stringify(d)).toString('base64'), { fonts: () => undefined });
    };
    beforeAll(async () => {
      ({ payload } = await play(`<!doctype html><title>T</title><style>@keyframes u{from{transform:translateY(9px)}}div{width:99px;height:99px;background:#04c;animation:u 1s}</style><div id="mover"></div>`, { scripts: false }));
    }, 60_000);

    it('rebuilds every field and drops what does not fit', async () => {
      const evil = await change((d) => {
        const [a] = d.recording.animations;
        d.recording.animations = [
          { ...a, steps: [{ offset: 0, props: { translate: ['url(x)', 0], onclick: 'x', fill: 'url(javascript:1)' } }, { offset: 1, props: { translate: [0, 0] } }] },
          { ...a, durationMs: 1e12 }, { ...a, trigger: 'click' }, { ...a, ref: '../x' }, 'text', null,
          ...Array.from({ length: 40 }, () => a),
        ];
        d.recording.skipped = [{ name: '<img src=x onerror=1>', reason: 'r', count: 1 }];
        d.recording.live = [{ ref: a.ref, kind: 'iframe' }];
      });
      const layer = all(evil.node as unknown as Node).find((n) => n.animations)!;
      expect(layer, JSON.stringify([evil.node, evil.report])).toBeDefined();
      expect(layer.animations!.length).toBeLessThanOrEqual(16);
      expect(JSON.stringify([evil.node, evil.keyframes, evil.report])).not.toMatch(/javascript|onclick|<img|url\(x|iframe|1000000000000/);
    });

    it('gives the still page for captures without motion, with an unknown choice, or with a broken recording', async () => {
      const plain = await change((d) => { delete d.motion; delete d.recording; });
      const odd = await change((d) => { d.motion = 'spin'; });
      const broken = await change((d) => { d.recording = 'x'; });
      for (const r of [plain, odd]) {
        expect(r.keyframes).toBeUndefined();
        expect(r.report.motion).toBeUndefined();
        expect(r.report.live).toBeUndefined();
      }
      expect(broken.keyframes).toBeUndefined();
      expect(broken.report.motion).toMatchObject({ exact: 0, approximated: 0 });
    });
  });

  describe('through lakard', () => {
    let d: RunningDaemon;
    let tmp: string;
    const html = `<!doctype html><title>Two boards</title><style>@keyframes u{from{opacity:0;transform:translateY(30px)}}body{margin:0}h1{font:32px/40px sans-serif;animation:u .6s both}.b{width:120px;height:40px;background:#04c;transition:transform .2s}.b:hover{transform:scale(1.1)}</style><h1>Hello</h1><div class="b" id="b"></div>`;
    beforeAll(async () => {
      tmp = await mkdtemp(join(tmpdir(), 'lakar-import-motion-'));
      await bundleEntry('page', join(tmp, 'viewer'));
      d = await startDaemon({ ...baseConfig, port: 0, dataDir: join(tmp, 'data'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'on' }, { pageFetch: async (url) => ({ html, finalUrl: url, status: 200, contentType: 'text/html', title: 'Two boards', bytes: 1 }), resourceFetch: async () => Promise.reject(new Error('no files')) });
      await d.warmed;
    }, 90_000);
    afterAll(async () => {
      await d?.close();
      if (tmp) await rm(tmp, { recursive: true, force: true });
    });
    const read = async (slug: string) => JSON.parse(await readFile(join(tmp, 'data', 'docs', `${slug}.lakar.json`), 'utf8')) as { pages: { children: Node[] }[]; keyframes?: Record<string, unknown>; fonts?: unknown };
    const shape = (n: Node): unknown => {
      const { id: _id, children, ...rest } = n;
      return { ...rest, ...(children ? { children: children.map(shape) } : {}) };
    };
    async function importUrl(slug: string, body: object) {
      await postJson(d.url, '/viewer/docs', { name: slug });
      const before = await read(slug);
      const r = await postJson(d.url, `/viewer/docs/${slug}/import-url`, { url: SITE, width: 1000, ...body });
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      const doc = await read(slug);
      return { before, data: r.body.data, doc, board: (id: string) => doc.pages[0]!.children.find((n) => n.id === id)! };
    }

    it('without `motion`, and with `static`, nothing of it shows', async () => {
      const [none, still] = [await importUrl('none', {}), await importUrl('still', { motion: 'static' })];
      expect(shape(none.board(none.data.boardId))).toEqual(shape(still.board(still.data.boardId)));
      for (const r of [none, still]) {
        expect(r.data).not.toHaveProperty('playableBoardId');
        expect(r.data.report).not.toHaveProperty('motion');
        expect(r.data.report).not.toHaveProperty('live');
        expect(Object.keys(r.doc.keyframes ?? {})).toEqual([]);
      }
    }, 90_000);

    it('`both` puts a playable board beside the same still one, and one undo takes both away', async () => {
      const still = await importUrl('one', {});
      const both = await importUrl('both', { motion: 'both' });
      const [a, b] = [both.board(both.data.boardId), both.board(both.data.playableBoardId)];
      expect(shape(a)).toEqual(shape(still.board(still.data.boardId)));
      expect(b.name).toBe(`${a.name} – Playable`);
      expect(b.x as number).toBeGreaterThan((a.x as number) + (a.width as number));
      expect(b.y).toBe(a.y);
      expect(both.data.report.motion).toMatchObject({ exact: 2, approximated: 0, skipped: [] });
      expect(all(b).flatMap((n) => n.animations ?? []).length).toBeGreaterThan(1);
      const undo = await postJson(d.url, '/viewer/docs/both/ops', { ops: both.data.inverse, description: 'Undo' });
      expect(undo.status, JSON.stringify(undo.body.error)).toBe(200);
      const after = await read('both');
      expect(after.pages[0]!.children).toEqual(both.before.pages[0]!.children);
      expect(after.keyframes ?? {}).toEqual(both.before.keyframes ?? {});
      expect(after.fonts ?? {}).toEqual(both.before.fonts ?? {});
    }, 120_000);

    it('pastes a capture that carries its own choice', async () => {
      const { payload } = await play(html, { play: 'both', width: 1000 });
      await postJson(d.url, '/viewer/docs', { name: 'pasted' });
      const page = (await read('pasted')).pages[0] as unknown as { id: string };
      const r = await postJson(d.url, '/viewer/docs/pasted/paste', { kind: 'capture', content: payload, parentId: page.id });
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      const list = (await read('pasted')).pages[0]!.children;
      expect(list.map((n) => n.id)).toEqual(expect.arrayContaining([r.body.data.nodeId, r.body.data.playableBoardId]));
      expect(all(list.find((n) => n.id === r.body.data.nodeId)!).some((n) => n.animations)).toBe(false);
      expect(all(list.find((n) => n.id === r.body.data.playableBoardId)!).some((n) => n.animations)).toBe(true);
    }, 90_000);

    it('refuses an unknown choice', async () => {
      await postJson(d.url, '/viewer/docs', { name: 'bad' });
      expect((await postJson(d.url, '/viewer/docs/bad/import-url', { url: SITE, motion: 'spin' })).status).toBe(400);
    });
  });
});
