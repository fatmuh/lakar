// Lock node milik peer di klien room: welcome/peer_join membawa `locks`, siaran `locked`/`unlocked` memutakhirkannya
// lewat `onPeers`, dan penolakan ops karena lock membawa `detailCode` NODE_LOCKED. Server sync tiruan (ws) mengikuti
// protokol yang dicerminkan room-client.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createDocument } from '@lakar/core';
import { LakarError } from '@lakar/schema';
import { NODE_LOCKED_DETAIL, RoomClient, type RoomPeer } from './room-client.js';

type Mock = { url: string; socket: () => Promise<WebSocket>; close: () => Promise<void> };

/** Server tiruan: kirim welcome dengan peer `others` (+ diri sendiri `me`) begitu klien tersambung. */
async function mockServer(others: RoomPeer[]): Promise<Mock> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const doc = createDocument();
  let last: WebSocket | undefined;
  const waiters: ((ws: WebSocket) => void)[] = [];
  wss.on('connection', (ws) => {
    last = ws;
    const me: RoomPeer = { peerId: 'me', name: 'Me', kind: 'human', access: 'edit' };
    ws.send(JSON.stringify({ type: 'welcome', peerId: 'me', rev: 0, doc, peers: [me, ...others] }));
    for (const w of waiters.splice(0)) w(ws);
  });
  const { port } = wss.address() as { port: number };
  return {
    url: `ws://127.0.0.1:${port}`,
    socket: () => (last ? Promise.resolve(last) : new Promise((r) => waiters.push(r))),
    close: () =>
      new Promise((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => r());
      }),
  };
}

/** Tunggu event `onPeers` berikutnya yang memenuhi `pred`. */
function peersWhere(events: RoomPeer[][], pred: (peers: RoomPeer[]) => boolean, from = 0): Promise<RoomPeer[]> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const hit = events.slice(from).find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - started > 2000) return reject(new Error(`peers tidak pernah cocok: ${JSON.stringify(events.at(-1))}`));
      setTimeout(tick, 5);
    };
    tick();
  });
}

const locksOf = (peers: RoomPeer[], id: string) => peers.find((p) => p.peerId === id)?.locks;

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

async function connect(others: RoomPeer[]) {
  const server = await mockServer(others);
  const events: RoomPeer[][] = [];
  const client = new RoomClient(server.url, 'tok123456', { reconnectBaseMs: 10_000, hooks: { onPeers: (p) => events.push(structuredClone(p)) } });
  cleanup.push(async () => {
    client.close();
    await server.close();
  });
  await client.waitReady();
  return { client, server, events, ws: await server.socket() };
}

describe('RoomClient presence admission', () => {
  it('presence in welcome and peer_join consumes the shared connection bucket', async () => {
    const crowd: RoomPeer[] = Array.from({ length: 241 }, (_, i) => ({ peerId: `p${i}`, name: `P${i}`, kind: 'human', access: 'edit', presence: { cursor: { x: i, y: 0 } } }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const { client, events, ws } = await connect(crowd);
      expect(client.peerList.filter((p) => p.presence !== undefined)).toHaveLength(240);
      ws.send(JSON.stringify({ type: 'peer_join', peer: { peerId: 'late', name: 'Late', kind: 'human', access: 'edit', presence: { cursor: { x: 1, y: 1 } } } }));
      const peers = await peersWhere(events, (p) => p.some((x) => x.peerId === 'late'));
      expect(peers.find((p) => p.peerId === 'late')?.presence).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });
});

describe('RoomClient peer locks', () => {
  it('keeps locks from welcome and peer_join, dropping malformed ids', async () => {
    const rina: RoomPeer = { peerId: 'p1', name: 'Rina', kind: 'human', access: 'edit', locks: ['A', 'A', '', 7 as unknown as string] };
    const { client, events, ws } = await connect([rina]);
    expect(locksOf(client.peerList, 'p1')).toEqual(['A']);
    ws.send(JSON.stringify({ type: 'peer_join', peer: { peerId: 'p2', name: 'Agent', kind: 'agent', access: 'edit', locks: ['B'] } }));
    const peers = await peersWhere(events, (p) => locksOf(p, 'p2') !== undefined);
    expect(locksOf(peers, 'p2')).toEqual(['B']);
  });

  it('adds and removes locks from locked/unlocked broadcasts', async () => {
    const { client, events, ws } = await connect([{ peerId: 'p1', name: 'Rina', kind: 'human', access: 'edit' }]);
    ws.send(JSON.stringify({ type: 'locked', peerId: 'p1', nodeIds: ['A', 'B'] }));
    await peersWhere(events, (p) => locksOf(p, 'p1')?.length === 2);
    ws.send(JSON.stringify({ type: 'unlocked', peerId: 'p1', nodeIds: ['A'] }));
    await peersWhere(events, (p) => locksOf(p, 'p1')?.join() === 'B');
    const n = events.length;
    ws.send(JSON.stringify({ type: 'unlocked', peerId: 'p1', nodeIds: ['B'] }));
    const cleared = await peersWhere(events, (p) => p.some((x) => x.peerId === 'p1'), n);
    expect(locksOf(cleared, 'p1')).toBeUndefined();
    expect(locksOf(client.peerList, 'p1')).toBeUndefined();
  });

  it('ignores locks for itself, unknown peers and no-op updates', async () => {
    const { client, events, ws } = await connect([{ peerId: 'p1', name: 'Rina', kind: 'human', access: 'edit', locks: ['A'] }]);
    const before = events.length;
    ws.send(JSON.stringify({ type: 'locked', peerId: 'me', nodeIds: ['X'] }));
    ws.send(JSON.stringify({ type: 'locked', peerId: 'ghost', nodeIds: ['X'] }));
    ws.send(JSON.stringify({ type: 'locked', peerId: 'p1', nodeIds: ['A'] }));
    ws.send(JSON.stringify({ type: 'unlocked', peerId: 'p1', nodeIds: ['Z'] }));
    // Penanda urutan: lock nyata sesudah semua pesan di atas.
    ws.send(JSON.stringify({ type: 'locked', peerId: 'p1', nodeIds: ['C'] }));
    await peersWhere(events, (p) => locksOf(p, 'p1')?.join() === 'A,C');
    expect(events.length).toBe(before + 1);
    expect(locksOf(client.peerList, 'me')).toBeUndefined();
  });

  it('drops a leaving peer together with its locks', async () => {
    const { client, events, ws } = await connect([{ peerId: 'p1', name: 'Rina', kind: 'human', access: 'edit', locks: ['A'] }]);
    ws.send(JSON.stringify({ type: 'peer_leave', peerId: 'p1' }));
    await peersWhere(events, (p) => !p.some((x) => x.peerId === 'p1'));
    expect(client.peerList.map((p) => p.peerId)).toEqual(['me']);
  });

  it('rejects our ops on a locked node with the NODE_LOCKED detail code', async () => {
    const { client, ws } = await connect([{ peerId: 'p1', name: 'Rina', kind: 'human', access: 'edit' }]);
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { type: string };
      if (msg.type === 'ops') ws.send(JSON.stringify({ type: 'locked', by: 'Rina', nodeIds: ['A'] }));
    });
    const err = await client.commitOps([{ op: 'update', id: 'A', patch: { name: 'x' } }], 'rename').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LakarError);
    expect(err).toMatchObject({ code: 'CONFLICT', retryable: true, detailCode: NODE_LOCKED_DETAIL });
    // Bentuk penolakan tidak menambah lock ke peer mana pun.
    expect(locksOf(client.peerList, 'p1')).toBeUndefined();
  });
});
