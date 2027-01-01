import { describe, expect, it } from 'vitest';
import { CHAT_MAX, followCam, followersOf, followersText, layerPeers, lockConflict, lockedText, lockOwners, onPage, opTargets, parsePresence, PRESENCE_SELECTION_MAX, sameCam, spotlightPeer, viewOf, type PeerPresence } from './collab.js';

const clamp = (z: number) => Math.min(8, Math.max(0.05, z));

describe('parsePresence', () => {
  it('keeps well-formed fields', () => {
    expect(parsePresence({ cursor: { x: 1, y: 2 }, selection: ['a'], page: 'p1', view: { x: 0, y: 0, w: 10, h: 5 }, chat: 'hi', spotlight: true })).toEqual({
      cursor: { x: 1, y: 2 },
      selection: ['a'],
      page: 'p1',
      view: { x: 0, y: 0, w: 10, h: 5 },
      chat: 'hi',
      spotlight: true,
    });
  });

  it('drops malformed fields from untrusted peers', () => {
    expect(parsePresence(null)).toEqual({});
    expect(parsePresence([1])).toEqual({});
    expect(parsePresence({ cursor: { x: 'a', y: 2 }, selection: 'a', page: 3, view: { x: 0, y: 0, w: 0, h: 5 }, chat: '   ', spotlight: 'yes' })).toEqual({});
    expect(parsePresence({ cursor: { x: Infinity, y: 0 } })).toEqual({});
  });

  it('reads the one-level `presence` carrier that daemon and web clients send through the sync server', () => {
    const view = { x: 10, y: 20, w: 300, h: 200 };
    expect(parsePresence({ presence: { cursor: { x: 1, y: 2 }, page: 'p1', view, following: 'peer-a' } })).toEqual({ cursor: { x: 1, y: 2 }, page: 'p1', view, following: 'peer-a' });
    expect(parsePresence({ presence: { cursor: null, selection: [] } })).toEqual({ cursor: null, selection: [] });
  });

  it('keeps an explicit null cursor', () => {
    expect(parsePresence({ cursor: null })).toEqual({ cursor: null });
  });

  it('caps chat and selection sizes', () => {
    const p = parsePresence({ chat: 'x'.repeat(500), selection: [...Array(500).keys()].map((i) => `n${i}`).concat([5 as unknown as string, '']) });
    expect(p.chat).toHaveLength(CHAT_MAX);
    expect(p.selection).toHaveLength(PRESENCE_SELECTION_MAX);
  });
});

describe('onPage', () => {
  it('treats peers without page info as on the same page', () => {
    expect(onPage({}, 'p1')).toBe(true);
    expect(onPage({ page: 'p1' }, 'p1')).toBe(true);
    expect(onPage({ page: 'p2' }, 'p1')).toBe(false);
  });
});

describe('follow camera', () => {
  it('viewOf inverts the camera', () => {
    expect(viewOf({ x: -100, y: -50, z: 2 }, 800, 600)).toEqual({ x: 50, y: 25, w: 400, h: 300 });
  });

  it('followCam shows the whole peer view centred', () => {
    const cam = followCam({ x: 50, y: 25, w: 400, h: 300 }, 800, 600, clamp);
    expect(cam).toEqual({ z: 2, x: -100, y: -50 });
    // Our viewport is wider: zoom follows the height, center stays.
    const wide = followCam({ x: 0, y: 0, w: 100, h: 100 }, 400, 200, clamp);
    expect(wide.z).toBe(2);
    expect(viewOf(wide, 400, 200)).toEqual({ x: -50, y: 0, w: 200, h: 100 });
  });

  it('followCam clamps zoom', () => {
    expect(followCam({ x: 0, y: 0, w: 1, h: 1 }, 800, 600, clamp).z).toBe(8);
  });

  it('sameCam ignores sub-pixel jitter', () => {
    expect(sameCam({ x: 0, y: 0, z: 1 }, { x: 0.2, y: -0.3, z: 1 })).toBe(true);
    expect(sameCam({ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 })).toBe(false);
  });
});

describe('spotlightPeer', () => {
  it('picks the earliest spotlighting peer other than self', () => {
    const presence = { a: { spotlight: true }, b: { spotlight: true }, c: {} };
    expect(spotlightPeer(['c', 'b', 'a'], presence, undefined)).toBe('b');
    expect(spotlightPeer(['b', 'a'], presence, 'b')).toBe('a');
    expect(spotlightPeer(['c'], presence, undefined)).toBeUndefined();
    expect(spotlightPeer(['b', 'a'], presence, undefined, { b: 'view' })).toBe('a');
    expect(spotlightPeer(['b'], presence, undefined, { b: 'view' })).toBeUndefined();
  });
});

describe('peer locks', () => {
  const peers = [
    { peerId: 'p1', name: 'Rina', color: 'pink', locks: ['A', 'B'] },
    { peerId: 'p2', name: 'Agent', color: 'agent', locks: ['B', 'I'] },
    { peerId: 'p3', name: 'Idle', color: 'violet' },
  ];

  it('maps each locked node to its first owner', () => {
    const owners = lockOwners(peers);
    expect([...owners.keys()]).toEqual(['A', 'B', 'I']);
    expect(owners.get('B')).toEqual({ peerId: 'p1', name: 'Rina', color: 'pink' });
    expect(owners.get('I')?.name).toBe('Agent');
  });

  it('collects the nodes ops change, including the outer instance of a composite address', () => {
    expect(
      opTargets([
        { op: 'update', id: 'A', patch: {} },
        { op: 'update', id: 'I/x/y', patch: {} },
        { op: 'add', parentId: 'F', node: {}, ref: 'n' },
        { op: 'update', id: '@n', patch: {} },
        { op: 'setTokens', tokens: {} },
        { op: 'remove', id: 'A' },
      ]),
    ).toEqual(['A', 'I/x/y', 'I', 'F']);
  });

  it('finds the peer that blocks an edit', () => {
    const owners = lockOwners(peers);
    expect(lockConflict([{ op: 'update', id: 'Z', patch: {} }], owners)).toBeUndefined();
    expect(lockConflict([{ op: 'update', id: 'I/n', patch: {} }], owners)?.name).toBe('Agent');
    expect(lockConflict([{ op: 'move', id: 'A', parentId: null }], owners)?.peerId).toBe('p1');
    expect(lockConflict([{ op: 'update', id: 'A', patch: {} }], new Map())).toBeUndefined();
  });

  it('names the editor in the toast', () => {
    expect(lockedText('Rina')).toBe('Rina is editing this layer. Try again in a moment.');
    expect(lockedText('  ')).toBe('Someone is editing this layer. Try again in a moment.');
    expect(lockedText(undefined)).toMatch(/^Someone /);
  });
});


describe('opTargets parentId and presence sanitization', () => {
  it('marks add/insert/move container targets, including composite slots, but not @refs or page null', () => {
    expect(opTargets([
      { op: 'add', parentId: 'F', node: {}, ref: 'n' },
      { op: 'insert', parentId: 'I/slot', index: 0, node: {} },
      { op: 'move', id: 'M', parentId: 'G' },
      { op: 'move', id: '@x', parentId: null },
    ])).toEqual(['F', 'I/slot', 'I', 'M', 'G']);
  });

  it('holds edits into a locked frame and moves of a locked node', () => {
    const owners = lockOwners([{ peerId: 'p1', name: 'Rina', color: '#fff', locks: ['F'] }]);
    expect(lockConflict([{ op: 'add', parentId: 'F', node: {}, ref: 'n' }], owners)?.peerId).toBe('p1');
    expect(lockConflict([{ op: 'insert', parentId: 'F', index: 0, node: {} }], owners)?.peerId).toBe('p1');
    expect(lockConflict([{ op: 'move', id: 'M', parentId: 'F' }], owners)?.peerId).toBe('p1');
    expect(lockConflict([{ op: 'move', id: 'F', parentId: null }], owners)?.peerId).toBe('p1');
  });

  it('sanitizes cursor chat control/bidi characters and whitespace', () => {
    expect(parsePresence({ chat: '  hi\u202e\u0007  there  ' }).chat).toBe('hi there');
  });
});

describe('followers and layer peers', () => {
  const rina = { peerId: 'p1', name: 'Rina', color: 'pink' };
  const budi = { peerId: 'p2', name: 'Budi', color: 'violet' };
  const sari = { peerId: 'p3', name: 'Sari', color: 'emerald' };

  it('keeps a valid following id and drops a malformed one', () => {
    expect(parsePresence({ following: 'me1' })).toEqual({ following: 'me1' });
    expect(parsePresence({ following: '' })).toEqual({});
    expect(parsePresence({ following: 7 })).toEqual({});
    expect(parsePresence({ following: 'x'.repeat(201) })).toEqual({});
  });

  it('lists the peers following us', () => {
    const presence = new Map<string, PeerPresence>([
      ['p1', { following: 'me' }],
      ['p2', { following: 'p1' }],
      ['p3', { following: 'me' }],
    ]);
    expect(followersOf([rina, budi, sari], presence, 'me').map((p) => p.name)).toEqual(['Rina', 'Sari']);
    expect(followersOf([rina], presence, undefined)).toEqual([]);
  });

  it('words the followers note', () => {
    expect(followersText([])).toBeUndefined();
    expect(followersText(['Rina'])).toBe('Rina is following you');
    expect(followersText(['Rina', 'Sari'])).toBe('Rina and Sari are following you');
    expect(followersText(['Rina', 'Sari', 'Budi'])).toBe('3 people are following you');
  });

  it('maps layers to the peers selecting or editing them, editors first', () => {
    const map = layerPeers([
      { ...rina, selection: ['A', 'B'] },
      { ...budi, selection: ['A'], locks: ['A'] },
      { ...sari, locks: ['B'], selection: ['B'] },
    ]);
    expect(map.get('A')).toEqual([
      { ...budi, editing: true },
      { ...rina, editing: false },
    ]);
    expect(map.get('B')?.map((p) => [p.name, p.editing])).toEqual([
      ['Sari', true],
      ['Rina', false],
    ]);
    expect(map.has('C')).toBe(false);
  });
});
