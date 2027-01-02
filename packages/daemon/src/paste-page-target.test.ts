// spec-paste-empty-target tests: a page parentId (additive) puts a paste on empty canvas or outside boards as a top-level
// board. Non-board content is wrapped in a transparent board the size of the content; internal board roots stay boards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';
import { solidPng } from './assets.js';
import type { HtmlSnapshot } from './paste/html-page.js';
import { figKiwiBuffer, guid, WH, XY } from '../../../tests/fixtures/figma-encoder.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never;
const ICON = readFileSync(new URL('../../../tests/fixtures/svg/ikon-vektor/lonceng.svg', import.meta.url), 'utf8');

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-paste-page-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(render: unknown = fakeRender) {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 7466, dataDir }, render: render as never });
  const docsDir = join(dataDir, 'docs');
  const post = (url: string, payload?: unknown) => daemon.app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}) });
  const doc = async (slug: string) => JSON.parse(await readFile(join(docsDir, `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const createEmpty = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    const slug = r.json().data.slug as string;
    const first = (await doc(slug)).pages[0]!.children[0]!.id;
    const del = await post(`/viewer/docs/${slug}/ops`, { ops: [{ op: 'remove', id: first }] });
    expect(del.statusCode, del.body).toBe(200);
    const d = await doc(slug);
    expect(d.pages[0]!.children).toEqual([]);
    return { slug, page: d.pages[0]!.id, before: d };
  };
  return { ...daemon, dataDir, post, doc, createEmpty };
}

const content = (d: LakarDocument) => ({ pages: d.pages, tokens: d.tokens ?? {}, tokenModes: d.tokenModes });
const pageBoard = (d: LakarDocument, id: string) => d.pages[0]!.children.find((b) => b.id === id) as any;

describe('page parentId paste (spec-paste-empty-target)', () => {
  it('SVG into an empty document → a transparent wrapper board the size of the content, centered on the point; undo empties it again', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty SVG');
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { content: ICON, parentId: e.page, x: 500, y: 300, center: true, name: 'Bell' });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.refs.paste).toBe(data.nodeId);
      const board = pageBoard(await t.doc(e.slug), data.nodeId);
      expect(board).toMatchObject({ type: 'board', name: 'Bell', x: 452, y: 252, width: 96, height: 96, screen: 'app', fills: [{ type: 'solid', color: '#00000000' }] });
      expect(board.children).toHaveLength(1);
      expect(board.children[0]).toMatchObject({ type: 'frame', name: 'Bell', position: 'absolute', x: 0, y: 0, width: 96, height: 96 });
      const undo = await t.post(`/viewer/docs/${e.slug}/ops`, { ops: data.inverse });
      expect(undo.statusCode, undo.body).toBe(200);
      expect(content(await t.doc(e.slug))).toEqual(content(e.before));
    } finally {
      await t.app.close();
    }
  });

  it('Pen bare rectangle at a page point → wrapped rect without an added background, top left exactly at x/y', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Pen');
      const pen = JSON.stringify({ type: 'rectangle', name: 'Badge', width: 120, height: 40, fill: '#0066ff' });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'pen', content: pen, parentId: e.page, x: 100, y: 50 });
      expect(r.statusCode, r.body).toBe(200);
      const board = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', name: 'Badge', x: 100, y: 50, width: 120, height: 40 });
      expect(board.children[0]).toMatchObject({ type: 'rect', name: 'Badge', position: 'absolute', x: 0, y: 0, width: 120, height: 40 });
    } finally {
      await t.app.close();
    }
  });

  it('Figma frame into an empty document → the source frame wrapped in a board of its size', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Figma');
      const figma = figKiwiBuffer([{ guid: guid(1, 1), type: 'FRAME', name: 'Card', transform: XY(900, 700), size: WH(180, 90) }]);
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'figma', content: figma, parentId: e.page, x: 240, y: 120, center: true });
      expect(r.statusCode, r.body).toBe(200);
      const board = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', name: 'Card', x: 150, y: 75, width: 180, height: 90 });
      expect(board.children[0]).toMatchObject({ type: 'frame', name: 'Card', position: 'absolute', x: 0, y: 0, width: 180, height: 90 });
    } finally {
      await t.app.close();
    }
  });

  it('Pen multi-root: the source bbox is normalized to 0,0 with relative distances intact', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Pen Multi');
      const pen = JSON.stringify([
        { type: 'rectangle', name: 'A', x: 1000, y: 500, width: 40, height: 10 },
        { type: 'rectangle', name: 'B', x: 1040, y: 520, width: 30, height: 20 },
      ]);
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'pen', content: pen, parentId: e.page, x: 100, y: 50 });
      expect(r.statusCode, r.body).toBe(200);
      const board = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', x: 100, y: 50, width: 70, height: 40 });
      expect(board.children[0].children[0]).toMatchObject({ name: 'A', x: 0, y: 0 });
      expect(board.children[0].children[1]).toMatchObject({ name: 'B', x: 40, y: 20 });
    } finally {
      await t.app.close();
    }
  });

  it('raster image into an empty document → one board with an image fill and no children; no leftover wrapper', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Image');
      const png = solidPng(1200, 800, [200, 100, 50]).toString('base64');
      const envelope = JSON.stringify({ images: [{ name: 'screenshot.png', type: 'image/png', dataBase64: png }] });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'image', content: envelope, parentId: e.page, x: 500, y: 300, center: true });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.report).toEqual({ kind: 'image', layers: 1, images: 1, dropped: [] });
      const after = await t.doc(e.slug);
      expect(after.pages[0]!.children).toHaveLength(1);
      const board = pageBoard(after, r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', name: 'screenshot', x: 300, y: 167, width: 400, height: 267, screen: 'app', children: [] });
      expect(board.fills).toEqual([{ type: 'image', assetId: expect.stringMatching(/^[a-f0-9]{64}$/), fit: 'cover' }]);
    } finally {
      await t.app.close();
    }
  });

  it('raster without x/y uses the same group auto-position: right of the last board without overlap', async () => {
    const t = await setup();
    try {
      const cr = await t.post('/viewer/docs', { name: 'Paste Raster Auto', board: { preset: 'mobile' } });
      expect(cr.statusCode, cr.body).toBe(200);
      const slug = cr.json().data.slug as string;
      const before = await t.doc(slug);
      const initial = before.pages[0]!.children[0] as any;
      const png = solidPng(1200, 800, [200, 100, 50]).toString('base64');
      const envelope = JSON.stringify({ images: [{ name: 'screenshot.png', type: 'image/png', dataBase64: png }] });
      const r = await t.post(`/viewer/docs/${slug}/paste`, { kind: 'image', content: envelope, parentId: before.pages[0]!.id });
      expect(r.statusCode, r.body).toBe(200);
      const pasted = pageBoard(await t.doc(slug), r.json().data.nodeId);
      expect(pasted).toMatchObject({ type: 'board', x: initial.x + initial.width + 80, y: initial.y, width: 400, height: 267, children: [] });
      expect(pasted.fills[0]).toMatchObject({ type: 'image', fit: 'cover' });
    } finally {
      await t.app.close();
    }
  });

  it('multi-image on a page → an independent top-level board per image, 16px cascade, one undo removes them all', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Images');
      const wide = solidPng(1200, 800, [1, 2, 3]).toString('base64');
      const tall = solidPng(800, 1200, [4, 5, 6]).toString('base64');
      const envelope = JSON.stringify({ images: [
        { name: 'wide.png', type: 'image/png', dataBase64: wide },
        { name: 'tall.png', type: 'image/png', dataBase64: tall },
      ] });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'image', content: envelope, parentId: e.page, x: 500, y: 500, center: true });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.report).toMatchObject({ kind: 'image', layers: 2, images: 2, dropped: [] });
      expect(data.created).toHaveLength(2);
      const after = await t.doc(e.slug);
      expect(after.pages[0]!.children).toHaveLength(2);
      const wideNode = pageBoard(after, data.created.find((c: any) => c.name === 'wide').id);
      const tallNode = pageBoard(after, data.created.find((c: any) => c.name === 'tall').id);
      expect(wideNode).toMatchObject({ type: 'board', name: 'wide', x: 292, y: 192, width: 400, height: 267, children: [] });
      expect(tallNode).toMatchObject({ type: 'board', name: 'tall', x: 308, y: 208, width: 400, height: 600, children: [] });
      expect(wideNode.fills[0]).toMatchObject({ type: 'image', fit: 'cover' });
      expect(tallNode.fills[0]).toMatchObject({ type: 'image', fit: 'cover' });
      const undo = await t.post(`/viewer/docs/${e.slug}/ops`, { ops: data.inverse });
      expect(undo.statusCode, undo.body).toBe(200);
      expect(content(await t.doc(e.slug))).toEqual(content(e.before));
    } finally {
      await t.app.close();
    }
  });

  it('internal non-board clipboard without a target → a free node on the page (v20) in one insert with new IDs', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Lakar');
      const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Frm00001', type: 'frame', name: 'Card', x: 900, y: 700, width: 80, height: 60, children: [{ id: 'Rct00001', type: 'rect', name: 'R', position: 'absolute', x: 8, y: 8, width: 20, height: 10 }] }] });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'lakar', content: env, parentId: e.page, x: 200, y: 100, center: true });
      expect(r.statusCode, r.body).toBe(200);
      // Figma parity: a layer copied from the canvas stays a free layer, not wrapped in a new board.
      const free = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(free).toMatchObject({ type: 'frame', name: 'Card', position: 'absolute', x: 160, y: 70, width: 80, height: 60 });
      expect(free.id).not.toBe('Frm00001');
      expect(free.children[0]).toMatchObject({ type: 'rect', name: 'R', position: 'absolute', x: 8, y: 8 });
      expect(free.children[0].id).not.toBe('Rct00001');
    } finally {
      await t.app.close();
    }
  });

  it('multi-root internal clipboard → one free column frame on the page holding all roots', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Lakar Multi');
      const env = JSON.stringify({
        $lakar: 1,
        nodes: [
          { id: 'Rct00001', type: 'rect', name: 'A', width: 40, height: 10 },
          { id: 'Rct00002', type: 'rect', name: 'B', width: 30, height: 20 },
        ],
      });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'lakar', content: env, parentId: e.page, x: 0, y: 0 });
      expect(r.statusCode, r.body).toBe(200);
      const free = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(free).toMatchObject({ type: 'frame', layout: 'column', position: 'absolute', x: 0, y: 0 });
      expect(free.children.map((c: { name: string }) => c.name)).toEqual(['A', 'B']);
    } finally {
      await t.app.close();
    }
  });

  it('internal clipboard holding a board → the board is a direct child of the page, not wrapped again', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Empty Board');
      const env = JSON.stringify({ $lakar: 1, nodes: [{ id: 'Brd00009', type: 'board', name: 'Card', screen: 'app', x: 900, y: 0, width: 200, height: 100, children: [] }] });
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'lakar', content: env, parentId: e.page, x: 500, y: 300, center: true });
      expect(r.statusCode, r.body).toBe(200);
      const board = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', name: 'Card', x: 400, y: 250, width: 200, height: 100, children: [] });
      expect(board.fills).toBeUndefined();
    } finally {
      await t.app.close();
    }
  });

  it('HTML onto a page uses the default viewport width and is still wrapped to the size of the imported root', async () => {
    const style = (s: Record<string, string>) => ({ display: 'block', 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none', 'box-shadow': 'none', color: 'rgb(0, 0, 0)', 'font-size': '16px', 'font-family': 'Inter', 'font-weight': '400', ...s });
    const snapshot = (width: number): HtmlSnapshot => ({
      width,
      scripts: 0,
      requests: [],
      truncated: false,
      body: { k: 'el', tag: 'body', box: [0, 0, width, 40], style: style({}), spec: {}, children: [{ k: 'el', tag: 'nav', box: [0, 0, 200, 40], style: style({ display: 'flex' }), spec: {}, children: [] }] },
    });
    const widths: number[] = [];
    const t = await setup({ ...(fakeRender as object), snapshotHtml: async (_h: string, o: { width: number }) => (widths.push(o.width), snapshot(o.width)) });
    try {
      const e = await t.createEmpty('Paste Empty HTML');
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { kind: 'html', content: '<nav>x</nav>', parentId: e.page, x: 300, y: 100 });
      expect(r.statusCode, r.body).toBe(200);
      expect(widths).toEqual([1280]);
      const board = pageBoard(await t.doc(e.slug), r.json().data.nodeId);
      expect(board).toMatchObject({ type: 'board', x: 300, y: 100, width: 200, height: 40 });
      expect(board.children[0]).toMatchObject({ type: 'frame', tag: 'nav', position: 'absolute', x: 0, y: 0, width: 200, height: 40 });
    } finally {
      await t.app.close();
    }
  });

  it('without x/y on an empty page → 0,0; a missing page parent is still 404', async () => {
    const t = await setup();
    try {
      const e = await t.createEmpty('Paste Page Auto');
      const r = await t.post(`/viewer/docs/${e.slug}/paste`, { content: ICON, parentId: e.page });
      expect(r.statusCode, r.body).toBe(200);
      expect(pageBoard(await t.doc(e.slug), r.json().data.nodeId)).toMatchObject({ x: 0, y: 0 });
      expect((await t.post(`/viewer/docs/${e.slug}/paste`, { content: ICON, parentId: 'Pg999999' })).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});
