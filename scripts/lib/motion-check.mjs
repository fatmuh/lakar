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
import { CHROMIUM_ARGS, fontFaceInit, fontRequests } from '../../packages/render/dist/index.js';
import { documentFaces } from '../../packages/render/dist/fonts.js';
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
export async function compareMotion(browser, { payload, imported, truth }, player, { width = 1440, height = 900, limit = 400, /** Lakar's own fonts, which the board's other texts use. */ registry, /** The tree before its repeated parts became components. */ whole } = {}) {
  const doc = await documentOf(imported);
  const boardId = doc.pages[0].children[0].id;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const files = new Map([...imported.assets, ...(imported.fontFiles ?? [])].map((a) => [a.sha ?? a.id ?? a.assetId, a.bytes]));
  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><style>body{margin:0}#r{position:relative}</style><div id="r"></div>' });
    const own = registry && /^\/fonts\/([^/]+)\/([^/]+)$/.exec(u.pathname);
    const path = own && registry.filePath(own[1], own[2]);
    if (path) return route.fulfill({ path, contentType: 'font/woff2' });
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
  // Layers that are part of an instance now have other names on the board; the tree is the same.
  const now = new Map();
  const pair = (a, b) => { now.set(a.id, b.id); (a.children ?? []).forEach((c, i) => b.children?.[i] && pair(c, b.children[i])); };
  if (whole) pair(whole, doc.pages[0].children[0]);
  for (const [ref, list] of imported.elements ?? []) ids.set(ref, whole ? list.map((id) => now.get(id) ?? id) : list);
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
  // The app adds fonts next to a board, so the board does not bring them: the site's own, and Lakar's for the rest.
  const found = documentFaces(fontRequests(doc.pages[0].children[0]), doc.fonts, '/assets/');
  const faces = [...found.faces, ...(registry ? registry.resolveFaces(found.rest.filter((r) => registry.has(r))) : [])].map((f) => fontFaceInit(f));
  await page.evaluate((faces) => Promise.race([new Promise((r) => setTimeout(r, 5000)), Promise.allSettled(faces.map((f) => {
    const face = new FontFace(f.family, f.source, f.descriptors);
    document.fonts.add(face);
    return face.load();
  }))]), [...new Map(faces.map((f) => [f.key, f])).values()]);
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]));

  const rest = new Map(truth.filter((s) => s.kind === 'rest').map((s) => [s.ref, s]));
  const refs = [...rest.keys()].filter((r) => ids.get(r)?.length);
  const read = async (list) => (list.length ? page.evaluate((lists) => check.read(lists), list.map((r) => ids.get(r) ?? [])) : []);
  const home = new Map((await read(refs)).map((v, i) => [refs[i], v]));
  await page.evaluate(() => check.play());
  await page.evaluate(() => check.frames(3));
  await page.evaluate(() => { window.opening = check.timed().filter((a) => a.playState === 'running'); });

  const kinds = {};
  // Elements with motion that could only be approximated are counted apart, as `kind~`.
  const data = JSON.parse(gunzipSync(Buffer.from(payload, 'base64')).toString('utf8'));
  const rough = new Set(data.recording.animations.filter((a) => a.how === 'rough').map((a) => a.ref));
  const missed = new Map();
  // Several things laid out elsewhere by the same distance at one moment: the page moved them, not a motion.
  const moment = (s) => `${s.kind} ${s.phase ?? ''} ${s.t.toFixed(1)} ${s.y} ${s.on ?? ''} ${s.at ?? ''}`;
  const shifts = new Map(), places = new Map();
  const slid = (s) => Math.round(s.l - (s.was ?? rest.get(s.ref)).l);
  for (const s of truth) if (s.kind !== 'rest' && rest.has(s.ref)) {
    places.set(`${s.ref} ${moment(s)}`, s);
    if (Math.abs(slid(s)) > 3) shifts.set(`${moment(s)} ${slid(s)}`, (shifts.get(`${moment(s)} ${slid(s)}`) ?? 0) + 1);
  }
  const pushed = (s) => (shifts.get(`${moment(s)} ${slid(s)}`) ?? 0) >= 5;
  /** Site minus board of the left, top, right and bottom edge, and both opacities. */
  const gap = (s, got, was) => {
    const a = s.was ?? rest.get(s.ref), b = was ?? home.get(s.ref);
    if (!a || !b || !got) return undefined;
    const by = pushed(s) ? s.l - a.l : 0;
    const site = [s.x - a.x, s.top - a.top - by, s.x + s.w - a.x - a.w, s.top + s.h - a.top - a.h - by];
    const board = [0, 1, 2, 3].map((i) => got[i] - b[i]);
    return { site, board, d: site.map((v, i) => v - board[i]), page: s.o, o: s.was && was ? Math.min(1, Math.max(0, got[4] - was[4] + s.was.o)) : got[4] };
  };
  const KINDS = { load: 'load', stop: 'inView', back: 'scroll', hover: 'hover', pointer: 'pointer' };
  const plays = (ref, kind) => (ids.get(ref) ?? []).some((id) => has.get(id)?.has(KINDS[kind]));
  /** Everything needed to compare `list`: also what is around each of them. */
  const around = (list) => [...new Set(list.flatMap((s) => [s.ref, ...(rest.get(s.ref)?.up ? [rest.get(s.ref).up] : [])]))];
  const readAll = async (list) => { const refs = around(list); return new Map((await read(refs)).map((v, i) => [refs[i], v])); };
  // A row that runs for ever may be anywhere on its way: what counts is its speed.
  const laps = new Map(), starts = new Map();
  for (const a of data.recording.animations) {
    const [x, y] = [a.steps[0].props.translate, a.steps[1]?.props.translate];
    if (a.iterations === 'infinite' && a.steps.length === 2 && (a.direction ?? 'normal') === 'normal' && x?.every(Number.isFinite) && y?.every(Number.isFinite)) laps.set(a.ref, [0, 1].map((i) => (Math.abs(y[i] - x[i]) > 20 ? Math.abs(y[i] - x[i]) : 0)));
  }
  const unwound = (s, d) => {
    const lap = laps.get(s.ref), k = `${s.ref} ${s.phase ?? ''} ${s.kind}`;
    if (!lap) return d;
    if (!starts.has(k) && s.o > 0.02) starts.set(k, d);
    return d.map((v, i) => { const off = v - (starts.get(k) ?? d)[i], by = lap[i % 2]; return by ? off - Math.round(off / by) * by : off; });
  };
  const compare = (s, got, was) => {
    const g = gap(s, got.get(s.ref), was?.get(s.ref));
    if (!g) return undefined;
    // Inside something that moves on the page and stands still on the board, only its own motion counts.
    const up = rest.get(s.ref)?.up, u = up && !plays(up, s.kind) && places.get(`${up} ${moment(s)}`);
    const o = u && gap(u, got.get(up), was?.get(up));
    let { d, o: board } = g;
    if (o && (Math.max(...o.d.map(Math.abs)) > 3 || Math.abs(o.page - o.o) > 0.05)) {
      d = [d[0] - o.d[0], d[1] - o.d[1], d[2] - o.d[0], d[3] - o.d[1]];
      board = o.o > 0.01 ? Math.min(1, (board * o.page) / o.o) : g.page;
    }
    d = unwound(s, d);
    // What is invisible in both is in no wrong place.
    return { ...g, px: Math.max(s.o, board) > 0.02 ? Math.max(...d.map(Math.abs)) : 0, off: Math.abs(s.o - board), far: Math.max(...g.site.map(Math.abs)) };
  };
  const bad = (c) => c && (c.px > 3 || c.off > 0.05);
  const better = (a, b) => (!a || (b && b.px / 3 + b.off / 0.05 < a.px / 3 + a.off / 0.05) ? b : a);
  const wrong = new Map();
  const note = (kind, s, c) => {
    if (!c) return;
    const own = rough.has(s.ref) ? `${kind}~` : kind;
    const k = (kinds[own] ??= { samples: 0, layers: new Set(), px: 0, opacity: 0, maxPx: 0, maxOpacity: 0, over: 0, worst: [] });
    k.samples++;
    k.layers.add(s.ref);
    k.opacity += c.off;
    k.maxOpacity = Math.max(k.maxOpacity, c.off);
    k.px += c.px;
    k.maxPx = Math.max(k.maxPx, c.px);
    const far = rough.has(s.ref) ? c.px > Math.max(12, c.far * 0.05) || c.off > 0.12 : bad(c);
    if (!far) return;
    k.over++;
    wrong.set(`${own} ${s.ref}`, true);
    k.worst.push({ ref: s.ref, id: ids.get(s.ref)[0], name: rest.get(s.ref)?.name, t: Math.round(s.t), y: Math.round(s.y), at: s.at, on: s.on, px: +c.px.toFixed(2), o: +c.off.toFixed(3), site: [...c.site.map(Math.round), +s.o.toFixed(2)], board: [...c.board.map(Math.round), +c.o.toFixed(2)] });
  };
  const wants = (s, kind) => {
    const list = ids.get(s.ref);
    if (!list?.length || !rest.has(s.ref)) return false;
    if (kind !== 'load' && !(kind === 'stop' && laps.has(s.ref)) && list.some((id) => loops.has(id))) return false;
    // While the page is still finding its height, places say nothing about motion.
    if (kind === 'load' && (Math.abs(s.tall - rest.get(s.ref).tall) > 3 || pushed(s))) return false;
    if (list.some((id) => KIND[kind].some((t) => has.get(id)?.has(t)))) return true;
    const a = rest.get(s.ref), u = a.up && places.get(`${a.up} ${moment(s)}`), b = a.up && rest.get(a.up);
    // Never seen, or carried along by what is around it: that one counts.
    const by = u && b ? [u.x - b.x, u.top - b.top] : [0, 0];
    if (s.o > 0.02 && Math.abs(slid(s)) <= 1 && Math.hypot(s.x - a.x - by[0], s.top - a.top - by[1]) > 3 && /^(load|stop|back)$/.test(s.kind) && !list.some((id) => has.get(id)?.size)) missed.set(s.ref, kind);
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
  /** Compare at `t`, and a frame earlier and later where that is off: recording is no finer, and nobody sees it. */
  const timed = async (kind, t, some, seek) => {
    await seek(t);
    const got = await readAll(some);
    const list = some.map((s) => compare(s, got));
    if (list.some(bad)) for (const near of [t - 17, t + 17]) {
      await seek(near);
      const again = await readAll(some.filter((_, i) => bad(list[i])));
      some.forEach((s, i) => bad(list[i]) && (list[i] = better(list[i], compare(s, again))));
    }
    some.forEach((s, i) => note(kind, s, list[i]));
  };

  for (const [t, list] of pick([...group('load', (s) => s.t)], 40)) await timed('load', t, list.slice(0, limit), (t) => page.evaluate((t) => { for (const a of window.opening) { a.pause(); a.currentTime = Math.max(0, t); } }, t));
  await page.evaluate(() => { for (const a of window.opening) if (a.effect.getComputedTiming().endTime !== Infinity) a.finish(); });
  // A reveal is compared with the stop it was copied from.
  const shownAt = new Map();
  const begins = new Map(truth.filter((s) => s.kind === 'stop' && s.abs !== undefined).map((s) => [s.phase, s.abs - s.t]));
  for (const [ref, list] of group('stop', (s) => s.ref)) {
    const byPhase = Map.groupBy(list, (s) => s.phase ?? s.y);
    const range = (l) => ['x', 'top', 'w', 'h'].reduce((n, k) => n + Math.max(...l.map((s) => s[k])) - Math.min(...l.map((s) => s[k])), 0) + 300 * (Math.max(...l.map((s) => s.o)) - Math.min(...l.map((s) => s.o)));
    const all = [...byPhase.values()].map((l) => ({ l, r: range(l) }));
    // It may have begun at the end of a stop and have been measured in the next ones only: time goes on from there.
    const plays = rest.get(ref).plays, next = all.find(({ l }) => l[0].phase > plays);
    if (begins.has(plays) && next && !byPhase.has(plays)) for (const s of next.l) s.t = s.abs - begins.get(plays);
    shownAt.set(ref, all.find(({ l }) => l[0].phase === plays) ?? (begins.has(plays) ? next : undefined) ?? all.sort((a, b) => b.r - a.r)[0]);
  }
  const elsewhere = new Set();
  const stops = [...new Set(truth.filter((s) => s.kind === 'stop').map((s) => s.y))].sort((a, b) => a - b);
  for (const y of stops) {
    const now = await page.evaluate(async (y) => { const on = new Set(document.querySelectorAll('[data-lakar-inview]')); scrollTo(0, y); await check.frames(4); window.fresh = [...document.querySelectorAll('[data-lakar-inview]')].filter((e) => !on.has(e));
      // Short ones are over by now and no longer listed: begin again and keep them.
      for (const e of window.fresh) e.removeAttribute('data-lakar-inview');
      void document.body.offsetHeight;
      for (const e of window.fresh) getComputedStyle(e).animationName;
      for (const e of window.fresh) e.setAttribute('data-lakar-inview', '');
      window.reveals = window.fresh.flatMap((e) => e.getAnimations({ subtree: true }).filter((a) => a.effect.target.closest('[data-lakar-id]') === e));
      return window.fresh.map((e) => e.dataset.lakarId); }, y);
    const mine = [...shownAt].filter(([ref, { r }]) => r > 1 && ids.get(ref).some((id) => now.includes(id)));
    for (const [ref, { l }] of mine) if (Math.abs(l[0].y - y) > height * 0.75) elsewhere.add(ref);
    const times = Map.groupBy(mine.flatMap(([, { l }]) => l), (s) => Math.round(s.t));
    for (const [, some] of pick([...times].sort(([a], [b]) => a - b), 14)) await timed('inView', some[0].t, some.slice(0, limit), (t) => page.evaluate((t) => { for (const a of window.reveals) { a.pause(); a.currentTime = Math.max(0, t); } }, t));
    await page.evaluate(() => { for (const a of window.reveals) try { a.finish(); } catch { a.play(); } });
  }
  // Pass the places that were not measured too, as a reader of the board would.
  await page.evaluate(async () => { for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * 0.8) { scrollTo(0, y); await check.frames(2); } });
  if (stops.length) for (const id of await page.evaluate((ids) => ids.filter((id) => { const el = check.root.querySelector(`[data-lakar-id="${id}"]`); return el && !el.hasAttribute('data-lakar-inview'); }), [...has].filter(([, t]) => t.has('inView')).map(([id]) => id))) waiting.add(id);
  for (const [y, list] of pick([...group('back', (s) => s.y)], 40)) {
    await page.evaluate(async (y) => { scrollTo(0, y); await check.frames(3); }, y);
    const some = list.slice(0, limit), got = await readAll(some);
    for (const s of some) note('scroll', s, compare(s, got));
  }
  await page.evaluate(async () => { scrollTo(0, 0); await check.frames(3); });
  const settle = () => page.evaluate(async () => { await check.frames(2); for (const a of document.getAnimations()) if (a.timeline === document.timeline && a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity) a.finish(); await check.frames(1); });
  /** Bring the layer of `on` into view and find a point over it that is over no other place in `others`. */
  const aim = async (on, others) => page.evaluate(async ({ id, others }) => {
    const el = check.root.querySelector(`[data-lakar-id="${id}"]`);
    if (!el) return undefined;
    el.scrollIntoView({ block: 'center' });
    await check.frames(3);
    const r = el.getBoundingClientRect();
    const box = { x: r.left, y: r.top, w: r.width, h: r.height, down: scrollY };
    for (const [px, py] of [[0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.1], [0.5, 0.9], [0.04, 0.08], [0.96, 0.92]]) {
      const at = [r.left + r.width * px, r.top + r.height * py];
      const hit = document.elementFromPoint(...at);
      if (!hit || !el.contains(hit)) continue;
      let clear = true;
      for (let e = hit; e && e !== el; e = e.parentElement) if (others.includes(e.dataset.lakarId)) clear = false;
      if (clear) return { ...box, at };
    }
    return { ...box };
  }, { id: ids.get(on)?.[0], others });
  // Which layers react to which element under the pointer.
  const answers = new Set(data.recording.animations.flatMap((a) => (a.trigger === 'hover' && a.steps.some((s) => Object.keys(s.props).some((n) => /^(translate|rotate|scale|matrix|opacity|width|height)$/.test(n))) ? [a.ref, ...(ids.get(a.ref) ?? [])].map((id) => `${a.from[0]} ${id}`) : [])));
  // A drawing and the one part of it that moves are the same layer.
  const above = (ref) => { const out = []; for (let r = rest.get(ref)?.up; r && out.length < 50; r = rest.get(r)?.up) out.push(r); return out; };
  const related = (ref, on) => [...rest.keys()].some((r) => answers.has(`${on} ${r}`) && (above(ref).includes(r) || above(r).includes(ref)) && ids.get(r)?.some((id) => ids.get(ref).includes(id)));
  const moved = new Map([...group('hover', (s) => s.on)].map(([on, list]) => [on, list.filter((s) => answers.has(`${on} ${s.ref}`) || (ids.get(s.ref).some((id) => answers.has(`${on} ${id}`)) && !related(s.ref, on)))]).filter(([, list]) => list.length).map(([on, list]) => [on, [...Map.groupBy(list, (s) => s.ref).values()].map(([a, b]) => {
    // Style sheets and scripts were tried one after the other; on the board both answer at once.
    if (!b?.was || !a.was) return a;
    return { ...a, x: a.x + b.x - b.was.x, top: a.top + b.top - b.was.top, w: a.w + b.w - b.was.w, h: a.h + b.h - b.was.h, o: b.was.o > 0.01 ? Math.min(1, (a.o * b.o) / b.was.o) : a.o };
  })]));
  const triggers = [...moved.keys()].flatMap((on) => ids.get(on)?.[0] ?? []);
  for (const [on, list] of pick([...moved], 40)) {
    const own = ids.get(on)?.[0];
    const c = own && (await aim(on, triggers.filter((id) => id !== own)));
    if (!c?.at) continue;
    // Pinned parts have moved with the page: only the change under the pointer counts.
    await page.mouse.move(0, 0);
    await settle();
    const some = list.slice(0, limit), was = await readAll(some);
    await page.mouse.move(...c.at);
    await settle();
    const got = await readAll(some);
    for (const s of some) note('hover', s, compare(s, got, was));
  }
  await page.mouse.move(0, 0);
  for (const [, list] of pick([...group('pointer', (s) => `${s.on ?? ''} ${s.at} ${s.t}`)], 60)) {
    const { on, at } = list[0];
    const c = on ? ids.get(on)?.[0] && (await aim(on, [])) : (await page.evaluate(() => scrollTo(0, 0)), { x: 0, y: 0, w: width, h: height, down: 0 });
    if (!c) continue;
    await page.mouse.move(c.x + Math.min(c.w - 1, c.w * at[0]), c.y + Math.min(c.h - 1, c.h * at[1]));
    await page.evaluate(() => check.frames(3));
    const some = list.slice(0, limit), got = await readAll(some);
    for (const s of some) {
      // Parts that stay in place have moved with the page on the way here.
      const [b, g] = [home.get(s.ref), got.get(s.ref)];
      const stays = b && g && c.down > 120 && Math.abs(g[1] - b[1] - c.down) < 60;
      note('pointer', s, compare(s, got, stays ? new Map([[s.ref, [b[0], b[1] + c.down, b[2], b[3] + c.down, b[4]]]]) : undefined));
    }
  }
  await context.close();
  const out = {};
  for (const [kind, k] of Object.entries(kinds)) out[kind] = { layers: k.layers.size, samples: k.samples, meanPx: k.px / k.samples, maxPx: k.maxPx, meanOpacity: k.opacity / k.samples, maxOpacity: k.maxOpacity, over: k.over, worst: k.worst.sort((a, b) => b.px + b.o * 60 - a.px - a.o * 60).slice(0, 40) };
  // Layers that are wider or narrower than on the page while nothing moves.
  const sizes = refs.flatMap((r) => { const a = rest.get(r), b = home.get(r); return a && b && Math.abs(b[2] - b[0] - a.w) > 3 ? [{ ref: r, id: ids.get(r)?.[0], name: a.name, page: +a.w.toFixed(1), board: +(b[2] - b[0]).toFixed(1) }] : []; });
  // Resting places, of the outermost layers that are elsewhere.
  const away = (r) => { const a = rest.get(r), b = home.get(r); return a && b && a.o > 0.02 ? [b[0] - a.x, b[1] - a.top] : undefined; };
  const astray = refs.flatMap((r) => {
    const by = away(r), up = rest.get(r).up && away(rest.get(r).up);
    return by && Math.hypot(...by) > 12 && !(up && Math.hypot(by[0] - up[0], by[1] - up[1]) < 4) ? [{ ref: r, id: ids.get(r)[0], name: rest.get(r).name, by: by.map(Math.round) }] : [];
  });
  return { sizes, moved: astray, kinds: out, wrong: [...wrong.keys()], waiting: [...waiting], elsewhere: [...elsewhere], missed: [...missed].map(([ref, kind]) => ({ ref, kind, id: ids.get(ref)?.[0], name: rest.get(ref)?.name })) };
}
