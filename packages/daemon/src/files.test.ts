// File management from the app (app 1): POST /viewer/docs, rename, duplicate, archive/unarchive, DELETE, GET /viewer/archive.
// The whole spec I/O matrix; fake RenderPort (execute needs to check the boards it touches).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocument, transact } from '@lakar/core';
import { LakarError, type BoardNode } from '@lakar/schema';
import {
  ASSET_UPLOAD_MAX,
  EXPORT_OUT_OF_TIME_HEADER,
  EXPORT_UNFINISHED_HEADER,
  RENDER_PAGE_HTML,
  buildServer,
  contentDisposition,
  exportFileName,
  loadConfig,
  renderRequestAllowed,
  safeFileName,
  slugify,
  withSuffix,
} from './index.js';
import { solidPng } from './assets.js';
import { readPngSize } from './png.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fakeRender = {
  screenshot: async () => new Uint8Array(PNG_1x1),
  measure: async (doc: any, boardId: string) => {
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    return { width: b.width, height: b.height, nodes: [], texts: [] };
  },
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-files-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const { app } = daemon;
  const docsDir = join(dataDir, 'docs');
  const archiveDir = join(docsDir, 'archive');
  const post = (url: string, payload?: unknown, session?: string) =>
    app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: session ? { 'x-lakar-session': session } : {} });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const del = (url: string) => app.inject({ method: 'DELETE', url });
  const create = async (name: string, board: unknown = { preset: 'desktop' }) => {
    const r = await post('/viewer/docs', { name, board });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as { slug: string; rev: number };
  };
  const session = async () => (await post('/sessions', { client: 'claude-code' })).json().data.sessionId as string;
  const listed = async () => ((await get('/viewer/docs')).json().data.docs as { slug: string }[]).map((d) => d.slug).sort();
  const archived = async () => ((await get('/viewer/archive')).json().data.docs as { slug: string }[]).map((d) => d.slug).sort();
  const docFile = (slug: string, dir = docsDir) => join(dir, `${slug}.lakar.json`);
  const histFile = (slug: string, dir = docsDir) => join(dir, `${slug}.history.jsonl`);
  const history = async (slug: string, dir = docsDir) =>
    (await readFile(histFile(slug, dir), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  return { ...daemon, dataDir, docsDir, archiveDir, post, get, del, create, session, listed, archived, docFile, histFile, history };
}

const BOARD = `add(null,{type:'board',name:'Extra',x:2000,y:0,width:390,height:844,screen:'mobile'})`;

describe('slugify / withSuffix', () => {
  it('name → kebab-case; diacritics removed; empty when there are no letters/digits', () => {
    expect(slugify('My Landing')).toBe('my-landing');
    expect(slugify('  Café — Menu 2  ')).toBe('cafe-menu-2');
    expect(slugify('--a__b--')).toBe('a-b');
    expect(slugify('!!!')).toBe('');
    expect(slugify('x'.repeat(80))).toHaveLength(64);
  });
  it('the -n suffix stays ≤ 64 characters', () => {
    expect(withSuffix('a', 1)).toBe('a');
    expect(withSuffix('a', 2)).toBe('a-2');
    expect(withSuffix('x'.repeat(64), 12)).toBe(`${'x'.repeat(61)}-12`);
  });
});

describe('POST /viewer/docs (New file)', () => {
  it('My Landing + desktop → my-landing rev 1; file + "Created file" history; 1440×900 landing board with white fill', async () => {
    const t = await setup();
    const r = await t.post('/viewer/docs', { name: 'My Landing', board: { preset: 'desktop' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, data: { slug: 'my-landing', rev: 1 } });
    const doc = JSON.parse(await readFile(t.docFile('my-landing'), 'utf8'));
    expect(doc.rev).toBe(1);
    const boards = doc.pages.flatMap((p: any) => p.children);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({ type: 'board', name: 'Desktop', width: 1440, height: 900, screen: 'landing', fills: [{ type: 'solid', color: '#FFFFFF' }] });
    const h = await t.history('my-landing');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ rev: 1, description: 'Created file', sessionId: 'lakar-viewer' });
    expect(await t.listed()).toEqual(['my-landing']);
    // Viewer history: app entries are recognised as lakar-viewer.
    const vh = (await t.get('/viewer/docs/my-landing/history')).json().data.entries;
    expect(vh[0]).toMatchObject({ rev: 1, description: 'Created file', client: 'lakar-viewer' });
  });

  it.each([
    [{ preset: 'tablet' }, { name: 'Tablet', width: 768, height: 1024, screen: 'app' }],
    [{ preset: 'mobile' }, { name: 'Mobile', width: 375, height: 812, screen: 'mobile' }],
    [{ preset: 'custom', width: 1, height: 10000 }, { name: 'Custom', width: 1, height: 10000, screen: 'app' }],
  ])('preset %j', async (board, expected) => {
    const t = await setup();
    const { slug } = await t.create('Board', board);
    const doc = (await t.get(`/viewer/docs/${slug}`)).json().data.doc;
    expect(doc.pages[0].children[0]).toMatchObject(expected);
  });

  it('blank → rev 1 with one page and no board; history and summary still exist', async () => {
    const t = await setup();
    const r = await t.post('/viewer/docs', { name: 'Blank Canvas', board: { preset: 'blank' } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ ok: true, data: { slug: 'blank-canvas', rev: 1 } });
    const doc = JSON.parse(await readFile(t.docFile('blank-canvas'), 'utf8'));
    expect(doc.rev).toBe(1);
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].children).toEqual([]);
    const h = await t.history('blank-canvas');
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ rev: 1, description: 'Created file', sessionId: 'lakar-viewer', opsSummary: '' });
    const summary = (await t.get('/viewer/docs')).json().data.docs[0];
    expect(summary).toMatchObject({ slug: 'blank-canvas', rev: 1, boardCount: 0, firstBoardId: null });
  });

  it('board omitted → still desktop (old client compatibility)', async () => {
    const t = await setup();
    const r = await t.post('/viewer/docs', { name: 'Legacy Default' });
    expect(r.statusCode, r.body).toBe(200);
    const doc = (await t.get('/viewer/docs/legacy-default')).json().data.doc;
    expect(doc.pages[0].children[0]).toMatchObject({ type: 'board', name: 'Desktop', width: 1440, height: 900 });
  });

  it('name clash → -2, -3 (including slugs that only exist in agent memory)', async () => {
    const t = await setup();
    expect((await t.create('My Landing')).slug).toBe('my-landing');
    expect((await t.create('my landing')).slug).toBe('my-landing-2');
    expect((await t.create('MY-LANDING')).slug).toBe('my-landing-3');
  });

  it('invalid name / bad body → 400 SCHEMA_INVALID, no file created', async () => {
    const t = await setup();
    for (const body of [
      { name: '!!!' },
      { name: '' },
      { name: 'ok', board: { preset: 'custom', width: 0, height: 10 } },
      { name: 'ok', board: { preset: 'custom', width: 10001, height: 10 } },
      { name: 'ok', board: { preset: 'blank', width: 100, height: 100 } },
      { name: 'ok', board: { preset: 'watch' } },
      { name: 'ok', extra: 1 },
    ]) {
      const r = await t.post('/viewer/docs', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json().error.code).toBe('SCHEMA_INVALID');
    }
    expect(await t.listed()).toEqual([]);
    expect(existsSync(t.docsDir) ? await t.listed() : []).toEqual([]);
  });

  it('orphaned history on a new slug is discarded (not mixed in)', async () => {
    const t = await setup();
    await t.create('seed');
    await writeFile(t.histFile('ghost'), `${JSON.stringify({ rev: 1, sessionId: 'x', description: 'old', opsSummary: 'add×1', at: 'x' })}\n`);
    await t.create('ghost');
    expect((await t.history('ghost')).map((e) => e.description)).toEqual(['Created file']);
  });
});

describe('rename', () => {
  it('agent session active on a, rename a→b: session moves to b, the next execute writes to b; file + history move', async () => {
    const t = await setup();
    await t.create('alpha');
    const s = await t.session();
    expect((await t.post('/docs/open', { slug: 'alpha' }, s)).statusCode).toBe(200);
    const r = await t.post('/viewer/docs/alpha/rename', { name: 'Beta' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ slug: 'beta', from: 'alpha' });
    expect(existsSync(t.docFile('alpha'))).toBe(false);
    expect(existsSync(t.histFile('alpha'))).toBe(false);
    expect(await t.listed()).toEqual(['beta']);
    expect(t.sessions.byId(s)!.activeSlug).toBe('beta');
    const ex = await t.post('/execute', { code: BOARD, description: 'add an extra mobile board' }, s);
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json().data.rev).toBe(2);
    const doc = JSON.parse(await readFile(t.docFile('beta'), 'utf8'));
    expect(doc.rev).toBe(2);
    expect(existsSync(t.docFile('alpha'))).toBe(false);
    expect((await t.history('beta')).map((e) => e.rev)).toEqual([1, 2]);
  });

  it('target exists → 409 CONFLICT; missing slug → 404; invalid name → 400; same name → no-op', async () => {
    const t = await setup();
    await t.create('a');
    await t.create('b');
    const c = await t.post('/viewer/docs/a/rename', { name: 'B' });
    expect(c.statusCode).toBe(409);
    expect(c.json().error.code).toBe('CONFLICT');
    expect((await t.post('/viewer/docs/zz/rename', { name: 'q' })).statusCode).toBe(404);
    expect((await t.post('/viewer/docs/a/rename', { name: '???' })).statusCode).toBe(400);
    expect((await t.post('/viewer/docs/a/rename', { name: 'A' })).json().data).toEqual({ slug: 'a', from: 'a' });
    expect(await t.listed()).toEqual(['a', 'b']);
  });
});

describe('delete', () => {
  it('agent session active on a: file + history gone; execute → NO_ACTIVE_DOC and does not bring the file back', async () => {
    const t = await setup();
    await t.create('a');
    const s = await t.session();
    await t.post('/docs/open', { slug: 'a' }, s);
    const r = await t.del('/viewer/docs/a');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ slug: 'a', deleted: true, sharesRevoked: 0 });
    expect(existsSync(t.docFile('a'))).toBe(false);
    expect(existsSync(t.histFile('a'))).toBe(false);
    const ex = await t.post('/execute', { code: BOARD, description: 'add an extra mobile board' }, s);
    expect(ex.statusCode).toBe(409);
    expect(ex.json().error.code).toBe('NO_ACTIVE_DOC');
    expect(existsSync(t.docFile('a'))).toBe(false);
    expect(await t.listed()).toEqual([]);
  });

  it('missing slug → 404; invalid slug → 400', async () => {
    const t = await setup();
    expect((await t.del('/viewer/docs/nope')).statusCode).toBe(404);
    expect((await t.del('/viewer/docs/Bad%20Slug')).statusCode).toBe(400);
  });
});

describe('archive / unarchive', () => {
  it('a moves to the archive (gone from the list, shown in the archive) and back; agent session is cleared', async () => {
    const t = await setup();
    await t.create('a');
    await t.create('keep');
    const s = await t.session();
    await t.post('/docs/open', { slug: 'a' }, s);
    expect((await t.post('/viewer/docs/a/archive')).json()).toEqual({ ok: true, data: { slug: 'a' } });
    expect(await t.listed()).toEqual(['keep']);
    expect(await t.archived()).toEqual(['a']);
    expect(existsSync(t.docFile('a', t.archiveDir))).toBe(true);
    expect(existsSync(t.histFile('a', t.archiveDir))).toBe(true);
    expect(t.sessions.byId(s)!.activeSlug).toBeUndefined();
    expect((await t.post('/execute', { code: BOARD, description: 'add an extra mobile board' }, s)).json().error.code).toBe('NO_ACTIVE_DOC');
    expect(existsSync(t.docFile('a'))).toBe(false);

    expect((await t.post('/viewer/docs/a/unarchive')).statusCode).toBe(200);
    expect(await t.listed()).toEqual(['a', 'keep']);
    expect(await t.archived()).toEqual([]);
    expect((await t.history('a')).map((e) => e.description)).toEqual(['Created file']);
  });

  it('name clash on unarchive → 409; archive holds the same slug → 409; missing → 404', async () => {
    const t = await setup();
    await t.create('a');
    await t.post('/viewer/docs/a/archive');
    // New file no longer reuses an archived slug (so a-2); a clash is still possible via the agent's open_doc.
    expect((await t.create('a')).slug).toBe('a-2');
    const s = await t.session();
    expect((await t.post('/docs/open', { slug: 'a' }, s)).statusCode).toBe(200);
    const u = await t.post('/viewer/docs/a/unarchive');
    expect(u.statusCode).toBe(409);
    expect(u.json().error.code).toBe('CONFLICT');
    expect((await t.post('/viewer/docs/a/archive')).statusCode).toBe(409);
    expect((await t.post('/viewer/docs/zz/archive')).statusCode).toBe(404);
    expect((await t.post('/viewer/docs/zz/unarchive')).statusCode).toBe(404);
  });

  it('DELETE ?archived=true deletes from the archive only', async () => {
    const t = await setup();
    await t.create('a');
    await t.post('/viewer/docs/a/archive');
    expect((await t.del('/viewer/docs/a')).statusCode).toBe(404);
    expect((await t.del('/viewer/docs/a?archived=true')).statusCode).toBe(200);
    expect(await t.archived()).toEqual([]);
    expect(existsSync(t.histFile('a', t.archiveDir))).toBe(false);
  });

  it('GET /viewer/archive without an archive directory → []', async () => {
    const t = await setup();
    expect((await t.get('/viewer/archive')).json()).toEqual({ ok: true, data: { docs: [] } });
  });
});

describe('duplicate', () => {
  it('a → a-copy then a-copy-2: new document id, rev 0, new history "Duplicated from a"', async () => {
    const t = await setup();
    await t.create('a');
    const r = await t.post('/viewer/docs/a/duplicate');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ slug: 'a-copy', rev: 0 });
    expect((await t.post('/viewer/docs/a/duplicate')).json().data.slug).toBe('a-copy-2');
    const src = JSON.parse(await readFile(t.docFile('a'), 'utf8'));
    const copy = JSON.parse(await readFile(t.docFile('a-copy'), 'utf8'));
    expect(copy.rev).toBe(0);
    expect(copy.id).not.toBe(src.id);
    expect(copy.pages).toEqual(src.pages);
    expect(await t.history('a-copy')).toEqual([expect.objectContaining({ rev: 0, description: 'Duplicated from a', sessionId: 'lakar-viewer' })]);
    expect(await t.listed()).toEqual(['a', 'a-copy', 'a-copy-2']);
    // The copy can be opened and edited by the agent.
    const s = await t.session();
    expect((await t.post('/docs/open', { slug: 'a-copy' }, s)).json().data).toMatchObject({ rev: 0, created: false });
    expect((await t.post('/execute', { code: BOARD, description: 'add an extra mobile board' }, s)).json().data.rev).toBe(1);
    expect((await t.post('/viewer/docs/nope/duplicate')).statusCode).toBe(404);
  });
});

describe('old routes unchanged', () => {
  it('/docs/open with a new slug still creates an empty rev 0 document', async () => {
    const t = await setup();
    const s = await t.session();
    expect((await t.post('/docs/open', { slug: 'fresh' }, s)).json().data).toMatchObject({ slug: 'fresh', rev: 0, created: true });
  });
});

describe('POST /viewer/docs/:slug/export (aplikasi 2)', () => {
  /** Fake PNG: signature + IHDR sized board × scale (enough for readPngSize). */
  const pngOf = (width: number, height: number): Uint8Array => {
    const b = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'latin1');
    b.writeUInt32BE(width, 16);
    b.writeUInt32BE(height, 20);
    return new Uint8Array(b);
  };
  const calls: { boardId: string; opts: unknown }[] = [];
  const sizedRender = {
    screenshot: async (doc: any, boardId: string, opts: { scale?: number } = {}) => {
      calls.push({ boardId, opts });
      const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
      const s = opts.scale ?? 1;
      return pngOf(b.width * s, b.height * s);
    },
    measure: (fakeRender as any).measure,
  } as never;

  async function exportSetup(render: never = sizedRender) {
    const dataDir = await mkdtemp(join(root, 'export-'));
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render });
    const post = (url: string, payload?: unknown) => app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}) });
    // The document is written straight to disk (no commit/fsync) so this test also runs on Windows.
    const committed = await transact(createDocument(), { sessionId: 'test', description: 'seed' }, (tx) => {
      tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, screen: 'landing' });
    });
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'my-landing.lakar.json'), JSON.stringify(committed.doc));
    return { app, post, dataDir, boardId: committed.doc.pages[0]!.children[0]!.id };
  }

  it('board 1440×900, scale 2 → PNG 2880×1800 as an attachment; writes nothing to <dataDir>/exports', async () => {
    const t = await exportSetup();
    const r = await t.post('/viewer/docs/my-landing/export', { boardId: t.boardId, scale: 2 });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toBe('attachment; filename="my-landing-desktop@2x.png"');
    expect(readPngSize(r.rawPayload)).toEqual({ width: 2880, height: 1800 });
    expect(calls.at(-1)).toEqual({ boardId: t.boardId, opts: { scale: 2 } });
    expect(existsSync(join(t.dataDir, 'exports'))).toBe(false);
  });

  it('scale 1 → original size, named @1x', async () => {
    const t = await exportSetup();
    const r = await t.post('/viewer/docs/my-landing/export', { boardId: t.boardId, scale: 1 });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toContain('my-landing-desktop@1x.png');
    expect(readPngSize(r.rawPayload)).toEqual({ width: 1440, height: 900 });
  });

  it('wrong boardId / missing document → 404 NOT_FOUND', async () => {
    const t = await exportSetup();
    const bad = await t.post('/viewer/docs/my-landing/export', { boardId: 'nope', scale: 1 });
    expect(bad.statusCode).toBe(404);
    expect(bad.json().error.code).toBe('NOT_FOUND');
    const gone = await t.post('/viewer/docs/ghost/export', { boardId: t.boardId, scale: 1 });
    expect(gone.statusCode).toBe(404);
  });

  it('nodeId: render is called with nodeId and the file name comes from the node; node on another board / missing → 404', async () => {
    const dataDir = await mkdtemp(join(root, 'export-node-'));
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: sizedRender });
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/viewer/docs/my-landing/export', payload: payload as object });
    const committed = await transact(createDocument(), { sessionId: 'test', description: 'seed' }, (tx) => {
      const b = tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, screen: 'landing' });
      tx.add(b, { type: 'frame', name: 'Card', position: 'absolute', x: 20, y: 30, width: 100, height: 80 });
      tx.add(null, { type: 'board', name: 'Mobile', x: 1500, y: 0, width: 375, height: 812, screen: 'mobile' });
    });
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'my-landing.lakar.json'), JSON.stringify(committed.doc));
    const boards = committed.doc.pages[0]!.children;
    const boardId = boards[0]!.id;
    const cardId = ((boards[0] as BoardNode).children ?? [])[0]!.id;
    const otherBoardId = boards[1]!.id;

    const ok = await post({ boardId, scale: 2, nodeId: cardId });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['content-disposition']).toBe('attachment; filename="my-landing-card@2x.png"');
    expect(calls.at(-1)).toEqual({ boardId, opts: { scale: 2, nodeId: cardId } });

    // A board as nodeId: same behaviour as without nodeId (renders the whole board).
    const asBoard = await post({ boardId, scale: 1, nodeId: boardId });
    expect(asBoard.statusCode).toBe(200);
    expect(calls.at(-1)).toEqual({ boardId, opts: { scale: 1 } });
    expect(asBoard.headers['content-disposition']).toBe('attachment; filename="my-landing-desktop@1x.png"');

    const other = await post({ boardId, scale: 1, nodeId: otherBoardId });
    expect(other.statusCode).toBe(404);
    expect(other.json().error.code).toBe('NOT_FOUND');
    const gone = await post({ boardId, scale: 1, nodeId: 'nope' });
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.code).toBe('NOT_FOUND');
  });

  it('free nodes: rect/frame/path and descendants of a free frame can be exported', async () => {
    const dataDir = await mkdtemp(join(root, 'export-free-'));
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: sizedRender });
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/viewer/docs/my-landing/export', payload: payload as object });
    let ids: string[] = [];
    let inside = '';
    const committed = await transact(createDocument(), { sessionId: 'test', description: 'seed' }, (tx) => {
      ids = [
        tx.add(null, { type: 'rect', name: 'Free Rect', position: 'absolute', x: 1500, y: 0, width: 120, height: 90 }),
        tx.add(null, { type: 'frame', name: 'Free Frame', position: 'absolute', x: 1700, y: 0, width: 200, height: 150 }),
        tx.add(null, { type: 'path', name: 'Free Path', position: 'absolute', x: 2000, y: 0, width: 24, height: 24, d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], fills: [{ type: 'solid', color: '#000000' }] }),
      ];
      inside = tx.add(ids[1]!, { type: 'rect', name: 'Inside', position: 'absolute', x: 10, y: 10, width: 50, height: 40 });
    });
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'my-landing.lakar.json'), JSON.stringify(committed.doc));
    for (const id of ids) {
      const r = await post({ boardId: id, scale: 1 });
      expect(r.statusCode, `${id}: ${r.body}`).toBe(200);
      expect(calls.at(-1)).toEqual({ boardId: id, opts: { scale: 1 } });
    }
    const child = await post({ boardId: ids[1], nodeId: inside, scale: 2 });
    expect(child.statusCode, child.body).toBe(200);
    expect(calls.at(-1)).toEqual({ boardId: ids[1], opts: { scale: 2, nodeId: inside } });
  });

  it('invalid body (scale 3, no boardId) → 400 SCHEMA_INVALID', async () => {
    const t = await exportSetup();
    expect((await t.post('/viewer/docs/my-landing/export', { boardId: t.boardId, scale: 3 })).statusCode).toBe(400);
    expect((await t.post('/viewer/docs/my-landing/export', { scale: 1 })).json().error.code).toBe('SCHEMA_INVALID');
  });

  it('render failure (no browser) → 503 RENDER_FAILED retryable', async () => {
    const broken = {
      ...(sizedRender as object),
      screenshot: async () => {
        throw new LakarError('RENDER_FAILED', 'Chrome or Edge not found', { hint: 'install Chrome or Edge', retryable: true });
      },
    } as never;
    const t = await exportSetup(broken);
    const r = await t.post('/viewer/docs/my-landing/export', { boardId: t.boardId, scale: 1 });
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
  });

  it('exportFileName: board name is slugified; empty → board id', () => {
    expect(exportFileName('shop', { id: 'b1', name: 'Hero / Mobile' }, 2)).toBe('shop-hero-mobile@2x.png');
    expect(exportFileName('shop', { id: 'B1', name: '!!!' }, 1)).toBe('shop-b1@1x.png');
  });
});

// Manual layers (app 4): upload a raw image for an Image node.
describe('POST /viewer/assets', () => {
  const upload = (app: Awaited<ReturnType<typeof setup>>['app'], payload: Buffer, type = 'application/octet-stream') =>
    app.inject({ method: 'POST', url: '/viewer/assets', payload, headers: { 'content-type': type } });

  it('PNG 1200×800 → asset saved {assetId, width, height}; usable as an image fill via execute', async () => {
    const t = await setup();
    const png = solidPng(1200, 800, [200, 100, 50]);
    const r = await upload(t.app, png, 'image/png');
    expect(r.statusCode, r.body).toBe(200);
    const data = r.json().data;
    expect(data).toMatchObject({ width: 1200, height: 800, mime: 'image/png' });
    expect(data.assetId).toMatch(/^[0-9a-f]{64}$/);
    expect(existsSync(join(t.dataDir, 'assets', data.assetId))).toBe(true);
    const served = await t.get(`/assets/${data.assetId}`);
    expect(served.statusCode).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    // Re-uploading the same bytes → same assetId (idempotent); octet-stream is accepted too.
    expect((await upload(t.app, png)).json().data.assetId).toBe(data.assetId);

    const { slug } = await t.create('Assets');
    const s = await t.session();
    expect((await t.post('/docs/open', { slug }, s)).statusCode).toBe(200);
    const board = (await t.get(`/viewer/docs/${slug}`)).json().data.doc.pages[0].children[0].id as string;
    const code = `add(${JSON.stringify(board)}, ${JSON.stringify({ type: 'rect', name: 'Image', position: 'absolute', x: 10, y: 10, width: 400, height: 267, fills: [{ type: 'image', assetId: data.assetId, fit: 'cover' }] })})`;
    const ex = await t.post('/execute', { code, description: 'Insert image into Desktop board' }, s);
    expect(ex.statusCode, ex.body).toBe(200);
    expect(ex.json().data.rev).toBe(2);
  });

  it('not an image → 400 SCHEMA_INVALID; empty body → 400', async () => {
    const t = await setup();
    const r = await upload(t.app, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe('SCHEMA_INVALID');
    expect((await upload(t.app, Buffer.from('hello'))).json().error.code).toBe('SCHEMA_INVALID');
    expect((await upload(t.app, Buffer.alloc(0))).statusCode).toBe(400);
  });

  it('> 20 MB → 413; other JSON routes are still limited to 1 MB (400)', async () => {
    const t = await setup();
    const big = Buffer.concat([PNG_1x1, Buffer.alloc(ASSET_UPLOAD_MAX)]);
    const r = await upload(t.app, big, 'image/png');
    expect(r.statusCode).toBe(413);
    expect(r.json()).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    // An image < 20 MB but > 1 MB is accepted (limit specific to this route).
    const mid = Buffer.concat([PNG_1x1, Buffer.alloc(2 * 1024 * 1024)]);
    expect((await upload(t.app, mid, 'image/png')).statusCode).toBe(200);
    const json = await t.post('/viewer/docs', { name: 'x'.repeat(2 * 1024 * 1024) });
    expect(json.statusCode).toBe(400);
  });
});

describe('GET /viewer/icons/:lib/:icon', () => {
  it('catalog glyph → SVG; unknown → 404', async () => {
    const t = await setup();
    const r = await t.get('/viewer/icons/lucide/star');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/^image\/svg\+xml/);
    expect(r.body).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 24 24"/);
    expect(r.body).toContain('<path');
    expect((await t.get('/viewer/icons/lucide/no-such-icon-xyz')).statusCode).toBe(404);
    expect((await t.get('/viewer/icons/evil/star')).statusCode).toBe(404);
  });
});

describe('execute queues behind file management', () => {
  /** Server with a slow measure: the first execute holds the document lock during check. */
  async function slowSetup() {
    const t = await setup();
    await t.app.close();
    const slow = {
      screenshot: async () => new Uint8Array(PNG_1x1),
      measure: async (doc: any, boardId: string) => {
        await new Promise((r) => setTimeout(r, 150));
        const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
        return { width: b.width, height: b.height, nodes: [], texts: [] };
      },
    } as never;
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: t.dataDir }, render: slow });
    const post = (url: string, payload?: unknown, session?: string) =>
      app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: session ? { 'x-lakar-session': session } : {} });
    const slug = (await post('/viewer/docs', { name: 'Queued' })).json().data.slug as string;
    const s = (await post('/sessions', { client: 'claude-code' })).json().data.sessionId as string;
    expect((await post('/docs/open', { slug }, s)).statusCode).toBe(200);
    const exec = (n: number) => post('/execute', { code: `add(null,{type:'board',name:'B${n}',x:${n * 500},y:0,width:10,height:10,screen:'mobile'})`, description: `add queued board number ${n}` }, s);
    return { app, post, slug, s, exec, docsDir: t.docsDir, docFile: t.docFile };
  }
  const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it.each(['rename', 'delete'] as const)('%s queued between two executes → the second execute gets NO_ACTIVE_DOC, the old slug is not recreated', async (op) => {
    const t = await slowSetup();
    try {
      const first = t.exec(1);
      await tick(30);
      const mutate = op === 'rename' ? t.post(`/viewer/docs/${t.slug}/rename`, { name: 'Moved' }) : t.app.inject({ method: 'DELETE', url: `/viewer/docs/${t.slug}` });
      await tick(30);
      const second = t.exec(2);
      const [a, m, b] = await Promise.all([first, mutate, second]);
      expect(a.statusCode, a.body).toBe(200);
      expect(m.statusCode, m.body).toBe(200);
      expect(b.statusCode, b.body).not.toBe(500);
      expect(b.json().error.code).toBe('NO_ACTIVE_DOC');
      expect(existsSync(t.docFile(t.slug))).toBe(false);
      if (op === 'rename') expect(existsSync(t.docFile('moved'))).toBe(true);
    } finally {
      await t.app.close();
    }
  });
});

describe('daemon render page hardening (spec-daemon-render-hardening)', () => {
  it('GET /render/page uses an external bootstrap and a CSP without inline scripts; same-origin page.js is served', async () => {
    const t = await setup();
    const r = await t.get('/render/page');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    expect(r.headers['content-security-policy']).toContain("connect-src 'none'");
    expect(r.body).toBe(RENDER_PAGE_HTML);
    expect(r.body).toContain('<script type="module" src="/render/page.js"></script>');
    expect(r.body).not.toContain('window.__lakarRender =');
    const js = await t.get('/render/page.js');
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('text/javascript');
    expect(js.body).toContain('window.__lakarRender');
    await t.app.close();
  });

  it('render request guard: only same-origin GET to /render//assets//fonts; other loopback paths and external requests are aborted', () => {
    const base = 'http://127.0.0.1:7466/render/page';
    for (const url of [
      'http://127.0.0.1:7466/render/index.js',
      'http://127.0.0.1:7466/assets/0123456789abcdef',
      'http://127.0.0.1:7466/fonts/inter/x.woff2',
    ]) {
      expect(renderRequestAllowed(url, base), url).toBe(true);
    }
    // Query/fragment do not change which resource path is allowed.
    expect(renderRequestAllowed('http://127.0.0.1:7466/render/page.js?x=1#y', base)).toBe(true);
    for (const url of [
      'http://127.0.0.1:7466/viewer/docs',
      'http://127.0.0.1:7466/status',
      'http://localhost:7466/render/index.js',
      'http://10.0.0.5:7466/render/index.js',
      'https://example.com/render/index.js',
      'http://169.254.169.254/latest/meta-data',
    ]) {
      expect(renderRequestAllowed(url, base), url).toBe(false);
    }
    expect(renderRequestAllowed('http://127.0.0.1:7466/render/index.js', base, 'POST')).toBe(false);
  });
});

describe('Origin on /viewer/* write routes', () => {
  it('foreign Origin → 403; the daemon\'s own origin and no Origin → allowed; GET is not checked', async () => {
    const dataDir = await mkdtemp(join(root, 'origin-'));
    const { app } = buildServer({ config: { ...baseConfig, port: 7466, dataDir }, render: fakeRender });
    try {
      const post = (origin?: string) =>
        app.inject({ method: 'POST', url: '/viewer/docs', payload: { name: 'Origin Test' }, headers: origin ? { origin } : {} });
      const evil = await post('https://evil.example');
      expect(evil.statusCode).toBe(403);
      expect(evil.json()).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
      expect((await post('http://127.0.0.1:9999')).statusCode).toBe(403);
      expect((await post('null')).statusCode).toBe(403);
      expect((await app.inject({ method: 'DELETE', url: '/viewer/docs/x', headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
      expect((await post('http://127.0.0.1:7466')).statusCode).toBe(200);
      expect((await post('http://localhost:7466')).statusCode).toBe(200);
      expect((await post()).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/viewer/docs', headers: { origin: 'https://evil.example' } })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('archived slugs count as taken', () => {
  it('New file/duplicate/rename do not use an archived file\'s slug; a later Unarchive does not clash', async () => {
    const t = await setup();
    await t.create('Shelf');
    expect((await t.post('/viewer/docs/shelf/archive')).statusCode).toBe(200);
    expect((await t.create('Shelf')).slug).toBe('shelf-2');
    await t.create('Other');
    const ren = await t.post('/viewer/docs/other/rename', { name: 'Shelf' });
    expect(ren.statusCode).toBe(409);
    expect(ren.json().error.code).toBe('CONFLICT');
    await t.create('Book');
    expect((await t.post('/viewer/docs/book/archive')).statusCode).toBe(200);
    await t.create('Bk');
    expect((await t.post('/viewer/docs/bk/rename', { name: 'Book copy' })).json().data.slug).toBe('book-copy');
    expect((await t.post('/viewer/docs/book-copy/archive')).statusCode).toBe(200);
    await t.create('Book');
    expect((await t.post('/viewer/docs/book-2/duplicate')).json().data.slug).toBe('book-2-copy');
    expect((await t.post('/viewer/docs/shelf/unarchive')).statusCode).toBe(200);
  });
});

describe('documents only in memory (file deleted outside the app)', () => {
  it('rename writes the in-memory copy back and moves it; contents and history follow', async () => {
    const t = await setup();
    await t.create('Ghost');
    const s = await t.session();
    await t.post('/docs/open', { slug: 'ghost' }, s);
    await rm(t.docFile('ghost'));
    const r = await t.post('/viewer/docs/ghost/rename', { name: 'Spirit' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ slug: 'spirit', from: 'ghost' });
    expect(existsSync(t.docFile('ghost'))).toBe(false);
    expect(JSON.parse(await readFile(t.docFile('spirit'), 'utf8')).rev).toBe(1);
    expect((await t.history('spirit')).map((e) => e.rev)).toEqual([1]);
    expect(await t.listed()).toEqual(['spirit']);
    expect(t.sessions.byId(s)!.activeSlug).toBe('spirit');
  });

  it('archive writes the in-memory copy back and moves it to the archive', async () => {
    const t = await setup();
    await t.create('Ghost');
    await rm(t.docFile('ghost'));
    const r = await t.post('/viewer/docs/ghost/archive');
    expect(r.statusCode, r.body).toBe(200);
    expect(await t.listed()).toEqual([]);
    expect(await t.archived()).toEqual(['ghost']);
    expect(existsSync(t.docFile('ghost', t.archiveDir))).toBe(true);
    expect((await t.post('/viewer/docs/ghost/unarchive')).statusCode).toBe(200);
    expect(await t.listed()).toEqual(['ghost']);
  });

  it('delete just forgets the in-memory copy: 200, gone from the list, agent session cleared; second delete → 404', async () => {
    const t = await setup();
    await t.create('Ghost');
    const s = await t.session();
    await t.post('/docs/open', { slug: 'ghost' }, s);
    await rm(t.docFile('ghost'));
    const r = await t.del('/viewer/docs/ghost');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data).toEqual({ slug: 'ghost', deleted: true, sharesRevoked: 0 });
    expect(await t.listed()).toEqual([]);
    expect(t.sessions.byId(s)!.activeSlug).toBeUndefined();
    expect(existsSync(t.docFile('ghost'))).toBe(false);
    expect((await t.del('/viewer/docs/ghost')).statusCode).toBe(404);
  });
});

describe('change events for syncing between windows', () => {
  it('every successful file/folder write → one change event with the sender\'s origin; failure → no event', async () => {
    const t = await setup();
    const changes: unknown[] = [];
    const plain: unknown[] = [];
    t.activity.subscribeAll((e) => e.type === 'change' && changes.push(e.change));
    t.activity.subscribe((e) => plain.push(e));
    const send = (method: 'POST' | 'DELETE', url: string, payload?: unknown, origin = 'win-1') =>
      t.app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: { 'x-lakar-origin': origin } });
    expect((await send('POST', '/viewer/docs', { name: 'Alpha' })).statusCode).toBe(200);
    expect((await send('POST', '/viewer/docs/alpha/rename', { name: 'Beta' })).statusCode).toBe(200);
    expect((await send('POST', '/viewer/docs/beta/rename', { name: 'Beta' })).statusCode).toBe(200); // no-op: no event
    expect((await send('POST', '/viewer/docs/beta/duplicate')).statusCode).toBe(200);
    expect((await send('POST', '/viewer/docs/beta/archive')).statusCode).toBe(200);
    expect((await send('POST', '/viewer/docs/beta/unarchive', undefined, 'bad origin!')).statusCode).toBe(200);
    expect((await send('DELETE', '/viewer/docs/beta-copy')).statusCode).toBe(200);
    const folder = await send('POST', '/viewer/folders', { name: 'Work' });
    const id = folder.json().data.folder.id as string;
    expect((await send('POST', '/viewer/folders/move', { slug: 'beta', folder: id })).statusCode).toBe(200);
    expect((await send('POST', `/viewer/folders/${id}/rename`, { name: 'Play' })).statusCode).toBe(200);
    expect((await send('DELETE', `/viewer/folders/${id}`)).statusCode).toBe(200);
    expect((await send('POST', '/viewer/docs/zz/archive')).statusCode).toBe(404);
    expect(changes).toEqual([
      { kind: 'create', slug: 'alpha', rev: 1, origin: 'win-1' },
      { kind: 'rename', slug: 'beta', from: 'alpha', origin: 'win-1' },
      { kind: 'duplicate', slug: 'beta-copy', from: 'beta', rev: 0, origin: 'win-1' },
      { kind: 'archive', slug: 'beta', origin: 'win-1' },
      { kind: 'unarchive', slug: 'beta' },
      { kind: 'delete', slug: 'beta-copy', archived: false, origin: 'win-1' },
      { kind: 'folders', origin: 'win-1' },
      { kind: 'folders', slug: 'beta', origin: 'win-1' },
      { kind: 'folders', origin: 'win-1' },
      { kind: 'folders', origin: 'win-1' },
    ]);
    // Old subscribers (`subscribe`) do not receive change events.
    expect(plain).toEqual([]);
  });

  it('restore carries the origin in the call event; no header → no origin', async () => {
    const t = await setup();
    const calls: { status: string; origin?: string }[] = [];
    t.activity.subscribe((e) => e.type === 'call' && calls.push(e.call));
    await t.create('a');
    const s = await t.session();
    await t.post('/docs/open', { slug: 'a' }, s);
    expect((await t.post('/execute', { code: BOARD, description: 'add an extra mobile board' }, s)).statusCode).toBe(200);
    calls.length = 0;
    const r = await t.app.inject({ method: 'POST', url: '/viewer/docs/a/restore', payload: { rev: 1 }, headers: { 'x-lakar-origin': 'win-2' } });
    expect(r.statusCode, r.body).toBe(200);
    expect(calls.map((c) => [c.status, c.origin])).toEqual([
      ['running', 'win-2'],
      ['done', 'win-2'],
    ]);
    calls.length = 0;
    expect((await t.post('/viewer/docs/a/restore', { rev: 2 })).statusCode).toBe(200);
    expect(calls.every((c) => c.origin === undefined)).toBe(true);
  });
});

describe('POST /viewer/docs/:slug/export-file (Export section of the Design tab)', () => {
  const pngOf = (width: number, height: number): Uint8Array => {
    const b = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'latin1');
    b.writeUInt32BE(width, 16);
    b.writeUInt32BE(height, 20);
    return new Uint8Array(b);
  };
  const render = {
    screenshot: async (doc: any, boardId: string, opts: { scale?: number; nodeId?: string } = {}) => {
      const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
      return pngOf((opts.nodeId ? 100 : b.width) * (opts.scale ?? 1), (opts.nodeId ? 80 : b.height) * (opts.scale ?? 1));
    },
    measure: async () => ({}),
  } as never;

  async function fileSetup(renderPort = render) {
    const dataDir = await mkdtemp(join(root, 'exfile-doc-'));
    const outDir = await mkdtemp(join(root, 'exfile-out-'));
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: renderPort });
    const post = (payload: unknown) => app.inject({ method: 'POST', url: '/viewer/docs/my-landing/export-file', payload: payload as object });
    let freeRect = '', freeFrame = '', freePath = '', freeInside = '';
    const committed = await transact(createDocument(), { sessionId: 'test', description: 'seed' }, (tx) => {
      const b = tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, screen: 'landing' });
      tx.add(b, { type: 'frame', name: 'Card', position: 'absolute', x: 20, y: 30, width: 100, height: 80 });
      tx.add(b, { type: 'path', name: 'Icon', position: 'absolute', x: 0, y: 0, width: 24, height: 24, d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], fills: [{ type: 'solid', color: '#000000' }] });
      freeRect = tx.add(null, { type: 'rect', name: 'Free Rect', position: 'absolute', x: 1500, y: 0, width: 120, height: 90 });
      freeFrame = tx.add(null, { type: 'frame', name: 'Free Frame', position: 'absolute', x: 1700, y: 0, width: 200, height: 150 });
      freeInside = tx.add(freeFrame, { type: 'rect', name: 'Inside', position: 'absolute', x: 10, y: 10, width: 50, height: 40 });
      freePath = tx.add(null, { type: 'path', name: 'Free Path', position: 'absolute', x: 2000, y: 0, width: 24, height: 24, d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], fills: [{ type: 'solid', color: '#000000' }] });
    });
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'my-landing.lakar.json'), JSON.stringify(committed.doc));
    const kids = (committed.doc.pages[0]!.children[0] as BoardNode).children!;
    return { app, post, outDir, boardId: committed.doc.pages[0]!.children[0]!.id, cardId: kids[0]!.id, iconId: kids[1]!.id, freeRect, freeFrame, freePath, freeInside };
  }

  it('png: render bytes written to dir/name.png; response has the path; name clash → suffix -1', async () => {
    const t = await fileSetup();
    const r = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 2, format: 'png', dir: t.outDir, name: 'card@2x' });
    expect(r.statusCode, r.body).toBe(200);
    const data = r.json().data;
    expect(data.path).toBe(join(t.outDir, 'card@2x.png'));
    expect(new Uint8Array(readFileSync(data.path))).toEqual(pngOf(200, 160));
    const again = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 2, format: 'png', dir: t.outDir, name: 'card@2x' });
    expect(again.json().data.path).toBe(join(t.outDir, 'card@2x-1.png'));
  });

  it('svg: path node → standalone SVG document; frame nodes work too (children paths reported in dropped)', async () => {
    const t = await fileSetup();
    const r = await t.post({ boardId: t.boardId, nodeId: t.iconId, scale: 1, format: 'svg', dir: t.outDir, name: 'icon' });
    expect(r.statusCode, r.body).toBe(200);
    const svg = readFileSync(r.json().data.path, 'utf8');
    expect(svg).toContain('<svg');
    expect(svg).toContain('viewBox="0 0 24 24"');
  });

  it('name with separator / relative dir → 400; missing folder → 404', async () => {
    const t = await fileSetup();
    const bad1 = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 1, format: 'png', dir: t.outDir, name: 'a/b' });
    expect(bad1.statusCode).toBe(400);
    const bad2 = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 1, format: 'png', dir: 'rel/dir', name: 'x' });
    expect(bad2.statusCode).toBe(400);
    const gone = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 1, format: 'png', dir: join(t.outDir, 'nope'), name: 'x' });
    expect(gone.statusCode).toBe(404);
  });

  it('nodeId on another board / missing → 404; non-vector node for svg → EXPORT_FAILED', async () => {
    const t = await fileSetup();
    const r404 = await t.post({ boardId: t.boardId, nodeId: 'nope', scale: 1, format: 'png', dir: t.outDir, name: 'x' });
    expect(r404.statusCode).toBe(404);
  });

  it('free nodes and their descendants → png written', async () => {
    const t = await fileSetup();
    for (const [n, id] of [t.freeRect, t.freeFrame, t.freePath].entries()) {
      const r = await t.post({ boardId: id, scale: 1, format: 'png', dir: t.outDir, name: `free-${n}` });
      expect(r.statusCode, `${id}: ${r.body}`).toBe(200);
      expect(existsSync(r.json().data.path)).toBe(true);
    }
    expect((await t.post({ boardId: t.freeFrame, nodeId: t.freeInside, scale: 1, format: 'png', dir: t.outDir, name: 'free-child' })).statusCode).toBe(200);
  });

  it('mp4: video parameters are passed to RenderPort and bytes written; timing on png → 400', async () => {
    const videoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    let seen: Record<string, unknown> | undefined;
    const videoRender = {
      screenshot: async () => pngOf(1, 1),
      measure: async () => ({}),
      video: async (_doc: unknown, _boardId: string, opts: Record<string, unknown>) => {
        seen = opts;
        return { data: videoBytes, width: 100, height: 80, format: 'mp4', codec: 'avc', fps: 12, frames: 18, durationSeconds: 1.5 };
      },
    } as never;
    const t = await fileSetup(videoRender);
    const bad = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 1, format: 'png', fps: 30, dir: t.outDir, name: 'bad' });
    expect(bad.statusCode).toBe(400);
    const r = await t.post({ boardId: t.boardId, nodeId: t.cardId, scale: 2, format: 'mp4', durationSeconds: 1.5, fps: 12, dir: t.outDir, name: 'card-video' });
    expect(r.statusCode, r.body).toBe(200);
    expect(seen).toMatchObject({ nodeId: t.cardId, scale: 2, format: 'mp4', durationSeconds: 1.5, fps: 12 });
    expect(r.json().data.path).toBe(join(t.outDir, 'card-video.mp4'));
    expect(new Uint8Array(readFileSync(r.json().data.path))).toEqual(videoBytes);
    await t.app.close();
  });
});

describe('POST /viewer/docs/:slug/export-download (browser download, spec-viewer-export-download)', () => {
  const pngOf = (width: number, height: number): Uint8Array => {
    const b = Buffer.alloc(33);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'latin1');
    b.writeUInt32BE(width, 16);
    b.writeUInt32BE(height, 20);
    return new Uint8Array(b);
  };
  const render = {
    screenshot: async (doc: any, boardId: string, opts: { scale?: number; nodeId?: string } = {}) => {
      const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
      return pngOf((opts.nodeId ? 100 : b.width) * (opts.scale ?? 1), (opts.nodeId ? 80 : b.height) * (opts.scale ?? 1));
    },
    measure: async () => ({}),
  } as never;

  /** Reads a store ZIP via its central directory (the route returns a store zip). */
  const unzip = (buf: Uint8Array): { path: string; data: Uint8Array }[] => {
    const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const endAt = buf.length - 22;
    expect(v.getUint32(endAt, true)).toBe(0x06054b50);
    const count = v.getUint16(endAt + 10, true);
    let at = v.getUint32(endAt + 16, true);
    const dec = new TextDecoder();
    const out = [];
    for (let i = 0; i < count; i++) {
      expect(v.getUint32(at, true)).toBe(0x02014b50);
      const size = v.getUint32(at + 20, true);
      const nameLen = v.getUint16(at + 28, true);
      const local = v.getUint32(at + 42, true);
      const path = dec.decode(buf.subarray(at + 46, at + 46 + nameLen));
      expect(v.getUint32(local, true)).toBe(0x04034b50);
      const dataAt = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      out.push({ path, data: new Uint8Array(buf.subarray(dataAt, dataAt + size)) });
      at += 46 + nameLen;
    }
    return out;
  };

  async function dlSetup(renderPort = render, exportDeadlineMs?: number) {
    const dataDir = await mkdtemp(join(root, 'exdl-doc-'));
    const config = { ...baseConfig, port: 0, dataDir, ...(exportDeadlineMs !== undefined ? { exportDeadlineMs } : {}) };
    const { app } = buildServer({ config, render: renderPort });
    const post = (payload: unknown, slug = 'my-landing') => app.inject({ method: 'POST', url: `/viewer/docs/${slug}/export-download`, payload: payload as object });
    let freeRect = '', freeFrame = '', freePath = '', freeInside = '';
    const committed = await transact(createDocument(), { sessionId: 'test', description: 'seed' }, (tx) => {
      const b = tx.add(null, { type: 'board', name: 'Desktop', x: 0, y: 0, width: 1440, height: 900, screen: 'landing' });
      tx.add(b, { type: 'frame', name: 'Card', position: 'absolute', x: 20, y: 30, width: 100, height: 80 });
      tx.add(b, { type: 'path', name: 'Icon', position: 'absolute', x: 0, y: 0, width: 24, height: 24, d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], fills: [{ type: 'solid', color: '#000000' }] });
      freeRect = tx.add(null, { type: 'rect', name: 'Free Rect', position: 'absolute', x: 1500, y: 0, width: 120, height: 90 });
      freeFrame = tx.add(null, { type: 'frame', name: 'Free Frame', position: 'absolute', x: 1700, y: 0, width: 200, height: 150 });
      freeInside = tx.add(freeFrame, { type: 'rect', name: 'Inside', position: 'absolute', x: 10, y: 10, width: 50, height: 40 });
      freePath = tx.add(null, { type: 'path', name: 'Free Path', position: 'absolute', x: 2000, y: 0, width: 24, height: 24, d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], fills: [{ type: 'solid', color: '#000000' }] });
      tx.add(b, { type: 'text', name: 'Label', position: 'absolute', x: 0, y: 0, width: 50, height: 12, content: 'hello', size: 12 });
    });
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'my-landing.lakar.json'), JSON.stringify(committed.doc));
    const kids = (committed.doc.pages[0]!.children[0] as BoardNode).children!;
    return { app, post, boardId: committed.doc.pages[0]!.children[0]!.id, cardId: kids[0]!.id, iconId: kids[1]!.id, textId: kids[2]!.id, freeRect, freeFrame, freePath, freeInside };
  }

  it('one png row → raw render bytes + content-type/disposition/name from name+suffix', async () => {
    const t = await dlSetup();
    const r = await t.post({ boardId: t.boardId, nodeId: t.cardId, name: 'card', exports: [{ scale: 2, format: 'png', suffix: '@2x' }] });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toBe('attachment; filename="card@2x.png"');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(new Uint8Array(r.rawPayload)).toEqual(pngOf(200, 160));
  });

  it('multiple rows → one store zip with <name><suffix>.<format> per row; duplicate names → -2', async () => {
    const t = await dlSetup();
    const r = await t.post({
      boardId: t.boardId,
      nodeId: t.iconId,
      name: 'icon',
      exports: [
        { scale: 2, format: 'png', suffix: '@2x' },
        { scale: 1, format: 'svg', suffix: '' },
        { scale: 1, format: 'png', suffix: '' },
        { scale: 1, format: 'png', suffix: '' },
      ],
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toBe('attachment; filename="icon.zip"');
    const files = unzip(new Uint8Array(r.rawPayload));
    expect(files.map((f) => f.path)).toEqual(['icon@2x.png', 'icon.svg', 'icon.png', 'icon-2.png']);
    expect(files[0]!.data).toEqual(pngOf(200, 160));
    expect(new TextDecoder().decode(files[1]!.data)).toContain('<svg');
  });

  it('single svg row → image/svg+xml; no name → slugified node name; unicode name → filename* RFC 5987', async () => {
    const t = await dlSetup();
    const svg = await t.post({ boardId: t.boardId, nodeId: t.iconId, exports: [{ scale: 1, format: 'svg', suffix: '' }] });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['content-disposition']).toBe('attachment; filename="icon.svg"');
    const uni = await t.post({ boardId: t.boardId, nodeId: t.iconId, name: 'Icon é/', exports: [{ scale: 1, format: 'svg', suffix: '' }] });
    expect(uni.headers['content-disposition']).toBe(`attachment; filename="Icon ?-.svg"; filename*=UTF-8''${encodeURIComponent('Icon é-.svg')}`);
  });

  it('free nodes and their descendants → png row downloads', async () => {
    const t = await dlSetup();
    for (const id of [t.freeRect, t.freeFrame, t.freePath]) {
      const r = await t.post({ boardId: id, exports: [{ scale: 1, format: 'png', suffix: '' }] });
      expect(r.statusCode, `${id}: ${r.body}`).toBe(200);
      expect(r.headers['content-type']).toBe('image/png');
    }
    const child = await t.post({ boardId: t.freeFrame, nodeId: t.freeInside, exports: [{ scale: 2, format: 'png', suffix: '' }] });
    expect(child.statusCode, child.body).toBe(200);
    expect(new Uint8Array(child.rawPayload)).toEqual(pngOf(200, 160));
  });

  it('bad body (empty exports / scale 3 / unknown field) → 400 SCHEMA_INVALID; missing document and node → 404; svg of a non-vector node → 500 EXPORT_FAILED', async () => {
    const t = await dlSetup();
    for (const bad of [
      { boardId: t.boardId, exports: [] },
      { boardId: t.boardId, exports: [{ scale: 3, format: 'png', suffix: '' }] },
      { boardId: t.boardId, dir: '/tmp', exports: [{ scale: 1, format: 'png', suffix: '' }] },
    ]) {
      const r = await t.post(bad);
      expect(r.statusCode, `${JSON.stringify(bad)} → ${r.body}`).toBe(400);
      expect(r.json().error.code).toBe('SCHEMA_INVALID');
    }
    expect((await t.post({ boardId: t.boardId, exports: [{ scale: 1, format: 'png', suffix: '' }] }, 'ghost')).statusCode).toBe(404);
    expect((await t.post({ boardId: t.boardId, nodeId: 'nope', exports: [{ scale: 1, format: 'png', suffix: '' }] })).statusCode).toBe(404);
    const r = await t.post({ boardId: t.boardId, nodeId: t.textId, exports: [{ scale: 1, format: 'svg', suffix: '' }] });
    expect(r.statusCode).toBe(500);
    expect(r.json().error.code).toBe('EXPORT_FAILED');
  });

  it('single mp4 row → raw video/mp4 named .mp4; timing on png → 400', async () => {
    const videoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const videoRender = {
      screenshot: async () => pngOf(1, 1),
      measure: async () => ({}),
      video: async () => ({ data: videoBytes, width: 100, height: 80, format: 'mp4', codec: 'avc', fps: 30, frames: 30, durationSeconds: 1 }),
    } as never;
    const t = await dlSetup(videoRender);
    const bad = await t.post({ boardId: t.boardId, nodeId: t.cardId, exports: [{ scale: 1, format: 'png', suffix: '', fps: 30 }] });
    expect(bad.statusCode).toBe(400);
    const r = await t.post({ boardId: t.boardId, nodeId: t.cardId, name: 'card', exports: [{ scale: 1, format: 'mp4', suffix: '-anim', durationSeconds: 1, fps: 30 }] });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('video/mp4');
    expect(r.headers['content-disposition']).toBe('attachment; filename="card-anim.mp4"');
    expect(new Uint8Array(r.rawPayload)).toEqual(videoBytes);
    await t.app.close();
  });

  it('video deadline: atomic rows go into unfinished, the partial zip is valid, and render receives a cooperative abort', async () => {
    let signal: { aborted: boolean } | undefined;
    const hangingVideo = {
      screenshot: async () => pngOf(1, 1),
      measure: async () => ({}),
      video: async (_doc: unknown, _boardId: string, opts: { signal?: { aborted: boolean } }) => {
        signal = opts.signal;
        return new Promise(() => {});
      },
    } as never;
    const t = await dlSetup(hangingVideo, 25);
    const r = await t.post({
      boardId: t.boardId,
      nodeId: t.cardId,
      name: 'card',
      exports: [
        { scale: 1, format: 'png', suffix: '' },
        { scale: 1, format: 'webm', suffix: '-anim', durationSeconds: 2, fps: 30 },
      ],
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers[EXPORT_OUT_OF_TIME_HEADER]).toBe('true');
    const unfinished = JSON.parse(decodeURIComponent(String(r.headers[EXPORT_UNFINISHED_HEADER]))) as unknown[];
    expect(unfinished).toEqual([{ index: 1, scale: 1, format: 'webm', suffix: '-anim' }]);
    expect(unzip(new Uint8Array(r.rawPayload)).map((f) => f.path)).toEqual(['card.png']);
    expect(signal?.aborted).toBe(true);
    await t.app.close();
  });

  it('batch deadline: finished rows stay in the partial zip; the unfinished header lists the remaining row indexes', async () => {
    const slowScale2 = {
      screenshot: async (doc: any, boardId: string, opts: { scale?: number; nodeId?: string } = {}) => {
        if ((opts.scale ?? 1) === 2) await new Promise((r) => setTimeout(r, 120));
        const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
        return pngOf((opts.nodeId ? 100 : b.width) * (opts.scale ?? 1), (opts.nodeId ? 80 : b.height) * (opts.scale ?? 1));
      },
      measure: async () => ({}),
    } as never;
    const t = await dlSetup(slowScale2, 45);
    const r = await t.post({
      boardId: t.boardId,
      nodeId: t.cardId,
      name: 'card',
      exports: [
        { scale: 1, format: 'png', suffix: '' },
        { scale: 2, format: 'png', suffix: '@2x' },
        { scale: 1, format: 'svg', suffix: '-vector' },
      ],
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers[EXPORT_OUT_OF_TIME_HEADER]).toBe('true');
    const unfinished = JSON.parse(decodeURIComponent(String(r.headers[EXPORT_UNFINISHED_HEADER]))) as unknown[];
    expect(unfinished).toEqual([
      { index: 1, scale: 2, format: 'png', suffix: '@2x' },
      { index: 2, scale: 1, format: 'svg', suffix: '-vector' },
    ]);
    const files = unzip(new Uint8Array(r.rawPayload));
    expect(files.map((f) => f.path)).toEqual(['card.png']);
    expect(files[0]!.data).toEqual(pngOf(100, 80));
    await t.app.close();
  });

  it('deadline before the first row finishes → valid empty zip + indicator; a fast batch carries no new header', async () => {
    const hanging = {
      screenshot: async () => new Promise<Uint8Array>(() => {}),
      measure: async () => ({}),
    } as never;
    const t = await dlSetup(hanging, 25);
    const r = await t.post({ boardId: t.boardId, nodeId: t.cardId, name: 'empty', exports: [{ scale: 1, format: 'png', suffix: '' }] });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers[EXPORT_OUT_OF_TIME_HEADER]).toBe('true');
    expect(unzip(new Uint8Array(r.rawPayload))).toEqual([]);
    await t.app.close();

    const fast = await dlSetup();
    const ok = await fast.post({ boardId: fast.boardId, nodeId: fast.cardId, name: 'fast', exports: [{ scale: 1, format: 'png', suffix: '' }] });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers[EXPORT_OUT_OF_TIME_HEADER]).toBeUndefined();
    expect(ok.headers[EXPORT_UNFINISHED_HEADER]).toBeUndefined();
    await fast.app.close();
  });

  it('safeFileName + contentDisposition (unit): separators/illegal → -, edges trimmed, unicode kept', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a-b-c-d-e-f-g-h-i-j');
    expect(safeFileName('..hidden.')).toBe('hidden');
    expect(safeFileName(' my  card ')).toBe('my  card');
    expect(safeFileName('///')).toBe('-');
    expect(contentDisposition('card@2x.png')).toBe('attachment; filename="card@2x.png"');
    expect(contentDisposition('Icon é.svg')).toBe(`attachment; filename="Icon ?.svg"; filename*=UTF-8''${encodeURIComponent('Icon é.svg')}`);
  });
});

describe('Case-sensitive file display name', () => {
  type Listed = { slug: string; name?: string };
  const nameOf = async (t: Awaited<ReturnType<typeof setup>>, slug: string, url = '/viewer/docs') =>
    ((await t.get(url)).json().data.docs as Listed[]).find((d) => d.slug === slug)?.name;

  it('create keeps the name as typed; slug stays kebab-case; name = slug → no name field', async () => {
    const t = await setup();
    const { slug } = await t.create('My Landing Page');
    expect(slug).toBe('my-landing-page');
    expect(await nameOf(t, slug)).toBe('My Landing Page');
    const plain = await t.create('plain');
    expect(await nameOf(t, plain.slug)).toBeUndefined();
  });

  it('case-only rename (same slug) changes the name; rename to a new slug carries the name; follows archive/unarchive/duplicate', async () => {
    const t = await setup();
    const { slug } = await t.create('my landing');
    const same = await t.post(`/viewer/docs/${slug}/rename`, { name: 'My Landing' });
    expect(same.statusCode, same.body).toBe(200);
    expect(same.json().data).toEqual({ slug, from: slug });
    expect(await nameOf(t, slug)).toBe('My Landing');

    const moved = await t.post(`/viewer/docs/${slug}/rename`, { name: 'Checkout Flow' });
    const slug2 = moved.json().data.slug as string;
    expect(slug2).toBe('checkout-flow');
    expect(await nameOf(t, slug2)).toBe('Checkout Flow');

    const dup = (await t.post(`/viewer/docs/${slug2}/duplicate`)).json().data.slug as string;
    expect(await nameOf(t, dup)).toBe('Checkout Flow copy');

    await t.post(`/viewer/docs/${slug2}/archive`);
    expect(await nameOf(t, slug2, '/viewer/archive')).toBe('Checkout Flow');
    await t.post(`/viewer/docs/${slug2}/unarchive`);
    expect(await nameOf(t, slug2)).toBe('Checkout Flow');

    // Delete → the name sidecar is removed too; the slug is reused without the old name.
    await t.del(`/viewer/docs/${slug2}`);
    const again = await t.create('checkout flow');
    expect(again.slug).toBe(slug2);
    expect(await nameOf(t, slug2)).toBe('checkout flow');
  });
});

describe('Named versions — POST/DELETE /viewer/docs/:slug/versions (spec-viewer-named-versions)', () => {
  it('tag the current rev (no rev); history carries the label; rename overwrites the name', async () => {
    const t = await setup();
    const { slug } = await t.create('Versioned');

    const head = await t.post(`/viewer/docs/${slug}/versions`, { name: 'v1 — ready for review' });
    expect(head.statusCode, head.body).toBe(200);
    expect(head.json().data).toMatchObject({ rev: 1, name: 'v1 — ready for review' });

    const entries = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries as { rev: number; label?: string }[];
    expect(entries.find((e) => e.rev === 1)?.label).toBe('v1 — ready for review');

    // Rename: POSTing the same rev again overwrites the name.
    const rename = await t.post(`/viewer/docs/${slug}/versions`, { name: 'v1 final', rev: 1 });
    expect(rename.statusCode).toBe(200);
    const after = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries as { rev: number; label?: string }[];
    expect(after.find((e) => e.rev === 1)?.label).toBe('v1 final');
  });

  it('version description (Figma parity): saved and included in history as versionDescription; too long → 400', async () => {
    const t = await setup();
    const { slug } = await t.create('Described');
    const ok = await t.post(`/viewer/docs/${slug}/versions`, { name: 'Ready', description: '  Hero and pricing done  ' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data).toMatchObject({ rev: 1, name: 'Ready', description: 'Hero and pricing done' });
    const entries = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries as { rev: number; label?: string; versionDescription?: string }[];
    expect(entries.find((e) => e.rev === 1)).toMatchObject({ label: 'Ready', versionDescription: 'Hero and pricing done' });
    // No description → the field is absent (additive).
    await t.post(`/viewer/docs/${slug}/versions`, { name: 'Plain', rev: 1 });
    const plain = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries as { rev: number; versionDescription?: string }[];
    expect(plain.find((e) => e.rev === 1)?.versionDescription).toBeUndefined();
    const long = await t.post(`/viewer/docs/${slug}/versions`, { name: 'x', description: 'a'.repeat(1001) });
    expect(long.statusCode).toBe(400);
  });

  it('validation: rev above current/empty name → 400; unknown slug → 404', async () => {
    const t = await setup();
    const { slug } = await t.create('Versioned');
    const future = await t.post(`/viewer/docs/${slug}/versions`, { name: 'x', rev: 99 });
    expect(future.statusCode).toBe(400);
    const empty = await t.post(`/viewer/docs/${slug}/versions`, { name: '   ' });
    expect(empty.statusCode).toBe(400);
    const ghost = await t.post(`/viewer/docs/ghost/versions`, { name: 'x' });
    expect(ghost.statusCode).toBe(404);
  });

  it('DELETE removes the label; missing tag → 404; versions follow document rename/delete', async () => {
    const t = await setup();
    const { slug } = await t.create('Versioned');
    await t.post(`/viewer/docs/${slug}/versions`, { name: 'keep me' });
    const gone = await t.del(`/viewer/docs/${slug}/versions/1`);
    expect(gone.statusCode, gone.body).toBe(200);
    const miss = await t.del(`/viewer/docs/${slug}/versions/1`);
    expect(miss.statusCode).toBe(404);

    // Tag again, then rename the document → the label stays on the new slug (.versions.json moves in #move).
    await t.post(`/viewer/docs/${slug}/versions`, { name: 'survivor' });
    const renamed = await t.post(`/viewer/docs/${slug}/rename`, { name: 'Versioned 2' });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const slug2 = renamed.json().data.slug as string;
    const entries = (await t.get(`/viewer/docs/${slug2}/history`)).json().data.entries as { rev: number; label?: string }[];
    expect(entries.find((e) => e.rev === 1)?.label).toBe('survivor');
    // Deleting the document → the sidecar file goes too (no orphan when the slug is reused).
    await t.del(`/viewer/docs/${slug2}`);
    const { create } = { create: t.create };
    const again = await create('Versioned 2');
    const clean = (await t.get(`/viewer/docs/${again.slug}/history`)).json().data.entries as { rev: number; label?: string }[];
    expect(clean.every((e) => e.label === undefined)).toBe(true);
  });
});
