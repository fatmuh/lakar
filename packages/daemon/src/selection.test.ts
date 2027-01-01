// Ephemeral selection (AD-9): PUT/GET /viewer/docs/:slug/selection and POST /viewer/selection (tool get_selection).
// Memory only: document file, history, and rev are unchanged; a new daemon is empty. Fake RenderPort.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LakarError, SELECTION_MAX, isNodeAddress } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';
import type { BusEvent, DocSelection } from './events.js';
import { SelectionStore, summarizeSelection } from './selection.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };

/** Board `failBoard` fails to measure; other nodes get a fixed box. */
let failBoard: string | undefined;
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async (doc: any, boardId: string) => {
    if (boardId === failBoard) throw new LakarError('FONT_MISSING', 'family X is not registered', { hint: 'use a registered font' });
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    const nodes: any[] = [];
    const walk = (n: any, i: number) => {
      nodes.push({ id: n.id, x: 10 + i, y: 20.4, width: 100.6, height: 40 });
      (n.children ?? []).forEach(walk);
    };
    b.children.forEach(walk);
    return { width: b.width, height: b.height, nodes, texts: [] };
  },
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-selection-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(dataDir?: string) {
  const dir = dataDir ?? (await mkdtemp(join(root, 'data-')));
  const daemon = buildServer({ config: { ...baseConfig, port: 7466, dataDir: dir }, render: fakeRender });
  const { app } = daemon;
  const inject = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
  const docsDir = join(dir, 'docs');
  const create = async (name: string) => {
    const r = await inject('POST', '/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    const slug = r.json().data.slug as string;
    const doc = JSON.parse(await readFile(join(docsDir, `${slug}.lakar.json`), 'utf8'));
    return { slug, board: doc.pages[0].children[0].id as string };
  };
  const addFrame = async (slug: string, board: string) => {
    const r = await inject('POST', `/viewer/docs/${slug}/ops`, { ops: [{ op: 'add', parentId: board, node: { type: 'frame', name: 'Hero', width: 100, height: 40 } }] });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.created[0].id as string;
  };
  const session = async () => (await inject('POST', '/sessions', { client: 'test-agent' })).json().data.sessionId as string;
  const getSel = (sid: string, body: unknown = {}) => inject('POST', '/viewer/selection', body, { 'x-lakar-session': sid });
  const events: BusEvent[] = [];
  daemon.activity.subscribeAll((e) => events.push(e));
  const selEvents = () => events.filter((e) => e.type === 'selection').map((e) => (e as { selection: DocSelection }).selection);
  const files = async (slug: string) => ({
    doc: await readFile(join(docsDir, `${slug}.lakar.json`), 'utf8'),
    history: await readFile(join(docsDir, `${slug}.history.jsonl`), 'utf8'),
  });
  return { ...daemon, dir, inject, create, addFrame, session, getSel, events, selEvents, files };
}

describe('address shapes and SelectionStore', () => {
  it('isNodeAddress: IDs and composite addresses; others rejected', () => {
    for (const ok of ['Aaaaaaa1', 'Aaaaaaa1/Bbbbbbb2', 'Aaaaaaa1/Bbbbbbb2/Ccccccc3']) expect(isNodeAddress(ok), ok).toBe(true);
    for (const bad of ['abc', 'Aaaaaaa1/', '/Aaaaaaa1', 'Aaaaaaa1//Bbbbbbb2', 'Aaaaaaa-', 'Aaaaaaa1 ', 1, null]) expect(isNodeAddress(bad), String(bad)).toBe(false);
  });

  it('set: dedupe keeping first order, changed only when contents differ, empty removes the entry, latest', () => {
    let t = 0;
    const s = new SelectionStore(() => ++t * 1000);
    expect(s.set('a', ['Aaaaaaa1', 'Bbbbbbb2', 'Aaaaaaa1']).entry.addresses).toEqual(['Aaaaaaa1', 'Bbbbbbb2']);
    expect(s.set('a', ['Aaaaaaa1', 'Bbbbbbb2']).changed).toBe(false);
    expect(s.set('a', ['Bbbbbbb2', 'Aaaaaaa1']).changed).toBe(true);
    s.set('b', ['Ccccccc3']);
    expect(s.latest()).toBe('b');
    expect(s.set('b', []).changed).toBe(true);
    expect(s.get('b')).toBeUndefined();
    expect(s.latest()).toBe('a');
    expect(s.set('c', []).changed).toBe(false);
    expect(s.size).toBe(1);
  });

  it('same contents do not refresh time/order; latest = last change even with the same clock; empty from another window ignored', () => {
    const s = new SelectionStore(() => 0);
    const first = s.set('a', ['Aaaaaaa1'], 'w1').entry;
    s.set('b', ['Bbbbbbb2'], 'w2');
    expect(s.set('a', ['Aaaaaaa1'], 'w3')).toEqual({ entry: first, changed: false });
    expect(s.latest()).toBe('b');
    s.set('a', ['Ccccccc3'], 'w1');
    expect(s.latest()).toBe('a');
    // Window w9 closed after w1 selected: the w1 selection stays.
    expect(s.set('a', [], 'w9').changed).toBe(false);
    expect(s.get('a')?.addresses).toEqual(['Ccccccc3']);
    // The owner itself, or a client without origin, may clear it.
    expect(s.set('a', [], 'w1').changed).toBe(true);
    s.set('b', [], undefined);
    expect(s.size).toBe(0);
  });

  it('onFileChange: rename (old slug), archive, delete of the active document drop it; deleting the archive copy does not', () => {
    const s = new SelectionStore();
    for (const slug of ['a', 'b', 'c', 'd']) s.set(slug, ['Aaaaaaa1']);
    s.onFileChange({ kind: 'delete', slug: 'd', archived: true });
    expect(s.get('d')).toBeDefined();
    s.onFileChange({ kind: 'rename', slug: 'a2', from: 'a' });
    s.onFileChange({ kind: 'archive', slug: 'b' });
    s.onFileChange({ kind: 'delete', slug: 'c', archived: false });
    s.onFileChange({ kind: 'edit', slug: 'd', rev: 3 });
    expect([...['a', 'b', 'c', 'd']].filter((x) => s.get(x))).toEqual(['d']);
  });

  it('summarizeSelection: board, node, missing (deleted and composite), bounds per board', () => {
    const doc = { pages: [{ id: 'Pppppppp', name: 'Page 1', children: [{ id: 'Bbbbbbbb', name: 'Home', children: [{ id: 'Ffffffff', name: 'Hero', type: 'frame' }] }] }] };
    const measured = new Map([['Bbbbbbbb', new Map<string, [number, number, number, number]>([['Bbbbbbbb', [0, 0, 390, 844]], ['Ffffffff', [0, 10, 390, 200]]])]]);
    expect(summarizeSelection(doc, ['Ffffffff', 'Bbbbbbbb', 'Xxxxxxxx', 'Ffffffff/Gggggggg'], measured)).toEqual({
      nodes: [
        { address: 'Ffffffff', id: 'Ffffffff', type: 'frame', name: 'Hero', boardId: 'Bbbbbbbb', bounds: [0, 10, 390, 200] },
        { address: 'Bbbbbbbb', id: 'Bbbbbbbb', type: 'board', name: 'Home', boardId: 'Bbbbbbbb', bounds: [0, 0, 390, 844] },
      ],
      missing: ['Xxxxxxxx', 'Ffffffff/Gggggggg'],
    });
    expect(summarizeSelection(doc, ['Ffffffff']).nodes[0]).not.toHaveProperty('bounds');
  });
});

describe('route seleksi', () => {
  it('PUT stores + dedupes + selection event (origin, rev); same contents no event; GET reads; file/history/rev unchanged', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Sel One');
      const frame = await t.addFrame(slug, board);
      const before = await t.files(slug);
      const r = await t.inject('PUT', `/viewer/docs/${slug}/selection`, { addresses: [frame, board, frame] }, { 'x-lakar-origin': 'win-1' });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ ok: true, data: { slug, rev: 2, addresses: [frame, board] } });
      expect(t.selEvents()).toEqual([{ slug, addresses: [frame, board], rev: 2, origin: 'win-1' }]);
      const again = await t.inject('PUT', `/viewer/docs/${slug}/selection`, { addresses: [frame, board] });
      expect(again.statusCode).toBe(200);
      expect(t.selEvents()).toHaveLength(1);
      const got = (await t.inject('GET', `/viewer/docs/${slug}/selection`)).json().data;
      expect(got).toMatchObject({ slug, rev: 2, addresses: [frame, board] });
      expect(typeof got.updatedAt).toBe('string');
      expect(await t.files(slug)).toEqual(before);
      // Selection events do not enter the hello ring.
      expect(t.activity.recent().some((e) => (e as { type: string }).type === 'selection')).toBe(false);
    } finally {
      await t.app.close();
    }
  });

  it('clear, composite address accepted, wrong shape 400, wrong slug 400, missing document 404, foreign Origin 403', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Sel Two');
      const put = (body: unknown, headers: Record<string, string> = {}, s = slug) => t.inject('PUT', `/viewer/docs/${s}/selection`, body, headers);
      expect((await put({ addresses: [`${board}/Aaaaaaa1`] })).statusCode).toBe(200);
      for (const body of [{ addresses: ['abc'] }, { addresses: [`${board}/`] }, { addresses: 'x' }, {}, { addresses: [], extra: 1 }, { addresses: Array.from({ length: SELECTION_MAX + 1 }, () => board) }]) {
        const r = await put(body);
        expect(r.statusCode, JSON.stringify(body).slice(0, 80)).toBe(400);
        expect(r.json().error.code).toBe('SCHEMA_INVALID');
      }
      expect((await put({ addresses: [] }, {}, 'Bad_Slug')).statusCode).toBe(400);
      const missing = await put({ addresses: [] }, {}, 'missing');
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe('NOT_FOUND');
      expect((await t.inject('GET', '/viewer/docs/missing/selection')).statusCode).toBe(404);
      const evil = await put({ addresses: [board] }, { origin: 'https://evil.example' });
      expect(evil.statusCode).toBe(403);
      expect((await t.inject('GET', `/viewer/docs/${slug}/selection`)).json().data.addresses).toEqual([`${board}/Aaaaaaa1`]);
      expect((await put({ addresses: [board] }, { origin: 'http://127.0.0.1:7466' })).statusCode).toBe(200);
      expect((await put({ addresses: [] })).json().data.addresses).toEqual([]);
      expect(t.selEvents().at(-1)).toEqual({ slug, addresses: [], rev: 1 });
      const got = (await t.inject('GET', `/viewer/docs/${slug}/selection`)).json().data;
      expect(got).toEqual({ slug, rev: 1, addresses: [] });
    } finally {
      await t.app.close();
    }
  });

  it('get_selection: active document, summary + rounded bounds, missing, unmeasured, explicit slug, latest fallback, NO_ACTIVE_DOC', async () => {
    const t = await setup();
    try {
      const a = await t.create('Cell Three');
      const frame = await t.addFrame(a.slug, a.board);
      const b = await t.create('Sel Empat');
      const sid = await t.session();
      // No active document and no selection.
      const none = await t.getSel(sid);
      expect(none.statusCode).toBe(409);
      expect(none.json().error.code).toBe('NO_ACTIVE_DOC');
      expect(none.json().error.hint).toContain('open_doc {}');
      // The document open in the viewer (focus) is used before the last selection; released → back to the last selection.
      await t.inject('PUT', '/viewer/focus', { slug: a.slug }, { 'x-lakar-origin': 'winA' });
      expect((await t.getSel(sid)).json().data).toMatchObject({ slug: a.slug, addresses: [] });
      await t.inject('PUT', '/viewer/focus', { slug: null }, { 'x-lakar-origin': 'winA' });
      // Selection in document b → fallback to b.
      await t.inject('PUT', `/viewer/docs/${b.slug}/selection`, { addresses: [b.board] });
      expect((await t.getSel(sid)).json().data).toMatchObject({ slug: b.slug, addresses: [b.board], nodes: [{ id: b.board, type: 'board', bounds: [0, 0, 375, 812] }] });
      // The active document a beats the newer selection in b.
      expect((await t.inject('POST', '/docs/open', { slug: a.slug }, { 'x-lakar-session': sid })).statusCode).toBe(200);
      const empty = (await t.getSel(sid)).json().data;
      expect(empty).toEqual({ slug: a.slug, rev: 2, addresses: [], nodes: [] });
      await t.inject('PUT', `/viewer/docs/${a.slug}/selection`, { addresses: [frame, 'Xxxxxxxx', `${frame}/Aaaaaaa1`] });
      const r = await t.getSel(sid);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data).toMatchObject({ slug: a.slug, rev: 2, addresses: [frame, 'Xxxxxxxx', `${frame}/Aaaaaaa1`], missing: ['Xxxxxxxx', `${frame}/Aaaaaaa1`] });
      expect(data.nodes).toEqual([{ address: frame, id: frame, type: 'frame', name: 'Hero', boardId: a.board, bounds: [10, 20, 101, 40] }]);
      expect(data).not.toHaveProperty('unmeasured');
      // Board fails to measure: nodes still there without bounds.
      failBoard = a.board;
      const bad = (await t.getSel(sid)).json().data;
      expect(bad.nodes[0]).not.toHaveProperty('bounds');
      expect(bad.unmeasured).toEqual([{ boardId: a.board, code: 'FONT_MISSING', message: 'family X is not registered' }]);
      failBoard = undefined;
      // Explicit slug.
      expect((await t.getSel(sid, { slug: b.slug })).json().data.slug).toBe(b.slug);
      expect((await t.getSel(sid, { slug: 'missing' })).statusCode).toBe(404);
      expect((await t.getSel(sid, { slug: 1 })).statusCode).toBe(400);
      // Session required.
      expect((await t.inject('POST', '/viewer/selection', {})).statusCode).toBe(401);
      // Recorded in Activity as tool get_selection.
      const calls = t.activity.recent().filter((e) => e.type === 'call' && e.call.tool === 'get_selection');
      expect(calls.length).toBeGreaterThan(0);
      // Story 3: the finished call carries the document read, the primary (last) address, and the address count.
      const done = calls.flatMap((e) => (e.type === 'call' && e.call.status === 'done' ? [e.call] : []));
      expect(done.find((c) => c.slug === b.slug)).toMatchObject({ slug: b.slug, target: b.board, nodes: 1 });
      expect(done.find((c) => c.slug === a.slug && c.nodes === 3)).toMatchObject({ target: `${frame}/Aaaaaaa1` });
      expect(done.find((c) => c.slug === a.slug && c.nodes === 0)).not.toHaveProperty('target');
    } finally {
      failBoard = undefined;
      await t.app.close();
    }
  });

  it('set_selection: active document + selection event, composite address, missing → NOT_FOUND, changed, file/rev unchanged', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Sel Set');
      const frame = await t.addFrame(slug, board);
      const sid = await t.session();
      const setSel = (body: unknown, headers: Record<string, string> = { 'x-lakar-session': sid }) =>
        t.inject('POST', '/viewer/selection/set', body, headers);
      // Session required; no active document (and no slug + focus) → NO_ACTIVE_DOC.
      expect((await t.inject('POST', '/viewer/selection/set', { addresses: [board] })).statusCode).toBe(401);
      expect((await setSel({ addresses: [board] })).json().error.code).toBe('NO_ACTIVE_DOC');
      await t.inject('POST', '/docs/open', { slug }, { 'x-lakar-session': sid });
      const before = await t.files(slug);
      // Successful set → 200 + selection event; same contents → changed:false without a new event.
      const r = await setSel({ addresses: [frame, board] });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toEqual({ slug, rev: 2, addresses: [frame, board], changed: true });
      expect(t.selEvents()).toEqual([{ slug, addresses: [frame, board], rev: 2 }]);
      expect((await setSel({ addresses: [frame, board] })).json().data.changed).toBe(false);
      expect(t.selEvents()).toHaveLength(1);
      expect(await t.files(slug)).toEqual(before);
      // Composite addresses of instance contents are recognised (validated in the resolved document).
      const ex = await t.inject('POST', '/execute', {
        code: `const r=add('${frame}',{type:'rect',name:'R',position:'absolute',x:0,y:0,width:10,height:10}); setComponent('${frame}',{props:[],slots:[]}); const i=add('${board}',{type:'instance',name:'I',componentId:'${frame}',position:'absolute',x:0,y:0}); i`,
        description: 'make component and instance',
      }, { 'x-lakar-session': sid });
      expect(ex.statusCode, ex.body).toBe(200);
      const inst = ex.json().data.created.at(-1).id as string;
      const rect = ex.json().data.created.find((c: { name?: string }) => c.name === 'R').id as string;
      const comp = await setSel({ addresses: [`${inst}/${rect}`] });
      expect(comp.statusCode, comp.body).toBe(200);
      expect(comp.json().data.addresses).toEqual([`${inst}/${rect}`]);
      // missing → NOT_FOUND, extra key → SCHEMA_INVALID, unknown slug → 404.
      const miss = await setSel({ addresses: [board, 'Xxxxxxxx'] });
      expect(miss.statusCode).toBe(404);
      expect(miss.json().error.code).toBe('NOT_FOUND');
      expect(miss.json().error.message).toContain('Xxxxxxxx');
      expect((await setSel({ addresses: [board], extra: 1 })).statusCode).toBe(400);
      expect((await setSel({ addresses: [board], slug: 'missing' })).statusCode).toBe(404);
      // explicit slug
      expect((await setSel({ addresses: [board], slug })).statusCode).toBe(200);
      // clear
      expect((await setSel({ addresses: [] })).json().data).toMatchObject({ addresses: [], changed: true });
      // Activity: tool set_selection is recorded.
      const calls = t.activity.recent().filter((e) => e.type === 'call' && e.call.tool === 'set_selection' && e.call.status === 'done');
      expect(calls.length).toBeGreaterThan(0);
    } finally {
      await t.app.close();
    }
  });

  it('rename/archive/delete drop the old slug\'s selection; a new daemon (restart) is empty', async () => {
    const t = await setup();
    try {
      const a = await t.create('Sel Lima');
      const b = await t.create('Sel Enam');
      const c = await t.create('Sel Tujuh');
      for (const d of [a, b, c]) await t.inject('PUT', `/viewer/docs/${d.slug}/selection`, { addresses: [d.board] });
      expect(t.selections.size).toBe(3);
      const ren = await t.inject('POST', `/viewer/docs/${a.slug}/rename`, { name: 'Sel Five New' });
      expect(ren.statusCode, ren.body).toBe(200);
      expect(t.selections.get(a.slug)).toBeUndefined();
      expect((await t.inject('POST', `/viewer/docs/${b.slug}/archive`)).statusCode).toBe(200);
      expect(t.selections.get(b.slug)).toBeUndefined();
      const del = await t.app.inject({ method: 'DELETE', url: `/viewer/docs/${c.slug}` });
      expect(del.statusCode, del.body).toBe(200);
      expect(t.selections.size).toBe(0);
      // Restart: the selection is never written to disk.
      const newSlug = ren.json().data.slug as string;
      await t.inject('PUT', `/viewer/docs/${newSlug}/selection`, { addresses: [a.board] });
      const fresh = await setup(t.dir);
      try {
        expect((await fresh.inject('GET', `/viewer/docs/${newSlug}/selection`)).json().data.addresses).toEqual([]);
        const sid = await fresh.session();
        expect((await fresh.getSel(sid, { slug: newSlug })).json().data).toMatchObject({ slug: newSlug, addresses: [], nodes: [] });
      } finally {
        await fresh.app.close();
      }
    } finally {
      await t.app.close();
    }
  });

  it('SSE /viewer/events writes event: selection', async () => {
    const t = await setup();
    try {
      const { slug, board } = await t.create('Sel Delapan');
      await t.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (t.app.server.address() as { port: number }).port;
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/viewer/events`, { signal: ac.signal });
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      let buf = '';
      const until = async (s: string) => {
        while (!buf.includes(s)) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value);
        }
      };
      await until('event: hello');
      const put = await fetch(`http://127.0.0.1:${port}/viewer/docs/${slug}/selection`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ addresses: [board] }) });
      expect(put.status).toBe(200);
      await until('event: selection');
      const line = buf.split('\n').find((l, i, all) => all[i - 1] === 'event: selection' && l.startsWith('data: '))!;
      expect(JSON.parse(line.slice(6))).toMatchObject({ type: 'selection', selection: { slug, addresses: [board], rev: 1 } });
      ac.abort();
    } finally {
      await t.app.close();
    }
  });
});
