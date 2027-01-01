// Gambar file bersama (spec-room-assets): dua lakard sungguhan (Ana punya gambarnya, Bob tidak) di satu sync server
// tiruan yang menyimpan gambar per token dan menyiarkan ops. Kontrak server aslinya diuji di lakar-cloud.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createDocument } from '@lakar/core';
import type { LakarDocument } from '@lakar/schema';
import { solidPng, writeAsset, writeAssetMeta } from './assets.js';
import type { RoomAssetsChange } from './events.js';
import { assetRefs, buildServer, loadConfig } from './index.js';
import { RoomAssets, type RoomAssetsOptions } from './room-assets.js';
import type { RoomEntry } from './rooms.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 0, height: 0, nodes: [], texts: [] }) } as never;
const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const PNG = solidPng(8, 8, [10, 20, 30]);
const PNG2 = solidPng(8, 8, [40, 50, 60]);
const ID = sha(PNG);
const ID2 = sha(PNG2);
const fill = (assetId: string) => [{ type: 'image', assetId, fit: 'cover' }];

const docWith = (...ids: string[]): LakarDocument => {
  const doc = createDocument();
  doc.pages[0]!.children.push({
    type: 'board', id: 'board001', name: 'B', x: 0, y: 0, width: 390, height: 844, screen: 'app',
    children: [
      { type: 'rect', id: 'plain001', name: 'Plain', position: 'absolute', x: 0, y: 200, width: 100, height: 100 },
      ...ids.map((id, i) => ({ type: 'rect', id: `image00${i}`, name: 'Image', position: 'absolute', x: 0, y: 0, width: 100, height: 100, fills: fill(id) })),
    ],
  } as never);
  return doc;
};

type Asset = { bytes: Buffer } | { remote: Record<string, unknown> };
async function mockSync(doc: LakarDocument) {
  const sockets = new Map<WebSocket, string>();
  const m = {
    assets: new Map<string, Asset>(),
    log: [] as string[],
    auth: [] as (string | undefined)[],
    /** Jawab PUT dengan ini. */
    putReply: undefined as { status: number; code: string } | undefined,
    /** false = server lama tanpa route gambar. */
    routes: true,
    putGate: undefined as Promise<void> | undefined,
    tamper: false,
    getGate: undefined as Promise<void> | undefined,
    /** Ganti `size` di daftar. */
    size: undefined as number | undefined,
  };
  let rev = doc.rev;
  let peer = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const json = (status: number, payload: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
    const hit = /^\/api\/rooms\/([^/]+)\/assets(?:\/([^/]+))?$/.exec(req.url ?? '');
    m.log.push(`${req.method} ${hit?.[2] ? hit[2].slice(0, 6) : 'list'}`);
    m.auth.push(req.headers.authorization);
    if (!hit || !m.routes) return json(404, { ok: false, error: { code: 'NOT_FOUND', message: 'route' } });
    const id = hit[2];
    if (req.method === 'PUT') {
      await m.putGate;
      if (m.putReply) return json(m.putReply.status, { ok: false, error: { code: m.putReply.code, message: 'no' } });
      m.assets.set(id!, req.headers['content-type'] === 'application/json' ? (JSON.parse(body.toString()) as { remote: Record<string, unknown> }) : { bytes: body });
      return json(200, { ok: true, data: { id } });
    }
    if (!id) return json(200, { ok: true, data: { assets: [...m.assets].map(([k, a]) => ('remote' in a ? { id: k, remote: a.remote } : { id: k, mime: 'image/png', size: m.size ?? a.bytes.length })) } });
    const a = m.assets.get(id);
    if (!a || 'remote' in a) return json(404, { ok: false, error: { code: 'NOT_FOUND', message: 'x' } });
    await m.getGate;
    return res.writeHead(200, { 'content-type': 'image/png' }).end(m.tamper ? PNG2 : a.bytes);
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    const id = `p${++peer}`;
    sockets.set(ws, id);
    ws.on('close', () => sockets.delete(ws));
    const access = req.url?.includes('/room/view') ? 'view' : 'edit';
    ws.send(JSON.stringify({ type: 'welcome', peerId: id, rev, doc: { ...doc, rev }, peers: [{ peerId: id, name: id, kind: 'human', access }] }));
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { type: string; ops: unknown[] };
      if (msg.type !== 'ops') return;
      m.log.push('ops');
      rev++;
      const at = { seed: `s${rev}`, at: '2027-01-01T00:00:00.000Z' };
      ws.send(JSON.stringify({ type: 'ack', rev, refs: {}, created: [], ...at }));
      for (const other of sockets.keys()) if (other !== ws) other.send(JSON.stringify({ type: 'ops', rev, ops: msg.ops, ...at, from: { peerId: id, name: id, kind: 'human' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as { port: number };
  cleanup.push(async () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
  });
  return Object.assign(m, { base: `http://127.0.0.1:${port}`, kick: () => [...sockets.keys()].forEach((ws) => ws.close(1012)) });
}
type Mock = Awaited<ReturnType<typeof mockSync>>;

let root: string;
const cleanup: (() => Promise<void>)[] = [];
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-room-assets-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function lakard(images: Buffer[] = []) {
  vi.stubEnv('LAKAR_CLOUD_URL', 'off');
  const dataDir = await mkdtemp(join(root, 'data-'));
  for (const b of images) await writeAsset(dataDir, b);
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const { app } = daemon;
  const events: RoomAssetsChange[] = [];
  daemon.activity.subscribeAll((e) => void (e.type === 'assets' && events.push(e.assets)));
  cleanup.push(async () => {
    await app.close();
    await daemon.rooms.close();
  });
  return {
    daemon,
    dataDir,
    events,
    join: async (m: Mock, token = 'editroom'): Promise<string> => {
      const r = await app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: m.base, token } });
      expect(r.statusCode, r.body).toBe(200);
      return r.json().data.slug as string;
    },
    setFill: (slug: string, id: string) => app.inject({ method: 'POST', url: `/viewer/docs/${slug}/ops`, payload: { ops: [{ op: 'update', id: 'plain001', patch: { fills: fill(id) } }], description: 'Set image' } }),
    image: (id: string) => app.inject(`/assets/${id}`),
    has: (id: string) => existsSync(join(dataDir, 'assets', id)),
  };
}
const soon = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 8000, interval: 25 });

describe('gambar antar perangkat', () => {
  it('gambar file yang sudah ada diunggah pemiliknya; rekan mengunduhnya ke disk dan menyajikannya', async () => {
    const m = await mockSync(docWith(ID));
    const ana = await lakard([PNG]);
    await ana.join(m);
    await soon(() => expect(m.assets.has(ID)).toBe(true));
    const bob = await lakard();
    await bob.join(m);
    const got = await bob.image(ID);
    expect([got.statusCode, got.headers['content-type']]).toEqual([200, 'image/png']);
    expect(got.rawPayload.equals(PNG)).toBe(true);
    expect(bob.has(ID)).toBe(true);
  });

  it('tanpa diminta pun gambar terunduh, jadi salinan lokal tetap utuh sesudah file ditutup', async () => {
    const m = await mockSync(docWith(ID));
    m.assets.set(ID, { bytes: PNG });
    const bob = await lakard();
    await bob.join(m, 'viewroom');
    await soon(() => expect(bob.has(ID)).toBe(true));
  });

  it('gambar baru terunggah SEBELUM edit-nya dikirim, sekali saja', async () => {
    const m = await mockSync(docWith());
    const [ana, bob] = [await lakard([PNG]), await lakard()];
    const slug = await ana.join(m);
    await bob.join(m);
    expect((await ana.setFill(slug, ID)).statusCode).toBe(200);
    expect(m.log.filter((l) => l.startsWith('PUT') || l === 'ops')).toEqual([`PUT ${ID.slice(0, 6)}`, 'ops']);
    await soon(async () => expect((await bob.image(ID)).statusCode).toBe(200));
    expect((await ana.setFill(slug, ID)).statusCode).toBe(200);
    expect(m.log.filter((l) => l.startsWith('PUT'))).toHaveLength(1);
  });

  it('edit rekan selama menunggu unggahan tidak menggagalkan edit kita', async () => {
    const m = await mockSync(docWith());
    const [ana, bob] = [await lakard([PNG]), await lakard()];
    const [a, b] = [await ana.join(m), await bob.join(m)];
    let open = () => {};
    m.putGate = new Promise<void>((r) => (open = r));
    const pending = ana.setFill(a, ID);
    await soon(() => expect(m.log).toContain(`PUT ${ID.slice(0, 6)}`));
    for (const x of [10, 20]) expect((await bob.daemon.app.inject({ method: 'POST', url: `/viewer/docs/${b}/ops`, payload: { ops: [{ op: 'update', id: 'plain001', patch: { x } }], description: 'Move' } })).statusCode).toBe(200);
    await soon(() => expect(ana.daemon.rooms.doc(a)?.rev).toBe(2));
    open();
    const r = await pending;
    expect(r.statusCode, r.body).toBe(200);
    expect(ana.daemon.rooms.doc(a)?.rev).toBe(3);
  });

  it('belum ada di server saat diminta → dicoba lagi dan viewer dikabari begitu tiba', async () => {
    const m = await mockSync(docWith(ID));
    const bob = await lakard();
    const slug = await bob.join(m);
    expect((await bob.image(ID)).statusCode).toBe(404);
    m.assets.set(ID, { bytes: PNG });
    await soon(() => expect(bob.events).toEqual([{ slug, arrived: [ID] }]));
    expect((await bob.image(ID)).statusCode).toBe(200);
  });

  it('foto Unsplash: yang berpindah metadatanya, bukan bytenya', async () => {
    const ref = 'unsplash:abcDEF12345';
    const id = sha(ref);
    const m = await mockSync(docWith(id));
    const ana = await lakard();
    const url = 'https://images.unsplash.com/photo-1?ixid=x';
    await writeAssetMeta(ana.dataDir, id, {
      ref, provider: 'unsplash', sourcePageUrl: 'https://unsplash.com/p', downloadUrl: url, creator: 'Ada', license: 'Unsplash License', attribution: 'Ada', width: 10, height: 10, bytes: 0, mime: 'image/jpeg',
      importedAt: '2027-01-01T00:00:00.000Z', remote: { provider: 'unsplash', url, downloadLocation: 'https://api.unsplash.com/d' },
    });
    await ana.join(m);
    await soon(() => expect(m.assets.get(id)).toMatchObject({ remote: { ref, url } }));
    const bob = await lakard();
    await bob.join(m);
    await soon(async () => expect(JSON.parse(await readFile(join(bob.dataDir, 'assets', 'meta', `${id}.json`), 'utf8'))).toMatchObject({ ref, remote: { url } }));
    expect(bob.has(id)).toBe(false);
  });
});

describe('batas', () => {
  it('dokumen dengan skema lain: gabung langsung ditolak dengan alasannya, tanpa menunggu batas waktu', async () => {
    const m = await mockSync({ ...docWith(), schemaVersion: 1 } as never);
    const bob = await lakard();
    const t0 = Date.now();
    const r = await bob.daemon.app.inject({ method: 'POST', url: '/viewer/rooms/join', payload: { server: m.base, token: 'editroom' } });
    expect(r.json().error.code).toBe('VERSION_MISMATCH');
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it('kuota penuh: edit tetap masuk, pemilik dikabari, tidak diulang walau tersambung lagi, lalu dicoba sesudah jeda', async () => {
    const m = await mockSync(docWith(ID));
    m.putReply = { status: 403, code: 'QUOTA_EXCEEDED' };
    const ana = await lakard([PNG]);
    const slug = await ana.join(m);
    expect((await ana.setFill(slug, ID)).statusCode).toBe(200);
    await soon(() => expect(ana.events).toEqual([{ slug, unshared: { count: 1, reason: 'quota' } }]));
    expect((await ana.daemon.app.inject(`/viewer/rooms/${slug}/peers`)).json().data.unshared).toEqual({ count: 1, reason: 'quota' });
    await new Promise((r) => setTimeout(r, 500));
    expect(m.log.filter((l) => l.startsWith('PUT'))).toHaveLength(1);
    m.putReply = undefined;
    m.kick();
    await soon(() => expect(m.log.filter((l) => l === 'GET list').length).toBeGreaterThanOrEqual(1));
    await soon(() => expect(ana.daemon.rooms.doc(slug)).toBeDefined());
    await new Promise((r) => setTimeout(r, 1500));
    expect(m.log.filter((l) => l.startsWith('PUT'))).toHaveLength(1);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 11 * 60_000);
    expect((await ana.daemon.app.inject({ method: 'POST', url: `/viewer/docs/${slug}/ops`, payload: { ops: [{ op: 'update', id: 'plain001', patch: { x: 5 } }], description: 'Move' } })).statusCode).toBe(200);
    await soon(() => expect(m.assets.has(ID)).toBe(true));
    await soon(() => expect(ana.events.at(-1)).toMatchObject({ slug, unshared: { count: 0 } }));
  });

  it('gambar yang gagal lalu tidak dipakai lagi tidak dihitung', async () => {
    const m = await mockSync(docWith());
    m.putReply = { status: 400, code: 'INVALID_ASSET' };
    const ana = await lakard([PNG]);
    const slug = await ana.join(m);
    await ana.setFill(slug, ID);
    await soon(() => expect(ana.events).toEqual([{ slug, unshared: { count: 1, reason: 'rejected' } }]));
    await ana.daemon.app.inject({ method: 'POST', url: `/viewer/docs/${slug}/ops`, payload: { ops: [{ op: 'update', id: 'plain001', patch: { fills: [] } }], description: 'Clear' } });
    await soon(() => expect(ana.events.at(-1)).toMatchObject({ unshared: { count: 0 } }));
    expect((await ana.daemon.app.inject(`/viewer/rooms/${slug}/peers`)).json().data.unshared).toBeUndefined();
  });

  it('unduhan yang menggantung: permintaan gambar menyerah cepat, viewer dikabari saat tiba', async () => {
    const m = await mockSync(docWith(ID));
    m.assets.set(ID, { bytes: PNG });
    let open = () => {};
    m.getGate = new Promise<void>((r) => (open = r));
    const bob = await lakard();
    const slug = await bob.join(m);
    const t0 = Date.now();
    expect((await bob.image(ID)).statusCode).toBe(404);
    expect(Date.now() - t0).toBeLessThan(5000);
    open();
    await soon(() => expect(bob.events).toEqual([{ slug, arrived: [ID] }]));
    expect((await bob.image(ID)).statusCode).toBe(200);
  });

  it('gambar yang tidak dimiliki siapa pun tidak ditanyakan lagi oleh setiap edit', async () => {
    const m = await mockSync(docWith(ID));
    const ana = await lakard();
    const slug = await ana.join(m);
    await soon(() => expect(m.log).toContain('GET list'));
    for (let x = 0; x < 4; x++) {
      await ana.daemon.app.inject({ method: 'POST', url: `/viewer/docs/${slug}/ops`, payload: { ops: [{ op: 'update', id: 'plain001', patch: { x } }], description: 'Move' } });
      await new Promise((r) => setTimeout(r, 450));
    }
    expect(m.log.filter((l) => l === 'GET list')).toHaveLength(1);
  });

  it('ukuran palsu di daftar server: gambarnya tidak pernah diunduh', async () => {
    for (const size of [-5_000_000, 1e12, 0.5, PNG.length - 1]) {
      const m = await mockSync(docWith(ID));
      m.assets.set(ID, { bytes: PNG });
      m.size = size;
      const bob = await lakard();
      await bob.join(m);
      expect((await bob.image(ID)).statusCode, String(size)).toBe(404);
      expect(bob.has(ID)).toBe(false);
    }
  });

  it('server lama tanpa route gambar: edit langsung terkirim, tidak ada permintaan berulang', async () => {
    const m = await mockSync(docWith(ID));
    m.routes = false;
    const ana = await lakard([PNG, PNG2]);
    const slug = await ana.join(m);
    await soon(() => expect(m.log).toEqual(['GET list']));
    expect((await ana.setFill(slug, ID2)).statusCode).toBe(200);
    expect(m.log).toEqual(['GET list', 'ops']);
  });

  it('akses lihat saja tidak pernah mengunggah', async () => {
    const m = await mockSync(docWith(ID));
    const ana = await lakard([PNG]);
    await ana.join(m, 'viewroom');
    await soon(() => expect(m.log).toContain('GET list'));
    await new Promise((r) => setTimeout(r, 300));
    expect(m.log.some((l) => l.startsWith('PUT'))).toBe(false);
  });

  it('byte yang tidak cocok dengan hash-nya ditolak', async () => {
    const m = await mockSync(docWith(ID));
    m.assets.set(ID, { bytes: PNG });
    m.tamper = true;
    const bob = await lakard();
    await bob.join(m);
    expect((await bob.image(ID)).statusCode).toBe(404);
    expect([bob.has(ID), bob.has(ID2)]).toEqual([false, false]);
  });

  it('hash yang tidak dirujuk file bersama mana pun tidak pernah ditanyakan ke server', async () => {
    const m = await mockSync(docWith());
    const bob = await lakard([PNG]);
    await bob.join(m);
    expect((await bob.image(ID2)).statusCode).toBe(404);
    await new Promise((r) => setTimeout(r, 400));
    expect(m.log).toEqual([]);
  });

  it('session akun tidak ikut ke room biasa, di server mana pun', async () => {
    const m = await mockSync(docWith(ID));
    vi.stubEnv('LAKAR_SYNC_URL', m.base);
    const ana = await lakard([PNG]);
    await writeFile(join(ana.dataDir, 'session.json'), JSON.stringify({ token: 'sess', user: { id: 'u', email: 'a@example.com', name: 'A' } }));
    await ana.join(m);
    await soon(() => expect(m.assets.has(ID)).toBe(true));
    expect(new Set(m.auth)).toEqual(new Set([undefined]));
  });
});

describe('RoomAssets langsung', () => {
  const entry = (doc: LakarDocument) => ({ slug: 'room-x', server: 'http://127.0.0.1:1', client: { connected: true, access: 'edit', token: 't', replica: doc } }) as unknown as RoomEntry;
  const make = async (opts: Partial<RoomAssetsOptions>, rooms: RoomEntry[] = []) => {
    const a = new RoomAssets({ dataDir: await mkdtemp(join(root, 'unit-')), rooms: () => rooms, ...opts });
    cleanup.push(async () => a.close());
    return a;
  };

  it('jatah tunggu kirim dipakai sekali: edit berikutnya tidak ikut menunggu server yang menggantung', async () => {
    const a = await make({ sendWaitMs: 50, fetchFn: (_u, init) => new Promise((_r, no) => init!.signal!.addEventListener('abort', () => no(new Error('abort')))) });
    const e = entry(docWith());
    await a.beforeSend(e, [{ op: 'update', id: 'plain001', patch: { fills: fill(ID) } }] as never);
    expect(a.beforeSend(e, [{ op: 'update', id: 'plain001', patch: { fills: fill(ID2) } }] as never)).toBeUndefined();
  });

  it('metadata foto dari host lain tidak diadopsi', async () => {
    const ref = 'unsplash:abcDEF12345';
    const id = sha(ref);
    const photo = { ref, url: 'https://images.unsplash.com/p', downloadLocation: 'https://api.unsplash.com/d', sourcePageUrl: 'https://unsplash.com/p', creator: 'A', license: 'L', attribution: 'A', width: 1, height: 1 };
    const adopted: string[] = [];
    for (const patch of [{}, { url: 'https://evil.example/p' }, { downloadLocation: 'https://evil.example/d' }, { url: 'https://x@images.unsplash.com/p' }]) {
      const rooms = [entry(docWith(id))];
      const a = await make({
        photos: { remoteMeta: async () => undefined, adoptRemote: async (_id, m) => void adopted.push(m.remote!.url) },
        fetchFn: async () => Response.json({ ok: true, data: { assets: [{ id, remote: { ...photo, ...patch } }] } }),
      }, rooms);
      await a.resolve(id);
    }
    expect(adopted).toEqual([photo.url]);
  });
});

it('assetRefs: fill dan /assets/ di HTML prototype, tanpa hash yang lebih panjang', () => {
  expect([...assetRefs({ a: fill(ID), codePrototypes: [{ html: `<img src="/assets/${ID2}">` }], text: `/assets/${ID}0`, other: ID2 })].sort()).toEqual([ID, ID2].sort());
});
