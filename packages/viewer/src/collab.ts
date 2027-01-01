// Pure logic of Figma-style presence in `@lakar/sync` rooms: sanitising peer presence payloads (from the network,
// untrusted), the camera for following a peer's viewport (Follow), detecting a Spotlighting peer, and
// filtering peer cursors/selections to the page being viewed, plus peer node locks (sync server).
import { sanitizeDisplayText, type DocOp } from '@lakar/schema';

/** Box in document coordinates (x, y top left). */
export type ViewRect = { x: number; y: number; w: number; h: number };

/**
 * Presence payload broadcast by the viewer. All fields optional — old clients only send cursor+selection,
 * MCP agents may send other shapes.
 */
export type PeerPresence = {
  cursor?: { x: number; y: number } | null;
  selection?: string[];
  /** Page the peer is viewing (page id). */
  page?: string;
  /** Document area visible on the peer's screen (for Follow). */
  view?: ViewRect;
  /** Cursor chat text the peer is typing/showing. */
  chat?: string;
  /** The peer asks everyone to follow their screen. */
  spotlight?: boolean;
  /** peerId this peer is following (Follow or Spotlight) — for the "following you" marker. */
  following?: string;
};

/** Presence field size limits so a rogue peer cannot flood the UI. */
export const CHAT_MAX = 140;
export const PRESENCE_SELECTION_MAX = 200;
const ID_MAX = 200;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Clean raw peer presence: wrongly shaped fields are dropped, strings/arrays cut to the limits. */
export function parsePresence(input: unknown): PeerPresence {
  if (!isObj(input)) return {};
  // The daemon and web client send `{type:'presence', presence:{…}}`; the sync server forwards the rest of the message as is,
  // so peers receive the payload wrapped one level in `presence`. The content of that wrapper is what is read (other clients'
  // flat fields still apply as a fallback).
  const raw: Record<string, unknown> = isObj(input.presence) ? { ...input, ...input.presence } : input;
  const out: PeerPresence = {};
  const c = raw.cursor;
  if (c === null) out.cursor = null;
  else if (isObj(c) && finite(c.x) && finite(c.y)) out.cursor = { x: c.x, y: c.y };
  if (Array.isArray(raw.selection)) {
    out.selection = raw.selection.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= ID_MAX).slice(0, PRESENCE_SELECTION_MAX);
  }
  if (typeof raw.page === 'string' && raw.page.length > 0 && raw.page.length <= ID_MAX) out.page = raw.page;
  const v = raw.view;
  if (isObj(v) && finite(v.x) && finite(v.y) && finite(v.w) && finite(v.h) && v.w > 0 && v.h > 0) out.view = { x: v.x, y: v.y, w: v.w, h: v.h };
  if (typeof raw.chat === 'string') {
    const t = sanitizeDisplayText(raw.chat, CHAT_MAX);
    if (t) out.chat = t;
  }
  if (raw.spotlight === true) out.spotlight = true;
  if (typeof raw.following === 'string' && raw.following.length > 0 && raw.following.length <= ID_MAX) out.following = raw.following;
  return out;
}

/** Does peer presence apply on page `page`? A peer without page info (old client) counts as on the same page. */
export const onPage = (p: PeerPresence, page: string | undefined): boolean => p.page === undefined || page === undefined || p.page === page;

/** Visible document area for camera `cam` in a `w×h` pixel viewport. */
export function viewOf(cam: { x: number; y: number; z: number }, w: number, h: number): ViewRect {
  return { x: (0 - cam.x) / cam.z, y: (0 - cam.y) / cam.z, w: w / cam.z, h: h / cam.z };
}

/**
 * Camera showing the peer's whole `view` in our viewport (`w×h`) with the same centre — a different ratio viewport
 * still shows everything the peer sees (letterbox), zoom clamped to the canvas range.
 */
export function followCam(view: ViewRect, w: number, h: number, clamp: (z: number) => number): { x: number; y: number; z: number } {
  const z = clamp(Math.min(w / view.w, h / view.h));
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  return { z, x: w / 2 - cx * z, y: h / 2 - cy * z };
}

/** Nearly the same camera (avoid re-rendering on every presence message that moves nothing). */
export const sameCam = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.z - b.z) < 1e-4;

/**
 * The Spotlighting peer (other than ourselves). Several at once → the earliest in the peer list
 * (join order) wins, so all clients agree without coordination.
 */
export function spotlightPeer(
  peerIds: readonly string[],
  presence: Readonly<Record<string, unknown>>,
  self: string | undefined,
  access?: Readonly<Record<string, 'edit' | 'view' | undefined>>,
): string | undefined {
  return peerIds.find((id) => id !== self && access?.[id] !== 'view' && parsePresence(presence[id]).spotlight === true);
}

/** Lock owner of one node: another peer editing that node (advisory sync server lock, short TTL). */
export type LockOwner = { peerId: string; name: string; color: string };

/** Node → lock holding peer map. One node locked by two peers (should not happen) → the first peer wins. */
export function lockOwners(peers: readonly (LockOwner & { locks?: readonly string[] | undefined })[]): Map<string, LockOwner> {
  const out = new Map<string, LockOwner>();
  for (const p of peers) {
    for (const id of p.locks ?? []) if (!out.has(id)) out.set(id, { peerId: p.peerId, name: p.name, color: p.color });
  }
  return out;
}

/**
 * Nodes changed directly by ops (op `id`), the same as the server lock checks. Composite address
 * `<instance>/<node>` also includes its outermost instance; local refs `@…` (new nodes) are skipped.
 */
export function opTargets(ops: readonly DocOp[]): string[] {
  const out = new Set<string>();
  const addAddress = (id: string) => {
    if (id.startsWith('@')) return;
    out.add(id);
    const head = id.split('/')[0]!;
    if (head !== id) out.add(head);
  };
  for (const op of ops) {
    if ('id' in op && typeof op.id === 'string') addAddress(op.id);
    // add/insert/move write INTO parentId; a composite slot `<instance>/<slot>` also marks its outermost instance.
    // parentId null = the page (not a lockable node); a `@ref` address of a new node cannot be owned by a peer yet.
    if ((op.op === 'add' || op.op === 'insert' || op.op === 'move') && typeof op.parentId === 'string') addAddress(op.parentId);
  }
  return [...out];
}

/** First peer holding a lock on a node changed by the ops; undefined = safe to send. */
export function lockConflict(ops: readonly DocOp[], owners: ReadonlyMap<string, LockOwner>): LockOwner | undefined {
  if (owners.size === 0) return undefined;
  for (const id of opTargets(ops)) {
    const owner = owners.get(id);
    if (owner) return owner;
  }
  return undefined;
}

/** Toast text when an edit is held because another peer is editing the node (unknown name → "Someone"). */
export const lockedText = (name: string | undefined): string => `${name?.trim() || 'Someone'} is editing this layer. Try again in a moment.`;

/** Compact peer for collaboration UI (chips, peer list, layer markers). */
export type PeerRef = { peerId: string; name: string; color: string };

/** Other peers currently following `self` (presence `following`), in peer list order. */
export function followersOf<P extends PeerRef>(peers: readonly P[], presence: ReadonlyMap<string, PeerPresence>, self: string | undefined): P[] {
  if (!self) return [];
  return peers.filter((p) => p.peerId !== self && presence.get(p.peerId)?.following === self);
}

/** Follower marker text: one name, two names, or a count. */
export function followersText(names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  if (names.length === 1) return `${names[0]} is following you`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are following you`;
  return `${names.length} people are following you`;
}

/** Peer on one Layers row: `editing` = node locked by that peer (being edited), otherwise just selected. */
export type LayerPeer = PeerRef & { editing: boolean };

/**
 * Node → peers selecting or editing it map (for color dots in the Layers panel). A peer appears once per
 * node; editors first, then peer list order.
 */
export function layerPeers(peers: readonly (PeerRef & { selection?: readonly string[] | undefined; locks?: readonly string[] | undefined })[]): Map<string, LayerPeer[]> {
  const out = new Map<string, LayerPeer[]>();
  const add = (id: string, p: PeerRef, editing: boolean) => {
    const list = out.get(id) ?? [];
    const at = list.findIndex((x) => x.peerId === p.peerId);
    if (at >= 0) {
      if (editing) list[at] = { ...list[at]!, editing: true };
    } else list.push({ peerId: p.peerId, name: p.name, color: p.color, editing });
    out.set(id, list);
  };
  for (const p of peers) {
    for (const id of p.locks ?? []) add(id, p, true);
    for (const id of p.selection ?? []) add(id, p, false);
  }
  for (const list of out.values()) list.sort((a, b) => Number(b.editing) - Number(a.editing));
  return out;
}
