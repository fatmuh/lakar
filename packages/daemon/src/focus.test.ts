// Agents on the open document (spec-agent-open-doc): FocusStore, PUT /viewer/focus, open_doc without slug (viewer /
// created / slug), session pin, target in responses, list_documents, openTab event. Memory only; fake RenderPort.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';
import type { BusEvent, DocOpenRequest } from './events.js';
import { FocusStore } from './focus.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async (doc: any, boardId: string) => {
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    return { width: b.width, height: b.height, nodes: [], texts: [] };
  },
} as never;

const BOARD = "add(null, {type:'board', name:'Ekstra', x:2000, y:0, width:390, height:844, screen:'mobile'})";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-focus-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 7466, dataDir: dir }, render: fakeRender });
  const { app } = daemon;
  const inject = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
  const create = async (name: string) => {
    const r = await inject('POST', '/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slug as string;
  };
  const session = async () => (await inject('POST', '/sessions', { client: 'test-agent' })).json().data.sessionId as string;
  const report = (slug: string | null, origin?: string) => inject('PUT', '/viewer/focus', { slug }, origin ? { 'x-lakar-origin': origin } : {});
  const open = (sid: string, body: unknown = {}) => inject('POST', '/docs/open', body, { 'x-lakar-session': sid });
  const events: BusEvent[] = [];
  daemon.activity.subscribeAll((e) => events.push(e));
  const openTabs = () => events.flatMap((e) => (e.type === 'openTab' ? [(e as { openTab: DocOpenRequest }).openTab] : []));
  return { ...daemon, dir, inject, create, session, report, open, events, openTabs };
}

describe('FocusStore', () => {
  it('per origin; last focus wins; null removes only that window\'s entry; isOpen; lastOrigin', () => {
    const f = new FocusStore();
    expect(f.current()).toBeUndefined();
    f.set('A', 'a');
    f.set('B', 'b');
    expect(f.current()).toBe('b');
    expect(f.isOpen('a') && f.isOpen('b')).toBe(true);
    // Window A focused again with the same document → A is newest.
    f.set('A', 'a');
    expect(f.current()).toBe('a');
    // A goes back to the Dashboard: entry A is gone, B stays.
    f.set('A', null);
    expect(f.current()).toBe('b');
    expect(f.isOpen('a')).toBe(false);
    expect(f.lastOrigin()).toBe('A');
    expect(f.size).toBe(1);
  });

  it('onFileChange: rename moves the slug; archive/delete remove it; deleting an archive copy does not', () => {
    const f = new FocusStore();
    f.set('A', 'a');
    f.set('B', 'b');
    f.onFileChange({ kind: 'rename', slug: 'a2', from: 'a' });
    expect(f.isOpen('a2')).toBe(true);
    expect(f.isOpen('a')).toBe(false);
    f.onFileChange({ kind: 'delete', slug: 'b', archived: true });
    expect(f.isOpen('b')).toBe(true);
    f.onFileChange({ kind: 'archive', slug: 'b' });
    expect(f.isOpen('b')).toBe(false);
    f.onFileChange({ kind: 'delete', slug: 'a2' });
    expect(f.size).toBe(0);
  });
});

describe('PUT /viewer/focus', () => {
  it('stores per origin, slug validation 400, missing document 404, foreign Origin 403; document/history unchanged', async () => {
    const t = await setup();
    try {
      const a = await t.create('Focus A');
      const before = await readFile(join(t.dir, 'docs', `${a}.lakar.json`), 'utf8');
      const r = await t.report(a, 'winA');
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toEqual({ slug: a, focused: a });
      expect(t.focus.current()).toBe(a);
      expect((await t.report('Bad Slug', 'winA')).statusCode).toBe(400);
      expect((await t.inject('PUT', '/viewer/focus', { slug: 1 })).statusCode).toBe(400);
      expect((await t.inject('PUT', '/viewer/focus', {})).statusCode).toBe(400);
      expect((await t.report('missing', 'winA')).statusCode).toBe(404);
      const cross = await t.inject('PUT', '/viewer/focus', { slug: a }, { origin: 'https://evil.example' });
      expect(cross.statusCode).toBe(403);
      expect((await t.report(null, 'winA')).json().data).toEqual({ slug: null, focused: null });
      expect(await readFile(join(t.dir, 'docs', `${a}.lakar.json`), 'utf8')).toBe(before);
    } finally {
      await t.app.close();
    }
  });
});

describe('open_doc without slug', () => {
  it('viewer document: the session is pinned to the focused document; response has source, target, viewerOpen', async () => {
    const t = await setup();
    const detach = t.activity.attachViewer();
    try {
      const a = await t.create('Untitled');
      await t.report(a, 'winA');
      const sid = await t.session();
      const r = await t.open(sid);
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data).toMatchObject({ slug: a, rev: 1, created: false, source: 'viewer', viewerOpen: true });
      expect(data.target).toEqual({ slug: a, name: a, boardIds: [expect.any(String)] });
      expect(data).not.toHaveProperty('hint');
      expect(t.sessions.byId(sid)!.activeSlug).toBe(a);
      expect(t.openTabs()).toEqual([]);
    } finally {
      detach();
      await t.app.close();
    }
  });

  it('no open document + viewer connected: new document (slug from name, unique including archive), change create event + openTab to the last window', async () => {
    const t = await setup();
    const detach = t.activity.attachViewer('winA');
    try {
      const old = await t.create('Coffee Landing');
      await t.report(old, 'winA');
      await t.report(null, 'winA'); // back to the Dashboard
      const sid = await t.session();
      const r = await t.open(sid, { name: 'Coffee Landing' });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data).toMatchObject({ slug: 'coffee-landing-2', rev: 0, created: true, source: 'created', viewerOpen: true, target: { slug: 'coffee-landing-2', boardIds: [] } });
      expect(existsSync(join(t.dir, 'docs', 'coffee-landing-2.lakar.json'))).toBe(true);
      expect(t.openTabs()).toEqual([{ slug: 'coffee-landing-2', origin: 'winA' }]);
      expect(t.events.some((e) => e.type === 'change' && e.change.kind === 'create' && e.change.slug === 'coffee-landing-2')).toBe(true);
      expect(t.sessions.byId(sid)!.activeSlug).toBe('coffee-landing-2');
      // Without name: default Untitled.
      const sid2 = await t.session();
      expect((await t.open(sid2)).json().data).toMatchObject({ slug: 'untitled', source: 'created' });
      // A slug in the archive is not reused.
      expect((await t.inject('POST', '/viewer/docs/untitled/archive')).statusCode).toBe(200);
      expect((await t.open(await t.session())).json().data.slug).toBe('untitled-2');
      expect((await t.open(sid, { name: '***' })).statusCode).toBe(400);
    } finally {
      detach();
      await t.app.close();
    }
  });

  it('app not running: new document, viewerOpen false + hint, no openTab event', async () => {
    const t = await setup();
    try {
      const sid = await t.session();
      const data = (await t.open(sid)).json().data;
      expect(data).toMatchObject({ slug: 'untitled', created: true, source: 'created', viewerOpen: false });
      expect(data.hint).toMatch(/open the Lakar app/);
      expect(t.openTabs()).toEqual([]);
    } finally {
      await t.app.close();
    }
  });

  it('explicit slug: old behaviour + source slug; open_doc {slug} that does not exist → created with the old fields', async () => {
    const t = await setup();
    try {
      const a = await t.create('Focus Two');
      await t.report(a, 'winA');
      const sid = await t.session();
      const data = (await t.open(sid, { slug: 'brand-new' })).json().data;
      expect(data).toMatchObject({ docId: expect.any(String), slug: 'brand-new', rev: 0, created: true, source: 'slug', viewerOpen: false });
      expect(t.openTabs()).toEqual([]);
      expect((await t.open(sid, { slug: 'Bad Slug' })).statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });

  it('session pin: switching tabs does not move execute; target names the pinned document; pinned document archived → NO_ACTIVE_DOC with an open_doc hint', async () => {
    const t = await setup();
    try {
      const a = await t.create('Pin A');
      const b = await t.create('Pin B');
      await t.report(a, 'winA');
      const sid = await t.session();
      await t.open(sid);
      await t.report(b, 'winA'); // the user switches tabs
      const ex = await t.inject('POST', '/execute', { code: BOARD, description: 'add an extra mobile board' }, { 'x-lakar-session': sid });
      expect(ex.statusCode, ex.body).toBe(200);
      expect(ex.json().data.target).toMatchObject({ slug: a, name: a });
      expect(ex.json().data.target.boardIds).toHaveLength(2);
      expect(t.sessions.byId(sid)!.activeSlug).toBe(a);
      expect((await t.inject('POST', `/viewer/docs/${a}/archive`)).statusCode).toBe(200);
      const gone = await t.inject('POST', '/execute', { code: BOARD, description: 'add an extra mobile board' }, { 'x-lakar-session': sid });
      expect(gone.statusCode).toBe(409);
      expect(gone.json().error.code).toBe('NO_ACTIVE_DOC');
      expect(gone.json().error.hint).toContain('open_doc {}');
      // list_boards without open_doc: no silent fallback.
      const fresh = await t.session();
      const lb = await t.inject('POST', '/boards', {}, { 'x-lakar-session': fresh });
      expect(lb.json().error).toMatchObject({ code: 'NO_ACTIVE_DOC', hint: expect.stringContaining('open_doc {}') });
    } finally {
      await t.app.close();
    }
  });

  it('rename the focused document → focus follows the new slug; running open_doc event without slug carries the focus slug', async () => {
    const t = await setup();
    try {
      const a = await t.create('Rename Me');
      await t.report(a, 'winA');
      expect((await t.inject('POST', `/viewer/docs/${a}/rename`, { name: 'New Name' })).statusCode).toBe(200);
      expect(t.focus.current()).toBe('new-name');
      const sid = await t.session();
      expect((await t.open(sid)).json().data).toMatchObject({ slug: 'new-name', source: 'viewer' });
      const calls = t.activity.recent().flatMap((e) => (e.type === 'call' && e.call.tool === 'open_doc' ? [e.call] : []));
      expect(calls.map((c) => [c.status, c.slug])).toEqual([
        ['running', 'new-name'],
        ['done', 'new-name'],
      ]);
    } finally {
      await t.app.close();
    }
  });
});

describe('list_documents', () => {
  it('active documents (no archive) + open/focused/active; session required; recorded as tool list_documents', async () => {
    const t = await setup();
    try {
      const a = await t.create('List A');
      const b = await t.create('List B');
      const c = await t.create('List C');
      expect((await t.inject('POST', `/viewer/docs/${c}/archive`)).statusCode).toBe(200);
      await t.report(a, 'winA');
      await t.report(b, 'winB');
      const sid = await t.session();
      await t.inject('POST', '/docs/open', { slug: a }, { 'x-lakar-session': sid });
      const r = await t.inject('POST', '/viewer/documents', {}, { 'x-lakar-session': sid });
      expect(r.statusCode, r.body).toBe(200);
      const data = r.json().data;
      expect(data.focused).toBe(b);
      expect(data.active).toBe(a);
      const bySlug = Object.fromEntries(data.documents.map((d: any) => [d.slug, d]));
      expect(Object.keys(bySlug).sort()).toEqual([a, b].sort());
      expect(bySlug[a]).toMatchObject({ slug: a, name: a, rev: 1, open: true, focused: false, active: true });
      expect(bySlug[b]).toMatchObject({ slug: b, rev: 1, open: true, focused: true });
      expect(bySlug[b]).not.toHaveProperty('active');
      expect((await t.inject('POST', '/viewer/documents', {})).statusCode).toBe(401);
      expect((await t.inject('POST', '/viewer/documents', { x: 1 }, { 'x-lakar-session': sid })).statusCode).toBe(400);
      const done = t.activity.recent().flatMap((e) => (e.type === 'call' && e.call.tool === 'list_documents' && e.call.status === 'done' ? [e.call] : []));
      expect(done[0]).toMatchObject({ nodes: 2 });
    } finally {
      await t.app.close();
    }
  });
});

describe('get_selection uses the focus', () => {
  it('session without open_doc: the focused document is used before the last selection', async () => {
    const t = await setup();
    try {
      const a = await t.create('Sel Focus A');
      const b = await t.create('Sel Focus B');
      await t.inject('PUT', `/viewer/docs/${b}/selection`, { addresses: [] });
      const docB = JSON.parse(await readFile(join(t.dir, 'docs', `${b}.lakar.json`), 'utf8'));
      await t.inject('PUT', `/viewer/docs/${b}/selection`, { addresses: [docB.pages[0].children[0].id] });
      await t.report(a, 'winA');
      const sid = await t.session();
      const r = await t.inject('POST', '/viewer/selection', {}, { 'x-lakar-session': sid });
      expect(r.json().data).toMatchObject({ slug: a, addresses: [] });
    } finally {
      await t.app.close();
    }
  });
});

describe('focus lifetime = window stream', () => {
  /** Open stream `/viewer/events?origin=` and wait for `hello`. */
  const stream = async (port: number, origin: string) => {
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/viewer/events?origin=${origin}`, { signal: ac.signal });
    const reader = res.body!.getReader();
    let buf = '';
    while (!buf.includes('event: hello')) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
    }
    return () => ac.abort();
  };
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(cond()).toBe(true);
  };

  it('window stream closed (reload/close) → its focus is dropped; open_doc {} creates a new document; other windows stay', async () => {
    const t = await setup();
    try {
      await t.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (t.app.server.address() as { port: number }).port;
      const a = await t.create('Umur A');
      const b = await t.create('Umur B');
      const closeA = await stream(port, 'winA');
      const closeB = await stream(port, 'winB');
      await t.report(b, 'winB');
      await t.report(a, 'winA');
      expect(t.activity.hasViewer('winA')).toBe(true);
      closeA(); // window A reloaded: the pagehide PUT is lost, but the stream closed
      await until(() => !t.activity.hasViewer('winA'));
      expect(t.focus.current()).toBe(b);
      expect(t.focus.isOpen(a)).toBe(false);
      closeB();
      await until(() => t.focus.size === 0);
      // Invalid origin in the query is ignored (the stream still counts as a viewer).
      const closeBad = await stream(port, 'bad%20origin');
      expect(t.activity.viewerCount).toBe(1);
      const data = (await t.open(await t.session())).json().data;
      expect(data).toMatchObject({ source: 'created', viewerOpen: true });
      closeBad();
    } finally {
      await t.app.close();
    }
  });

  it('openTab only targets an origin whose stream is still open; otherwise no origin', async () => {
    const t = await setup();
    try {
      await t.app.listen({ port: 0, host: '127.0.0.1' });
      const port = (t.app.server.address() as { port: number }).port;
      const closeA = await stream(port, 'winA');
      const closeB = await stream(port, 'winB');
      await t.report(null, 'winA');
      expect((await t.open(await t.session(), { name: 'One' })).json().data.slug).toBe('one');
      expect(t.openTabs().at(-1)).toEqual({ slug: 'one', origin: 'winA' });
      // Window B reports null (pagehide) then closes: the target falls back to any window.
      await t.report(null, 'winB');
      closeB();
      await until(() => !t.activity.hasViewer('winB'));
      expect((await t.open(await t.session(), { name: 'Two' })).json().data.slug).toBe('two');
      expect(t.openTabs().at(-1)).toEqual({ slug: 'two' });
      // A null report from an origin without a stream (window already closed) is not used either.
      await t.report(null, 'winZ');
      await t.open(await t.session(), { name: 'Three' });
      expect(t.openTabs().at(-1)).toEqual({ slug: 'three' });
      closeA();
    } finally {
      await t.app.close();
    }
  });
});

describe('open_doc body (AD-4)', () => {
  it('with a slug, other keys are ignored as before (non-string name stays valid); without slug the name is validated', async () => {
    const t = await setup();
    try {
      const sid = await t.session();
      const r = await t.open(sid, { slug: 'a', name: 123, extra: true });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toMatchObject({ slug: 'a', source: 'slug', created: true });
      expect((await t.open(sid, { name: 123 })).statusCode).toBe(400);
      expect((await t.open(sid, { slug: 1 })).statusCode).toBe(400);
    } finally {
      await t.app.close();
    }
  });
});

describe('SSE', () => {
  it('viewer streams are counted (viewerOpen) and write event: openTab', async () => {
    const t = await setup();
    try {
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
      expect(t.activity.viewerCount).toBe(1);
      const sid = await t.session();
      const data = (await t.open(sid, { name: 'From Agent' })).json().data;
      expect(data).toMatchObject({ slug: 'from-agent', source: 'created', viewerOpen: true });
      await until('event: openTab');
      const line = buf.split('\n').find((l, i, all) => all[i - 1] === 'event: openTab' && l.startsWith('data: '))!;
      expect(JSON.parse(line.slice(6))).toMatchObject({ type: 'openTab', openTab: { slug: 'from-agent' } });
      ac.abort();
    } finally {
      await t.app.close();
    }
    expect(t.activity.viewerCount).toBe(0);
  });
});
