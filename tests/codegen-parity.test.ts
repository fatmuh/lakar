// Pixel parity test of code export (kode-4 spec, R5, AD-6): the @lakar/codegen output (React + CSS modules and React +
// Tailwind v4 compiled by the real Tailwind compiler) is SSRed with React, loaded in Lakar Chromium, then
// compared with the reference render of the same board/node (`renderBoard` dist, daemon CHROMIUM_ARGS). Threshold: pixels
// with a channel difference > PARITY_TOLERANCE must be < 1% of the area. Skips cleanly without chromium-headless-shell.
// Diagnosis: LAKAR_PARITY_LOG=1 prints the ratio of each comparison; LAKAR_PARITY_KEEP=1 keeps the export files +
// index.html in tests/.parity/; failing cases write reference/export/diff PNGs in packages/render/test/out/parity/.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Deliberate mapping regression (verify ticket): `frameDecls` of @lakar/render, as used by codegen, can be
// made to drop padding. The reference render is unaffected: the harness loads the render dist as it is in Chromium.
const regress = vi.hoisted(() => ({ dropFramePadding: false }));
vi.mock('../packages/render/dist/index.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('../packages/render/dist/index.js')>();
  return {
    ...m,
    frameDecls: (...args: Parameters<typeof m.frameDecls>) => {
      const decls = m.frameDecls(...args);
      return regress.dropFramePadding ? decls.filter(([p]) => p !== 'padding') : decls;
    },
  };
});
import { compile } from 'tailwindcss';
import { Scanner } from '@tailwindcss/oxide';
import { parseDocument } from '../packages/core/src/index.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { expandInstances, resolveDocument, type ExpandedBoardNode, type IconGlyph, type LakarDocument } from '../packages/schema/src/index.ts';
import { generateCode, iconRefs, type CodegenFile, type CodegenTarget } from '../packages/codegen/src/index.ts';
import { pageRootViewport } from '../packages/render/src/index.ts';
import {
  addAsset,
  ASSET_BASE,
  browserInstalled,
  comparePngs,
  currentPage,
  freshPage,
  interFaces,
  OUT_DIR,
  render,
  start,
  stop,
} from '../packages/render/test/harness.ts';
import { DOC_CORPUS_ASSETS_DIR, loadDocCorpus } from './support/doc-corpus.ts';
import {
  cssModuleOrder,
  DEFAULT_INSTANCE_ID,
  dropPadding,
  exportPageHtml,
  fontFaceCss,
  PARITY_MAX_RATIO,
  PARITY_TOLERANCE,
  scopeCssModule,
  withinParity,
  withDefaultInstance,
  withoutMeshFills,
  withTokenValues,
} from './support/parity.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const React = require('react') as { createElement(type: unknown, props?: unknown): unknown };
const ReactServer = require('react-dom/server') as { renderToStaticMarkup(el: unknown): string };
const TW_DIR = dirname(fileURLToPath(import.meta.resolve('tailwindcss/index.css')));
/** Export files are written inside the repo so `react` resolves and vitest transforms the TSX; removed in afterAll. */
const WORK_DIR = join(root, 'tests', '.parity');
const PARITY_OUT = join(OUT_DIR, 'parity');

const TARGETS: readonly CodegenTarget[] = ['react-css', 'react-tailwind'];
const faces = [...[400, 500, 600, 700].flatMap((w) => interFaces(w, 'normal')), ...interFaces(400, 'italic')];
const catalog = IconCatalog.load();

const fixture = (name: string) => parseDocument(JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'codegen', name), 'utf8'))) as LakarDocument;
const docs: { label: string; doc: LakarDocument }[] = [
  ...loadDocCorpus().map((d) => ({ label: `v${d.version}-${d.name}`, doc: parseDocument(d.raw) as LakarDocument })),
  { label: 'komponen', doc: fixture('komponen.lakar.json') },
  { label: 'landing', doc: fixture('landing.lakar.json') },
  { label: 'interaksi', doc: fixture('interaksi.lakar.json') },
];
const docOf = (label: string) => docs.find((d) => d.label === label)!.doc;
const hasInstances = (d: LakarDocument) => JSON.stringify(d).includes('"componentId"');

/** All icons in the expanded document + those the export asks for (enum variants), glyphs from the real catalog. */
function glyphsFor(doc: LakarDocument, nodeId: string, components: boolean): IconGlyph[] {
  const refs = new Map<string, { lib: string; icon: string }>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'icon' && typeof o.lib === 'string' && typeof o.icon === 'string') refs.set(`${o.lib}:${o.icon}`, { lib: o.lib, icon: o.icon });
      Object.values(o).forEach(walk);
    }
  };
  walk(expandInstances(doc));
  for (const r of iconRefs(doc, { nodeId, components })) refs.set(`${r.lib}:${r.icon}`, r);
  return catalog.glyphs([...refs.values()]);
}

const boardOf = (doc: LakarDocument, nodeId: string) => {
  const ex = expandInstances(doc);
  const has = (n: unknown): boolean =>
    !!n && typeof n === 'object' && ((n as { id?: unknown }).id === nodeId || ((n as { children?: unknown[] }).children ?? []).some(has));
  return ex.pages.flatMap((p) => p.children).find((b) => b.id === nodeId || has(b))! as ExpandedBoardNode;
};

let seq = 0;
let exportPage: Page;

/** Write the export files to a new working directory (vitest modules are cached per path, so each export gets its own folder). */
function writeExport(files: readonly CodegenFile[]): string {
  const dir = join(WORK_DIR, String(++seq).padStart(4, '0'));
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.contents);
  }
  return dir;
}

/** App CSS for the CSS modules target: tokens.css, then the (scoped) CSS modules in import evaluation order. */
async function cssModulesCss(dir: string, files: readonly CodegenFile[], entry: string): Promise<string> {
  const byPath = new Map(files.map((f) => [f.path, f.contents]));
  let css = byPath.get('tokens.css') ?? '';
  for (const p of cssModuleOrder(files, entry)) {
    // Scoped class names come from the CSS module imported by the component (vitest), so markup and CSS match.
    const styles = ((await import(pathToFileURL(join(dir, p)).href)) as { default: Record<string, string> }).default;
    css += `\n${scopeCssModule(byPath.get(p)!, (n) => styles[n]!)}`;
  }
  return css;
}

/** App CSS for the Tailwind target: `@import "tailwindcss"` + theme.css, compiled by Tailwind v4 with candidates from the oxide scanner. */
async function tailwindCss(dir: string, files: readonly CodegenFile[]): Promise<string> {
  const byPath = new Map(files.map((f) => [f.path, f.contents]));
  const compiler = await compile('@import "tailwindcss";\n@import "./theme.css";\n', {
    base: dir,
    loadStylesheet: async (id, base) => {
      if (id === 'tailwindcss') return { path: join(TW_DIR, 'index.css'), base: TW_DIR, content: await readFile(join(TW_DIR, 'index.css'), 'utf8') };
      if (base === TW_DIR) return { path: join(TW_DIR, id), base: TW_DIR, content: await readFile(join(TW_DIR, id), 'utf8') };
      const rel = id.replace(/^\.\//, '');
      const content = byPath.get(rel);
      if (content === undefined) throw new Error(`stylesheet ${id} is not in the export`);
      return { path: join(dir, rel), base: dir, content };
    },
  });
  const scanner = new Scanner({});
  const candidates = scanner.scanFiles(files.filter((f) => f.path.endsWith('.tsx')).map((f) => ({ content: f.contents, extension: 'tsx' })));
  // The motion and state styles, which an app imports next to the theme.
  return `${compiler.build(candidates)}\n${byPath.get('animations.css') ?? ''}`;
}

const SETTLE_IN_PAGE = `async (faces) => {
  document.body.offsetHeight;
  await Promise.all(faces.map((f) => document.fonts.load(f.style + ' ' + f.weight + ' 16px ' + JSON.stringify(f.family)).catch(() => [])));
  const urls = new Set();
  for (const el of document.querySelectorAll('*')) {
    for (const m of getComputedStyle(el).backgroundImage.matchAll(/url\\("([^"]+)"\\)/g)) urls.add(m[1]);
    for (const m of getComputedStyle(el).maskImage.matchAll(/url\\("([^"]+)"\\)/g)) urls.add(m[1]);
  }
  const held = [...urls].map((u) => { const i = new Image(); i.src = u; return i; });
  await Promise.all([...held, ...document.images].map((i) => i.decode().catch(() => {})));
  await document.fonts.ready;
  await new Promise((r) => requestAnimationFrame(() => r()));
  await new Promise((r) => requestAnimationFrame(() => r()));
  window.__held = held;
  return [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family + ' ' + f.weight);
}`;

/** Render the export: app CSS + SSR of the main component in a separate Chromium page, screenshot the root element. */
async function renderExport(
  files: readonly CodegenFile[],
  target: CodegenTarget,
  viewport: { width: number; height: number },
  wrapperStyle?: string,
): Promise<Buffer> {
  const dir = writeExport(files);
  const entry = files[0]!.path;
  const css = target === 'react-css' ? await cssModulesCss(dir, files, entry) : await tailwindCss(dir, files);
  const mod = (await import(pathToFileURL(join(dir, entry)).href)) as { default: unknown };
  const body = ReactServer.renderToStaticMarkup(React.createElement(mod.default));
  const html = exportPageHtml({ css, fonts: fontFaceCss(faces), body, wrapperStyle });
  // The full page is saved next to the export files for diagnosis (LAKAR_PARITY_KEEP=1 keeps the working folder).
  writeFileSync(join(dir, 'index.html'), html);
  await exportPage.setViewportSize(viewport);
  await exportPage.setContent(html, { waitUntil: 'load' });
  const errors = (await exportPage.evaluate(`(${SETTLE_IN_PAGE})(${JSON.stringify(faces)})`)) as string[];
  expect(errors, 'export fonts failed to load').toEqual([]);
  const sel = wrapperStyle === undefined ? '#root > *' : '#wrap > *';
  return exportPage.locator(sel).first().screenshot({ type: 'png', scale: 'css', animations: 'disabled', caret: 'hide' });
}

/** True when `nodeId` is a stored master (a node with the `component` key). */
function isMaster(doc: LakarDocument, nodeId: string): boolean {
  let hit = false;
  const walk = (v: unknown) => {
    if (hit || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(walk);
    const o = v as Record<string, unknown>;
    if (o.id === nodeId && o.component !== undefined) hit = true;
    else walk(o.children);
  };
  doc.pages.forEach((p) => walk(p.children));
  return hit;
}

/**
 * Reference render (AD-6): the board holding `nodeId` through `renderBoard`; screenshot the board or node. A master export
 * = the component with default props, so its reference is that master's default instance (`withDefaultInstance`).
 */
async function renderReference(doc: LakarDocument, nodeId: string, icons: readonly IconGlyph[]): Promise<Buffer> {
  const board = boardOf(doc, nodeId);
  const master = isMaster(doc, nodeId);
  const ref = resolveDocument(withoutMeshFills(master ? withDefaultInstance(doc, nodeId) : doc));
  const { result, png } = await render(ref, board.id, faces, currentPage(), { icons });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (board.id === nodeId) return png!;
  const target = master ? DEFAULT_INSTANCE_ID : nodeId;
  return currentPage().locator(`[data-lakar-id="${target}"]`).first().screenshot({ type: 'png', scale: 'css', animations: 'disabled', caret: 'hide' });
}

type Parity = { ratio: number; ok: boolean; reason?: string | undefined };

/** Compare; on failure (except deliberate regressions, `artifacts` false) → reference/export/diff PNGs in `packages/render/test/out/parity/`. */
async function parity(label: string, ref: Buffer, exp: Buffer, artifacts = true): Promise<Parity> {
  // maxRatio 0: a diff is always made when any pixel differs; pass/fail is only decided by `withinParity` (< 1%).
  const r = await comparePngs(exp, ref, PARITY_TOLERANCE, 0);
  const ratio = r.ratio ?? 1;
  const ok = r.ratio !== undefined && withinParity(r.ratio);
  if (process.env.LAKAR_PARITY_LOG === '1') console.info(`parity ${label}: ${((r.ratio ?? 1) * 100).toFixed(4)}%`);
  if (!ok && artifacts) {
    mkdirSync(PARITY_OUT, { recursive: true });
    const safe = label.replace(/[^A-Za-z0-9.-]+/g, '_');
    writeFileSync(join(PARITY_OUT, `${safe}.ref.png`), ref);
    writeFileSync(join(PARITY_OUT, `${safe}.export.png`), exp);
    if (r.diff) writeFileSync(join(PARITY_OUT, `${safe}.diff.png`), Buffer.from(r.diff, 'base64'));
  }
  return { ratio, ok, reason: r.reason };
}

type Case = { label: string; doc: LakarDocument; nodeId: string; target: CodegenTarget; components: boolean; wrapperStyle?: string };

type CaseResult = { parity: Parity; warnings: string[]; files: CodegenFile[]; ref: Buffer };

/** One case: reference render, export, render the export, compare. `mutate` changes the export files before rendering (deliberate regression). */
async function runCase(c: Case, mutate?: (files: CodegenFile[]) => CodegenFile[]): Promise<CaseResult> {
  const icons = glyphsFor(c.doc, c.nodeId, c.components);
  const board = boardOf(c.doc, c.nodeId);
  const ref = await renderReference(c.doc, c.nodeId, icons);
  const out = generateCode(c.doc, { nodeId: c.nodeId, target: c.target, icons, assetBase: ASSET_BASE, components: c.components });
  const files = mutate ? mutate(out.files) : out.files;
  // Page root: the initial viewport follows the render helper (a free hug node gets roomy space). Free nodes are exported
  // as standalone components, so the harness wraps them like `mountRootNode` (flex column align-start).
  const freeRoot = (board as { type?: unknown }).type !== 'board';
  const wrapper = c.wrapperStyle ?? (freeRoot ? 'display:flex;flex-direction:column;align-items:flex-start' : undefined);
  const exp = await renderExport(files, c.target, pageRootViewport(board), wrapper);
  return { parity: await parity(c.label, ref, exp, !mutate && !regress.dropFramePadding), warnings: out.warnings.map((w) => `${w.code} ${w.nodeId ?? '-'}`), files: out.files, ref };
}

const failMessage = (c: Case, r: CaseResult) => `${c.label}: ${(r.parity.ratio * 100).toFixed(3)}% of pixels differ (threshold < ${PARITY_MAX_RATIO * 100}%) ${r.parity.reason ?? ''}`;

/**
 * Node export (master and instance as the main file): the root is a flow child, so it is wrapped in an element that mimics
 * its parent on the board (flex direction, align, content width). Reference = screenshot of that node in the board render.
 */
const PUSTAKA = 'display:flex;flex-direction:column;width:320px';
const BARIS_ATAS = 'display:flex;flex-direction:row;align-items:flex-start';
const nodeCases: Case[] = [
  { doc: 'landing', nodeId: 'MstLBtn1', wrapperStyle: PUSTAKA },
  { doc: 'landing', nodeId: 'MstLFea1', wrapperStyle: PUSTAKA },
  { doc: 'landing', nodeId: 'InsLDxB1', wrapperStyle: 'display:flex;flex-direction:row;align-items:center' },
  { doc: 'interaksi', nodeId: 'MstIntC1', wrapperStyle: BARIS_ATAS },
  { doc: 'interaksi', nodeId: 'MstIntR1', wrapperStyle: BARIS_ATAS },
  { doc: 'komponen', nodeId: 'MstKrt01', wrapperStyle: 'display:flex;flex-direction:column;width:928px' },
].flatMap((n) =>
  TARGETS.map((target) => ({ label: `${n.doc} node ${n.nodeId} ${target}`, doc: docOf(n.doc), nodeId: n.nodeId, target, components: true, wrapperStyle: n.wrapperStyle })),
);

/** Replacement token values for the "change a token and export again" test (color, spacing, radius, text size, per mode). */
const TOKEN_CHANGES = {
  'colors.brand': { value: '#DC2626', modes: { dark: '#F87171' } },
  'colors.card': { value: '#FFF7ED', modes: { dark: '#1C1917' } },
  'space.gap': { value: 40 },
  'space.section': { value: 96, modes: { dark: 40 } },
  'radius.card': { value: 4 },
  'font.size-hero': { value: 44, modes: { dark: 32 } },
};

// All page roots: boards and v20 free nodes. A free hug node has no fixed viewport, but the reference render and
// export are both measured as a standalone root (flex wrapper like mountRootNode).
const boardCases: Case[] = docs.flatMap(({ label, doc }) =>
  doc.pages
    .flatMap((p) => p.children)
    .flatMap((b) =>
      TARGETS.flatMap((target) =>
        (hasInstances(doc) ? [true, false] : [true]).map((components) => ({
          label: `${label} ${b.name} (${b.id}) ${target}${components ? '' : ' components:false'}`,
          doc,
          nodeId: b.id,
          target,
          components,
        })),
      ),
    ),
);

describe.skipIf(!browserInstalled)('codegen: pixel parity of the export against the Chromium render (R5)', () => {
  beforeAll(async () => {
    rmSync(WORK_DIR, { recursive: true, force: true });
    await start();
    for (const f of readdirSync(DOC_CORPUS_ASSETS_DIR).filter((n) => n.endsWith('.png'))) addAsset(readFileSync(join(DOC_CORPUS_ASSETS_DIR, f)));
    exportPage = await freshPage();
  }, 60_000);
  afterAll(async () => {
    await exportPage?.close().catch(() => {});
    await stop();
    if (process.env.LAKAR_PARITY_KEEP !== '1') rmSync(WORK_DIR, { recursive: true, force: true });
  });

  it.each(boardCases.map((c): [string, Case] => [c.label, c]))('board %s', async (_label, c) => {
    const r = await runCase(c);
    expect(r.parity.ok, failMessage(c, r)).toBe(true);
  }, 60_000);

  it.each(nodeCases.map((c): [string, Case] => [c.label, c]))('%s', async (_label, c) => {
    const r = await runCase(c);
    expect(r.parity.ok, failMessage(c, r)).toBe(true);
    expect(r.files[0]!.contents).toMatch(/^export function /m);
  }, 60_000);

  it.each(TARGETS)('prop interaction (%s): every open × detail × tone × direction × align combination is a <Chip …/> usage and passes the threshold', async (target) => {
    const c: Case = { label: `interaksi kombinasi ${target}`, doc: docOf('interaksi'), nodeId: 'BrdInt01', target, components: true };
    const r = await runCase(c);
    // Only the master on canvas is inlined (shown as a stored node, not default props); all combination instances,
    // the Baris instance, and the Chip nested in the Baris master are component usages.
    expect(r.warnings).toEqual(['instance-inlined MstIntC1', 'instance-inlined MstIntR1']);
    const main = r.files[0]!.contents;
    expect(main.match(/<Chip\b/g)?.length).toBe(25);
    expect(main.match(/<Baris\b/g)?.length).toBe(4);
    const chip = r.files.find((f) => f.path === 'components/Chip.tsx')!.contents;
    expect(chip).toContain('{open && (');
    expect(chip).toContain('{detail && (');
    expect(r.files.map((f) => f.path)).toEqual(
      target === 'react-css'
        ? ['Kombinasi.tsx', 'Kombinasi.module.css', 'components/Chip.tsx', 'components/Chip.module.css', 'components/Baris.tsx', 'components/Baris.module.css', 'tokens.css']
        : ['Kombinasi.tsx', 'components/Chip.tsx', 'components/Baris.tsx', 'tokens.css', 'theme.css'],
    );
    expect(r.parity.ok, failMessage(c, r)).toBe(true);
  }, 60_000);

  it.each(TARGETS.flatMap((t) => ['BrdLnd01', 'BrdLnd02'].map((b): [CodegenTarget, string] => [t, b])))(
    'landing (%s, %s): changing token values and exporting again still passes; only token files change',
    async (target, nodeId) => {
      const base: Case = { label: `landing original tokens ${nodeId} ${target}`, doc: docOf('landing'), nodeId, target, components: true };
      const changed: Case = { ...base, label: `landing changed tokens ${nodeId} ${target}`, doc: withTokenValues(docOf('landing'), TOKEN_CHANGES) };
      const a = await runCase(base);
      const b = await runCase(changed);
      expect(a.parity.ok, failMessage(base, a)).toBe(true);
      expect(b.parity.ok, failMessage(changed, b)).toBe(true);
      // The token change is really visible in the reference (not passing because nothing changed).
      const seen = await comparePngs(a.ref, b.ref, PARITY_TOLERANCE, 0);
      expect(seen.ratio ?? 1).toBeGreaterThan(PARITY_MAX_RATIO);
      const tokenFiles = new Set(['tokens.css', 'theme.css']);
      const byPath = new Map(a.files.map((f) => [f.path, f.contents]));
      expect(b.files.map((f) => f.path)).toEqual(a.files.map((f) => f.path));
      for (const f of b.files) {
        if (tokenFiles.has(f.path)) continue;
        expect(f.contents, f.path).toBe(byPath.get(f.path));
      }
      expect(b.files.find((f) => f.path === 'tokens.css')!.contents).not.toBe(byPath.get('tokens.css'));
    },
    120_000,
  );

  it.each(TARGETS)('deliberate regression in the css.ts mapping used by codegen (%s: frameDecls without padding) makes parity fail', async (target) => {
    const c: Case = { label: `landing mapping regression ${target}`, doc: docOf('landing'), nodeId: 'BrdLnd01', target, components: true };
    regress.dropFramePadding = true;
    try {
      const r = await runCase(c);
      expect(r.files.some((f) => /padding|\bp-\[/.test(f.contents))).toBe(false);
      expect(r.parity.ok).toBe(false);
      expect(r.parity.ratio).toBeGreaterThan(PARITY_MAX_RATIO);
    } finally {
      regress.dropFramePadding = false;
    }
  }, 60_000);

  it.each(TARGETS)('deliberate regression in the output (%s: padding dropped from files) makes parity fail', async (target) => {
    const c: Case = { label: `landing padding regression ${target}`, doc: docOf('landing'), nodeId: 'BrdLnd01', target, components: true };
    let removed = 0;
    const r = await runCase(c, (files) => {
      const d = dropPadding(files);
      removed = d.removed;
      return d.files;
    });
    expect(removed).toBeGreaterThan(0);
    expect(r.parity.ok).toBe(false);
    expect(r.parity.ratio).toBeGreaterThan(PARITY_MAX_RATIO);
  }, 60_000);
});
