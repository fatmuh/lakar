// Canvas comments (story 9.3): POST /comments, /comments/create, /comments/reply, /comments/resolve.
// Threads at the document root (schema v10): layer pin {nodeId} or free point {x,y,pageId?}; author = the session's harness.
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
  root = await mkdtemp(join(tmpdir(), 'lakar-comments-test-'));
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
  const session = async (agent = 'test-agent') => {
    const r = await post('/sessions', { client: 'lakar-mcp' }, undefined, { 'x-lakar-agent': agent });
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
  const boardId = async (slug: string) => (await doc(slug)).pages[0]!.children[0]!.id;
  const events: ActivityEvent[] = [];
  daemon.activity.subscribe((e) => events.push(e));
  const changes: { kind?: string; origin?: string; rev?: number }[] = [];
  daemon.activity.subscribeAll((e) => {
    if (e.type === 'change') changes.push(e.change);
  });
  return { ...daemon, post, session, create, open, doc, history, boardId, events, changes };
}

describe('POST /comments (list)', () => {
  it('document without comments → {total:0, open:0, threads:[]}; no session 401; no document NO_ACTIVE_DOC', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Empty');
      const s = await t.session();
      const none = await t.post('/comments', {}, s);
      expect(none.statusCode).toBe(409);
      expect(none.json().error.code).toBe('NO_ACTIVE_DOC');
      expect((await t.post('/comments', {})).statusCode).toBe(401);
      await t.open(s, slug);
      const r = await t.post('/comments', {}, s);
      expect(r.statusCode, r.body).toBe(200);
      const d = r.json().data;
      expect(d.total).toBe(0);
      expect(d.open).toBe(0);
      expect(d.threads).toEqual([]);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /comments/create', () => {
  it('layer pin {nodeId} → pageId of the node, x,y = node position; rev+1, history under the session, author agent', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Pin Layer');
      const s = await t.session('claude-code');
      await t.open(s, slug);
      const nodeId = await t.boardId(slug);
      const revBefore = (await t.doc(slug)).rev;
      const r = await t.post('/comments/create', { text: 'increase the padding here', nodeId }, s);
      expect(r.statusCode, r.body).toBe(200);
      const th = r.json().data.thread;
      const board = (await t.doc(slug)).pages[0]!.children[0]!;
      expect(th.nodeId).toBe(nodeId);
      expect(th.pageId).toBe((await t.doc(slug)).pages[0]!.id);
      expect(th.x).toBe(board.x);
      expect(th.y).toBe(board.y);
      expect(th.status).toBe('open');
      expect(th.messages).toHaveLength(1);
      expect(th.messages[0].author).toEqual({ kind: 'agent', name: 'claude-code' });
      expect((await t.doc(slug)).rev).toBe(revBefore + 1);
      expect((await t.doc(slug)).comments![0]!.id).toBe(th.id);
      const h = await t.history(slug);
      const last = h[h.length - 1]!;
      expect(last.sessionId).toBe(s);
      expect(last.opsSummary).toBe('comments');
      expect(last.description).toBe(`Added comment ${th.id}`);
      // The Activity event maps the route to the MCP tool name.
      expect(t.events.some((e) => e.type === 'call' && (e as { call?: { tool?: string } }).call?.tool === 'add_comment')).toBe(true);
    } finally {
      await t.app.close();
    }
  });

  it('free point {x,y} → the session\'s active page; {x,y,pageId} → that page; no nodeId and no x/y → SCHEMA_INVALID', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Free Point');
      await t.post(`/viewer/docs/${slug}/pages`, { name: 'Second' });
      const s = await t.session();
      await t.open(s, slug);
      const pages = (await t.doc(slug)).pages;
      // The session's active page = the first page.
      const a = await t.post('/comments/create', { text: 'check this area', x: 40, y: 60 }, s);
      expect(a.statusCode, a.body).toBe(200);
      expect(a.json().data.thread.pageId).toBe(pages[0]!.id);
      // Explicit pageId → the second page.
      const b = await t.post('/comments/create', { text: 'and this', x: 1, y: 2, pageId: pages[1]!.id }, s);
      expect(b.statusCode, b.body).toBe(200);
      expect(b.json().data.thread.pageId).toBe(pages[1]!.id);
      expect(b.json().data.thread.nodeId).toBeUndefined();
      // Without nodeId, x and y are required.
      const bad = await t.post('/comments/create', { text: 'no position', x: 5 }, s);
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error.code).toBe('SCHEMA_INVALID');
      // Unknown pageId → NOT_FOUND.
      const nf = await t.post('/comments/create', { text: 'x', x: 1, y: 2, pageId: 'ZZzzzz99' }, s);
      expect(nf.statusCode).toBe(404);
      // Unknown nodeId → NOT_FOUND.
      const nn = await t.post('/comments/create', { text: 'x', nodeId: 'ZZzzzz99' }, s);
      expect(nn.statusCode).toBe(404);
      // Empty text → SCHEMA_INVALID.
      const empty = await t.post('/comments/create', { text: '   ', nodeId: await t.boardId(slug) }, s);
      expect(empty.statusCode).toBe(400);
      expect(empty.json().error.code).toBe('SCHEMA_INVALID');
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /comments/reply and /comments/resolve', () => {
  it('reply adds a message (author agent); resolve → resolvedAt; idempotent without a rev; reopen removes resolvedAt', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Alur');
      const s = await t.session('codex');
      await t.open(s, slug);
      const made = await t.post('/comments/create', { text: 'pertanyaan', x: 0, y: 0 }, s);
      const threadId = made.json().data.thread.id as string;

      const rep = await t.post('/comments/reply', { threadId, text: 'my answer' }, s);
      expect(rep.statusCode, rep.body).toBe(200);
      const thread = rep.json().data.thread;
      expect(thread.messages).toHaveLength(2);
      expect(thread.messages[1].author).toEqual({ kind: 'agent', name: 'codex' });

      const revAfterReply = (await t.doc(slug)).rev;
      const res = await t.post('/comments/resolve', { threadId }, s);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.status).toBe('resolved');
      expect(res.json().data.resolvedAt).toBeTruthy();
      expect((await t.doc(slug)).rev).toBe(revAfterReply + 1);
      // Idempotent: resolved → resolved with no new rev.
      const again = await t.post('/comments/resolve', { threadId }, s);
      expect(again.statusCode).toBe(200);
      expect((await t.doc(slug)).rev).toBe(revAfterReply + 1);
      // Reopen.
      const open = await t.post('/comments/resolve', { threadId, resolved: false }, s);
      expect(open.json().data.status).toBe('open');
      expect(open.json().data.resolvedAt).toBeUndefined();
      expect((await t.doc(slug)).comments![0]!.resolvedAt).toBeUndefined();
      // Unknown threadId → NOT_FOUND.
      expect((await t.post('/comments/reply', { threadId: 'ZZzzzz99', text: 'x' }, s)).statusCode).toBe(404);
      expect((await t.post('/comments/resolve', { threadId: 'ZZzzzz99' }, s)).statusCode).toBe(404);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /comments — filter', () => {
  it('status/pageId/kind filter the list; total+open always cover the whole document', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Filter');
      await t.post(`/viewer/docs/${slug}/pages`, { name: 'Second' });
      const s = await t.session();
      await t.open(s, slug);
      const pages = (await t.doc(slug)).pages;
      await t.post('/comments/create', { text: 'one', x: 0, y: 0 }, s);
      const two = await t.post('/comments/create', { text: 'two', x: 0, y: 0, pageId: pages[1]!.id }, s);
      await t.post('/comments/resolve', { threadId: two.json().data.thread.id }, s);

      const all = await t.post('/comments', {}, s);
      expect(all.json().data.total).toBe(2);
      expect(all.json().data.open).toBe(1);
      expect(all.json().data.threads).toHaveLength(2);

      const openOnly = await t.post('/comments', { status: 'open' }, s);
      expect(openOnly.json().data.threads).toHaveLength(1);
      const resolvedOnly = await t.post('/comments', { status: 'resolved' }, s);
      expect(resolvedOnly.json().data.threads).toHaveLength(1);
      const pageTwo = await t.post('/comments', { pageId: pages[1]!.id }, s);
      expect(pageTwo.json().data.threads).toHaveLength(1);
      expect(pageTwo.json().data.threads[0].status).toBe('resolved');
      const agents = await t.post('/comments', { kind: 'agent' }, s);
      expect(agents.json().data.threads).toHaveLength(2);
      const users = await t.post('/comments', { kind: 'user' }, s);
      expect(users.json().data.threads).toHaveLength(0);
      // Unknown status filter → SCHEMA_INVALID.
      expect((await t.post('/comments', { status: 'closed' }, s)).statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });
});

// ---- App comment routes (story 9.4): the document comes from the URL slug, no session; author {user,'You'},
//      history under lakar-viewer; the `change` edit event is emitted by hand with the window's origin. ----
describe('POST /viewer/docs/:slug/comments (list)', () => {
  it('no session; additive pageName/nodeName per thread; unknown slug 404; slug outside the pattern 400', async () => {
    const t = await setup();
    try {
      const slug = await t.create('List Viewer');
      // Document without comments → empty list (still 200; the document is read from disk).
      const empty = await t.post(`/viewer/docs/${slug}/comments`, {});
      expect(empty.statusCode, empty.body).toBe(200);
      expect(empty.json().data).toMatchObject({ slug, total: 0, open: 0, threads: [] });
      // Layer pin thread from an agent → node/page names come along in the viewer list response.
      const s = await t.session('claude-code');
      await t.open(s, slug);
      const nodeId = await t.boardId(slug);
      await t.post('/comments/create', { text: 'agent marks', nodeId }, s);
      const list = await t.post(`/viewer/docs/${slug}/comments`, {});
      expect(list.statusCode, list.body).toBe(200);
      const th = list.json().data.threads[0];
      expect(th.nodeId).toBe(nodeId);
      expect(th.nodeName).toBe((await t.doc(slug)).pages[0]!.children[0]!.name);
      expect(th.pageName).toBe((await t.doc(slug)).pages[0]!.name);
      // Filters work the same as on the agent route.
      expect((await t.post(`/viewer/docs/${slug}/comments`, { status: 'resolved' })).json().data.threads).toHaveLength(0);
      // Unknown slug → 404; slug outside the pattern → 400.
      expect((await t.post('/viewer/docs/does-not-exist/comments', {})).statusCode).toBe(404);
      expect((await t.post('/viewer/docs/INVALID%20SLUG/comments', {})).statusCode).toBe(400);
      // Cross-site Origin → 403 (global guard on /viewer/* write routes).
      const foreign = await t.post(`/viewer/docs/${slug}/comments`, {}, undefined, { origin: 'https://evil.example' });
      expect(foreign.statusCode).toBe(403);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /viewer/docs/:slug/comments/{create,reply,resolve}', () => {
  it('author {user,You}; lakar-viewer history; change with origin; resolve is idempotent, no new rev/event', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Viewer Write');
      const headers = { 'x-lakar-origin': 'win-test' };
      const made = await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'move this button', x: 10, y: 20 }, undefined, headers);
      expect(made.statusCode, made.body).toBe(200);
      const th = made.json().data.thread;
      expect(th.messages[0].author).toEqual({ kind: 'user', name: 'You' });
      // Free point without pageId → the first page.
      expect(th.pageId).toBe((await t.doc(slug)).pages[0]!.id);
      expect(th.x).toBe(10);
      expect(th.y).toBe(20);
      // History under the viewer (like file management), opsSummary comments.
      const last = (await t.history(slug)).at(-1)!;
      expect(last.sessionId).toBe('lakar-viewer');
      expect(last.client).toBe('lakar-viewer');
      expect(last.opsSummary).toBe('comments');
      // The change edit event carries the origin: the originating window ignores it, other windows reload.
      // (Only visible through subscribeAll — change events do not enter the activity ring.)
      const change = t.changes.at(-1);
      expect(change?.kind).toBe('edit');
      expect(change?.origin).toBe('win-test');
      expect(change?.rev).toBe(made.json().data.rev);
      // Layer pin without x/y → default coordinates = the node's stored position; pageId = the node's page.
      const board = await t.boardId(slug);
      const pinned = await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'pin layer', nodeId: board });
      expect(pinned.statusCode, pinned.body).toBe(200);
      const pth = pinned.json().data.thread;
      const bnode = (await t.doc(slug)).pages[0]!.children[0]! as { x: number; y: number };
      expect(pth.nodeId).toBe(board);
      expect(pth.x).toBe(bnode.x);
      expect(pth.y).toBe(bnode.y);
      // Reply and resolve (which changes status) both emit a change edit — other windows reload.
      const rep = await t.post(`/viewer/docs/${slug}/comments/reply`, { threadId: th.id, text: 'user reply' });
      expect(rep.statusCode, rep.body).toBe(200);
      expect(rep.json().data.thread.messages.at(-1).author).toEqual({ kind: 'user', name: 'You' });
      expect(t.changes.at(-1)).toMatchObject({ kind: 'edit', rev: rep.json().data.rev });
      const res = await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId: th.id });
      expect(res.json().data.status).toBe('resolved');
      expect(res.json().data.resolvedAt).toBeTruthy();
      expect(t.changes.at(-1)).toMatchObject({ kind: 'edit', rev: res.json().data.rev });
      // Reopen (resolved:false) reopens it and emits change; status is back to 'open' without resolvedAt.
      const reopen = await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId: th.id, resolved: false });
      expect(reopen.json().data.status).toBe('open');
      expect(reopen.json().data.resolvedAt).toBeUndefined();
      expect(t.changes.at(-1)).toMatchObject({ kind: 'edit', rev: reopen.json().data.rev });
      await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId: th.id });
      const revAfter = (await t.doc(slug)).rev;
      const changesBefore = t.changes.length;
      // Idempotent: resolved → resolved again = same rev, no new change event.
      const again = await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId: th.id });
      expect(again.statusCode).toBe(200);
      expect((await t.doc(slug)).rev).toBe(revAfter);
      expect(t.changes).toHaveLength(changesBefore);
      // Permanent thread delete (viewer route): the thread leaves the document; change with origin is emitted.
      const del = await t.post(`/viewer/docs/${slug}/comments/delete`, { threadId: th.id }, undefined, headers);
      expect(del.statusCode, del.body).toBe(200);
      expect((await t.doc(slug)).comments!.find((c) => c.id === th.id)).toBeUndefined();
      expect(t.changes.at(-1)).toMatchObject({ kind: 'edit', origin: 'win-test', rev: del.json().data.rev });
      // The second thread (layer pin) is still there; deleting again → 404.
      expect((await t.doc(slug)).comments).toHaveLength(1);
      expect((await t.post(`/viewer/docs/${slug}/comments/delete`, { threadId: th.id })).statusCode).toBe(404);
      // Same validation as the agent route: bad body 400, unknown thread 404, unknown slug 404.
      expect((await t.post(`/viewer/docs/${slug}/comments/create`, { text: '   ', x: 1, y: 2 })).statusCode).toBe(400);
      expect((await t.post(`/viewer/docs/${slug}/comments/reply`, { threadId: 'ZZzzzz99', text: 'x' })).statusCode).toBe(404);
      expect((await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId: 'ZZzzzz99' })).statusCode).toBe(404);
      expect((await t.post('/viewer/docs/does-not-exist/comments/create', { text: 'x', x: 1, y: 2 })).statusCode).toBe(404);
      expect((await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'x', x: 1, y: 2 }, undefined, { origin: 'https://evil.example' })).statusCode).toBe(403);
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /comments/delete (agen)', () => {
  it('permanently deletes a thread; history under the agent; Activity event delete_comment; second time → 404', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Agent Delete');
      const s = await t.session('claude-code');
      await t.open(s, slug);
      const made = await t.post('/comments/create', { text: 'to be deleted', x: 5, y: 5 }, s);
      const threadId = made.json().data.thread.id;
      const del = await t.post('/comments/delete', { threadId }, s);
      expect(del.statusCode, del.body).toBe(200);
      // Thread gone; the empty array is removed from the document.
      expect((await t.doc(slug)).comments).toBeUndefined();
      const last = (await t.history(slug)).at(-1)!;
      expect(last.description).toBe(`Deleted comment ${threadId}`);
      expect(last.client).toBe('lakar-mcp');
      expect(last.agent).toBe('claude-code');
      expect(t.events.some((e) => e.type === 'call' && e.call.tool === 'delete_comment')).toBe(true);
      // Second time → 404; unknown thread → 404; bad body → 400; no session → 401.
      expect((await t.post('/comments/delete', { threadId }, s)).statusCode).toBe(404);
      expect((await t.post('/comments/delete', { threadId: 'ZZzzzz99' }, s)).statusCode).toBe(404);
      expect((await t.post('/comments/delete', { nope: 1 }, s)).statusCode).toBe(400);
      expect((await t.post('/comments/delete', { threadId })).statusCode).toBe(401);
    } finally {
      await t.app.close();
    }
  });
});

// ---- "Ask agent to fix" mailbox (spec-comment-to-fix): fixRequest on a thread (schema v12). The viewer opens/cancels
//      via /viewer/docs/:slug/comments/:id/fix; the agent closes it via /comments/fix {threadId, outcome, note?, slug?}. ----
describe('POST /viewer/docs/:slug/comments/:id/fix', () => {
  it('request fix: open fixRequest + prompt message authored by user; idempotent; resolved → 409; unknown → 404; origin → 403', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Request Fix');
      const made = await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'button too small', x: 5, y: 6 });
      const threadId = made.json().data.thread.id;

      const r = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, { agent: 'claude-code' }, undefined, { 'x-lakar-origin': 'win-a' });
      expect(r.statusCode, r.body).toBe(200);
      const d = r.json().data;
      expect(d.fixRequest.status).toBe('open');
      expect(d.fixRequest.agent).toBe('claude-code');
      expect(d.fixRequest.at).toBeTruthy();
      // The prompt message is appended with author user and carries the thread context.
      const last = d.thread.messages.at(-1);
      expect(last.author).toEqual({ kind: 'user', name: 'You' });
      expect(last.text).toContain(`Fix request — Lakar document "${slug}"`);
      expect(last.text).toContain(`Thread: ${threadId}`);
      expect(last.text).toContain('button too small');
      expect(last.text).toContain('reply_to_comment');
      expect(last.text).toContain('fix_comment');
      // Saved in the document + history under the viewer + change edit event.
      const stored = (await t.doc(slug)).comments![0]!;
      expect(stored.fixRequest).toMatchObject({ status: 'open', agent: 'claude-code' });
      expect(stored.messages).toHaveLength(2);
      expect((await t.history(slug)).at(-1)).toMatchObject({ sessionId: 'lakar-viewer', client: 'lakar-viewer', opsSummary: 'comments' });
      expect(t.changes.at(-1)).toMatchObject({ kind: 'edit', slug, rev: d.rev, origin: 'win-a' });

      // Already open → idempotent: same rev, no new message/event.
      const rev = d.rev;
      const again = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      expect(again.statusCode).toBe(200);
      expect(again.json().data.fixRequest.status).toBe('open');
      expect((await t.doc(slug)).rev).toBe(rev);
      expect((await t.doc(slug)).comments![0]!.messages).toHaveLength(2);

      // Resolved thread → 409; unknown thread → 404; unknown slug → 404; cross-site origin → 403.
      await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId });
      expect((await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {})).statusCode).toBe(409);
      expect((await t.post(`/viewer/docs/${slug}/comments/ZZzzzz99/fix`, {})).statusCode).toBe(404);
      expect((await t.post('/viewer/docs/does-not-exist/comments/ZZzzzz99/fix', {})).statusCode).toBe(404);
      expect((await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {}, undefined, { origin: 'https://evil.example' })).statusCode).toBe(403);
    } finally {
      await t.app.close();
    }
  });

  it('prototype pin (v22): page and position come from the prototype; the fix prompt names the prototype and its element; unknown id 404; rejected together with nodeId', async () => {
    const { post, session, create, open, doc, boardId, app } = await setup();
    try {
      const slug = await create('Proto');
      const s = await session();
      await open(s, slug);
      const id = (await post('/viewer/code-prototypes/write', { html: '<h1>x</h1>', x: 900, y: 7 }, s)).json().data.prototype.id as string;
      const prototype = { id, selector: '#cta', label: 'Button “Buy”', at: [0.5, 0.5] };
      const r = await post(`/viewer/docs/${slug}/comments/create`, { text: 'rounder', prototype });
      expect(r.statusCode, r.body).toBe(200);
      const thread = r.json().data.thread;
      expect(thread).toMatchObject({ prototype, x: 900, y: 7, pageId: (await doc(slug)).pages[0]!.id });
      const fix = await post(`/viewer/docs/${slug}/comments/${thread.id}/fix`, {});
      expect(fix.json().data.thread.messages[1].text).toMatch(new RegExp(`Prototype: ${id}\\nElement: #cta \\(Button “Buy”\\)[\\s\\S]*write_prototype`));
      // Running app: its code is in the user's project, not in Lakar.
      const app2 = (await post('/viewer/code-prototypes/write', { url: 'http://localhost:3000/' }, s)).json().data.prototype.id as string;
      const onApp = (await post(`/viewer/docs/${slug}/comments/create`, { text: 'rounder', prototype: { id: app2, selector: '#save', path: '/settings' } })).json().data.thread.id;
      const appFix = (await post(`/viewer/docs/${slug}/comments/${onApp}/fix`, {})).json().data.thread.messages[1].text;
      expect(appFix).toMatch(/App: http:\/\/localhost:3000\/\nPage: \/settings\nElement: #save\n[\s\S]*running app/);
      expect(appFix).not.toContain('write_prototype');
      // Agent: no selector = the prototype itself.
      expect((await post('/comments/create', { text: 'note', prototype: { id } }, s)).json().data.thread.prototype).toEqual({ id });
      expect((await post('/comments/create', { text: 'x', prototype: { id: 'Zzzzzzz9' } }, s)).statusCode).toBe(404);
      expect((await post('/comments/create', { text: 'x', prototype: { id }, nodeId: await boardId(slug) }, s)).json().error.code).toBe('SCHEMA_INVALID');
    } finally {
      await app.close();
    }
  });

  it('cancel: open → cancelled; idempotent; no fixRequest → 404; after done → 409', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Cancel Fix');
      const made = await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'x', x: 1, y: 1 });
      const threadId = made.json().data.thread.id;
      // No fixRequest → 404.
      expect((await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, { outcome: 'cancelled' })).statusCode).toBe(404);
      await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      const cancel = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, { outcome: 'cancelled' });
      expect(cancel.statusCode, cancel.body).toBe(200);
      expect(cancel.json().data.fixRequest.status).toBe('cancelled');
      const rev = cancel.json().data.rev;
      // Already cancelled → idempotent with no new rev.
      const again = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, { outcome: 'cancelled' });
      expect(again.statusCode).toBe(200);
      expect((await t.doc(slug)).rev).toBe(rev);
      // The agent closes it as done → the next cancel is 409; a new fix request is allowed (new request).
      const s = await t.session('claude-code');
      const req2 = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      expect(req2.json().data.fixRequest.status).toBe('open');
      const done = await t.post('/comments/fix', { slug, threadId, outcome: 'done' }, s);
      expect(done.statusCode, done.body).toBe(200);
      expect((await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, { outcome: 'cancelled' })).statusCode).toBe(409);
    } finally {
      await t.app.close();
    }
  });

  it('resolving a thread with an open fixRequest → fixRequest is cancelled too (not left hanging); unresolve leaves it alone', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Resolve Fix');
      const made = await t.post(`/viewer/docs/${slug}/comments/create`, { text: 'x', x: 1, y: 1 });
      const threadId = made.json().data.thread.id;
      await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      const r = await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId });
      expect(r.statusCode, r.body).toBe(200);
      const stored = (await t.doc(slug)).comments![0]!;
      expect(stored.status).toBe('resolved');
      expect(stored.fixRequest).toMatchObject({ status: 'cancelled' });
      expect(stored.messages).toHaveLength(2); // auto-cancel adds no message
      // Reopen → fixRequest stays cancelled (not revived).
      await t.post(`/viewer/docs/${slug}/comments/resolve`, { threadId, resolved: false });
      expect((await t.doc(slug)).comments![0]!.fixRequest!.status).toBe('cancelled');
      // A new fix request is still allowed after reopening.
      expect((await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {})).json().data.fixRequest.status).toBe('open');
    } finally {
      await t.app.close();
    }
  });
});

describe('POST /comments/fix (agen)', () => {
  it('done: fixRequest.status done + closing agent + result message authored by agent; list carries fixRequest; session history; fix_comment event', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Close Fix');
      const s = await t.session('claude-code');
      await t.open(s, slug);
      const made = await t.post('/comments/create', { text: 'padding still looks odd', x: 3, y: 4 }, s);
      const threadId = made.json().data.thread.id;
      // The user requests a fix from the app.
      const req = await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      expect(req.statusCode, req.body).toBe(200);

      const r = await t.post('/comments/fix', { threadId, outcome: 'done', note: 'padding fixed to 16' }, s);
      expect(r.statusCode, r.body).toBe(200);
      const d = r.json().data;
      expect(d.rev).toBe((await t.doc(slug)).rev);
      expect(d.fixRequest).toMatchObject({ status: 'done', agent: 'claude-code', note: 'padding fixed to 16' });
      const last = d.thread.messages.at(-1);
      expect(last.author).toEqual({ kind: 'agent', name: 'claude-code' });
      expect(last.text).toBe('padding fixed to 16');
      // History under the session + Activity event fix_comment.
      expect((await t.history(slug)).at(-1)).toMatchObject({ sessionId: s, agent: 'claude-code', opsSummary: 'comments' });
      expect(t.events.some((e) => e.type === 'call' && e.call.tool === 'fix_comment')).toBe(true);
      // list_comments carries fixRequest (the response only gains fields).
      const list = await t.post('/comments', {}, s);
      expect(list.json().data.threads[0].fixRequest.status).toBe('done');
      // The viewer list carries fixRequest too.
      const vlist = await t.post(`/viewer/docs/${slug}/comments`, {});
      expect(vlist.json().data.threads[0].fixRequest.status).toBe('done');
      // Already terminal → closing again is 409.
      expect((await t.post('/comments/fix', { threadId, outcome: 'done' }, s)).statusCode).toBe(409);
    } finally {
      await t.app.close();
    }
  });

  it('failed without note → default message; explicit slug works without an active document; validation and 401/404', async () => {
    const t = await setup();
    try {
      const slug = await t.create('Failed Fix');
      const s = await t.session('codex');
      await t.open(s, slug);
      const made = await t.post('/comments/create', { text: 'x', x: 0, y: 0 }, s);
      const threadId = made.json().data.thread.id;
      // Thread without fixRequest → NOT_FOUND.
      const nf = await t.post('/comments/fix', { threadId, outcome: 'done' }, s);
      expect(nf.statusCode).toBe(404);
      expect(nf.json().error.code).toBe('NOT_FOUND');
      await t.post(`/viewer/docs/${slug}/comments/${threadId}/fix`, {});
      // outcome failed without note → default message; agent = the session's harness.
      const r = await t.post('/comments/fix', { threadId, outcome: 'failed' }, s);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.fixRequest).toMatchObject({ status: 'failed', agent: 'codex' });
      expect(r.json().data.thread.messages.at(-1).text).toBe('Fix failed.');

      // New session without open_doc + explicit slug → closes directly (mailbox flow).
      const slug2 = await t.create('Other Mailbox');
      const made2 = await t.post(`/viewer/docs/${slug2}/comments/create`, { text: 'y', x: 0, y: 0 });
      const threadId2 = made2.json().data.thread.id;
      await t.post(`/viewer/docs/${slug2}/comments/${threadId2}/fix`, {});
      const s2 = await t.session('claude-code');
      const done2 = await t.post('/comments/fix', { slug: slug2, threadId: threadId2, outcome: 'done', note: 'ok' }, s2);
      expect(done2.statusCode, done2.body).toBe(200);
      expect(done2.json().data.slug).toBe(slug2);
      expect(done2.json().data.fixRequest.status).toBe('done');
      // Session without an active document and no slug → NO_ACTIVE_DOC; unknown slug → 404; bad body → 400; no session → 401.
      const s3 = await t.session('codex');
      const nad = await t.post('/comments/fix', { threadId: threadId2, outcome: 'done' }, s3);
      expect(nad.statusCode).toBe(409);
      expect(nad.json().error.code).toBe('NO_ACTIVE_DOC');
      expect((await t.post('/comments/fix', { slug: 'does-not-exist', threadId: threadId2, outcome: 'done' }, s3)).statusCode).toBe(404);
      expect((await t.post('/comments/fix', { threadId: threadId2, outcome: 'cancelled' }, s3)).statusCode).toBe(400);
      expect((await t.post('/comments/fix', { threadId, outcome: 'done' })).statusCode).toBe(401);
    } finally {
      await t.app.close();
    }
  });
});
