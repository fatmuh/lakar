// History Restore/Compare (app 3): per-rev snapshots, GET revs/:rev, snapshot screenshot, Restore, and
// snapshots that follow file management operations. The whole spec I/O matrix; fake RenderPort.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocument } from '@lakar/core';
import type { LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';
import type { ActivityEvent } from './events.js';
import { DocStore, SNAPSHOT_KEEP } from './store.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-history-restore-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(opts: { measureDelayMs?: number } = {}) {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const shots: { boardId: string; boards: number }[] = [];
  const render = {
    screenshot: async (doc: any, boardId: string) => {
      shots.push({ boardId, boards: doc.pages.flatMap((p: any) => p.children).length });
      return new Uint8Array(PNG_1x1);
    },
    measure: async (doc: any, boardId: string) => {
      if (opts.measureDelayMs) await new Promise((r) => setTimeout(r, opts.measureDelayMs));
      const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
      return { width: b.width, height: b.height, nodes: [], texts: [] };
    },
  } as never;
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render });
  const { app } = daemon;
  const docsDir = join(dataDir, 'docs');
  const post = (url: string, payload?: unknown, session?: string) =>
    app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: session ? { 'x-lakar-session': session } : {} });
  const get = (url: string) => app.inject({ method: 'GET', url });
  const del = (url: string) => app.inject({ method: 'DELETE', url });
  /** New document `name` (rev 1, one board) + an agent session that opens it. */
  const createOpen = async (name: string) => {
    const c = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(c.statusCode, c.body).toBe(200);
    const slug = c.json().data.slug as string;
    const s = (await post('/sessions', { client: 'claude-code' })).json().data.sessionId as string;
    expect((await post('/docs/open', { slug }, s)).statusCode).toBe(200);
    return { slug, s };
  };
  let n = 0;
  /** One execute that adds one board; returns the new rev. */
  const addBoard = async (s: string) => {
    n++;
    const r = await post('/execute', { code: `add(null,{type:'board',name:'Extra ${n}',x:${n * 500},y:0,width:390,height:844,screen:'mobile'})`, description: `add extra board number ${n}` }, s);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.rev as number;
  };
  const snapDir = (slug: string, archived = false) => join(archived ? join(docsDir, 'archive') : docsDir, '.snapshots', slug);
  const snapFiles = async (slug: string, archived = false) => (existsSync(snapDir(slug, archived)) ? (await readdir(snapDir(slug, archived))).sort() : []);
  const boardCount = (doc: LakarDocument) => doc.pages.flatMap((p) => p.children).length;
  const events: ActivityEvent[] = [];
  daemon.activity.subscribe((e) => events.push(e));
  return { ...daemon, dataDir, docsDir, post, get, del, createOpen, addBoard, snapDir, snapFiles, boardCount, shots, events };
}

describe('snapshot on commit', () => {
  it('successful execute r5 → r5.lakar.json exists with the r5 document; execute response unchanged', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Snap');
      for (let i = 0; i < 4; i++) await t.addBoard(s);
      expect(await t.snapFiles(slug)).toEqual(['r1.lakar.json', 'r2.lakar.json', 'r3.lakar.json', 'r4.lakar.json', 'r5.lakar.json']);
      const r5 = (await t.get(`/viewer/docs/${slug}/revs/5`)).json().data.doc as LakarDocument;
      expect(r5.rev).toBe(5);
      expect(t.boardCount(r5)).toBe(5);
      const r2 = (await t.get(`/viewer/docs/${slug}/revs/2`)).json().data.doc as LakarDocument;
      expect(r2.rev).toBe(2);
      expect(t.boardCount(r2)).toBe(2);
      // Execute response: only the old keys (no new snapshot field).
      const ex = await t.post('/execute', { code: `add(null,{type:'board',name:'Z',x:9000,y:0,width:10,height:10,screen:'mobile'})`, description: 'add the last small board' }, s);
      expect(Object.keys(ex.json().data).sort()).toEqual(['bounds', 'check', 'created', 'docId', 'rev', 'target', 'value']);
    } finally {
      await t.app.close();
    }
  });

  it('snapshot write failure → logged, execute still ok and document saved', async () => {
    const t = await setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { slug, s } = await t.createOpen('Broken Snap');
      // Snapshot folder replaced by a plain file: mkdir/write of the snapshot fails.
      await rm(t.snapDir(slug), { recursive: true, force: true });
      await writeFile(t.snapDir(slug), 'not a folder');
      const rev = await t.addBoard(s);
      expect(rev).toBe(2);
      expect(warn.mock.calls.some((c) => String(c[0]).includes(`failed to write snapshot ${slug} r2`))).toBe(true);
      const doc = (await t.get(`/viewer/docs/${slug}`)).json().data.doc as LakarDocument;
      expect(doc.rev).toBe(2);
      // History stays readable; without snapshot.
      const h = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries;
      expect(h[0]).toMatchObject({ rev: 2 });
      expect(h[0].snapshot).toBeUndefined();
    } finally {
      warn.mockRestore();
      await t.app.close();
    }
  });

  it(`retention: ${SNAPSHOT_KEEP + 1} commits → r1 deleted, r2..r${SNAPSHOT_KEEP + 1} exist`, async () => {
    const dataDir = await mkdtemp(join(root, 'keep-'));
    const store = new DocStore(dataDir);
    let doc = createDocument();
    for (let rev = 1; rev <= SNAPSHOT_KEEP + 1; rev++) {
      doc = { ...doc, rev };
      await store.commit('k', doc, { rev, sessionId: 'x', description: `rev ${rev}`, opsSummary: 'set×1', at: new Date().toISOString() });
    }
    const revs = [...(await store.snapshotRevs('k'))].sort((a, b) => a - b);
    expect(revs).toHaveLength(SNAPSHOT_KEEP);
    expect(revs[0]).toBe(2);
    expect(revs.at(-1)).toBe(SNAPSHOT_KEEP + 1);
    expect(existsSync(store.snapshotPath('k', 1))).toBe(false);
  }, 120_000);
});

describe('GET /viewer/docs/:slug/revs/:rev and history.snapshot', () => {
  it('history marks entries with snapshots; rev without snapshot → 404 with hint; invalid rev/slug → 400; missing document → 404', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Revs');
      await t.addBoard(s);
      await t.addBoard(s);
      await rm(join(t.snapDir(slug), 'r2.lakar.json'));
      const h = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries as { rev: number; snapshot?: boolean }[];
      expect(h.map((e) => [e.rev, e.snapshot ?? false])).toEqual([
        [3, true],
        [2, false],
        [1, true],
      ]);
      const miss = await t.get(`/viewer/docs/${slug}/revs/2`);
      expect(miss.statusCode).toBe(404);
      expect(miss.json().error).toMatchObject({ code: 'NOT_FOUND', hint: 'this version was made before snapshots existed' });
      expect((await t.get(`/viewer/docs/${slug}/revs/99`)).statusCode).toBe(404);
      expect((await t.get(`/viewer/docs/${slug}/revs/abc`)).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.get(`/viewer/docs/${slug}/revs/-1`)).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.get(`/viewer/docs/BAD/revs/1`)).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.get(`/viewer/docs/nope/revs/1`)).json().error.code).toBe('NOT_FOUND');
    } finally {
      await t.app.close();
    }
  });

  it('current rev without snapshot is still read from the current document; a snapshot of another document (other id) is ignored', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Current');
      await t.addBoard(s);
      await rm(t.snapDir(slug), { recursive: true });
      expect((await t.get(`/viewer/docs/${slug}/revs/2`)).json().data.doc.rev).toBe(2);
      // Foreign snapshot (other id) at rev 1.
      const foreign = { ...createDocument(), rev: 1 };
      await mkdir(t.snapDir(slug), { recursive: true });
      await writeFile(join(t.snapDir(slug), 'r1.lakar.json'), JSON.stringify(foreign));
      expect((await t.get(`/viewer/docs/${slug}/revs/1`)).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });

  it('POST revs/:rev/screenshot → base64 PNG shaped like /screenshot, rendered from the snapshot without changing the document', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Shot');
      await t.addBoard(s);
      const r1 = (await t.get(`/viewer/docs/${slug}/revs/1`)).json().data.doc as LakarDocument;
      const boardId = r1.pages[0]!.children[0]!.id;
      t.shots.length = 0;
      const r = await t.post(`/viewer/docs/${slug}/revs/1/screenshot`, { boardId });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toEqual({ boardId, width: 375, height: 812, mimeType: 'image/png', png: PNG_1x1.toString('base64') });
      expect(t.shots).toEqual([{ boardId, boards: 1 }]);
      expect((await t.get(`/viewer/docs/${slug}`)).json().data.doc.rev).toBe(2);
      expect((await t.post(`/viewer/docs/${slug}/revs/1/screenshot`, { boardId: 'Nope0000' })).statusCode).toBe(404);
      expect((await t.post(`/viewer/docs/${slug}/revs/1/screenshot`, {})).json().error.code).toBe('SCHEMA_INVALID');
    } finally {
      await t.app.close();
    }
  });
});

describe('GET /viewer/docs/:slug/screenshot?rev=&board= (spec-design-batch item 3)', () => {
  it('rev + board → raw PNG from the snapshot; no rev = current document; no board = first board', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Get Shot');
      await t.addBoard(s);
      const r1 = (await t.get(`/viewer/docs/${slug}/revs/1`)).json().data.doc as LakarDocument;
      const first = r1.pages[0]!.children[0]!.id;
      const cur = (await t.get(`/viewer/docs/${slug}`)).json().data.doc as LakarDocument;
      const extra = cur.pages[0]!.children[1]!.id;
      t.shots.length = 0;
      const r = await t.get(`/viewer/docs/${slug}/screenshot?rev=1&board=${first}`);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.headers['content-type']).toBe('image/png');
      expect(r.headers['x-lakar-board']).toBe(first);
      expect(r.headers['x-lakar-rev']).toBe('1');
      expect(r.rawPayload.equals(PNG_1x1)).toBe(true);
      // Snapshot r1 has 1 board; the document stays r2.
      expect(t.shots).toEqual([{ boardId: first, boards: 1 }]);
      const now = await t.get(`/viewer/docs/${slug}/screenshot?board=${extra}`);
      expect(now.statusCode, now.body).toBe(200);
      expect(now.headers['x-lakar-rev']).toBe('2');
      const def = await t.get(`/viewer/docs/${slug}/screenshot?rev=2`);
      expect(def.headers['x-lakar-board']).toBe(first);
      // A board that is not in r1 yet → NOT_FOUND (old code), not E_NO_SNAPSHOT.
      const missingBoard = await t.get(`/viewer/docs/${slug}/screenshot?rev=1&board=${extra}`);
      expect(missingBoard.statusCode).toBe(404);
      expect(missingBoard.json().error.code).toBe('NOT_FOUND');
    } finally {
      await t.app.close();
    }
  });

  it('revision without snapshot → 404 E_NO_SNAPSHOT; missing document → NOT_FOUND; wrong rev → SCHEMA_INVALID', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('No Snap');
      await t.addBoard(s);
      await t.addBoard(s);
      await rm(join(t.snapDir(slug), 'r1.lakar.json'));
      const pruned = await t.get(`/viewer/docs/${slug}/screenshot?rev=1`);
      expect(pruned.statusCode).toBe(404);
      expect(pruned.json().error.code).toBe('E_NO_SNAPSHOT');
      const future = await t.get(`/viewer/docs/${slug}/screenshot?rev=99`);
      expect(future.json().error.code).toBe('E_NO_SNAPSHOT');
      const gone = await t.get(`/viewer/docs/nope-doc/screenshot?rev=1`);
      expect(gone.statusCode).toBe(404);
      expect(gone.json().error.code).toBe('NOT_FOUND');
      expect((await t.get(`/viewer/docs/${slug}/screenshot?rev=abc`)).json().error.code).toBe('SCHEMA_INVALID');
      // Old route unchanged: a lost snapshot is still NOT_FOUND.
      expect((await t.get(`/viewer/docs/${slug}/revs/1`)).json().error.code).toBe('NOT_FOUND');
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /viewer/docs/:slug/restore', () => {
  it('{rev:3}, latest r7 → r8 = r3 contents; history "Restored r3" as the viewer; activity event running → done; the agent sees r8', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Restore Me');
      for (let i = 0; i < 6; i++) await t.addBoard(s);
      const r3 = (await t.get(`/viewer/docs/${slug}/revs/3`)).json().data.doc as LakarDocument;
      t.events.length = 0;
      const r = await t.post(`/viewer/docs/${slug}/restore`, { rev: 3 });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toEqual({ slug, rev: 8, restoredFrom: 3 });
      const doc = (await t.get(`/viewer/docs/${slug}`)).json().data.doc as LakarDocument;
      expect(doc.rev).toBe(8);
      expect(doc.id).toBe(r3.id);
      expect(doc.pages).toEqual(r3.pages);
      const h = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries;
      expect(h[0]).toMatchObject({ rev: 8, description: 'Restored r3', client: 'lakar-viewer', snapshot: true });
      expect(h).toHaveLength(8);
      const calls = t.events.filter((e) => e.type === 'call').map((e) => (e as Extract<ActivityEvent, { type: 'call' }>).call);
      expect(calls.map((c) => [c.tool, c.status])).toEqual([
        ['restore', 'running'],
        ['restore', 'done'],
      ]);
      expect(calls[1]).toMatchObject({ slug, rev: 8, description: 'Restored r3', client: 'lakar-viewer' });
      // The agent continues from the restored content.
      expect(await t.addBoard(s)).toBe(9);
      const after = (await t.get(`/viewer/docs/${slug}`)).json().data.doc as LakarDocument;
      expect(t.boardCount(after)).toBe(t.boardCount(r3) + 1);
    } finally {
      await t.app.close();
    }
  });

  it('rev without snapshot → 404, no commit; error event; wrong body/slug → 400; missing document → 404', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('No Snap');
      await t.addBoard(s);
      await t.addBoard(s);
      await rm(join(t.snapDir(slug), 'r2.lakar.json'));
      t.events.length = 0;
      const r = await t.post(`/viewer/docs/${slug}/restore`, { rev: 2 });
      expect(r.statusCode).toBe(404);
      expect(r.json().error).toMatchObject({ code: 'NOT_FOUND', hint: 'this version was made before snapshots existed' });
      expect((await t.get(`/viewer/docs/${slug}`)).json().data.doc.rev).toBe(3);
      expect(t.events.map((e) => (e.type === 'call' ? e.call.status : e.type))).toEqual(['running', 'error']);
      expect((await t.post(`/viewer/docs/${slug}/restore`, { rev: -1 })).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.post(`/viewer/docs/${slug}/restore`, { rev: 1, x: 1 })).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.post(`/viewer/docs/BAD/restore`, { rev: 1 })).json().error.code).toBe('SCHEMA_INVALID');
      expect((await t.post(`/viewer/docs/nope/restore`, { rev: 1 })).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });

  it('stale baseRev → 409 CONFLICT without commit; current rev → 409; matching baseRev → success', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Stale');
      await t.addBoard(s); // r2
      await t.addBoard(s); // r3
      const stale = await t.post(`/viewer/docs/${slug}/restore`, { rev: 1, baseRev: 2 });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('CONFLICT');
      expect(stale.json().error.hint).toMatch(/newer changes/);
      const current = await t.post(`/viewer/docs/${slug}/restore`, { rev: 3 });
      expect(current.statusCode).toBe(409);
      expect(current.json().error.code).toBe('CONFLICT');
      expect((await t.get(`/viewer/docs/${slug}`)).json().data.doc.rev).toBe(3);
      const ok = await t.post(`/viewer/docs/${slug}/restore`, { rev: 1, baseRev: 3 });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().data.rev).toBe(4);
    } finally {
      await t.app.close();
    }
  });

  it('restore while an agent execute runs → serialised by the document lock (sequential revs, nothing lost)', async () => {
    const t = await setup({ measureDelayMs: 150 });
    try {
      const { slug, s } = await t.createOpen('Busy');
      await t.addBoard(s); // r2
      const exec = t.post('/execute', { code: `add(null,{type:'board',name:'Late',x:9000,y:0,width:10,height:10,screen:'mobile'})`, description: 'add a very slow board' }, s);
      await new Promise((r) => setTimeout(r, 30));
      const restore = t.post(`/viewer/docs/${slug}/restore`, { rev: 1 });
      const [e, r] = await Promise.all([exec, restore]);
      expect(e.json().data.rev).toBe(3);
      expect(r.json().data.rev).toBe(4);
      const doc = (await t.get(`/viewer/docs/${slug}`)).json().data.doc as LakarDocument;
      expect(doc.rev).toBe(4);
      expect(t.boardCount(doc)).toBe(1);
      const h = (await t.get(`/viewer/docs/${slug}/history`)).json().data.entries;
      expect(h.map((x: { rev: number }) => x.rev)).toEqual([4, 3, 2, 1]);
      expect(h[0].description).toBe('Restored r1');
    } finally {
      await t.app.close();
    }
  });

  it('a document nobody has opened (not in memory) can still be restored', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Cold');
      await t.addBoard(s);
      await t.app.close();
      const again = buildServer({ config: { ...baseConfig, port: 0, dataDir: t.dataDir }, render: { screenshot: async () => new Uint8Array(PNG_1x1), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never });
      try {
        const r = await again.app.inject({ method: 'POST', url: `/viewer/docs/${slug}/restore`, payload: { rev: 1 } });
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json().data.rev).toBe(3);
      } finally {
        await again.app.close();
      }
    } finally {
      await t.app.close().catch(() => {});
    }
  });
});

describe('snapshots follow file management', () => {
  it('rename moves the folder; duplicate does not copy; archive/unarchive move to archive/.snapshots; delete removes', async () => {
    const t = await setup();
    try {
      const { slug, s } = await t.createOpen('Movable');
      await t.addBoard(s);
      expect(await t.snapFiles(slug)).toEqual(['r1.lakar.json', 'r2.lakar.json']);

      const ren = await t.post(`/viewer/docs/${slug}/rename`, { name: 'Moved' });
      expect(ren.statusCode, ren.body).toBe(200);
      expect(existsSync(t.snapDir(slug))).toBe(false);
      expect(await t.snapFiles('moved')).toEqual(['r1.lakar.json', 'r2.lakar.json']);
      expect((await t.get('/viewer/docs/moved/revs/1')).statusCode).toBe(200);

      const dup = (await t.post('/viewer/docs/moved/duplicate')).json().data.slug as string;
      // The copy only has its own rev 0 snapshot, not a copy of the source history.
      expect(await t.snapFiles(dup)).toEqual(['r0.lakar.json']);
      expect((await t.get(`/viewer/docs/${dup}/revs/1`)).statusCode).toBe(404);

      expect((await t.post('/viewer/docs/moved/archive')).statusCode).toBe(200);
      expect(existsSync(t.snapDir('moved'))).toBe(false);
      expect(await t.snapFiles('moved', true)).toEqual(['r1.lakar.json', 'r2.lakar.json']);

      expect((await t.post('/viewer/docs/moved/unarchive')).statusCode).toBe(200);
      expect(existsSync(t.snapDir('moved', true))).toBe(false);
      expect(await t.snapFiles('moved')).toEqual(['r1.lakar.json', 'r2.lakar.json']);

      expect((await t.del('/viewer/docs/moved')).statusCode).toBe(200);
      expect(existsSync(t.snapDir('moved'))).toBe(false);

      // Delete from the archive also removes the archive snapshots.
      expect((await t.post(`/viewer/docs/${dup}/archive`)).statusCode).toBe(200);
      expect(await t.snapFiles(dup, true)).toEqual(['r0.lakar.json']);
      expect((await t.del(`/viewer/docs/${dup}?archived=true`)).statusCode).toBe(200);
      expect(existsSync(t.snapDir(dup, true))).toBe(false);

      // Slug reused: old snapshots do not leak into the new document.
      const again = (await t.post('/viewer/docs', { name: 'Moved' })).json().data.slug as string;
      expect(again).toBe('moved');
      expect(await t.snapFiles('moved')).toEqual(['r1.lakar.json']);
    } finally {
      await t.app.close();
    }
  });
});
