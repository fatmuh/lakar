import { describe, expect, it, vi } from 'vitest';
import { PEER_LOCKS_MAX, PRESENCE_GLOBAL_BURST_MAX, PRESENCE_JSON_MAX, PRESENCE_RATE_MAX, PRESENCE_WIRE_MAX, PresenceRateLimiter, parseServerMessage, presenceWithinLimit } from './room-client.js';

describe('room presence limits', () => {
  it('payload <= 16 KiB accepted; large payload rejected', () => {
    expect(presenceWithinLimit({ cursor: { x: 1, y: 2 }, selection: ['a'] })).toBe(true);
    expect(presenceWithinLimit({ chat: 'x'.repeat(PRESENCE_JSON_MAX) })).toBe(false);
    expect(presenceWithinLimit(undefined)).toBe(false);
  });

  it('rate limiter passes a normal burst and holds back a flood per peer', () => {
    let now = 0;
    const rl = new PresenceRateLimiter(() => now);
    for (let i = 0; i < PRESENCE_RATE_MAX; i++) expect(rl.allow('p')).toBe(true);
    expect(rl.allow('p')).toBe(false);
    expect(rl.allow('other')).toBe(true);
    now = 1001;
    expect(rl.allow('p')).toBe(true);
  });
});


describe('parseServerMessage', () => {
  it('accepts a valid welcome and filters broken peers', () => {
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

  it('rejects malformed ops and control messages', () => {
    expect(parseServerMessage(JSON.stringify({ type: 'ops', rev: 1, ops: 'x', seed: 's', at: 't', from: { peerId: 'p', name: 'n', kind: 'human' } }))).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'peer_join', peer: { peerId: 'p', name: 'n', kind: 'human', access: 'edit' } }))?.type).toBe('peer_join');
    expect(parseServerMessage('not json')).toBeUndefined();
    expect(parseServerMessage(JSON.stringify({ type: 'unlocked', peerId: 'p', nodeIds: ['ok', 3] }))).toBeUndefined();
  });
});


describe('rate limiter presence agregat', () => {
  it('the global token bucket stops a bypass by rejoining/rotating peerId', () => {
    let now = 0;
    const rl = new PresenceRateLimiter(() => now);
    for (let i = 0; i < PRESENCE_GLOBAL_BURST_MAX; i++) expect(rl.allow(`p${i}`)).toBe(true);
    expect(rl.allow('new-again')).toBe(false);
    now = 1000;
    expect(rl.allow('new-again')).toBe(true);
  });

  it('evict/retain release per-peer buckets; the id cap does not throw', () => {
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

describe('wire cap and inbound sanitising', () => {
  it('an oversized presence frame is rejected BEFORE JSON.parse', () => {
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

  it('peer/ops names are cleared of control and bidi characters; lock cap is one constant', () => {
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
