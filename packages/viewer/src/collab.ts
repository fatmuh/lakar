// Logika murni presence ala Figma di room `@lakar/sync`: sanitasi payload presence peer (datang dari jaringan,
// tidak dipercaya), kamera untuk mengikuti viewport peer (Follow), deteksi peer yang sedang Spotlight, dan
// pemfilteran kursor/seleksi peer ke halaman yang sedang dilihat, serta lock node milik peer (sync server).
import { sanitizeDisplayText, type DocOp } from '@lakar/schema';

/** Kotak di koordinat dokumen (x, y kiri-atas). */
export type ViewRect = { x: number; y: number; w: number; h: number };

/**
 * Payload presence yang disiarkan viewer. Semua field opsional — klien lama hanya mengirim cursor+selection,
 * agen MCP bisa mengirim bentuk lain.
 */
export type PeerPresence = {
  cursor?: { x: number; y: number } | null;
  selection?: string[];
  /** Halaman yang sedang dilihat peer (id page). */
  page?: string;
  /** Area dokumen yang tampil di layar peer (untuk Follow). */
  view?: ViewRect;
  /** Teks cursor chat yang sedang diketik/ditampilkan peer. */
  chat?: string;
  /** Peer meminta semua orang mengikuti layarnya. */
  spotlight?: boolean;
  /** peerId yang sedang diikuti peer ini (Follow atau Spotlight) — untuk penanda "following you". */
  following?: string;
};

/** Batas ukuran field presence supaya peer nakal tidak bisa membanjiri UI. */
export const CHAT_MAX = 140;
export const PRESENCE_SELECTION_MAX = 200;
const ID_MAX = 200;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Bersihkan presence mentah peer: field berbentuk salah dibuang, string/array dipotong ke batas. */
export function parsePresence(input: unknown): PeerPresence {
  if (!isObj(input)) return {};
  // Daemon dan web client mengirim `{type:'presence', presence:{…}}`; sync server meneruskan sisa pesan apa adanya,
  // jadi peer menerima payload terbungkus satu level `presence`. Isi pembungkus itu yang dibaca (field datar klien
  // lain tetap berlaku sebagai cadangan).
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

/** Presence peer berlaku di halaman `page`? Peer tanpa info halaman (klien lama) dianggap di halaman yang sama. */
export const onPage = (p: PeerPresence, page: string | undefined): boolean => p.page === undefined || page === undefined || p.page === page;

/** Area dokumen yang tampil untuk kamera `cam` di viewport `w×h` piksel. */
export function viewOf(cam: { x: number; y: number; z: number }, w: number, h: number): ViewRect {
  return { x: (0 - cam.x) / cam.z, y: (0 - cam.y) / cam.z, w: w / cam.z, h: h / cam.z };
}

/**
 * Kamera yang memperlihatkan seluruh `view` peer di viewport kita (`w×h`) dengan pusat sama — viewport beda rasio
 * tetap menampilkan semua yang dilihat peer (letterbox), zoom dijepit ke rentang canvas.
 */
export function followCam(view: ViewRect, w: number, h: number, clamp: (z: number) => number): { x: number; y: number; z: number } {
  const z = clamp(Math.min(w / view.w, h / view.h));
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  return { z, x: w / 2 - cx * z, y: h / 2 - cy * z };
}

/** Kamera hampir sama (hindari render ulang tiap pesan presence yang tidak menggeser apa pun). */
export const sameCam = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): boolean =>
  Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.z - b.z) < 1e-4;

/**
 * Peer yang sedang Spotlight (selain diri sendiri). Beberapa sekaligus → yang paling awal di daftar peer
 * (urutan join) menang, supaya semua klien sepakat tanpa koordinasi.
 */
export function spotlightPeer(
  peerIds: readonly string[],
  presence: Readonly<Record<string, unknown>>,
  self: string | undefined,
  access?: Readonly<Record<string, 'edit' | 'view' | undefined>>,
): string | undefined {
  return peerIds.find((id) => id !== self && access?.[id] !== 'view' && parsePresence(presence[id]).spotlight === true);
}

/** Pemilik lock satu node: peer lain yang sedang mengedit node itu (lock advisory sync server, TTL pendek). */
export type LockOwner = { peerId: string; name: string; color: string };

/** Peta node → peer pemegang lock. Satu node di-lock dua peer (seharusnya tidak terjadi) → peer pertama menang. */
export function lockOwners(peers: readonly (LockOwner & { locks?: readonly string[] | undefined })[]): Map<string, LockOwner> {
  const out = new Map<string, LockOwner>();
  for (const p of peers) {
    for (const id of p.locks ?? []) if (!out.has(id)) out.set(id, { peerId: p.peerId, name: p.name, color: p.color });
  }
  return out;
}

/**
 * Node yang diubah langsung oleh ops (`id` op), sama dengan yang dicek lock server. Alamat komposit
 * `<instance>/<node>` ikut menyertakan instance terluarnya; ref lokal `@…` (node baru) dilewati.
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
    // add/insert/move menulis KE parentId; composite slot `<instance>/<slot>` ikut menandai instance terluarnya.
    // parentId null = halaman (bukan node yang bisa di-lock); alamat `@ref` node baru belum bisa dimiliki peer.
    if ((op.op === 'add' || op.op === 'insert' || op.op === 'move') && typeof op.parentId === 'string') addAddress(op.parentId);
  }
  return [...out];
}

/** Peer pertama yang memegang lock pada node yang diubah ops; undefined = aman dikirim. */
export function lockConflict(ops: readonly DocOp[], owners: ReadonlyMap<string, LockOwner>): LockOwner | undefined {
  if (owners.size === 0) return undefined;
  for (const id of opTargets(ops)) {
    const owner = owners.get(id);
    if (owner) return owner;
  }
  return undefined;
}

/** Teks toast saat edit ditahan karena node sedang diedit peer lain (nama tak dikenal → "Someone"). */
export const lockedText = (name: string | undefined): string => `${name?.trim() || 'Someone'} is editing this layer. Try again in a moment.`;

/** Peer ringkas untuk UI kolaborasi (chip, daftar peer, penanda layer). */
export type PeerRef = { peerId: string; name: string; color: string };

/** Peer lain yang sedang mengikuti `self` (presence `following`), urut daftar peer. */
export function followersOf<P extends PeerRef>(peers: readonly P[], presence: ReadonlyMap<string, PeerPresence>, self: string | undefined): P[] {
  if (!self) return [];
  return peers.filter((p) => p.peerId !== self && presence.get(p.peerId)?.following === self);
}

/** Teks penanda pengikut: satu nama, dua nama, atau jumlah. */
export function followersText(names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  if (names.length === 1) return `${names[0]} is following you`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are following you`;
  return `${names.length} people are following you`;
}

/** Peer pada satu baris Layers: `editing` = node di-lock peer itu (sedang diedit), selain itu sekadar dipilih. */
export type LayerPeer = PeerRef & { editing: boolean };

/**
 * Peta node → peer yang memilih atau mengeditnya (untuk titik warna di panel Layers). Satu peer muncul sekali per
 * node; yang mengedit didahulukan, lalu urut daftar peer.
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
