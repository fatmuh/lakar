// spec-paste-id-uniqueness tests: Lakar internal clipboard paste (`kind:'lakar'`) through the real route. The envelope
// is built exactly like the viewer does (`copySelection`: raw stored nodes, ids included, with slot contents). Original bug:
// the slot contents of a copied instance carried the source IDs → commit refused with SCHEMA_INVALID (invalid component,
// ID used more than once, slot contents included). Every case asserts zero duplicate IDs in the whole document.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { componentIssues, type LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }),
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-paste-lakar-route-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

type Raw = Record<string, any>;

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 7466, dataDir }, render: fakeRender });
  const { app } = daemon;
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
  const doc = async (slug: string) => JSON.parse(await readFile(join(dataDir, 'docs', `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const create = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    const slug = r.json().data.slug as string;
    return { slug, board: (await doc(slug)).pages[0]!.children[0]!.id };
  };
  const ops = async (slug: string, list: unknown[]) => {
    const r = await post(`/viewer/docs/${slug}/ops`, { ops: list });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as { rev: number; refs: Record<string, string>; inverse: unknown[] };
  };
  const paste = (slug: string, parentId: string, content: string, extra: Record<string, unknown> = {}) => post(`/viewer/docs/${slug}/paste`, { kind: 'lakar', content, parentId, ...extra });
  return { app, post, doc, create, ops, paste };
}

/** Every stored ID (pages, boards, children, slot contents), duplicates included. */
function storedIds(doc: LakarDocument): string[] {
  const out: string[] = [];
  const walk = (n: Raw) => {
    out.push(n.id);
    for (const c of n.children ?? []) walk(c);
    for (const list of Object.values(n.slots ?? {}) as Raw[][]) for (const c of list) walk(c);
  };
  for (const p of doc.pages) {
    out.push(p.id);
    for (const b of p.children) walk(b as Raw);
  }
  return out;
}
function expectUnique(doc: LakarDocument) {
  const ids = storedIds(doc);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  expect(componentIssues(doc)).toEqual([]);
}
/** Stored node by id (same as the viewer's `findNode`: children + slot contents). */
function stored(doc: LakarDocument, id: string): Raw | undefined {
  const walk = (n: Raw): Raw | undefined => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    for (const list of Object.values(n.slots ?? {}) as Raw[][]) for (const c of list) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const p of doc.pages) for (const b of p.children) {
    const hit = walk(b as Raw);
    if (hit) return hit;
  }
  return undefined;
}
/** The viewer's `copySelection` envelope: raw stored nodes. */
const envelope = (doc: LakarDocument, ids: string[]) => JSON.stringify({ $lakar: 1, nodes: ids.map((id) => stored(doc, id)) });

/**
 * Board: master Card (M) > [Title (T), Body (B, slot body)], prop title → T.content; instance I1 with slot contents
 * body = Wrap (W) > Text (SC), Title override; frame Group (G, layout none) holding Box (R) and instance I2.
 */
async function componentDoc(t: Awaited<ReturnType<typeof setup>>, name = 'Paste Slot') {
  const { slug, board } = await t.create(name);
  const a = await t.ops(slug, [
    { op: 'add', parentId: board, node: { type: 'frame', name: 'Card', layout: 'column', gap: 8, x: 10, y: 10, position: 'absolute' }, ref: 'm' },
    { op: 'add', parentId: '@m', node: { type: 'text', name: 'Title', content: 'Hello', size: 16 }, ref: 't' },
    { op: 'add', parentId: '@m', node: { type: 'frame', name: 'Body', layout: 'column' }, ref: 'b' },
  ]);
  const { m, t: tt, b } = a.refs as { m: string; t: string; b: string };
  const c = await t.ops(slug, [
    { op: 'setComponent', id: m, component: { props: [{ name: 'title', type: 'text', default: 'Hello', binds: [{ nodeId: tt, prop: 'content' }] }], slots: [{ name: 'body', nodeId: b }] } },
    { op: 'add', parentId: board, node: { type: 'instance', name: 'Card A', componentId: m, x: 10, y: 200, position: 'absolute' }, ref: 'i1' },
    { op: 'add', parentId: `@i1/${b}`, node: { type: 'frame', name: 'Wrap', layout: 'column' }, ref: 'w' },
    { op: 'add', parentId: '@w', node: { type: 'text', name: 'Text', content: 'Content A', size: 12 }, ref: 'sc' },
    { op: 'update', id: `@i1/${tt}`, patch: { content: 'Title A' } },
    { op: 'add', parentId: board, node: { type: 'frame', name: 'Group', layout: 'none', width: 200, height: 200, x: 150, y: 400, position: 'absolute' }, ref: 'g' },
    { op: 'add', parentId: '@g', node: { type: 'rect', name: 'Box', x: 0, y: 0, width: 20, height: 20 } },
    { op: 'add', parentId: '@g', node: { type: 'instance', name: 'Card B', componentId: m, x: 40, y: 40 }, ref: 'i2' },
  ]);
  const { i1, w, sc, g, i2 } = c.refs as { i1: string; w: string; sc: string; g: string; i2: string };
  const d = await t.doc(slug);
  expectUnique(d);
  return { slug, board, m, t: tt, b, i1, w, sc, g, i2, doc: d };
}

describe('POST /viewer/docs/:slug/paste kind lakar — unique IDs (spec-paste-id-uniqueness)', () => {
  it('instance with a slot (the original bug): commit succeeds, new slot content IDs, master stays, override comes along', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const r = await t.paste(f.slug, f.board, envelope(f.doc, [f.i1]), { x: 50, y: 600 });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      const after = await t.doc(f.slug);
      expectUnique(after);
      const copy = stored(after, data.nodeId)!;
      expect(copy).toMatchObject({ type: 'instance', name: 'Card A', componentId: f.m, x: 50, y: 600, position: 'absolute' });
      expect(copy.id).not.toBe(f.i1);
      expect(copy.slots.body[0].id).not.toBe(f.w);
      expect(copy.slots.body[0].children[0].id).not.toBe(f.sc);
      expect(copy.overrides).toEqual({ [f.t]: { content: 'Title A' } });
      expect(data.refs.paste).toBe(data.nodeId);
      // created covers the root + slot contents; inverse undoes the paste exactly.
      expect(data.created.map((c: Raw) => c.id)).toEqual([copy.id, copy.slots.body[0].id, copy.slots.body[0].children[0].id]);
      expect(data.inverse).toEqual([{ op: 'remove', id: copy.id }]);
      await t.ops(f.slug, data.inverse);
      expect((await t.doc(f.slug)).pages).toEqual(f.doc.pages);
    } finally {
      await t.app.close();
    }
  });

  it('plain nested node and repeated pastes of the same payload: every paste gets new distinct IDs', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const env = envelope(f.doc, [f.g]);
      const ids: string[] = [];
      for (let k = 0; k < 3; k++) {
        const r = await t.paste(f.slug, f.board, env);
        expect(r.statusCode, r.body).toBe(200);
        ids.push(r.json().data.nodeId);
      }
      const after = await t.doc(f.slug);
      expectUnique(after);
      expect(new Set(ids).size).toBe(3);
      for (const id of ids) {
        const g = stored(after, id)!;
        expect(g.children.map((c: Raw) => c.name)).toEqual(['Box', 'Card B']);
        // The instance inside the copy still points at the old master.
        expect(g.children[1].componentId).toBe(f.m);
      }
    } finally {
      await t.app.close();
    }
  });

  it('master: bind/slot point at the copied nodes (the copied master is valid, not pointing at source nodes)', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const r = await t.paste(f.slug, f.board, envelope(f.doc, [f.m]));
      expect(r.statusCode, r.body).toBe(200);
      const after = await t.doc(f.slug);
      expectUnique(after);
      const m2 = stored(after, r.json().data.nodeId)!;
      expect(m2.component.props[0].binds[0].nodeId).toBe(m2.children[0].id);
      expect(m2.component.slots[0].nodeId).toBe(m2.children[1].id);
    } finally {
      await t.app.close();
    }
  });

  it('multi-root (master + slotted instance): wrapped in a frame, zero duplicate IDs', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const r = await t.paste(f.slug, f.board, envelope(f.doc, [f.m, f.i1]));
      expect(r.statusCode, r.body).toBe(200);
      const after = await t.doc(f.slug);
      expectUnique(after);
      const wrap = stored(after, r.json().data.nodeId)!;
      expect(wrap).toMatchObject({ type: 'frame', name: 'Pasted 2 layers', layout: 'none' });
      // The source master still exists → the copied instance still points at the source master.
      expect(wrap.children[1].componentId).toBe(f.m);
    } finally {
      await t.app.close();
    }
  });

  it('paste into a flow frame: roots without x/y/position/constraints', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const box = stored(f.doc, f.g)!.children[0].id as string;
      const k = await t.ops(f.slug, [
        { op: 'update', id: box, patch: { constraints: { h: 'end' } } },
        { op: 'add', parentId: f.board, node: { type: 'frame', name: 'Column', layout: 'column', x: 0, y: 700, position: 'absolute' }, ref: 'k' },
      ]);
      const src = await t.doc(f.slug);
      const r = await t.paste(f.slug, k.refs.k!, envelope(src, [box]));
      expect(r.statusCode, r.body).toBe(200);
      const after = await t.doc(f.slug);
      expectUnique(after);
      const copy = stored(after, r.json().data.nodeId)!;
      expect(copy).toMatchObject({ type: 'rect', name: 'Box' });
      for (const key of ['x', 'y', 'position', 'constraints']) expect(copy[key]).toBeUndefined();
    } finally {
      await t.app.close();
    }
  });

  it('across documents: instance without its master → clearly refused; master + instance together → instance points at the copied master', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const other = await t.create('Other Document');
      const lone = await t.paste(other.slug, other.board, envelope(f.doc, [f.i1]));
      expect(lone.statusCode).toBe(400);
      expect(lone.json().error.code).toBe('SCHEMA_INVALID');
      expect(lone.json().error.message).toContain(`instance "Card A" points to master ${f.m}, which does not exist in this document`);
      expect(lone.json().error.hint).toContain('copy the component master');
      const both = await t.paste(other.slug, other.board, envelope(f.doc, [f.m, f.i1]));
      expect(both.statusCode, both.body).toBe(200);
      const after = await t.doc(other.slug);
      expectUnique(after);
      const wrap = stored(after, both.json().data.nodeId)!;
      const [m2, i2] = wrap.children as Raw[];
      expect(i2!.componentId).toBe(m2!.id);
      expect(Object.keys(i2!.overrides)).toEqual([m2!.children[0].id]);
      expect(i2!.slots.body[0].children[0].name).toBe('Text');
    } finally {
      await t.app.close();
    }
  });

  it('restore then paste the same payload again: zero duplicate IDs', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const env = envelope(f.doc, [f.i1]);
      expect((await t.paste(f.slug, f.board, env)).statusCode).toBe(200);
      const restored = await t.post(`/viewer/docs/${f.slug}/restore`, { rev: f.doc.rev });
      expect(restored.statusCode, restored.body).toBe(200);
      expectUnique(await t.doc(f.slug));
      const again = await t.paste(f.slug, f.board, env);
      expect(again.statusCode, again.body).toBe(200);
      expectUnique(await t.doc(f.slug));
    } finally {
      await t.app.close();
    }
  });

  it('duplicate (viewer Ctrl+D) of a slotted instance through the ops route: zero duplicate IDs', async () => {
    const t = await setup();
    try {
      const f = await componentDoc(t);
      const d = await t.ops(f.slug, [{ op: 'duplicate', id: f.i1, patch: { x: 30, y: 220 }, ref: 'c' }]);
      const after = await t.doc(f.slug);
      expectUnique(after);
      expect(stored(after, d.refs.c!)!.slots.body[0].id).not.toBe(f.w);
    } finally {
      await t.app.close();
    }
  });
});

// spec-board-drop-sibling: a board pasted/dropped onto a board or frame (original bug: a toast saying a board may only be
// a child of a page, insert(pageId | null, board)) becomes a page sibling at the drop point; its type never changes.
describe('POST /viewer/docs/:slug/paste kind lakar — boards become page siblings (spec-board-drop-sibling)', () => {
  /** Page: Source (mobile board 0,0) + Target + Card (the source board being copied). */
  async function boardsDoc(t: Awaited<ReturnType<typeof setup>>, name: string) {
    const { slug, board } = await t.create(name);
    const r = await t.ops(slug, [
      { op: 'add', parentId: null, node: { type: 'board', name: 'Target', screen: 'app', x: 1000, y: 0, width: 400, height: 300 }, ref: 'dst' },
      { op: 'add', parentId: '@dst', node: { type: 'frame', name: 'Group', layout: 'none', width: 200, height: 200, x: 50, y: 60, position: 'absolute' }, ref: 'g' },
      { op: 'add', parentId: null, node: { type: 'board', name: 'Card', screen: 'app', x: 3000, y: 0, width: 200, height: 100 }, ref: 'card' },
      { op: 'add', parentId: '@card', node: { type: 'text', name: 'Title', content: 'Hello', size: 16 }, ref: 'title' },
    ]);
    const { dst, g, card, title } = r.refs as { dst: string; g: string; card: string; title: string };
    return { slug, first: board, dst, g, card, title, doc: await t.doc(slug) };
  }
  const pageBoards = (d: LakarDocument) => d.pages[0]!.children as unknown as Raw[];

  it('board onto a board with a drop point: sibling after the target board, centered on the drop point, target contents intact', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Board Drop');
      const r = await t.paste(f.slug, f.dst, envelope(f.doc, [f.card]), { x: 100, y: 50, center: true });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      const after = await t.doc(f.slug);
      expectUnique(after);
      const boards = pageBoards(after);
      expect(boards.map((b) => b.name)).toEqual([boards[0]!.name, 'Target', 'Card', 'Card']);
      const copy = boards[2]!;
      expect(copy.id).toBe(data.nodeId);
      expect(copy.id).not.toBe(f.card);
      // Page drop point = Target (1000,0) + (100,50); center → minus half of the 200×100 size.
      expect(copy).toMatchObject({ type: 'board', name: 'Card', x: 1000, y: 0, width: 200, height: 100 });
      expect(copy.position).toBeUndefined();
      expect(copy.children[0]).toMatchObject({ type: 'text', name: 'Title', content: 'Hello' });
      expect(copy.children[0].id).not.toBe(f.title);
      // Target gets no new child.
      expect(stored(after, f.dst)!.children.map((c: Raw) => c.id)).toEqual([f.g]);
      expect(data.inverse).toEqual([{ op: 'remove', id: copy.id }]);
      await t.ops(f.slug, data.inverse);
      expect((await t.doc(f.slug)).pages).toEqual(f.doc.pages);
    } finally {
      await t.app.close();
    }
  });

  it('board into a frame inside a board: the drop point is computed from the frame’s absolute offset', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Board Drop Frame');
      const r = await t.paste(f.slug, f.g, envelope(f.doc, [f.card]), { x: 10, y: 20 });
      expect(r.statusCode, r.body).toBe(200);
      const copy = stored(await t.doc(f.slug), r.json().data.nodeId)!;
      // Target (1000,0) + Group (50,60) + (10,20), without center = top left corner.
      expect(copy).toMatchObject({ type: 'board', x: 1060, y: 80 });
      expect(pageBoards(await t.doc(f.slug))[2]!.id).toBe(copy.id);
    } finally {
      await t.app.close();
    }
  });

  it('no drop point (paste into a selected board): right of the target board, skipping boards in the way', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Board Drop Auto');
      // A blocking board right in Target's right-hand slot (1400 + 80 = 1480).
      await t.ops(f.slug, [{ op: 'add', parentId: null, node: { type: 'board', name: 'Blocker', screen: 'app', x: 1480, y: 0, width: 300, height: 300 } }]);
      const before = await t.doc(f.slug);
      const r = await t.paste(f.slug, f.dst, envelope(before, [f.card]));
      expect(r.statusCode, r.body).toBe(200);
      const copy = stored(await t.doc(f.slug), r.json().data.nodeId)!;
      expect(copy).toMatchObject({ type: 'board', x: 1480 + 300 + 80, y: 0 });
    } finally {
      await t.app.close();
    }
  });

  it('many boards at once: each becomes a sibling in order, relative distances kept', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Board Drop Multi');
      const r = await t.paste(f.slug, f.dst, envelope(f.doc, [f.card, f.dst]), { x: 0, y: 500 });
      expect(r.statusCode, r.body).toBe(200);
      const after = await t.doc(f.slug);
      expectUnique(after);
      const boards = pageBoards(after);
      expect(boards.map((b) => b.name)).toEqual([boards[0]!.name, 'Target', 'Card', 'Target', 'Card']);
      // Copy bbox: x min 1000 (Target), y min 0 → drop point origin (1000, 500).
      expect(boards[2]).toMatchObject({ type: 'board', name: 'Card', x: 3000, y: 500 });
      expect(boards[3]).toMatchObject({ type: 'board', name: 'Target', x: 1000, y: 500 });
      expect(boards[2]!.position).toBeUndefined();
      expect(r.json().data.nodeId).toBe(boards[2]!.id);
      expect(r.json().data.inverse).toHaveLength(2);
    } finally {
      await t.app.close();
    }
  });

  it('frame onto a board still goes inside the board (old behaviour)', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Frame Drop');
      const r = await t.paste(f.slug, f.dst, envelope(f.doc, [f.g]), { x: 5, y: 6 });
      expect(r.statusCode, r.body).toBe(200);
      const after = await t.doc(f.slug);
      expect(pageBoards(after)).toHaveLength(pageBoards(f.doc).length);
      const dst = stored(after, f.dst)!;
      expect(dst.children.map((c: Raw) => c.name)).toEqual(['Group', 'Group']);
      expect(dst.children[1]).toMatchObject({ id: r.json().data.nodeId, type: 'frame', x: 5, y: 6, position: 'absolute' });
    } finally {
      await t.app.close();
    }
  });

  it('board onto empty space (drop point outside the nearest board): lands exactly at that point', async () => {
    const t = await setup();
    try {
      const f = await boardsDoc(t, 'Board Drop Empty');
      const r = await t.paste(f.slug, f.dst, envelope(f.doc, [f.card]), { x: -300, y: 700, center: true });
      expect(r.statusCode, r.body).toBe(200);
      const copy = stored(await t.doc(f.slug), r.json().data.nodeId)!;
      expect(copy).toMatchObject({ type: 'board', x: 1000 - 300 - 100, y: 700 - 50 });
    } finally {
      await t.app.close();
    }
  });
});

describe('Lakar clipboard paste onto a page (free node v20) and paste in place', () => {
  it('parentId = page ID → free node at its original position; paste point → at that point', async () => {
    const { doc, create, ops, paste } = await setup();
    const { slug } = await create('free-paste');
    const d0 = await doc(slug);
    const pageId = d0.pages[0]!.id;
    await ops(slug, [{ op: 'add', parentId: pageId, node: { type: 'rect', name: 'Free', position: 'absolute', x: -300, y: 40, width: 80, height: 50 } }]);
    const d1 = await doc(slug);
    const free = (d1.pages[0]!.children as unknown as Raw[]).find((c) => c.name === 'Free')!;
    const r = await paste(slug, pageId, envelope(d1, [free.id]));
    expect(r.statusCode).toBe(200);
    const d2 = await doc(slug);
    const kids = d2.pages[0]!.children as unknown as (Raw & { x?: number; y?: number; position?: string })[];
    const copy = kids.find((c) => c.name === 'Free' && c.id !== free.id)!;
    expect(copy).toMatchObject({ position: 'absolute', x: -300, y: 40 });
    expectUnique(d2);
    await paste(slug, pageId, envelope(d1, [free.id]), { x: 500, y: 500, center: true });
    const d3 = await doc(slug);
    expect((d3.pages[0]!.children as unknown as { name: string; x: number; y: number }[]).filter((c) => c.name === 'Free').map((c) => [c.x, c.y])).toContainEqual([460, 475]);
  });


  it('a fill layer from a board pasted onto a page is normalized to hug (free nodes cannot fill)', async () => {
    const { doc, create, ops, paste } = await setup();
    const { slug, board } = await create('free-fill-paste');
    await ops(slug, [{ op: 'add', parentId: board, node: { type: 'frame', name: 'Fill', layout: 'column', width: 'fill', height: 'fill' } }]);
    const d1 = await doc(slug);
    const fill = ((d1.pages[0]!.children[0] as unknown as Raw).children as Raw[]).find((c) => c.name === 'Fill')!;
    const r = await paste(slug, d1.pages[0]!.id, envelope(d1, [fill.id]));
    expect(r.statusCode, r.body).toBe(200);
    const copy = stored(await doc(slug), r.json().data.nodeId)!;
    expect(copy).toMatchObject({ type: 'frame', position: 'absolute', width: 'hug', height: 'hug' });
    expect(copy.constraints).toBeUndefined();
  });

  it('an absolute copy that fits in the board is pasted at its original position (not centered)', async () => {
    const { doc, create, ops, paste } = await setup();
    const { slug } = await create('inplace-paste');
    const d0 = await doc(slug);
    const board = d0.pages[0]!.children[0]!.id;
    await ops(slug, [{ op: 'add', parentId: board, node: { type: 'rect', name: 'R', position: 'absolute', x: 20, y: 30, width: 40, height: 40 } }]);
    const d1 = await doc(slug);
    const r0 = stored(d1, (d1.pages[0]!.children[0] as unknown as Raw).children!.find((c: unknown) => (c as { name?: string }).name === 'R')!.id)!;
    await paste(slug, board, envelope(d1, [r0.id]));
    const d2 = await doc(slug);
    const rs = ((d2.pages[0]!.children[0] as unknown as Raw).children as unknown as { name: string; x: number; y: number }[]).filter((c) => c.name === 'R');
    expect(rs.map((c) => [c.x, c.y])).toEqual([[20, 30], [20, 30]]);
  });
});
