// Exported code with v26 motion: what is written (unit), and how it behaves when a real bundler builds the files and
// Lakar's Chromium opens them (plan-import-exact-motion, acceptance).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateCode, type CodegenFile, type CodeTarget } from '../packages/codegen/src/index.ts';
import { MOTION_RUNTIME_JS, MOTION_RUNTIME_TS } from '../packages/codegen/src/motion-runtime.ts';
import type { LakarDocument } from '../packages/schema/src/index.ts';
import { boardDoc, browserInstalled, ellipse, frame, freshPage, icon, ICON_GLYPHS, path, rect, start, stop } from '../packages/render/test/harness.ts';
// @ts-expect-error plain script without types
import { generated } from '../scripts/gen-motion-runtime.mjs';

type Loose = Record<string, any>;
const WORK = fileURLToPath(new URL('.motion-export', import.meta.url));
const kf = (steps: [number, Loose][]) => ({ steps: steps.map(([offset, props]) => ({ offset, props })) });
const KEYFRAMES = {
  rise: kf([[0, { opacity: 0 }], [1, { opacity: 1 }]]),
  tint: kf([[0, { fill: '#FF0000' }], [1, { fill: '#0000FF', strokeColor: '#00FF00' }]]),
  color: kf([[0, { color: '#FF0000' }], [1, { color: '#0000FF' }]]),
  slide: kf([[0, { translate: [-100, 0] }], [1, { translate: [100, 0] }]]),
  draw: kf([[0, { trim: [0, 0] }], [1, { trim: [0, 1] }]]),
};
const solid = (color: string) => ({ type: 'solid', color });
const clear = { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#00000000' }, { offset: 1, color: '#00000000' }] };
const make = (children: Loose[], size = { width: 400, height: 3000 }) => {
  const { doc, boardId } = boardDoc(children as never, size as never);
  (doc as Loose).keyframes = KEYFRAMES;
  return { doc: doc as unknown as LakarDocument, boardId };
};
const code = (made: ReturnType<typeof make>, target: CodeTarget = 'react-css', extra: Loose = {}) => generateCode(made.doc, { nodeId: made.boardId, target, icons: ICON_GLYPHS, ...extra });
const file = (files: readonly CodegenFile[], end: string) => files.find((f) => f.path.endsWith(end))?.contents ?? '';
const at = (top: number, props: Loose) => ({ position: 'absolute', x: 20, y: top, width: 100, height: 100, ...props });

describe('exported files', () => {
  it('the script is the same driver the canvas uses', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(fileURLToPath(new URL('../packages/codegen/src/motion-runtime.ts', import.meta.url)), 'utf8'), 'run: node scripts/gen-motion-runtime.mjs').toBe(generated());
    expect(MOTION_RUNTIME_TS).toContain('export function startMotion(');
    expect(MOTION_RUNTIME_JS).not.toContain('sourceMappingURL');
    expect(MOTION_RUNTIME_JS).not.toMatch(/^import /m);
  });

  it('hover that returns is plain CSS: no script, no client component', () => {
    const r = code(make([frame(at(0, { id: 'Card0001' }), [rect({ id: 'Rect0001', fills: [solid('#FF0000')], animations: [{ keyframesRef: 'tint', trigger: 'hover', revert: true, hoverUp: 1, durationMs: 300 }] })])]));
    expect(r.files.map((f) => f.path)).not.toContain('lakar-motion.ts');
    expect(file(r.files, '.tsx')).not.toContain('use client');
    expect(file(r.files, '.tsx')).toContain('data-lakar-id="Card0001"');
    expect(file(r.files, '.module.css')).toContain('[data-lakar-id="Card0001"]:hover [data-lakar-id="Rect0001"]{background-color:#0000FF!important}');
  });

  it('scroll uses native timelines with the script as a fallback; clipping layers do not capture them', () => {
    const scroll = { keyframesRef: 'slide', trigger: 'scroll', scroll: { range: [0, 0.5] } };
    const r = code(make([frame(at(0, { id: 'Card0001', clip: true }), [rect({ id: 'Rect0001', animations: [scroll] })])]));
    const css = file(r.files, '.module.css');
    expect(css).toContain('@supports (animation-timeline:view())');
    expect(css).toContain('animation-range:cover 0% cover 50%');
    expect(css).not.toContain('overflow: hidden');
    expect(css.match(/overflow: clip/g)).toHaveLength(2);
    expect(file(r.files, 'Test.tsx')).toContain('"fallback":true');
    // Smoothing needs the script everywhere.
    const smooth = code(make([rect({ id: 'Rect0001', animations: [{ ...scroll, scroll: { ...scroll.scroll, smoothMs: 200 } }] })]));
    expect(file(smooth.files, '.module.css')).not.toContain('@supports');
    expect(file(smooth.files, 'Test.tsx')).not.toContain('fallback');
  });

  it('JavaScript exports get a JavaScript script file, Tailwind exports an animations.css', () => {
    const made = make([rect({ id: 'Rect0001', animations: [{ keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'x' } }] })]);
    const js = code(made, 'react-tailwind', { typescript: false });
    expect(js.files.map((f) => f.path)).toEqual(['Test.jsx', 'lakar-motion.js', 'animations.css', 'tokens.css', 'theme.css']);
    expect(code(made, 'react-css', { components: false }).files).toEqual(code(made, 'react-css').files);
  });

  it('inner parts are marked, icons follow color, and the bottom fill stays reachable', () => {
    const r = code(
      make([
        rect({ id: 'Rect0001', fills: [solid('#FF0000'), clear], animations: [{ keyframesRef: 'tint' }] }),
        path('M0 0H100', [0, 0, 100, 10], { id: 'Path0001', width: 100, height: 10, stroke: { color: '#000000', width: 2, align: 'center' }, animations: [{ keyframesRef: 'draw' }] }),
        ellipse({ id: 'Arc00001', width: 50, height: 50, sweepDeg: 180, fills: [solid('#FF0000')], animations: [{ keyframesRef: 'tint' }] }),
        icon('lucide', 'house', { id: 'Icon0001', animations: [{ keyframesRef: 'color' }] }),
      ]),
    );
    const tsx = file(r.files, '.tsx');
    expect(tsx).toMatch(/<path [^>]*data-lakar-part="stroke"/);
    expect(tsx).toContain('data-lakar-part="fill"');
    expect(tsx).toContain('stroke="currentColor"');
    expect(file(r.files, '.module.css')).toContain('#00000000 100%), #FF0000;');
  });

  it('what cannot be exported is said, for React and Flutter', () => {
    const made = make([
      rect({ id: 'Rect0001', name: 'Hero', fills: [clear], animations: [{ keyframesRef: 'tint' }] }),
      rect({ id: 'Rect0002', name: 'Chip', animations: [{ keyframesRef: 'slide', trigger: 'prototype' }] }),
    ]);
    expect(code(made).warnings.map((w) => w.message)).toEqual([
      'Prototype-triggered animation on Chip is skipped in production export.',
      'Fill colour animation on Hero is ignored: its bottom fill is not a solid colour.',
    ]);
    expect(code(made, 'flutter').warnings.map((w) => w.message)).toEqual(expect.arrayContaining(['Animations on Hero are omitted by Flutter export.']));
  });

  it('components keep their motion, and an instance with its own animation is written inline', () => {
    const master = frame({ id: 'Master01', name: 'Button', width: 100, height: 40, fills: [solid('#FF0000')], animations: [{ keyframesRef: 'tint', trigger: 'hover', revert: true }], component: { props: [], slots: [] } }, []);
    const instance = (id: string, more: Loose = {}) => ({ type: 'instance', id, name: 'Button', componentId: 'Master01', ...more });
    const made = make([master, instance('Inst0001'), instance('Inst0002', { animations: [{ keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'x' } }] })]);
    const r = code(made);
    const css = file(r.files, 'Test.module.css');
    const tsx = file(r.files, 'Test.tsx');
    expect(css.match(/^\[data-lakar-id="Master01"\]:hover\{/gm)).toHaveLength(1);
    expect(css).not.toContain('Inst0001');
    expect(tsx.match(/<Button /g)).toHaveLength(2);
    expect(tsx).toContain('data-lakar-id="Inst0002"');
    expect(tsx).toContain('{"id":"Inst0002","i":0,"type":"pointer"');
  });

  it('a layer shown by a component prop keeps its motion, described once', () => {
    const badge = (id: string, more: Loose) => rect({ id, width: 10, height: 10, ...more });
    const master = frame(
      { id: 'Master01', name: 'Card', width: 100, height: 40, animations: [{ keyframesRef: 'tint', trigger: 'hover', revert: true }], component: { props: [{ name: 'isNew', type: 'boolean', default: false, binds: [{ nodeId: 'Badge001', prop: 'visible' }] }], slots: [] } },
      [badge('Badge001', { animations: [{ keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'x' } }] }), badge('Always01', { animations: [{ keyframesRef: 'rise' }] })],
    );
    const made = make([master, { type: 'instance', id: 'Inst0001', name: 'Card', componentId: 'Master01', props: { isNew: true } }, { type: 'instance', id: 'Inst0002', name: 'Card', componentId: 'Master01' }]);
    const r = code(made);
    expect(file(r.files, 'Test.tsx')).toContain('{"id":"Badge001","i":0,"type":"pointer"');
    expect(file(r.files, 'Test.module.css').match(/^\[data-lakar-id="Always01"\]\{/gm)).toHaveLength(1);
  });

  it('a component that reacts to hovering something around it is written inline', () => {
    const master = frame({ id: 'Master01', name: 'Arrow', width: 10, height: 10, animations: [{ keyframesRef: 'tint', trigger: 'hover', revert: true, hoverUp: 1 }], component: { props: [], slots: [] } }, []);
    const made = make([frame({ id: 'CardA001', width: 100, height: 40 }, [master]), frame({ id: 'CardB001', width: 100, height: 40 }, [{ type: 'instance', id: 'Inst0001', name: 'Arrow', componentId: 'Master01' } as never])]);
    const r = code(made);
    const css = file(r.files, 'Test.module.css');
    expect(css).toContain('[data-lakar-id="CardA001"]:hover [data-lakar-id="Master01"]');
    expect(css).toContain('[data-lakar-id="CardB001"]:hover [data-lakar-id="Inst0001"]');
    expect(file(r.files, 'Test.tsx')).not.toContain('<Arrow');
  });
});

/** Build the export with Vite, as an app would, and open it. */
async function open(files: readonly CodegenFile[], name: string, prepare?: (p: Page) => Promise<unknown>): Promise<Page> {
  const dir = join(WORK, name);
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.contents);
  }
  writeFileSync(join(dir, 'main.tsx'), `import { createRoot } from 'react-dom/client';\nimport App from './${files[0]!.path.replace(/\.tsx$/, '')}';\nimport './tokens.css';\ncreateRoot(document.getElementById('root')!).render(<App />);\n`);
  const viewer = createRequire(new URL('../packages/viewer/package.json', import.meta.url));
  const { build } = (await import(pathToFileURL(join(dirname(viewer.resolve('vite/package.json')), 'dist/node/index.js')).href)) as { build: (o: unknown) => Promise<unknown> };
  const out = await build({
    root: dir,
    configFile: false,
    logLevel: 'error',
    oxc: { jsx: { runtime: 'automatic', development: false } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, minify: false, cssMinify: false, rollupOptions: { input: join(dir, 'main.tsx') } },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((o) => (o as { output: { type: string; code?: string; source?: unknown; fileName: string }[] }).output);
  const js = chunks.filter((c) => c.type === 'chunk').map((c) => c.code).join('\n');
  const css = chunks.filter((c) => c.fileName.endsWith('.css')).map((c) => String(c.source)).join('\n');
  const page = await freshPage();
  await page.setViewportSize({ width: 400, height: 600 });
  await prepare?.(page);
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0}</style><style>${css}</style></head><body><div id="root"></div></body></html>`);
  await page.addScriptTag({ content: js, type: 'module' });
  await page.locator('#root > *').waitFor();
  return page;
}

describe.skipIf(!browserInstalled)('exported React code in Chromium', () => {
  beforeAll(start, 60_000);
  afterAll(async () => {
    await stop();
    rmSync(WORK, { recursive: true, force: true });
  });

  const style = (page: Page, id: string, prop: string) => page.locator(`[data-lakar-id="${id}"]`).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p as string), prop);
  const x = async (page: Page, id: string) => Number.parseFloat(await style(page, id, 'translate'));
  const red = async (page: Page) => Number(/\d+/.exec(await style(page, 'Hover001', 'background-color'))![0]);
  const scrollTo = async (page: Page, y: number) => {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const board = () =>
    make([
      rect(at(0, { id: 'Load0001', animations: [{ keyframesRef: 'rise', durationMs: 200 }] })),
      rect(at(120, { id: 'Hover001', fills: [solid('#FF0000')], animations: [{ keyframesRef: 'tint', trigger: 'hover', revert: true, durationMs: 300, easing: 'linear' }] })),
      frame({ position: 'absolute', x: 150, y: 1200, width: 200, height: 200, id: 'Clip0001', clip: true }, [rect({ id: 'Scroll01', width: 100, height: 100, animations: [{ keyframesRef: 'slide', trigger: 'scroll', scroll: { range: [0, 0.5] } }] })]),
      rect(at(1500, { id: 'Smooth01', animations: [{ keyframesRef: 'slide', trigger: 'scroll', scroll: { source: 'page', range: [0, 1000], smoothMs: 200 } }] })),
      rect(at(240, { id: 'Point001', animations: [{ keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'x', area: 'board' } }] })),
      rect(at(1700, { id: 'Seen0001', animations: [{ keyframesRef: 'rise', trigger: 'inView', durationMs: 100 }] })),
    ]);

  it('load, hover, scroll, cursor, and in-view all run on a 3000 px board', async () => {
    const page = await open(code(board()).files, 'board');
    try {
      await expect.poll(() => style(page, 'Load0001', 'opacity'), { timeout: 4000 }).toBe('1');

      // Hover goes there and comes back through the same in-between colours. The page notes them itself: a poll from
      // here can miss a 300 ms change on a busy machine.
      await page.evaluate(() => {
        const seen: number[] = ((globalThis as unknown as { reds: number[] }).reds = []);
        const el = document.querySelector('[data-lakar-id="Hover001"]')!;
        const note = () => {
          seen.push(Number(/\d+/.exec(getComputedStyle(el).backgroundColor)![0]));
          requestAnimationFrame(note);
        };
        note();
      });
      const between = () => page.evaluate(() => (globalThis as unknown as { reds: number[] }).reds.splice(0).some((v) => v > 10 && v < 245));
      await page.mouse.move(70, 170);
      await expect.poll(() => red(page), { timeout: 4000 }).toBe(0);
      expect(await between()).toBe(true);
      await page.mouse.move(390, 20);
      await expect.poll(() => red(page), { timeout: 4000 }).toBe(255);
      expect(await between()).toBe(true);

      // The cursor moves a layer from anywhere on the board, and leaving lets it glide back to the middle.
      await page.mouse.move(300, 20);
      await expect.poll(() => x(page, 'Point001'), { timeout: 4000 }).toBeCloseTo(50, 0);

      // View range 0–50 %: the 200 px clip at y=1200 enters at scroll 600 and is half way at scroll 950 (600 px tall view).
      await scrollTo(page, 600);
      expect(await x(page, 'Scroll01')).toBeCloseTo(-100, 0);
      await scrollTo(page, 775);
      expect(await x(page, 'Scroll01')).toBeCloseTo(0, 0);
      await scrollTo(page, 1200);
      expect(await x(page, 'Scroll01')).toBeCloseTo(100, 0);

      // Smoothed page scroll chases, then settles on the scroll position.
      await expect.poll(() => x(page, 'Smooth01'), { timeout: 4000 }).toBeCloseTo(100, 0);
      await scrollTo(page, 500);
      await expect.poll(() => x(page, 'Smooth01'), { timeout: 4000 }).toBeCloseTo(0, 0);

      await scrollTo(page, 1500);
      await expect.poll(() => style(page, 'Seen0001', 'opacity'), { timeout: 4000 }).toBe('1');
    } finally {
      await page.close();
    }
  }, 60_000);

  it('the script drives scroll where the browser has no scroll timelines', async () => {
    const files = code(board()).files.map((f) => (f.path.endsWith('.module.css') ? { ...f, contents: f.contents.replace('@supports (animation-timeline:view())', '@supports (animation-timeline:none-such())') } : f));
    const page = await open(files, 'fallback', (p) =>
      p.evaluate(() => {
        const real = CSS.supports.bind(CSS);
        CSS.supports = ((...a: [string]) => (a[0].includes('animation-timeline') ? false : real(...a))) as typeof CSS.supports;
      }),
    );
    try {
      for (const [y, to] of [[600, -100], [775, 0], [1200, 100]] as const) {
        await scrollTo(page, y);
        await expect.poll(() => x(page, 'Scroll01'), { timeout: 4000 }).toBeCloseTo(to, 0);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  it('reduced motion shows the finished design and nothing moves', async () => {
    const page = await open(code(board()).files, 'reduced', (p) => p.emulateMedia({ reducedMotion: 'reduce' }));
    try {
      expect(await style(page, 'Load0001', 'opacity')).toBe('1');
      await expect.poll(() => style(page, 'Seen0001', 'opacity'), { timeout: 4000 }).toBe('1');
      expect(await x(page, 'Scroll01')).toBeCloseTo(100, 0);
      await page.mouse.move(300, 20);
      await scrollTo(page, 700);
      expect(await x(page, 'Scroll01')).toBeCloseTo(100, 0);
      expect(await x(page, 'Point001')).toBeCloseTo(0, 0);
    } finally {
      await page.close();
    }
  }, 60_000);
});
