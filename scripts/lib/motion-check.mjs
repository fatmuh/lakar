// Plays an imported board and compares where its layers are with where the page's elements were while they were recorded.
// Used by `scripts/import-motion-check.mjs` and `tests/import-motion.test.ts`.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import { importCapture } from '../../packages/daemon/dist/paste/capture.js';
import { ISOLATED_BROWSER_ARGS, capturePage } from '../../packages/daemon/dist/paste/page-capture.js';
import { CHROMIUM_ARGS } from '../../packages/render/dist/index.js';
import { applyOps, createDocument, transact } from '../../packages/core/dist/index.js';
import { resolveDocument } from '../../packages/schema/dist/index.js';
import { bundleEntry } from '../../packages/viewer/scripts/extension-bundle.mjs';

const { build } = await import(createRequire(new URL('../../packages/viewer/package.json', import.meta.url)).resolve('vite'));
const at = (p) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));

/** The reader that runs in pages, and a small player for boards. */
export async function bundles() {
  const dir = await mkdtemp(join(tmpdir(), 'lakar-motion-'));
  try {
    const entry = join(dir, 'player.js');
    await writeFile(entry, `export { mountBoard, motionSpecs, startMotion } from ${JSON.stringify(at('render/dist/index.js'))};\nexport { ANIMATION_PRESETS } from ${JSON.stringify(at('schema/dist/index.js'))};`);
    await Promise.all([bundleEntry('page', dir), build({ root: dir, configFile: false, logLevel: 'error', publicDir: false, build: { outDir: join(dir, 'out'), minify: false, lib: { entry, formats: ['iife'], name: 'Player', fileName: () => 'player.js' } } })]);
    return { reader: await readFile(join(dir, 'page-capture.js'), 'utf8'), player: await readFile(join(dir, 'out', 'player.js'), 'utf8') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Play and import one page. `truth` = places of moving elements during the recording. */
export async function recordPage({ chromium, page, fetch, reader, scripts = true, width = 1440, height = 900, play = 'playable', generics, fonts = () => undefined, measure }) {
  let truth = [];
  const launch = () => chromium.launch({ headless: true, args: [...CHROMIUM_ARGS, ...ISOLATED_BROWSER_ARGS] });
  const started = Date.now();
  const payload = await capturePage(launch, page, { width, height, reader, fetch, scripts, play, onTruth: (t) => (truth = t), ...(generics ? { generics } : {}) });
  const captured = Date.now();
  const imported = await importCapture(payload, { fonts, ...(measure ? { measure } : {}) });
  return { payload, imported, truth, ms: { play: captured - started, import: Date.now() - captured } };
}

/** The imported tree as a document of its own. */
export async function documentOf(imported, node = imported.node) {
  const doc = createDocument();
  const ops = [
    ...(imported.fonts ? [{ op: 'setFonts', fonts: imported.fonts }] : []),
    ...(imported.keyframes ? [{ op: 'setKeyframes', keyframes: imported.keyframes }] : []),
    { op: 'insert', parentId: doc.pages[0].id, node },
  ];
  return resolveDocument((await transact(doc, { sessionId: 'check', description: 'check' }, (tx) => applyOps(tx, ops))).doc);
}

const KIND = { load: ['load'], stop: ['inView'], back: ['scroll'], hover: ['hover'], pointer: ['pointer'] };

/**
 * Worst and mean distance between page and board per kind of motion. Elements whose motion is only
 * approximated are counted apart (`load~`). Distances are of the movement (how far each has come
 * from its place at rest), so a layout that is a pixel off does not count twice.
 */
export async function compareMotion(browser, { payload, imported, truth }, player, { width = 1440, height = 900, limit = 400 } = {}) {
  const doc = await documentOf(imported);
  const boardId = doc.pages[0].children[0].id;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const files = new Map([...imported.assets, ...(imported.fontFiles ?? [])].map((a) => [a.sha ?? a.id ?? a.assetId, a.bytes]));
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body{margin:0}#r{position:relative}</style><div id="r"></div>' });
    const body = files.get(u.pathname.split('/').pop());
    return body ? route.fulfill({ body, contentType: 'application/octet-stream' }) : route.abort();
  });
  await page.goto('http://board.test/');
  await page.addScriptTag({ content: player });
  const ids = new Map();
  const has = new Map();
  const loops = new Set();
  const carried = new Set();
  const walk = (n, above) => {
    const list = (n.animations ?? []).map((a) => a.trigger ?? 'load');
    const loop = above || (n.animations ?? []).some((a) => a.iterations === 'infinite');
    if (loop) loops.add(n.id);
    has.set(n.id, new Set(list));
    for (const c of n.children ?? []) {
      if (list.length || carried.has(n.id)) carried.add(c.id);
      walk(c, loop);
    }
  };
  walk(doc.pages[0].children[0], false);
  for (const [ref, list] of imported.elements ?? []) ids.set(ref, list);
  await page.evaluate(({ doc, boardId }) => {
    const root = document.getElementById('r');
    const mount = (mode) => Player.mountBoard(doc, boardId, root, { assetBase: '/assets/', presets: Player.ANIMATION_PRESETS, animationMode: mode });
    const paths = [];
    const collect = (n) => { if (n.type === 'path') paths.push(n); (n.children ?? []).forEach(collect); };
    collect(doc.pages[0].children[0]);
    // A layer inside a drawing is as large as the drawing; an unseen copy of its path tells where the shape itself is.
    const probe = () => {
      for (const n of paths) {
        const el = root.querySelector(`[data-lakar-id="${n.id}"]`);
        if (!el) continue;
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', n.viewBox.join(' '));
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;overflow:visible;visibility:hidden;pointer-events:none';
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', n.d);
        path.dataset.probe = '';
        svg.append(path);
        el.append(svg);
      }
    };
    const shape = (id) => {
      const el = root.querySelector(`[data-lakar-id="${id}"]`);
      return el && (el.querySelector(':scope > svg > path[data-probe]') ?? el);
    };
    window.check = {
      mount, root,
      frames: async (n = 2) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); },
      read: (lists) => lists.map((list) => {
        const boxes = list.map((id) => { const el = shape(id); if (!el) return undefined; const r = el.getBoundingClientRect(); let o = 1; for (let e = el; e && e !== root; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return [r.left + scrollX, r.top + scrollY, r.right + scrollX, r.bottom + scrollY, o]; }).filter(Boolean);
        return boxes.length ? boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4])]) : undefined;
      }),
      play: () => {
        mount('present');
        probe();
        const board = doc.pages[0].children[0];
        Player.startMotion(root, Player.motionSpecs(board, doc.keyframes, Player.ANIMATION_PRESETS, { inView: true }).map((s) => ({ ...s, smooth: 0 })), { board: boardId });
      },
      timed: () => document.getAnimations().filter((a) => a instanceof CSSAnimation && a.timeline === document.timeline),
    };
    // Resting places come from the layers themselves, without any of their animations.
    const still = structuredClone(doc);
    const strip = (n) => { delete n.animations; (n.children ?? []).forEach(strip); };
    strip(still.pages[0].children[0]);
    Player.mountBoard(still, boardId, root, { assetBase: '/assets/' });
    probe();
  }, { doc, boardId });
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]));

  const rest = new Map(truth.filter((s) => s.kind === 'rest').map((s) => [s.ref, s]));
  const refs = [...rest.keys()].filter((r) => ids.get(r)?.length);
  const read = async (list) => (list.length ? page.evaluate((lists) => check.read(lists), list.map((r) => ids.get(r))) : []);
  const home = new Map((await read(refs)).map((v, i) => [refs[i], v]));
  await page.evaluate(() => check.play());
  await page.evaluate(() => check.frames(3));
  await page.evaluate(() => { window.opening = check.timed().filter((a) => a.playState === 'running'); });

  const kinds = {};
  // Elements with motion that could only be approximated are counted apart, as `kind~`.
  const data = JSON.parse(gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));
  const rough = new Set(data.recording.animations.filter((a) => a.how === 'rough').map((a) => a.ref));
  const missed = new Map();
  // Several things laid out elsewhere by the same distance: the page moved them, not a motion.
  const shifts = new Map();
  /** Distance that layout moved by → the different places that were hovered when it had. */
  const slides = new Map();
  for (const s of truth) if (s.kind === 'hover' && rest.has(s.ref)) {
    const by = Math.round(s.l - rest.get(s.ref).l);
    if (by) slides.set(by, (slides.get(by) ?? new Set()).add(s.on));
  }
  for (const s of truth) if (s.kind === 'load' && rest.has(s.ref)) {
    const by = Math.round(s.l - rest.get(s.ref).l);
    if (Math.abs(by) > 3) shifts.set(`${s.t} ${by}`, (shifts.get(`${s.t} ${by}`) ?? 0) + 1);
  }
  const note = (kind, s, got, was) => {
    const [a, b] = [rest.get(s.ref), was ?? home.get(s.ref)];
    if (!a || !b || !got) return;
    // While the page is still finding its height, places say nothing about motion.
    if (kind === 'load' && (Math.abs(s.tall - a.tall) > 3 || shifts.get(`${s.t} ${Math.round(s.l - a.l)}`) >= 5)) return;
    // A page that grew or shrank after its opening has moved everything below, which is not what the pointer did.
    const slid = kind === 'hover' && (slides.get(Math.round(s.l - a.l))?.size ?? 0) >= 5 ? s.l - a.l : 0;
    const own = rough.has(s.ref) ? `${kind}~` : kind;
    const site = [s.x - a.x, s.top - a.top - slid, s.x + s.w - a.x - a.w, s.top + s.h - a.top - a.h - slid];
    const board = [0, 1, 2, 3].map((i) => got[i] - b[i]);
    const px = Math.max(...site.map((v, i) => Math.abs(v - board[i])));
    // What is invisible in both is in no wrong place.
    const seen = Math.max(s.o, got[4]) > 0.02;
    const k = (kinds[own] ??= { samples: 0, layers: new Set(), px: 0, opacity: 0, maxPx: 0, maxOpacity: 0, over: 0, worst: [] });
    const o = Math.abs(s.o - got[4]);
    k.samples++;
    k.layers.add(s.ref);
    k.opacity += o;
    k.maxOpacity = Math.max(k.maxOpacity, o);
    if (seen) {
      k.px += px;
      k.maxPx = Math.max(k.maxPx, px);
    }
    if ((seen && px > 3) || o > 0.05) k.over++;
    if ((seen && px > 1.5) || o > 0.03) k.worst.push({ ref: s.ref, id: ids.get(s.ref)[0], t: Math.round(s.t), y: Math.round(s.y), at: s.at, px: +px.toFixed(2), o: +o.toFixed(3), site: [...site.map(Math.round), +s.o.toFixed(2)], board: [...board.map(Math.round), +got[4].toFixed(2)] });
  };
  const off = (s, got) => {
    const [a, b] = [rest.get(s.ref), home.get(s.ref)];
    return a && b ? Math.max(Math.abs(s.x - a.x - got[0] + b[0]), Math.abs(s.top - a.top - got[1] + b[1])) : 0;
  };
  const wants = (s, kind) => {
    const list = ids.get(s.ref);
    if (!list?.length) return false;
    if (kind !== 'load' && list.some((id) => loops.has(id))) return false;
    if (list.some((id) => KIND[kind].some((t) => has.get(id)?.has(t)))) return true;
    const a = rest.get(s.ref);
    // Never seen, or only pushed along by a page that is still taking its final shape.
    if (a && s.o > 0.02 && Math.abs(s.l - a.l) <= 1 && (Math.abs(s.x - a.x) > 3 || Math.abs(s.top - a.top) > 3) && /^(load|stop|back)$/.test(s.kind) && !list.some((id) => has.get(id)?.size || carried.has(id))) missed.set(s.ref, kind);
    return false;
  };
  /** Reveals that never began although the page was scrolled all the way. */
  const waiting = new Set();
  const pick = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));
  const group = (kind, key) => {
    const out = new Map();
    for (const s of truth) if (s.kind === kind && wants(s, kind)) out.set(key(s), [...(out.get(key(s)) ?? []), s]);
    return out;
  };

  for (const [t, list] of pick([...group('load', (s) => s.t)], 40)) {
    const some = list.slice(0, limit);
    const seek = async (t) => {
      await page.evaluate((t) => { for (const a of window.opening) { a.pause(); a.currentTime = Math.max(0, t); } }, t);
      return read(some.map((s) => s.ref));
    };
    const got = await seek(t);
    // A loop leaps back between two frames; which side of the leap a moment falls on is chance.
    const leaps = some.flatMap((s, i) => (got[i] && ids.get(s.ref).some((id) => loops.has(id)) && off(s, got[i]) > 20 ? [i] : []));
    if (leaps.length) for (const near of [await seek(t - 17), await seek(t + 17)]) for (const i of leaps) if (near[i] && off(some[i], near[i]) < off(some[i], got[i])) got[i] = near[i];
    some.forEach((s, i) => note('load', s, got[i]));
  }
  await page.evaluate(() => { for (const a of window.opening) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish(); });
  for (const [y, list] of group('stop', (s) => s.y)) {
    const before = await page.evaluate(async (y) => { const on = new Set(document.querySelectorAll('[data-lakar-inview]')); scrollTo(0, y); await check.frames(4); window.fresh = [...document.querySelectorAll('[data-lakar-inview]')].filter((e) => !on.has(e)); return window.fresh.length; }, y);
    void before;
    const times = new Map();
    for (const s of list) times.set(s.t, [...(times.get(s.t) ?? []), s]);
    for (const [t, some] of pick([...times], 12)) {
      await page.evaluate((t) => { for (const el of window.fresh) for (const a of el.getAnimations({ subtree: true })) { if (a.effect.target.closest('[data-lakar-id]') !== el || a.effect.getTiming().delay < 0) continue; a.pause(); a.currentTime = t; } }, t);
      const now = await page.evaluate(() => window.fresh.map((e) => e.dataset.lakarId));
      const mine = some.filter((s) => ids.get(s.ref).some((id) => now.includes(id))).slice(0, limit);
      const got = await read(mine.map((s) => s.ref));
      mine.forEach((s, i) => note('inView', s, got[i]));
    }
    await page.evaluate(() => { for (const el of window.fresh) for (const a of el.getAnimations({ subtree: true })) if (a.effect.target.closest('[data-lakar-id]') === el && a.effect.getTiming().delay >= 0) try { a.finish(); } catch { a.play(); } });
  }
  // Pass the places that were not measured too, as a reader of the board would.
  await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await check.frames(2); } });
  if (truth.some((s) => s.kind === 'stop')) for (const id of await page.evaluate((ids) => ids.filter((id) => { const el = check.root.querySelector(`[data-lakar-id="${id}"]`); return el && !el.hasAttribute('data-lakar-inview'); }), [...has].filter(([, t]) => t.has('inView')).map(([id]) => id))) waiting.add(id);
  for (const [y, list] of pick([...group('back', (s) => s.y)], 40)) {
    await page.evaluate(async (y) => { scrollTo(0, y); await check.frames(3); }, y);
    const got = await read(list.slice(0, limit).map((s) => s.ref));
    list.slice(0, limit).forEach((s, i) => note('scroll', s, got[i]));
  }
  await page.evaluate(async () => { scrollTo(0, 0); await check.frames(3); });
  const center = async (id) => page.evaluate(async (id) => { const el = check.root.querySelector(`[data-lakar-id="${id}"]`); if (!el) return undefined; el.scrollIntoView({ block: 'center' }); await check.frames(3); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, down: scrollY, top: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(`[data-lakar-id="${id}"]`) !== null }; }, id);
  const settle = () => page.evaluate(async () => { await check.frames(2); for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish(); await check.frames(1); });
  const moved = new Map([...group('hover', (s) => s.on)].map(([on, list]) => [on, [...new Map(list.map((s) => [s.ref, s])).values()]]));
  for (const [on, list] of pick([...moved], 40)) {
    const id = ids.get(on)?.[0];
    const c = id && (await center(id));
    if (!c || !c.top) continue;
    // Pinned parts have moved with the page: only the change under the pointer counts.
    await page.mouse.move(0, 0);
    await settle();
    const was = await read(list.slice(0, limit).map((s) => s.ref));
    await page.mouse.move(c.x + c.w / 2, c.y + c.h / 2);
    await settle();
    const got = await read(list.slice(0, limit).map((s) => s.ref));
    // The pointer stays over one thing: what sits on top of it reacts as well, so only its own parts are compared.
    list.slice(0, limit).forEach((s, i) => note('hover', s, got[i], was[i]));
  }
  await page.mouse.move(0, 0);
  for (const [, list] of pick([...group('pointer', (s) => `${s.on ?? ''} ${s.at} ${s.t}`)], 60)) {
    const { on, at } = list[0];
    const c = on ? ids.get(on)?.[0] && (await center(ids.get(on)[0])) : (await page.evaluate(() => scrollTo(0, 0)), { x: 0, y: 0, w: width, h: height });
    if (!c) continue;
    await page.mouse.move(c.x + Math.min(c.w - 1, c.w * at[0]), c.y + Math.min(c.h - 1, c.h * at[1]));
    await page.evaluate(() => check.frames(3));
    const got = await read(list.slice(0, limit).map((s) => s.ref));
    list.slice(0, limit).forEach((s, i) => {
      // Parts that stay in place have moved with the page on the way here.
      const [b, down] = [home.get(s.ref), c.down ?? 0];
      const stays = b && got[i] && down > 120 && Math.abs(got[i][1] - b[1] - down) < 60;
      note('pointer', s, got[i], stays ? [b[0], b[1] + down, b[2], b[3] + down, b[4]] : undefined);
    });
  }
  await context.close();
  const out = {};
  for (const [kind, k] of Object.entries(kinds)) out[kind] = { layers: k.layers.size, samples: k.samples, meanPx: k.px / k.samples, maxPx: k.maxPx, meanOpacity: k.opacity / k.samples, maxOpacity: k.maxOpacity, over: k.over, worst: k.worst.sort((a, b) => b.px + b.o * 60 - a.px - a.o * 60).slice(0, 12) };
  return { kinds: out, waiting: [...waiting], missed: [...missed].map(([ref, kind]) => ({ ref, kind, id: ids.get(ref)?.[0] })) };
}
