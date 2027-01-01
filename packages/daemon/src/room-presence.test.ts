import { describe, expect, it, vi } from 'vitest';
import { PEER_LOCKS_MAX, PRESENCE_GLOBAL_BURST_MAX, PRESENCE_JSON_MAX, PRESENCE_RATE_MAX, PRESENCE_WIRE_MAX, PresenceRateLimiter, parseServerMessage, presenceWithinLimit } from './room-client.js';

describe('batas presence room', () => {
  it('payload <= 16 KiB diterima; payload besar ditolak', () => {
    expect(presenceWithinLimit({ cursor: { x: 1, y: 2 }, selection: ['a'] })).toBe(true);
    expect(presenceWithinLimit({ chat: 'x'.repeat(PRESENCE_JSON_MAX) })).toBe(false);
    expect(presenceWithinLimit(undefined)).toBe(false);
  });

  it('rate limiter meneruskan burst normal dan menahan flood per peer', () => {
    let now = 0;
    const rl = new PresenceRateLimiter(() => now);
    for (let i = 0; i < PRESENCE_RATE_MAX; i++) expect(rl.allow('p')).toBe(true);
    expect(rl.allow('p')).toBe(false);
    expect(rl.allow('lain')).toBe(true);
    now = 1001;
    expect(rl.allow('p')).toBe(true);
  });
});


describe('parseServerMessage', () => {
  it('menerima welcome valid dan memfilter peer cacat', () => {
    const msg = parseServerMessage(JSON.stringify({
      type: 'welcome',
      peerId: 'p1',
      rev: 0,
      doc: { schemaVersion: 20 },
      peers: [
        { peerId: 'p2', name: 'A', kind: 'human', access: 'edit' },
        { peerId: 'p3', name: 'B', kind: '<script>', access: 'edit' },
      ],
    }));
    expect(msg?.type).toBe('welcome');
    if (msg?.type === 'welcome') expect(msg.peers.map((x) => x.peerId)).toEqual(['p2']);
  });

  it('menolak ops dan pesan kontrol berbentuk salah', () => {
    expect(parseServerMessage(JSON.stringify({ type: 'ops', rev: 1, ops: 'x', seed: 's', at: 't', from: { peerId: 'p', name: 'n', kind: 'human' } }))).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'peer_join', peer: { peerId: 'p', name: 'n', kind: 'human', access: 'edit' } }))?.type).toBe('peer_join');
    expect(parseServerMessage('not json')).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'unlocked', peerId: 'p', nodeIds: ['ok', 3] }))).toBeUndefined();
  });
});


describe('rate limiter presence agregat', () => {
  it('token bucket global menahan bypass rejoin/rotasi peerId', () => {
    let now = 0;
    const rl = new PresenceRateLimiter(() => now);
    for (let i = 0; i < PRESENCE_GLOBAL_BURST_MAX; i++) expect(rl.allow(`p${i}`)).toBe(true);
    expect(rl.allow('baru-lagi')).toBe(false);
    now = 1000;
    expect(rl.allow('baru-lagi')).toBe(true);
  });

  it('evict/retain melepaskan bucket per peer; cap id tidak melempar', () => {
    const rl = new PresenceRateLimiter(() => 0);
    for (let i = 0; i < PRESENCE_RATE_MAX; i++) expect(rl.allow('p')).toBe(true);
    expect(rl.allow('p')).toBe(false);
    rl.evict('p');
    expect(rl.allow('p')).toBe(true);
    rl.evict('p');
    for (let i = 0; i < PRESENCE_RATE_MAX; i++) rl.allow('q');
    rl.retain(['x']);
    expect(rl.allow('q')).toBe(true);
    for (let i = 0; i < 300; i++) rl.allow(`cap-${i}`);
  });
});

describe('wire cap dan sanitasi inbound', () => {
  it('frame presence terlalu besar ditolak SEBELUM JSON.parse', () => {
    const raw = `{"type":"peer","peerId":"p","presence":{"chat":"${'x'.repeat(PRESENCE_WIRE_MAX)}`;
    const spy = vi.spyOn(JSON, 'parse');
    try {
      expect(parseServerMessage(raw)).toBeUndefined();
      expect(parseServerMessage(Buffer.from(raw))).toBeUndefined();
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('nama peer/ops dibersihkan dari kontrol dan bidi; cap lock satu konstanta', () => {
    const locks = Array.from({ length: PEER_LOCKS_MAX + 1 }, (_, i) => `n${i}`);
    const join = parseServerMessage(JSON.stringify({ type: 'peer_join', peer: { peerId: 'p', name: '  Rina\u202e\u0007  X  ', kind: 'human', access: 'edit', locks } }));
    expect(join?.type).toBe('peer_join');
    if (join?.type === 'peer_join') {
      expect(join.peer.name).toBe('Rina X');
      expect(join.peer.locks).toHaveLength(PEER_LOCKS_MAX);
    }
    const locked = parseServerMessage(JSON.stringify({ type: 'locked', peerId: 'p', by: 'A\u202e B', nodeIds: locks.slice(0, PEER_LOCKS_MAX) }));
    expect(locked?.type).toBe('locked');
    if (locked?.type === 'locked') {
      expect(locked.by).toBe('A B');
      expect(locked.nodeIds).toHaveLength(PEER_LOCKS_MAX);
    }
    const ops = parseServerMessage(JSON.stringify({ type: 'ops', rev: 1, ops: [], seed: 's', at: 't', from: { peerId: 'p', name: 'A\u202e B', kind: 'human' } }));
    expect(ops?.type === 'ops' && ops.from.name).toBe('A B');
  });
});
