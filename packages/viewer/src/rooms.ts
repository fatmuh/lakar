// `@lakar/sync` room peer store (spec-collab-cloud story 5): `peers`/`presence` events from `activityHub`
// (one `/viewer/events` stream per window — do not open a new EventSource) are collected per slug into
// {joined, connected, peers, presence, self} for the title bar chip and peer cursors in Canvas.
import { useEffect, useSyncExternalStore } from 'react';
import { activityHub, type HubListener, type UnsharedImages } from './activity';
import { sanitizePeerDisplayName } from '@lakar/schema';
import { api, type RoomPeer } from './api';

/** Room slug prefix — same as `ROOM_SLUG_PREFIX` in the daemon (a local slug may start the same way → `joined` decides). */
export const ROOM_PREFIX = 'room-';
/** Cheap check before fetching `/peers`: a slug that is not `room-*` is certainly not a room (saves a 404). */
export const looksLikeRoom = (slug: string | undefined): slug is string => typeof slug === 'string' && slug.startsWith(ROOM_PREFIX);

/** Free presence payload broadcast by the viewer (cursor + selection in document coordinates). */
export type RoomPresencePayload = { cursor?: { x: number; y: number } | null; selection?: string[] };

/** Peer chip/cursor colors (cycled by peer order): class `<color>` matches the agent session palette.
 * Without Lakar blue: a peer selection must differ from your own selection. */
export const PEER_COLORS = ['emerald', 'pink', 'violet', 'codex'] as const;
export type PeerColor = (typeof PEER_COLORS)[number];

/** Rendered peer (chip + cursor): `color` set from the index in the list (stable per order). */
export type PeerView = RoomPeer & { color: PeerColor };

export type RoomPeerState = { joined: boolean; connected: boolean; peers: RoomPeer[]; presence: Record<string, unknown>; self?: string; unshared?: UnsharedImages };

/** Notice of images not shared to the shared file. */
export function unsharedText({ count, reason }: UnsharedImages): string {
  const images = count === 1 ? '1 image' : `${count} images`;
  const why = {
    quota: 'Its shared image storage is full. Deleting unused shared files frees up space.',
    size: 'Use images smaller than 20 MB.',
    rejected: count === 1 ? 'The sync server didn’t accept it.' : 'The sync server didn’t accept them.',
  }[reason];
  return `Other people can’t see ${images} in this file. ${why}`;
}

const EMPTY: RoomPeerState = { joined: false, connected: false, peers: [], presence: {} };

/** Snapshot per room slug (the Map is replaced when an event arrives so useSyncExternalStore sees a new reference). */
const states = new Map<string, RoomPeerState>();
const listeners = new Set<() => void>();
let unwire: (() => void) | undefined;

const notify = () => {
  for (const l of listeners) l();
};

const setState = (slug: string, next: RoomPeerState) => {
  states.set(slug, next);
  notify();
};

/** Seed state from `GET /peers` (joined + self). Silent on 404 (a local slug with the same prefix). */
const seedPeers = (slug: string) =>
  api.listRoomPeers(slug).then(
    (r) => {
      // `peers` events may fill the state during the fetch — the newer one (fetch result) still wins because `self` comes with it.
      // Each peer's last presence is in the `/peers` list — without it the cursor/selection of an idle peer does not show
      // until they move again.
      const presence: Record<string, unknown> = {};
      for (const p of r.peers) if (p.presence !== undefined) presence[p.peerId] = p.presence;
      setState(slug, { joined: true, connected: r.connected, peers: r.peers, presence, ...(r.self !== undefined ? { self: r.self } : {}), ...(r.unshared ? { unshared: r.unshared } : {}) });
    },
    () => {
      // The room is no longer joined (left in another window / daemon restart): drop the state so ghost chips disappear.
      if (states.delete(slug)) notify();
    },
  );

/** Hub subscriber for `peers`/`presence`/`change` events — lives only while `useRoomPeers` is in use (the stream follows the hub cycle). */
const hubListener: HubListener = {
  onEvent: (e) => {
    if (e.type === 'change') {
      // Document deleted/room left (this window or another): drop the state — a local `room-*` slug
      // must not inherit `joined:true` + a stale peer list (ghost chips).
      const c = e.change;
      if (c.kind === 'delete' && c.slug !== undefined && states.delete(c.slug)) notify();
      return;
    }
    if (e.type === 'peers') {
      const { slug, connected, peers, self } = e.peers;
      const prev = states.get(slug) ?? EMPTY;
      // Presence of departed peers is dropped; the newest presence in a `peers` event overwrites the stored one.
      const ids = new Set(peers.map((p) => p.peerId));
      const presence: Record<string, unknown> = {};
      for (const [id, p] of Object.entries(prev.presence)) if (ids.has(id)) presence[id] = p;
      for (const p of peers) if (p.presence !== undefined) presence[p.peerId] = p.presence;
      // `self` from the event always wins: peerId changes per connection (welcome/reconnect) — do not trust a stale one.
      setState(slug, { joined: true, connected, peers, presence, ...(self !== undefined ? { self } : prev.self !== undefined ? { self: prev.self } : {}), ...(prev.unshared ? { unshared: prev.unshared } : {}) });
    } else if (e.type === 'assets') {
      const prev = states.get(e.assets.slug);
      if (prev && e.assets.unshared) {
        const { unshared: _old, ...rest } = prev;
        setState(e.assets.slug, e.assets.unshared.count > 0 ? { ...rest, unshared: e.assets.unshared } : rest);
      }
    } else if (e.type === 'presence') {
      const { slug, peerId, presence } = e.presence;
      const prev = states.get(slug);
      if (!prev) return;
      setState(slug, { ...prev, presence: { ...prev.presence, [peerId]: presence } });
    }
  },
  // `peers` events are not in the ring/replayed — after reconnect (the daemon may have restarted with an empty room
  // registry) per slug state is refreshed through `GET /peers`; room gone → evict.
  onReconnect: () => {
    for (const slug of [...states.keys()]) void seedPeers(slug);
  },
};

/** Peer state for a room slug: seeded from `GET /peers` once (carries `self`), then updated by `peers`/`presence` events. */
export function useRoomPeers(slug: string | undefined): RoomPeerState {
  const state = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      // First subscriber → attach hub listeners; removed when the last leaves (the stream returns to its normal cycle).
      unwire ??= activityHub.listen(hubListener);
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) {
          unwire?.();
          unwire = undefined;
        }
      };
    },
    () => (slug ? (states.get(slug) ?? EMPTY) : EMPTY),
  );
  // Seed the first time a `room-*` slug is opened; a 404 (local document with the same prefix) stays `joined:false`.
  useEffect(() => {
    if (!looksLikeRoom(slug) || states.has(slug)) return;
    void seedPeers(slug);
  }, [slug]);
  return state;
}

/** Peers other than this client + cycled colors, for the title bar chip and canvas cursors. */
export function peerViews(state: RoomPeerState): PeerView[] {
  return state.peers
    .filter((p) => p.peerId !== state.self)
    .map((p, i) => ({ ...p, name: sanitizePeerDisplayName(p.name) ?? 'Peer', color: PEER_COLORS[i % PEER_COLORS.length]! }));
}

/** Reset the store (for tests). */
export function resetRoomPeers(): void {
  states.clear();
}
