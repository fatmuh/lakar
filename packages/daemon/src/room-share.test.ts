// Live collaboration share: `syncBase` (LAKAR_SYNC_URL / derived api.→sync.), `POST /viewer/rooms/create` (local doc →
// room on the sync server + edit join token) and `GET /viewer/rooms/:slug/share` (edit/view token by access). The fake sync
// server serves HTTP `/api/rooms` and WS `/room/:token` on one port, following the protocol mirrored by room-client.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer } from 'ws';
import { buildServer, loadConfig } from './index.js';
import { syncBase } from './room-share.js';

/** A busy machine needs more than the default second. */
const waitFor = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 10_000 });

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
/** This route does not render; buildServer still needs the port. */
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 0, height: 0, nodes: [], texts: [] }) } as never;

describe('syncBase', () => {
  it('uses LAKAR_SYNC_URL, maps ws to http, and can be turned off', () => {
    expect(syncBase({ LAKAR_SYNC_URL: 'https://sync.example.com/' })).toBe('https://sync.example.com');
    expect(syncBase({ LAKAR_SYNC_URL: 'wss://sync.example.com' })).toBe('https://sync.example.com');
    expect(syncBase({ LAKAR_SYNC_URL: 'off' })).toBeUndefined();
  });
  it('derives sync.<domain> from an api.<domain> cloud, and nothing otherwise', () => {
    expect(syncBase({})).toBe('https://sync.lakar.dev');
    expect(syncBase({ LAKAR_CLOUD_URL: 'https://api.example.org' })).toBe('https://sync.example.org');
    expect(syncBase({ LAKAR_CLOUD_URL: 'https://cloud.example.org' })).toBeUndefined();
    expect(syncBase({ LAKAR_CLOUD_URL: 'off' })).toBeUndefined();
  });
});

type Mock = {
  base: string;
  created: { auth: string | undefined; body: { title?: string; doc?: { schemaVersion?: number } } }[];
  meta: string[];
  /** `Authorization` header of every meta request. */
  metaAuth: (string | undefined)[];
  deleted: string[];
  /** Peer name (`?name=`) of every WS connection. */
  names: string[];
  closeBadToken: boolean;
  deleteStatus: number;
  close: () => Promise<void>;
};

/** Fake sync server: create returns edit/view tokens; meta only for Bearer `owner-key`; WS grants access by token. */
async function mockSync(): Promise<Mock> {
  const docs = new Map<string, unknown>();
  const created: Mock['created'] = [];
  const out = { meta: [] as string[], metaAuth: [] as (string | undefined)[], deleted: [] as string[], names: [] as string[], closeBadToken: false, deleteStatus: 200 };
  const read = (req: IncomingMessage) => new Promise<string>((r) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => r(s));
  });
  const server: Server = createServer(async (req, res) => {
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.method === 'POST' && req.url === '/api/rooms') {
      const body = JSON.parse(await read(req)) as Mock['created'][number]['body'];
      created.push({ auth: req.headers.authorization, body });
      if (!req.headers.authorization) return send(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'credentials required' } });
      docs.set('edit-tok-1234', body.doc);
      return send(200, { ok: true, data: { token: 'edit-tok-1234', viewToken: 'view-tok-5678', rev: 0 } });
    }
    const meta = /^\/api\/rooms\/([^/]+)$/.exec(req.url ?? '');
    if (req.method === 'GET' && meta) {
      out.meta.push(meta[1]!);
      out.metaAuth.push(req.headers.authorization);
      if (!req.headers.authorization) return send(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'credentials required' } });
      if (req.headers.authorization !== 'Bearer owner-key') return send(403, { ok: false, error: { code: 'FORBIDDEN', message: 'not the owner' } });
      return send(200, { ok: true, data: { token: meta[1], viewToken: 'view-tok-5678', title: 't' } });
    }
    if (req.method === 'DELETE' && meta) {
      out.deleted.push(meta[1]!);
      return send(out.deleteStatus, out.deleteStatus === 200 ? { ok: true, data: { archived: true } } : { ok: false, error: { code: 'EXEC_ERROR', message: 'archive failed' } });
    }
    send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'route' } });
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    const token = decodeURIComponent(/\/room\/([^?]+)/.exec(req.url ?? '')?.[1] ?? '');
    out.names.push(new URL(req.url ?? '/', 'http://x').searchParams.get('name') ?? '');
    if (out.closeBadToken) {
      ws.close(4001, 'bad token');
      return;
    }
    const doc = docs.get('edit-tok-1234');
    const access = token === 'view-tok-5678' ? 'view' : 'edit';
    ws.send(JSON.stringify({ type: 'welcome', peerId: 'me', rev: 0, doc, peers: [{ peerId: 'me', name: 'Me', kind: 'human', access }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  return {
    base: `http://127.0.0.1:${port}`,
    created,
    meta: out.meta,
    metaAuth: out.metaAuth,
    deleted: out.deleted,
    names: out.names,
    get closeBadToken() { return out.closeBadToken; },
    set closeBadToken(v: boolean) { out.closeBadToken = v; },
    get deleteStatus() { return out.deleteStatus; },
    set deleteStatus(v: number) { out.deleteStatus = v; },
    close: () =>
      new Promise((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => r());
      }),
  };
}

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-room-share-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const c of cleanup.splice(0)) await c();
});

async function setup(render: never = fakeRender) {
  const sync = await mockSync();
  vi.stubEnv('LAKAR_SYNC_URL', sync.base);
  const dataDir = await mkdtemp(join(root, 'data-'));
  const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render });
  cleanup.push(async () => {
    await app.close();
    await sync.close();
  });
  const created = await app.inject({ method: 'POST', url: '/viewer/docs', payload: { name: 'Team file' } });
  expect(created.statusCode, created.body).toBe(200);
  return { app, sync, dataDir, slug: created.json().data.slug as string };
}

/** Second daemon (another person) in its own dataDir; closed before the fake sync. */
async function peerDaemon() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  cleanup.unshift(() => app.close());
  return { app, dataDir };
}

describe('POST /viewer/rooms/create', () => {
  it('uploads the local document, joins the room with edit access and returns both links', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(r.statusCode, r.body).toBe(200);
    const data = r.json().data;
    expect(data).toMatchObject({ access: 'edit', editToken: 'edit-tok-1234', viewToken: 'view-tok-5678', server: t.sync.base.replace('http', 'ws') });
    expect(data.slug).toMatch(/^room-/);
    expect(t.sync.created).toHaveLength(1);
    expect(t.sync.created[0]).toMatchObject({ auth: 'Bearer admin-key', body: { title: 'Team file' } });
    expect(t.sync.created[0]!.body.doc?.schemaVersion).toBeTypeOf('number');
    const listed = await t.app.inject({ method: 'GET', url: '/viewer/docs' });
    expect(listed.json().data.docs.find((d: { slug: string }) => d.slug === data.slug)).toMatchObject({ remote: true, name: 'Team file' });
    // A new room's link can be requested right away (viewToken remembered without asking the server).
    const share = await t.app.inject({ method: 'GET', url: `/viewer/rooms/${data.slug}/share` });
    expect(share.json().data).toMatchObject({ access: 'edit', editToken: 'edit-tok-1234', viewToken: 'view-tok-5678' });
  });

  it('asks for sign-in when the sync server rejects missing credentials', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', '');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(r.statusCode).toBe(500);
    expect(r.json().error).toMatchObject({ code: 'EXPORT_FAILED' });
    expect(r.json().error.hint).toMatch(/sign in/i);
  });

  it('reports a missing sync server instead of calling anything', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_SYNC_URL', 'off');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(r.json().error).toMatchObject({ code: 'NOT_SUPPORTED' });
    expect(t.sync.created).toHaveLength(0);
  });

  it('rejects an unknown document', async () => {
    const t = await setup();
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: 'nope-file' } });
    expect(r.statusCode).toBe(404);
  });

  it('persists the created token before join, reuses it on retry, and cleans it after success', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    t.sync.closeBadToken = true;
    t.sync.deleteStatus = 500;
    const first = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(first.statusCode).not.toBe(200);
    expect(t.sync.created).toHaveLength(1);
    expect(t.sync.deleted).toEqual(['edit-tok-1234']);
    const state = JSON.parse(await readFile(join(t.dataDir, 'room-creates.json'), 'utf8')) as { pending: { token: string; viewToken?: string; slug: string }[] };
    expect(state.pending).toMatchObject([{ slug: t.slug, token: 'edit-tok-1234', viewToken: 'view-tok-5678' }]);

    t.sync.closeBadToken = false;
    const retry = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(retry.statusCode, retry.body).toBe(200);
    expect(retry.json().data).toMatchObject({ access: 'edit', editToken: 'edit-tok-1234', viewToken: 'view-tok-5678' });
    // Retry uses the pending token; no new rooms pile up on the server.
    expect(t.sync.created).toHaveLength(1);
    const after = JSON.parse(await readFile(join(t.dataDir, 'room-creates.json'), 'utf8')) as { pending: unknown[] };
    expect(after.pending).toEqual([]);
  });

  it('archives the empty room when join fails and the server allows cleanup', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    t.sync.closeBadToken = true;
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(r.statusCode).not.toBe(200);
    expect(t.sync.deleted).toEqual(['edit-tok-1234']);
    const after = JSON.parse(await readFile(join(t.dataDir, 'room-creates.json'), 'utf8')) as { pending: unknown[] };
    expect(after.pending).toEqual([]);
  });
});

describe('file moves to a room (no duplicate)', () => {
  it('archives the local copy so the file is listed once, as the room', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    expect(r.statusCode, r.body).toBe(200);
    const roomSlug = r.json().data.slug as string;
    const listed = (await t.app.inject({ method: 'GET', url: '/viewer/docs' })).json().data.docs as { slug: string; name: string }[];
    expect(listed.filter((d) => d.name === 'Team file').map((d) => d.slug)).toEqual([roomSlug]);
    const archived = (await t.app.inject({ method: 'GET', url: '/viewer/archive' })).json().data.docs as { slug: string }[];
    expect(archived.map((d) => d.slug)).toContain(t.slug);
  });

  it('remembers joined rooms across restarts and forgets the ones you leave', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const roomSlug = r.json().data.slug as string;
    const file = join(t.dataDir, 'rooms.json');
    await waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).rooms).toEqual([{ server: t.sync.base.replace('http', 'ws'), token: 'edit-tok-1234', title: 'Team file', viewToken: 'view-tok-5678' }]));
    // Second daemon on the same dataDir (restart): the room is rejoined without user action.
    const again = buildServer({ config: { ...baseConfig, port: 0, dataDir: t.dataDir }, render: fakeRender });
    cleanup.push(() => again.app.close());
    await waitFor(async () => {
      const docs = (await again.app.inject({ method: 'GET', url: '/viewer/docs' })).json().data.docs as { slug: string; remote?: boolean; name: string }[];
      expect(docs.find((d) => d.slug === roomSlug)).toMatchObject({ remote: true, name: 'Team file' });
    });
    const left = await again.app.inject({ method: 'POST', url: `/viewer/rooms/${roomSlug}/leave` });
    expect(left.statusCode, left.body).toBe(200);
    await waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).rooms).toEqual([]));
  });

  it('opens your own view link as the same file, also after a restart', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const r = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const roomSlug = r.json().data.slug as string;
    const ws = t.sync.base.replace('http', 'ws');
    const names = async (app: typeof t.app) => ((await app.inject({ method: 'GET', url: '/viewer/docs' })).json().data.docs as { slug: string; name: string }[]).filter((d) => d.name === 'Team file').map((d) => d.slug);
    for (const token of ['view-tok-5678', 'edit-tok-1234']) {
      const j = await t.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: ws, token, title: 'Team file' } });
      expect(j.statusCode, j.body).toBe(200);
      expect(j.json().data.slug).toBe(roomSlug);
    }
    expect(await names(t.app)).toEqual([roomSlug]);
    const file = join(t.dataDir, 'rooms.json');
    await waitFor(async () => expect(JSON.parse(await readFile(file, 'utf8')).rooms).toEqual([{ server: ws, token: 'edit-tok-1234', title: 'Team file', viewToken: 'view-tok-5678' }]));
    await t.app.close();
    // Restart: the view token is remembered too, so the view link still opens the same file.
    const again = buildServer({ config: { ...baseConfig, port: 0, dataDir: t.dataDir }, render: fakeRender });
    cleanup.push(() => again.app.close());
    await waitFor(async () => expect(await names(again.app)).toEqual([roomSlug]));
    const j = await again.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'view-tok-5678' } });
    expect(j.json().data.slug).toBe(roomSlug);
    expect(await names(again.app)).toEqual([roomSlug]);
  });

  it('forgets a saved room the server no longer accepts', async () => {
    const t = await setup();
    await writeFile(join(t.dataDir, 'rooms.json'), JSON.stringify({ version: 1, rooms: [{ server: t.sync.base.replace('http', 'ws'), token: 'gone-tok', title: 'Old' }] }));
    t.sync.closeBadToken = true;
    const again = buildServer({ config: { ...baseConfig, port: 0, dataDir: t.dataDir }, render: fakeRender });
    cleanup.push(() => again.app.close());
    await waitFor(async () => expect(JSON.parse(await readFile(join(t.dataDir, 'rooms.json'), 'utf8')).rooms).toEqual([]));
  });
});

describe('comment author from the app', () => {
  const comment = (app: Awaited<ReturnType<typeof setup>>['app'], slug: string) =>
    app.inject({ method: 'POST', url: `/viewer/docs/${slug}/comments/create`, payload: { text: 'Hello', x: 1, y: 2 } });

  it('writes under the signed-in account name so peers can tell authors apart', async () => {
    const t = await setup();
    await writeFile(join(t.dataDir, 'session.json'), JSON.stringify({ token: 's', user: { id: 'u1', email: 'dewi@example.com', name: 'Dewi' } }));
    const r = await comment(t.app, t.slug);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().data.thread.messages[0].author).toEqual({ kind: 'user', name: 'Dewi' });
    const threadId = r.json().data.thread.id as string;
    await writeFile(join(t.dataDir, 'session.json'), JSON.stringify({ token: 's', user: { id: 'u2', email: 'budi@example.com' } }));
    const reply = await t.app.inject({ method: 'POST', url: `/viewer/docs/${t.slug}/comments/reply`, payload: { threadId, text: 'Siap' } });
    expect(reply.json().data.message.author).toEqual({ kind: 'user', name: 'budi' });
  });

  it('keeps "You" when no one is signed in', async () => {
    const t = await setup();
    const r = await comment(t.app, t.slug);
    expect(r.json().data.thread.messages[0].author).toEqual({ kind: 'user', name: 'You' });
  });
});

describe('GET /viewer/rooms/:slug/share', () => {
  it('gives only the view link to a peer who joined with view access', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const peer = await peerDaemon();
    const joined = await peer.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'view-tok-5678' } });
    expect(joined.statusCode, joined.body).toBe(200);
    const share = await peer.app.inject({ method: 'GET', url: `/viewer/rooms/${joined.json().data.slug}/share` });
    expect(share.json().data).toEqual({ slug: joined.json().data.slug, server: t.sync.base.replace('http', 'ws'), access: 'view', viewToken: 'view-tok-5678' });
  });

  it('asks the server for the view link only as the owner; other editors share the edit link alone', async () => {
    const t = await setup();
    // An editor who came in through someone else's edit link: room meta rejected (403) → edit token only.
    vi.stubEnv('LAKAR_CLOUD_KEY', 'someone-else');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const other = buildServer({ config: { ...baseConfig, port: 0, dataDir: await mkdtemp(join(root, 'data-')) }, render: fakeRender }).app;
    cleanup.unshift(() => other.close());
    const joined = await other.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'edit-tok-1234' } });
    const slug = joined.json().data.slug as string;
    const share = await other.inject({ method: 'GET', url: `/viewer/rooms/${slug}/share` });
    expect(share.json().data).toEqual({ slug, server: t.sync.base.replace('http', 'ws'), access: 'edit', editToken: 'edit-tok-1234' });
    // The owner (Bearer owner-key) gets viewToken from room meta.
    vi.stubEnv('LAKAR_CLOUD_KEY', 'owner-key');
    const owner = await other.inject({ method: 'GET', url: `/viewer/rooms/${slug}/share` });
    expect(owner.json().data).toMatchObject({ editToken: 'edit-tok-1234', viewToken: 'view-tok-5678' });
  });

  it('never sends account credentials to the server of someone else’s link, nor ends the session on its 401', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const wrong = await mockSync();
    cleanup.unshift(() => wrong.close());
    const dataDir = await mkdtemp(join(root, 'data-'));
    await writeFile(join(dataDir, 'session.json'), JSON.stringify({ token: 'owner-key', user: { id: 'u-1', email: 'ana@example.com' } }));
    const other = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender }).app;
    cleanup.unshift(() => other.close());
    const joined = await other.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'edit-tok-1234' } });
    expect(joined.statusCode, joined.body).toBe(200);
    // Daemon config points to another host after join: room metadata must still be read from its original server.
    vi.stubEnv('LAKAR_SYNC_URL', wrong.base);
    const slug = joined.json().data.slug as string;
    const share = await other.inject({ method: 'GET', url: `/viewer/rooms/${slug}/share` });
    expect(share.statusCode, share.body).toBe(200);
    expect(share.json().data).toMatchObject({ server: t.sync.base.replace('http', 'ws'), editToken: 'edit-tok-1234' });
    expect(share.json().data.viewToken).toBeUndefined();
    expect(t.sync.metaAuth).toEqual([undefined]);
    expect(JSON.parse(await readFile(join(dataDir, 'session.json'), 'utf8')).token).toBe('owner-key');
    expect(wrong.meta).toEqual([]);
  });

  it('404s for a slug that is not a joined room', async () => {
    const t = await setup();
    const r = await t.app.inject({ method: 'GET', url: `/viewer/rooms/${t.slug}/share` });
    expect(r.statusCode).toBe(404);
  });
});

describe('POST /viewer/rooms/join (invite link)', () => {
  it('uses the file name from the invite link as the room title', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const peer = await peerDaemon();
    const joined = await peer.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'view-tok-5678', title: ' Shady Coffee ' } });
    expect(joined.statusCode, joined.body).toBe(200);
    expect(joined.json().data.name).toBe('Shady Coffee');
    const listed = await peer.app.inject({ method: 'GET', url: '/viewer/docs' });
    expect(listed.json().data.docs.find((d: { slug: string }) => d.slug === joined.json().data.slug)).toMatchObject({ remote: true, name: 'Shady Coffee' });
  });

  it('joins under the signed-in account name when no name is sent', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const peer = await peerDaemon();
    await writeFile(join(peer.dataDir, 'session.json'), JSON.stringify({ token: 's', user: { id: 'u1', email: 'dewi@example.com', name: 'Dewi' } }));
    const joined = await peer.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'view-tok-5678' } });
    expect(joined.statusCode, joined.body).toBe(200);
    expect(t.sync.names.at(-1)).toBe('Dewi');
  });

  it('falls back to the email name, and keeps an explicit name', async () => {
    const t = await setup();
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const peer = await peerDaemon();
    await writeFile(join(peer.dataDir, 'session.json'), JSON.stringify({ token: 's', user: { id: 'u1', email: 'dewi@example.com' } }));
    await peer.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'view-tok-5678' } });
    expect(t.sync.names.at(-1)).toBe('dewi');
    await peer.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: t.sync.base, token: 'edit-tok-1234-x', name: 'Explicit' } });
    expect(t.sync.names.at(-1)).toBe('Explicit');
  });
});

describe('share snapshot for a room file', () => {
  const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const pngRender = {
    screenshot: async () => new Uint8Array(PNG_1x1),
    measure: async (doc: { pages: { children: { id: string; width: number; height: number }[] }[] }, boardId: string) => {
      const b = doc.pages.flatMap((p) => p.children).find((x) => x.id === boardId)!;
      return { width: b.width, height: b.height, nodes: [], texts: [] };
    },
  } as never;

  it('renders the room replica instead of failing with NOT_FOUND', async () => {
    const t = await setup(pngRender);
    vi.stubEnv('LAKAR_CLOUD_KEY', 'admin-key');
    const created = await t.app.inject({ method: 'POST', url: '/viewer/rooms/create', payload: { slug: t.slug } });
    const roomSlug = created.json().data.slug as string;
    vi.stubEnv('LAKAR_CLOUD_URL', 'https://api.example');
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith('https://api.example')) return realFetch(url, init);
      sent.push(init?.body as string);
      return new Response(JSON.stringify({ ok: true, data: { token: 'tok_s', url: 'https://share.example/s/tok_s' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      const r = await t.app.inject({ method: 'POST', url: `/viewer/docs/${roomSlug}/share`, payload: {} });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data).toMatchObject({ token: 'tok_s', boards: 1 });
      expect(JSON.parse(sent[0]!).slug).toBe(roomSlug);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
