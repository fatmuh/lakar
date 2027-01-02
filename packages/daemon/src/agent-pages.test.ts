// Agent page tools (story 9.2): POST /pages, /pages/switch, /pages/create, /pages/tree. The active page is
// session state — no rev/history — and is the target of add(null)/children(null)/place in /execute.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SESSION_HEADER, type LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig } from './index.js';
import type { ActivityEvent } from './events.js';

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
  root = await mkdtemp(join(tmpdir(), 'lakar-agent-pages-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const { app } = daemon;
  const docsDir = join(dataDir, 'docs');
  const post = (url: string, payload?: unknown, session?: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: { ...(session ? { [SESSION_HEADER]: session } : {}), ...headers } });
  const del = (url: string) => app.inject({ method: 'DELETE', url });
  const session = async () => {
    const r = await post('/sessions', { client: 'lakar-mcp' });
    expect(r.statusCode).toBe(200);
    return r.json().data.sessionId as string;
  };
  const create = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slug as string;
  };
  const open = async (s: string, slug: string) => {
    const r = await post('/docs/open', { slug }, s);
    expect(r.statusCode, r.body).toBe(200);
  };
  const doc = async (slug: string) => JSON.parse(await readFile(join(docsDir, `${slug}.lakar.json`), 'utf8')) as LakarDocument;
  const history = async (slug: string) =>
    (await readFile(join(docsDir, `${slug}.history.jsonl`), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const events: ActivityEvent[] = [];
  daemon.activity.subscribe((e) => events.push(e));
  return { ...daemon, docsDir, post, del, session, create, open, doc, history, events };
}

describe('POST /pages', () => {
  it('page list + active defaults to the first page; no session 401; no document NO_ACTIVE_DOC', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Two Pages');
      await t.post(`/viewer/docs/${slug}/pages`, { name: 'Detail' });
      const s = await t.session();
      // No active document → NO_ACTIVE_DOC.
      const none = await t.post('/pages', {}, s);
      expect(none.statusCode).toBe(409);
      expect(none.json().error.code).toBe('NO_ACTIVE_DOC');
      // No session header → 401.
      const anon = await t.post('/pages', {});
      expect(anon.statusCode).toBe(401);
      await t.open(s, slug);
      const r = await t.post('/pages', {}, s);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.pages.map((p: any) => p.name)).toEqual(['Page 1', 'Detail']);
      expect(data.active.index).toBe(0);
      expect(data.active.name).toBe('Page 1');
      expect(data.pages[1].boards).toBe(0);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /pages/switch', () => {
  it('switch by name then id; previous = the page before; ambiguous name SCHEMA_INVALID; missing NOT_FOUND', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Switch');
      await t.post(`/viewer/docs/${slug}/pages`, { name: 'Detail' });
      const s = await t.session();
      await t.open(s, slug);
      const revBefore = (await t.doc(slug)).rev;

      const byName = await t.post('/pages/switch', { page: 'Detail' }, s);
      expect(byName.statusCode, byName.body).toBe(200);
      expect(byName.json().data.page.name).toBe('Detail');
      expect(byName.json().data.previous.id).toBe((await t.doc(slug)).pages[0]!.id);
      // Session state only: rev and history unchanged.
      expect((await t.doc(slug)).rev).toBe(revBefore);

      const first = (await t.doc(slug)).pages[0]!.id;
      const byId = await t.post('/pages/switch', { page: first }, s);
      expect(byId.statusCode).toBe(200);
      expect(byId.json().data.page.id).toBe(first);

      // Ambiguous name.
      await t.post(`/viewer/docs/${slug}/pages`, { name: 'Detail' });
      const amb = await t.post('/pages/switch', { page: 'Detail' }, s);
      expect(amb.statusCode).toBe(400);
      expect(amb.json().error.code).toBe('SCHEMA_INVALID');
      expect(amb.json().error.hint).toContain('id');

      const gone = await t.post('/pages/switch', { page: 'Nope' }, s);
      expect(gone.statusCode).toBe(404);
      expect(gone.json().error.code).toBe('NOT_FOUND');
      expect(gone.json().error.hint).toContain('list_pages');
    } finally {
      await t.app.close();
    }
  });

  it('active page deleted through the viewer → NOT_FOUND once, then back to the first page', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Delete');
      const added = (await t.post(`/viewer/docs/${slug}/pages`, { name: 'Second' })).json().data;
      const s = await t.session();
      await t.open(s, slug);
      await t.post('/pages/switch', { page: 'Second' }, s);
      const d = await t.del(`/viewer/docs/${slug}/pages/${added.pageId}`);
      expect(d.statusCode).toBe(200);

      const r = await t.post('/pages', {}, s);
      expect(r.statusCode).toBe(404);
      expect(r.json().error.code).toBe('NOT_FOUND');
      // activePage cleared: the next call is normal.
      const again = await t.post('/pages', {}, s);
      expect(again.statusCode).toBe(200);
      expect(again.json().data.active.index).toBe(0);
    } finally {
      await t.app.close();
    }
  });

  it('open_doc on another document clears the active page', async () => {
    const t = await setup();
    try {
      const a = await t.create('One');
      const b = await t.create('Two');
      await t.post(`/viewer/docs/${a}/pages`, { name: 'Second' });
      const s = await t.session();
      await t.open(s, a);
      await t.post('/pages/switch', { page: 'Second' }, s);
      await t.open(s, b);
      const r = await t.post('/pages', {}, s);
      expect(r.json().data.active.index).toBe(0);
      expect(r.json().data.active.name).toBe('Page 1');
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /pages/create', () => {
  it('the new page becomes active, rev+1, history under the agent session (not lakar-viewer), activity event create_page', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Create');
      const s = await t.session();
      await t.open(s, slug);
      const before = await t.doc(slug);

      const r = await t.post('/pages/create', { name: 'Checkout' }, s);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.rev).toBe(before.rev + 1);
      expect(data.page).toMatchObject({ name: 'Checkout', index: 1, boards: 0 });

      const after = await t.doc(slug);
      expect(after.pages.map((p) => p.name)).toEqual(['Page 1', 'Checkout']);
      // Becomes the active page.
      const list = await t.post('/pages', {}, s);
      expect(list.json().data.active.name).toBe('Checkout');
      // Agent history.
      const h = await t.history(slug);
      const last = h.at(-1);
      expect(last.description).toBe('Added page "Checkout"');
      expect(last.sessionId).toBe(s);
      expect(last.sessionId).not.toBe('lakar-viewer');
      // Activity event tool name create_page.
      const calls = t.events.filter((e) => e.type === 'call' && (e as any).call?.tool === 'create_page');
      expect(calls.length).toBeGreaterThan(0);
    } finally {
      await t.app.close();
    }
  });

  it('default name "Page N"; empty/long name → SCHEMA_INVALID', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Default');
      const s = await t.session();
      await t.open(s, slug);
      const r = await t.post('/pages/create', {}, s);
      expect(r.statusCode).toBe(200);
      expect(r.json().data.page.name).toBe('Page 2');

      const empty = await t.post('/pages/create', { name: '   ' }, s);
      expect(empty.statusCode).toBe(400);
      const long = await t.post('/pages/create', { name: 'x'.repeat(101) }, s);
      expect(long.statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /pages/tree', () => {
  it('outline of the active page and a named page; depth 0 → childCount + truncated; NOT_FOUND on a wrong name', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Pohon');
      const s = await t.session();
      await t.open(s, slug);
      // Fill page 2 with one board holding text through execute (active page = the new page).
      await t.post('/pages/create', { name: 'Shop' }, s);
      const ex = await t.post('/execute', {
        code: "const b = add(null, {type:'board', name:'Catalog', x:0, y:0, width:390, height:844, screen:'app'}); add(b, {type:'text', name:'Title', content:'Running shoes', size:24}); children(null).map((n) => n.name);",
        description: 'fill the shop page',
      }, s);
      expect(ex.statusCode, ex.body).toBe(200);
      // children(null) on the active page = the catalog board.
      expect(ex.json().data.value).toContain('Catalog');

      const tree = await t.post('/pages/tree', {}, s);
      expect(tree.statusCode, tree.body).toBe(200);
      const td = tree.json().data;
      expect(td.page.name).toBe('Shop');
      expect(td.children).toHaveLength(1);
      expect(td.children[0]).toMatchObject({ type: 'board', name: 'Catalog', width: 390 });
      expect(td.children[0].children[0]).toMatchObject({ type: 'text', name: 'Title', content: 'Running shoes' });

      const shallow = await t.post('/pages/tree', { page: 'Shop', depth: 0 }, s);
      expect(shallow.json().data.children[0].childCount).toBe(1);
      expect(shallow.json().data.truncated).toBe(true);

      const gone = await t.post('/pages/tree', { page: 'Nope' }, s);
      expect(gone.statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});

// spec-collab-backlog-gaps: open comment threads per node → additive `commentCount` in get_page_tree and inspect.
describe('commentCount in /pages/tree and /inspect', () => {
  it('only open threads pinned to a node are counted; resolve lowers the count; no threads → field absent', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Comments');
      const s = await t.session();
      await t.open(s, slug);
      const ex = await t.post('/execute', {
        code: "const b = children(null)[0].id; const j = add(b, {type:'text', name:'Title', content:'Hello', size:24}); [b, j]",
        description: 'text for comments',
      }, s);
      expect(ex.statusCode, ex.body).toBe(200);
      const [board, titleId] = ex.json().data.value as [string, string];
      const thread = async (nodeId: string) => {
        const r = await t.post('/comments/create', { text: 'check this', nodeId }, s);
        expect(r.statusCode, r.body).toBe(200);
        return r.json().data.thread.id as string;
      };
      // No threads: no commentCount (old shape).
      const before = (await t.post('/pages/tree', {}, s)).json().data;
      expect(JSON.stringify(before)).not.toContain('commentCount');
      const t1 = await thread(titleId);
      await thread(titleId);
      await thread(board);
      // Free pins (no nodeId) are not counted on any node.
      expect((await t.post('/comments/create', { text: 'free', x: 10, y: 10 }, s)).statusCode).toBe(200);

      const tree = (await t.post('/pages/tree', {}, s)).json().data;
      expect(tree.children[0]).toMatchObject({ id: board, commentCount: 1 });
      expect(tree.children[0].children[0]).toMatchObject({ id: titleId, commentCount: 2 });
      const ins = (await t.post('/inspect', { id: board }, s)).json().data;
      expect(ins.node.commentCount).toBe(1);
      expect(ins.node.children[0]).toMatchObject({ id: titleId, commentCount: 2 });

      expect((await t.post('/comments/resolve', { threadId: t1 }, s)).statusCode).toBe(200);
      const after = (await t.post('/inspect', { id: titleId }, s)).json().data;
      expect(after.node.commentCount).toBe(1);
    } finally {
      await t.app.close();
    }
  });
});

describe('execute on the session\'s active page', () => {
  it('add(null, board) lands on the active page; place() avoids only that page\'s boards; without switch → first page', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Target');
      const s = await t.session();
      await t.open(s, slug);

      // Without switch: first page.
      const ex1 = await t.post('/execute', {
        code: "add(null, {type:'board', name:'P1', x:0, y:0, width:100, height:100, screen:'app'})",
        description: 'page 1 board',
      }, s);
      expect(ex1.statusCode, ex1.body).toBe(200);

      const created = await t.post('/pages/create', { name: 'Second' }, s);
      expect(created.statusCode).toBe(200);
      const ex2 = await t.post('/execute', {
        code: "const p = place(100, 100); const id = add(null, {type:'board', name:'P2', x:p.x, y:p.y, width:100, height:100, screen:'app'}); [p, children(null).map((n) => n.name)];",
        description: 'page 2 board',
      }, s);
      expect(ex2.statusCode, ex2.body).toBe(200);
      const d2 = ex2.json().data;
      // Empty page → place {x:0,y:0}; children(null) only board P2.
      expect(d2.value).toEqual([{ x: 0, y: 0 }, ['P2']]);

      const doc = await t.doc(slug);
      expect(doc.pages[0]!.children.some((b) => b.name === 'P1')).toBe(true);
      expect(doc.pages[1]!.children.map((b) => b.name)).toEqual(['P2']);
    } finally {
      await t.app.close();
    }
  });
});
