// In-browser backend: the viewer route contract (AD-11 shape `{ok,data}`/`{ok:false,error}`) on one room document.
import { describe, expect, it, vi } from 'vitest';
import { createDocument, IdAllocator } from '@lakar/core';
import { LakarError, type DocOp, type LakarDocument } from '@lakar/schema';
import { WebBackend, isApiPath, roomSlug, type RoomLike } from './backend.ts';
import { WebAssets } from './assets.ts';
import { WebEventBus } from './events.ts';
import { applySeeded, type CommitBuild, type CommitOutcome } from './roomSession.ts';

const SLUG = 'room-abc123';

/** Fake room: commits applied locally with a fixed seed (no network). */
function fakeRoom(access: 'edit' | 'view' = 'edit') {
  let doc: LakarDocument = createDocument();
  const sent: unknown[] = [];
  const room: RoomLike & { builds: number } = {
    builds: 0,
    server: 'wss://sync.lakar.dev',
    token: 'abc123token',
    get replica() {
      return doc;
    },
    peerId: 'p1',
    get peerList() {
      return [{ peerId: 'p1', name: 'Me', kind: 'human' as const, access }];
    },
    access,
    connected: true,
    async commit(build: CommitBuild): Promise<CommitOutcome> {
      room.builds++;
      const p = build(doc);
      if (!p) return { doc, inverse: [], created: [], refs: {} };
      const out = await applySeeded(doc, p.ops, 's', new Date(0).toISOString(), 'x', p.description);
      doc = out.doc;
      return out;
    },
    commitOps(ops: DocOp[], description: string) {
      return room.commit(() => ({ ops, description }));
    },
    sendPresence: (p: unknown) => void sent.push(p),
  };
  return { room, sent };
}

function setup(access: 'edit' | 'view' = 'edit') {
  const { room, sent } = fakeRoom(access);
  const events = new WebEventBus();
  const assets = new WebAssets('', async () => new Response('{}', { status: 404 }));
  const backend = new WebBackend({ room, slug: SLUG, name: () => 'My File', assets, events });
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await backend.fetch(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
    return { status: res.status, json: (await res.json()) as { ok: boolean; data?: any; error?: any } };
  };
  return { room, sent, backend, call, events };
}

describe('WebBackend', () => {
  it('roomSlug: parity with the daemon\'s tokenSlug', () => {
    expect(roomSlug('AbC_12xyz')).toBe('room-abc12');
    expect(roomSlug('___')).toBe('room-x');
  });

  it('isApiPath: daemon routes answered locally; static fonts/icons go to the network', () => {
    expect(isApiPath('/viewer/docs')).toBe(true);
    expect(isApiPath('/sessions')).toBe(true);
    expect(isApiPath('/inspect')).toBe(true);
    expect(isApiPath('/fonts/inter/inter-latin-400-normal.woff2')).toBe(false);
    expect(isApiPath('/icons/lucide/house.json')).toBe(false);
  });

  it('GET /viewer/docs and /viewer/docs/:slug → room summary + replica document', async () => {
    const { call, room } = setup();
    const list = await call('GET', '/viewer/docs');
    expect(list.json.data.docs).toEqual([expect.objectContaining({ slug: SLUG, name: 'My File', remote: true, rev: 0, connected: true })]);
    const one = await call('GET', `/viewer/docs/${SLUG}`);
    expect(one.json.data.doc).toEqual(room.replica);
    const other = await call('GET', '/viewer/docs/other');
    expect(other.status).toBe(404);
    expect(other.json.error.code).toBe('NOT_FOUND');
  });

  it('POST ops → commit through the room, response {rev, created, inverse, refs}', async () => {
    const { call } = setup();
    const r = await call('POST', `/viewer/docs/${SLUG}/ops`, { ops: [{ op: 'add', parentId: null, node: { type: 'board', name: 'A', x: 0, y: 0, width: 10, height: 10, screen: 'landing' }, ref: 'a' }], description: 'Add' });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ slug: SLUG, rev: 1 });
    expect(r.json.data.inverse.length).toBe(1);
    expect(Object.keys(r.json.data.refs)).toEqual(['a']);
    const bad = await call('POST', `/viewer/docs/${SLUG}/ops`, { ops: [] });
    expect(bad.status).toBe(400);
  });

  it('view access → writes rejected FORBIDDEN 403 without commit', async () => {
    const { call, room } = setup('view');
    const r = await call('POST', `/viewer/docs/${SLUG}/ops`, { ops: [{ op: 'renamePage', id: room.replica!.pages[0]!.id, name: 'x' }] });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe('FORBIDDEN');
    expect(room.builds).toBe(0);
  });

  it('pages: add (Page 2, ID minted in the replica), rename, move, delete; last page → CONFLICT', async () => {
    const { call, room } = setup();
    const first = room.replica!.pages[0]!.id;
    const add = await call('POST', `/viewer/docs/${SLUG}/pages`, {});
    expect(add.json.data.rev).toBe(1);
    const second = add.json.data.pageId as string;
    expect(room.replica!.pages.map((p) => p.name)).toEqual(['Page 1', 'Page 2']);
    await call('POST', `/viewer/docs/${SLUG}/pages/${second}/rename`, { name: 'Mobile' });
    await call('POST', `/viewer/docs/${SLUG}/pages/${second}/move`, { index: 0 });
    expect(room.replica!.pages.map((p) => p.name)).toEqual(['Mobile', 'Page 1']);
    // Renaming to the same name → no new rev.
    const same = await call('POST', `/viewer/docs/${SLUG}/pages/${second}/rename`, { name: 'Mobile' });
    expect(same.json.data.rev).toBe(3);
    await call('DELETE', `/viewer/docs/${SLUG}/pages/${first}`);
    const last = await call('DELETE', `/viewer/docs/${SLUG}/pages/${second}`);
    expect(last.status).toBe(409);
    expect(IdAllocator).toBeDefined();
  });

  it('inspect: stored properties without bounds + root boardId', async () => {
    const { call } = setup();
    await call('POST', `/viewer/docs/${SLUG}/ops`, { ops: [{ op: 'add', parentId: null, node: { type: 'board', name: 'A', x: 0, y: 0, width: 10, height: 10, screen: 'landing' }, ref: 'a' }] });
    const docs = await call('GET', `/viewer/docs/${SLUG}`);
    const boardId = docs.json.data.doc.pages[0].children[0].id as string;
    await call('POST', '/sessions', { client: 'lakar-viewer' });
    const open = await call('POST', '/docs/open', { slug: SLUG });
    expect(open.json.data.rev).toBe(1);
    const r = await call('POST', '/inspect', { id: boardId, depth: 0 });
    expect(r.json.data).toMatchObject({ boardId, node: { id: boardId, name: 'A', childCount: 0 } });
    expect(r.json.data.node.bounds).toBeUndefined();
    expect((await call('POST', '/inspect', { id: 'nope' })).status).toBe(404);
  });

  it('presence + peers + share (only the token the guest holds)', async () => {
    const { call, sent } = setup();
    await call('PUT', `/viewer/rooms/${SLUG}/presence`, { presence: { cursor: { x: 1, y: 2 } } });
    expect(sent).toEqual([{ cursor: { x: 1, y: 2 } }]);
    const peers = await call('GET', `/viewer/rooms/${SLUG}/peers`);
    expect(peers.json.data).toMatchObject({ slug: SLUG, connected: true, self: 'p1' });
    const share = await call('GET', `/viewer/rooms/${SLUG}/share`);
    expect(share.json.data).toEqual({ slug: SLUG, server: 'wss://sync.lakar.dev', access: 'edit', editToken: 'abc123token' });
  });

  it('desktop-only features → NOT_SUPPORTED 501 pointing to the app', async () => {
    const { call } = setup();
    for (const [m, p] of [
      ['POST', '/execute'],
      ['POST', `/viewer/docs/${SLUG}/export`],
      ['POST', `/viewer/docs/${SLUG}/comments`],
      ['POST', '/viewer/assets'],
      ['GET', '/viewer/connections'],
    ] as const) {
      const r = await call(m, p, {});
      expect(r.status, p).toBe(501);
      expect(r.json.error.code).toBe('NOT_SUPPORTED');
      expect(r.json.error.hint).toMatch(/desktop app/);
    }
  });

  it('server commit errors are passed on as AD-11 (code + hint)', async () => {
    const { room, call } = setup();
    vi.spyOn(room, 'commitOps').mockRejectedValueOnce(new LakarError('CONFLICT', 'busy', { hint: 'try again', retryable: true }));
    const r = await call('POST', `/viewer/docs/${SLUG}/ops`, { ops: [{ op: 'renamePage', id: 'x', name: 'y' }] });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatchObject({ code: 'CONFLICT', message: 'busy', hint: 'try again', retryable: true });
  });

  it('non-API paths are passed to network fetch', async () => {
    const { backend } = setup();
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('font'));
    const r = await backend.fetch('/fonts/inter/x.woff2');
    expect(await r.text()).toBe('font');
    expect(spy).toHaveBeenCalledWith('/fonts/inter/x.woff2', undefined);
    spy.mockRestore();
  });

  it('emitPeers → `peers` event on the fake stream', async () => {
    const { backend, events } = setup();
    const ES = events.eventSource();
    const es = new ES('/viewer/events');
    const got: string[] = [];
    es.addEventListener('hello', () => got.push('hello'));
    es.addEventListener('peers', (ev) => got.push(JSON.parse(ev.data).peers.slug));
    await Promise.resolve();
    backend.emitPeers([], true);
    expect(got).toEqual(['hello', SLUG]);
    es.close();
    backend.emitPeers([], true);
    expect(got).toHaveLength(2);
  });
});
