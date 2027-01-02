// RoomSession (web client) against an in-memory fake sync sequencer following protocol.ts of @lakar/sync:
// welcome, ops with baseRev (mismatch → rejected), seed+at broadcast, resync → new welcome, close 4001.
import { afterEach, describe, expect, it } from 'vitest';
import { createDocument } from '@lakar/core';
import { LakarError, type DocOp, type LakarDocument } from '@lakar/schema';
import { RoomSession, applySeeded, normalizeRoomServer, parseServerMessage, roomAssetBase, type RoomPeer, type SocketLike } from './roomSession.ts';

const flush = () => new Promise((r) => setTimeout(r, 0));
async function until(pred: () => boolean, what: string) {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > 2000) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

class FakeServer {
  doc: LakarDocument = createDocument();
  rev = 0;
  seq = 0;
  readonly clients = new Map<FakeSocket, RoomPeer>();
  received: Record<string, unknown>[] = [];
  /** Reject this token with close 4001. */
  badTokens = new Set<string>();
  /** Hold the next ack (for races). */
  access: 'edit' | 'view' = 'edit';

  accept(s: FakeSocket) {
    const token = /\/room\/([^?]+)/.exec(s.url)![1]!;
    queueMicrotask(() => {
      if (this.badTokens.has(token)) return s.serverClose(4001);
      s.readyState = 1;
      const name = new URL(s.url).searchParams.get('name') ?? 'peer';
      const peer: RoomPeer = { peerId: `p${++this.seq}`, name, kind: 'human', access: this.access };
      for (const other of this.clients.keys()) other.deliver({ type: 'peer_join', peer });
      this.clients.set(s, peer);
      this.welcome(s);
    });
  }

  welcome(s: FakeSocket) {
    const peer = this.clients.get(s)!;
    s.deliver({ type: 'welcome', peerId: peer.peerId, rev: this.rev, doc: this.doc, peers: [...this.clients.values()] });
  }

  async receive(s: FakeSocket, raw: string) {
    const msg = JSON.parse(raw) as Record<string, unknown>;
    this.received.push(msg);
    const me = this.clients.get(s)!;
    if (msg.type === 'resync') return this.welcome(s);
    if (msg.type === 'presence') {
      for (const [o] of this.clients) if (o !== s) o.deliver({ type: 'peer', peerId: me.peerId, presence: msg.presence });
      return;
    }
    if (msg.type === 'ops') {
      if (me.access === 'view') return s.deliver({ type: 'opError', error: { code: 'FORBIDDEN', message: 'view only' } });
      if (msg.baseRev !== this.rev) return s.deliver({ type: 'rejected', rev: this.rev });
      const seed = `seed-${this.rev + 1}`;
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, this.rev)).toISOString();
      let out;
      try {
        out = await applySeeded(this.doc, msg.ops as DocOp[], seed, at, 'server', 'x');
      } catch (e) {
        return s.deliver({ type: 'opError', error: { code: e instanceof LakarError ? e.code : 'EXEC_ERROR', message: String(e) } });
      }
      this.doc = out.doc;
      this.rev = out.doc.rev;
      s.deliver({ type: 'ack', rev: this.rev, refs: out.refs, created: out.created, seed, at });
      for (const [o] of this.clients) if (o !== s) o.deliver({ type: 'ops', rev: this.rev, ops: msg.ops, seed, at, from: { peerId: me.peerId, name: me.name, kind: 'human' } });
    }
  }

  /** Simulate another peer's commit the client does not see (missed broadcast → rev gap). */
  async commitSilently(ops: DocOp[]) {
    const out = await applySeeded(this.doc, ops, 'silent', new Date(0).toISOString(), 'server', 'x');
    this.doc = out.doc;
    this.rev = out.doc.rev;
  }

  drop(s: FakeSocket) {
    const peer = this.clients.get(s);
    this.clients.delete(s);
    if (peer) for (const o of this.clients.keys()) o.deliver({ type: 'peer_leave', peerId: peer.peerId });
  }
}

let server: FakeServer;

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike['onopen'] = null;
  onmessage: SocketLike['onmessage'] = null;
  onclose: SocketLike['onclose'] = null;
  onerror: SocketLike['onerror'] = null;
  readonly srv = server;
  constructor(readonly url: string) {
    this.srv.accept(this);
  }
  deliver(msg: unknown) {
    queueMicrotask(() => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(msg) }));
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error('not open');
    void this.srv.receive(this, data);
  }
  close() {
    this.serverClose(1000);
  }
  serverClose(code: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.srv.drop(this);
    queueMicrotask(() => this.onclose?.({ code }));
  }
}

const sessions: RoomSession[] = [];
function open(name = 'Alex', token = 'tok123') {
  const s = new RoomSession('https://sync.test', token, { name, WebSocket: FakeSocket, reconnectBaseMs: 5, reconnectMaxMs: 20 });
  sessions.push(s);
  return s;
}
afterEach(() => {
  for (const s of sessions.splice(0)) s.close();
});

const addBoard = (name: string): DocOp[] => [{ op: 'add', parentId: null, node: { type: 'board', name, x: 0, y: 0, width: 400, height: 300, screen: 'landing' } }];

describe('RoomSession', () => {
  it('normalizeRoomServer: http(s)→ws(s), no path/credentials', () => {
    expect(normalizeRoomServer('https://sync.lakar.dev')).toBe('wss://sync.lakar.dev');
    expect(normalizeRoomServer('http://127.0.0.1:7575/')).toBe('ws://127.0.0.1:7575');
    expect(() => normalizeRoomServer('https://sync.lakar.dev/x')).toThrow();
    expect(() => normalizeRoomServer('ftp://x')).toThrow();
  });

  it('welcome → replica + peers + access; guest name goes in the join URL', async () => {
    server = new FakeServer();
    const s = open('Alex Doe');
    await s.waitReady();
    expect(s.replica?.rev).toBe(0);
    expect(s.access).toBe('edit');
    expect(s.peerList.map((p) => p.name)).toEqual(['Alex Doe']);
  });

  it('commit → ack: replica advances, inverse + created returned; another peer receives ops with the same IDs', async () => {
    server = new FakeServer();
    const pageId = server.doc.pages[0]!.id;
    const a = open('A');
    const b = open('B');
    await Promise.all([a.waitReady(), b.waitReady()]);
    const ops = addBoard('Hero');
    const r = await a.commitOps(ops, 'Add board');
    expect(r.doc.rev).toBe(1);
    expect(r.inverse.length).toBeGreaterThan(0);
    await until(() => b.replica?.rev === 1, 'b receives ops');
    // Deterministic contract: minted IDs are the same in both replicas and on the server.
    expect(JSON.stringify(b.replica)).toBe(JSON.stringify(a.replica));
    expect(JSON.stringify(a.replica)).toBe(JSON.stringify(server.doc));
  });

  it('stale baseRev → rejected → resync → payload REBUILT on a fresh replica (once)', async () => {
    server = new FakeServer();
    const pageId = server.doc.pages[0]!.id;
    const a = open();
    await a.waitReady();
    await server.commitSilently(addBoard('Other'));
    const bases: number[] = [];
    const r = await a.commit((base) => {
      bases.push(base.rev);
      return { ops: [{ op: 'renamePage', id: pageId, name: 'Renamed' } as DocOp], description: 'Rename' };
    });
    expect(bases).toEqual([0, 1]);
    expect(r.doc.rev).toBe(2);
    expect(r.doc.pages[0]!.name).toBe('Renamed');
    expect(server.received.filter((m) => m.type === 'resync')).toHaveLength(1);
  });

  it('rev gap on broadcast → resync (no apply on stale state)', async () => {
    server = new FakeServer();
    const pageId = server.doc.pages[0]!.id;
    const a = open('A');
    const b = open('B');
    await Promise.all([a.waitReady(), b.waitReady()]);
    await server.commitSilently(addBoard('Missed'));
    await a.commitOps([{ op: 'renamePage', id: pageId, name: 'X' } as DocOp], 'r').catch(() => undefined);
    // a: rejected → resync → resend; b sees ops rev 3 while its replica is at rev 0 → resync.
    await until(() => b.replica?.rev === server.rev, 'b resync');
    expect(JSON.stringify(b.replica)).toBe(JSON.stringify(server.doc));
  });

  it('build null → finishes without a new rev and without sending', async () => {
    server = new FakeServer();
    const a = open();
    await a.waitReady();
    const r = await a.commit(() => null);
    expect(r.doc.rev).toBe(0);
    expect(server.received.filter((m) => m.type === 'ops')).toHaveLength(0);
  });

  it('opError → LakarError with the server code; view-only rejected FORBIDDEN', async () => {
    server = new FakeServer();
    server.access = 'view';
    const a = open();
    await a.waitReady();
    expect(a.access).toBe('view');
    await expect(a.commitOps([{ op: 'renamePage', id: 'nope', name: 'x' } as DocOp], 'r')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('presence: forwarded to other peers through the onPresence hook', async () => {
    server = new FakeServer();
    const got: [string, unknown][] = [];
    const a = open('A');
    const b = new RoomSession('https://sync.test', 'tok123', { name: 'B', WebSocket: FakeSocket, hooks: { onPresence: (id, p) => got.push([id, p]) } });
    sessions.push(b);
    await Promise.all([a.waitReady(), b.waitReady()]);
    a.sendPresence({ cursor: { x: 1, y: 2 }, selection: [] });
    await until(() => got.length === 1, 'presence');
    expect(got[0]![1]).toEqual({ cursor: { x: 1, y: 2 }, selection: [] });
    // Oversized presence is not sent.
    a.sendPresence({ blob: 'x'.repeat(20_000) });
    await flush();
    expect(server.received.filter((m) => m.type === 'presence')).toHaveLength(1);
  });

  it('token rejected (close 4001) → fatal FORBIDDEN, waitReady rejects, no reconnect', async () => {
    server = new FakeServer();
    server.badTokens.add('dead');
    const fatals: string[] = [];
    const s = new RoomSession('https://sync.test', 'dead', { WebSocket: FakeSocket, hooks: { onFatal: (f) => fatals.push(f.code) } });
    sessions.push(s);
    await expect(s.waitReady()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fatals).toEqual(['FORBIDDEN']);
    await expect(s.commitOps(addBoard('x'), 'x')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('connection lost → in-flight commit fails retryable, then reconnect + new welcome', async () => {
    server = new FakeServer();
    const a = open();
    await a.waitReady();
    const sock = [...server.clients.keys()][0]!;
    sock.serverClose(1006);
    await until(() => !a.connected, 'disconnected');
    await expect(a.commitOps(addBoard('x'), 'x')).rejects.toMatchObject({ code: 'EXEC_ERROR', retryable: true });
    await until(() => a.connected, 'reconnected');
  });
});

describe('parseServerMessage', () => {
  it('rejects broken shapes and sanitizes peer names', () => {
    expect(parseServerMessage('not json')).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'welcome', peerId: 'p', rev: -1, doc: {}, peers: [] }))).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'nope' }))).toBeUndefined();
    const m = parseServerMessage(JSON.stringify({ type: 'peer_join', peer: { peerId: 'p', name: 'A‮B', kind: 'human', access: 'edit' } }));
    expect(m).toMatchObject({ type: 'peer_join', peer: { name: 'AB' } });
  });
});

it('roomAssetBase: room images are fetched from the sync server over http(s)', () => {
  expect(roomAssetBase('wss://sync.example.com', 'tok_1')).toBe('https://sync.example.com/api/rooms/tok_1/assets/');
  expect(roomAssetBase('ws://127.0.0.1:7575', 'a/b')).toBe('http://127.0.0.1:7575/api/rooms/a%2Fb/assets/');
});
