// Teams (spec-teams) on the lakard side: `/viewer/teams*` proxy, session only to the configured sync server, team files
// opened and closed following account access, and moving local files to a team. Fake sync server: REST + WS on one port.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { buildServer, loadConfig } from './index.js';
import { teamAuthorization } from './teams.js';
import { SessionStore } from './session.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 0, height: 0, nodes: [], texts: [] }) } as never;
const USER = { id: 'u-1', email: 'ana@example.com', name: 'Ana' };
const SESSION = 'sess-ana';
const TEAM = { id: 't1', name: 'Acme', role: 'editor', members: 2, files: 1, createdAt: '2027-01-01T00:00:00.000Z' };

type File = { id: string; title: string; rev: number; createdAt: string; updatedAt: string; createdBy: string; canDelete: boolean };
type Mock = {
  base: string;
  calls: { method: string; url: string; auth: string | undefined; body: unknown }[];
  wsAuth: (string | undefined)[];
  files: Map<string, File>;
  docs: Map<string, unknown>;
  /** Answer every REST call with this status (matching code). */
  reject: { status: number; code: string } | undefined;
  access: 'edit' | 'view' | 'none';
  /** Run once before the next welcome is sent. */
  beforeWelcome: (() => Promise<void>) | undefined;
  kick: (code: number) => void;
  close: () => Promise<void>;
};

async function mockSync(): Promise<Mock> {
  const sockets = new Set<WebSocket>();
  const m: Omit<Mock, 'base' | 'kick' | 'close'> = { calls: [], wsAuth: [], files: new Map(), docs: new Map(), reject: undefined, access: 'edit', beforeWelcome: undefined };
  let nextId = 0;
  const read = (req: IncomingMessage) =>
    new Promise<string>((r) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => r(s));
    });
  const server: Server = createServer(async (req, res) => {
    const text = await read(req);
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    const url = req.url ?? '';
    m.calls.push({ method: req.method ?? '', url, auth: req.headers.authorization, body });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const ok = (data: unknown) => send(200, { ok: true, data });
    if (m.reject) return send(m.reject.status, { ok: false, error: { code: m.reject.code, message: 'no' } });
    if (req.headers.authorization !== `Bearer ${SESSION}`) return send(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'sign in' } });
    if (req.method === 'GET' && url === '/api/teams') return ok({ teams: [TEAM] });
    if (req.method === 'GET' && url === '/api/teams/t1') return ok({ team: TEAM, members: [], files: [...m.files.values()] });
    if (req.method === 'POST' && url === '/api/teams/t1/files') {
      const id = `teamfile${++nextId}`;
      const file: File = { id, title: String(body?.title), rev: 0, createdAt: TEAM.createdAt, updatedAt: TEAM.createdAt, createdBy: USER.id, canDelete: true };
      m.files.set(id, file);
      m.docs.set(id, body?.doc);
      return ok({ file });
    }
    const f = /^\/api\/teams\/t1\/files\/([^/]+)$/.exec(url);
    if (f && req.method === 'DELETE') {
      m.files.delete(f[1]!);
      return ok({ id: f[1] });
    }
    if (f && req.method === 'PATCH') {
      const file = { ...m.files.get(f[1]!)!, title: String(body?.title) };
      m.files.set(file.id, file);
      return ok({ file });
    }
    if (req.method === 'POST' && url === '/api/teams/t1/leave') return ok({ id: 't1' });
    if (req.method === 'POST' && url === '/api/team-invites/preview') return ok({ team: { id: 't1', name: 'Acme' }, role: 'editor', members: 2, joined: false });
    return send(404, { ok: false, error: { code: 'NOT_FOUND', message: 'route' } });
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', async (ws, req) => {
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
    m.wsAuth.push(req.headers.authorization);
    const token = decodeURIComponent(/\/room\/([^?]+)/.exec(req.url ?? '')?.[1] ?? '');
    const doc = m.docs.get(token);
    if (!doc || m.access === 'none' || req.headers.authorization !== `Bearer ${SESSION}`) return ws.close(4001, 'bad token');
    const hook = m.beforeWelcome;
    m.beforeWelcome = undefined;
    await hook?.();
    ws.send(JSON.stringify({ type: 'welcome', peerId: 'me', rev: 0, doc, peers: [{ peerId: 'me', name: 'Ana', kind: 'human', access: m.access }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  return Object.assign(m, {
    base: `http://127.0.0.1:${port}`,
    kick: (code: number) => {
      for (const ws of sockets) ws.close(code);
    },
    close: () =>
      new Promise<void>((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => r());
      }),
  });
}

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-teams-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
  vi.unstubAllEnvs();
});

async function setup({ signedIn = true }: { signedIn?: boolean } = {}) {
  const sync = await mockSync();
  vi.stubEnv('LAKAR_SYNC_URL', sync.base);
  vi.stubEnv('LAKAR_CLOUD_URL', 'off');
  const dataDir = await mkdtemp(join(root, 'data-'));
  if (signedIn) await writeFile(join(dataDir, 'session.json'), JSON.stringify({ token: SESSION, user: USER }));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const { app } = daemon;
  cleanup.push(async () => {
    await app.close();
    await daemon.rooms.close();
    await sync.close();
  });
  const created = await app.inject({ method: 'POST', url: '/viewer/docs', payload: { name: 'Team Landing' } });
  const slug = created.json().data.slug as string;
  const docs = async () => (await app.inject('/viewer/docs')).json().data.docs as { slug: string; name?: string; team?: unknown }[];
  const move = async () => {
    const r = await app.inject({ method: 'POST', url: '/viewer/teams/t1/files', payload: { slug } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slug as string;
  };
  return { ...daemon, app, sync, dataDir, slug, docs, move };
}

describe('GET /viewer/teams', () => {
  it('lists teams with the account session', async () => {
    const { app, sync } = await setup();
    const r = await app.inject('/viewer/teams');
    expect(r.json().data).toEqual({ available: true, signedIn: true, server: sync.base, teams: [TEAM] });
    expect(sync.calls.at(-1)!.auth).toBe(`Bearer ${SESSION}`);
    expect(r.body).not.toContain(SESSION);
  });
  it('asks for sign-in when there is no session', async () => {
    const { app } = await setup({ signedIn: false });
    expect((await app.inject('/viewer/teams')).json().data).toMatchObject({ available: true, signedIn: false, teams: [] });
  });
  it.each([
    [404, 'NOT_FOUND'],
    [501, 'NOT_SUPPORTED'],
    [403, 'FORBIDDEN'],
  ])('hides teams when the sync server answers %i', async (status, code) => {
    const { app, sync } = await setup();
    sync.reject = { status, code };
    const r = await app.inject('/viewer/teams');
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toEqual({ available: false, signedIn: false, teams: [] });
  });
  it('is unavailable without a sync server', async () => {
    const { app } = await setup();
    vi.stubEnv('LAKAR_SYNC_URL', 'off');
    expect((await app.inject('/viewer/teams')).json().data.available).toBe(false);
  });
});

describe('team routes', () => {
  it('relays the status and code of the sync server', async () => {
    const { app, sync } = await setup();
    sync.reject = { status: 403, code: 'QUOTA_EXCEEDED' };
    const r = await app.inject({ method: 'POST', url: '/viewer/teams', payload: { name: 'Two' } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('QUOTA_EXCEEDED');
  });
  it('keeps ids inside their path segment', async () => {
    const { app, sync } = await setup();
    await app.inject({ method: 'DELETE', url: '/viewer/teams/t1/members/..%2F..%2F..%2Frooms%2Fx' });
    expect(sync.calls.at(-1)!.url).toBe('/api/teams/t1/members/..%2F..%2F..%2Frooms%2Fx');
  });
  it('refuses an invite from another sync server without calling anyone', async () => {
    const { app, sync } = await setup();
    const before = sync.calls.length;
    const bad = await app.inject({ method: 'POST', url: '/viewer/team-invites/preview', payload: { token: 'abc', server: 'https://sync.other.dev' } });
    expect(bad.statusCode).toBe(409);
    expect(sync.calls.length).toBe(before);
    const good = await app.inject({ method: 'POST', url: '/viewer/team-invites/preview', payload: { token: 'abc', server: sync.base.replace('http', 'ws') } });
    expect(good.json().data.team.name).toBe('Acme');
    expect(sync.calls.at(-1)!.body).toEqual({ token: 'abc' });
  });
});

describe('team files', { timeout: 20_000 }, () => {
  it('moves a local file to the team and archives the local copy', async () => {
    const { app, sync, slug, docs, move, dataDir, rooms } = await setup();
    const roomSlug = await move();
    expect(sync.wsAuth).toEqual([`Bearer ${SESSION}`]);
    const list = await docs();
    expect(list.map((d) => d.slug)).toEqual([roomSlug]);
    expect(list[0]).toMatchObject({ name: 'Team Landing', team: { id: 't1', name: 'Acme' } });
    expect((await app.inject('/viewer/archive')).json().data.docs.map((d: { slug: string }) => d.slug)).toContain(slug);
    const detail = (await app.inject('/viewer/teams/t1')).json().data;
    expect(detail.files[0]).toMatchObject({ id: 'teamfile1', slug: roomSlug });
    await rooms.close(); // wait for the rooms.json write to finish
    const saved = JSON.parse(await readFile(join(dataDir, 'rooms.json'), 'utf8'));
    expect(saved.rooms[0].team).toEqual({ id: 't1', name: 'Acme', userId: USER.id });
  });
  it('keeps the local file when the team file cannot be opened', async () => {
    const { app, sync, slug, docs } = await setup();
    sync.access = 'none';
    const r = await app.inject({ method: 'POST', url: '/viewer/teams/t1/files', payload: { slug } });
    expect(r.statusCode).toBe(403);
    expect((await docs()).map((d) => d.slug)).toEqual([slug]);
    expect(sync.files.size).toBe(0);
  });
  it('opens a team file, reuses it, and never hands out its token as a share link', async () => {
    const { app, sync, move } = await setup();
    const roomSlug = await move();
    const open = () => app.inject({ method: 'POST', url: '/viewer/teams/t1/files/teamfile1/open', payload: {} });
    expect((await open()).json().data.slug).toBe(roomSlug);
    expect(sync.wsAuth).toHaveLength(1);
    await app.inject({ method: 'POST', url: `/viewer/rooms/${roomSlug}/leave` });
    expect((await open()).json().data.slug).toBe(roomSlug);
    const share = (await app.inject(`/viewer/rooms/${roomSlug}/share`)).json().data;
    expect(share.team).toEqual({ id: 't1', name: 'Acme' });
    expect(share.editToken ?? share.viewToken).toBeUndefined();
    expect((await app.inject({ method: 'POST', url: '/viewer/teams/t1/files/nope/open', payload: {} })).statusCode).toBe(404);
  });
  it('uploads again when the file is edited while it is being moved, so no edit is lost', async () => {
    const { app, sync, slug, docs } = await setup();
    const sid = (await app.inject({ method: 'POST', url: '/sessions', payload: { client: 'claude-code' } })).json().data.sessionId as string;
    const agent = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: { 'x-lakar-session': sid } });
    await agent('/docs/open', { slug });
    sync.beforeWelcome = async () => {
      const r = await agent('/execute', { code: "add(null,{type:'board',name:'Late edit',x:2000,y:0,width:390,height:844,screen:'mobile'})", description: 'edit while moving' });
      expect(r.statusCode, r.body).toBe(200);
    };
    const r = await app.inject({ method: 'POST', url: '/viewer/teams/t1/files', payload: { slug } });
    expect(r.statusCode, r.body).toBe(200);
    expect([...sync.files.keys()]).toEqual(['teamfile2']);
    expect(JSON.stringify(sync.docs.get('teamfile2'))).toContain('Late edit');
    expect((await docs()).map((d) => d.slug)).toEqual([r.json().data.slug]);
  });
  it('does not keep a file that finishes opening after sign-out', async () => {
    const { app, activity, sync, dataDir, docs } = await setup();
    await app.inject({ method: 'POST', url: '/viewer/teams/t1/files', payload: { slug: 'team-landing' } });
    await app.inject({ method: 'POST', url: `/viewer/rooms/${(await docs())[0]!.slug}/leave` });
    sync.beforeWelcome = async () => {
      await rm(join(dataDir, 'session.json'));
      activity.auth({ signedIn: false, reason: 'signed-out' } as never);
    };
    const r = await app.inject({ method: 'POST', url: '/viewer/teams/t1/files/teamfile1/open', payload: {} });
    expect(r.statusCode, r.body).toBe(403);
    expect(await docs()).toEqual([]);
  });
  it('refuses a public snapshot link for a team file', async () => {
    const { app, move } = await setup();
    const r = await app.inject({ method: 'POST', url: `/viewer/docs/${await move()}/share`, payload: {} });
    expect(r.json().error.code).toBe('NOT_SUPPORTED');
  });
  it('keeps rooms that are still connecting when the daemon stops during start', async () => {
    const { app, dataDir, move, rooms } = await setup();
    const roomSlug = await move();
    await app.close();
    await rooms.close();
    const silent = createTcpServer(() => {});
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', () => r()));
    const file = join(dataDir, 'rooms.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { rooms: { token: string }[] };
    const personal = { server: `ws://127.0.0.1:${(silent.address() as { port: number }).port}`, token: 'personal-token', title: 'Mine' };
    await writeFile(file, JSON.stringify({ ...saved, rooms: [...saved.rooms, personal] }));
    const again = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
    await vi.waitFor(() => expect(again.rooms.has(roomSlug)).toBe(true), { timeout: 12_000 });
    await again.app.close();
    await again.rooms.close();
    silent.close();
    expect((JSON.parse(await readFile(file, 'utf8')) as typeof saved).rooms.map((r) => r.token).sort()).toEqual(['personal-token', 'teamfile1']);
  });
  it('picks up a rename made by someone else', async () => {
    const { app, sync, docs, move } = await setup();
    await move();
    sync.files.get('teamfile1')!.title = 'Renamed';
    await app.inject('/viewer/teams/t1');
    expect((await docs())[0]!.name).toBe('Renamed');
  });
  it('switches to view access when the role changes, and drops the file when access is removed', async () => {
    const { app, sync, docs, move, rooms } = await setup();
    const roomSlug = await move();
    sync.access = 'view';
    sync.kick(4002);
    await vi.waitFor(() => expect(rooms.get(roomSlug)?.client.access).toBe('view'), { timeout: 12_000 });
    sync.access = 'none';
    sync.kick(4002);
    await vi.waitFor(async () => expect(await docs()).toEqual([]), { timeout: 12_000 });
    expect((await app.inject(`/viewer/docs/${roomSlug}`)).statusCode).toBe(404);
  });
  it('closes team files on sign-out and when another account signs in, but not for the same account', async () => {
    const { activity, docs, move } = await setup();
    await move();
    activity.auth({ signedIn: true, user: USER });
    expect(await docs()).toHaveLength(1);
    activity.auth({ signedIn: true, user: { id: 'u-2', email: 'b@example.com' } });
    expect(await docs()).toEqual([]);
  });
  it('rejoins after a restart only for the same account', async () => {
    const { app, sync, dataDir, move, rooms } = await setup();
    const roomSlug = await move();
    await app.close();
    // Same as the daemon `close()`: wait for the rooms.json write to finish before the next start reads it.
    await rooms.close();
    const again = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
    await vi.waitFor(() => expect(again.rooms.has(roomSlug)).toBe(true), { timeout: 12_000 });
    await again.app.close();
    await again.rooms.close();
    await writeFile(join(dataDir, 'session.json'), JSON.stringify({ token: 'sess-other', user: { id: 'u-2', email: 'b@example.com' } }));
    const before = sync.wsAuth.length;
    const other = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
    await vi.waitFor(async () => expect(JSON.parse(await readFile(join(dataDir, 'rooms.json'), 'utf8')).rooms).toEqual([]), { timeout: 12_000 });
    expect(sync.wsAuth.length).toBe(before);
    await other.app.close();
    await other.rooms.close();
  });
});

describe('teamAuthorization', () => {
  it('gives the session only to the configured sync server, never the admin key', async () => {
    const dir = await mkdtemp(join(root, 'auth-'));
    const store = new SessionStore(dir);
    const env = { LAKAR_SYNC_URL: 'https://sync.example.com', LAKAR_CLOUD_KEY: 'admin' };
    expect(await teamAuthorization('wss://sync.example.com', store, env)).toBeUndefined();
    await store.save({ token: SESSION, user: USER });
    expect(await teamAuthorization('wss://sync.example.com', store, env)).toBe(`Bearer ${SESSION}`);
    expect(await teamAuthorization('wss://evil.example.com', store, env)).toBeUndefined();
  });
});
