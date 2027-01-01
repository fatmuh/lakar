// Klien room `@lakar/sync` di dalam lakard (spec-collab-cloud story 5): jembatan antara koneksi
// WebSocket `/room/<token>` dan mesin route `DocTransport` — pola yang sama dengan SyncClient milik
// mcp (file ini adalah inti transport yang diekstrak; sync-client.ts di mcp kini wrapper tipis di
// atasnya, jadi perilaku tool MCP lewat `--server` identik). Dipakai `RoomRegistry` (rooms.ts) untuk
// memasang dokumen room sebagai slug `room-<token6>` sehingga seluruh route viewer/agent berjalan
// pada replika lokal: baca → replika; tulis → ops `DocOp` mentah `{type:'ops', baseRev, ops}`.
//
// KONTRAK DETERMINISTIK (protocol.ts @lakar/sync): ops broadcast dan ops sendiri (seed/`at` ada di
// `ack`) WAJIB diterapkan lewat `applySeeded` = transact(doc, ops, {random: seededRandom(seed),
// now: () => new Date(at)}). IdAllocator default akan menghasilkan ID berbeda → replika divergen.
// Replika divergen/gap rev → `{type:'resync'}` → welcome baru menggantikan seluruh state.
//
// Protokol wire diduplikasi tipis dari services/sync/src/protocol.ts (sama seperti sync-client.ts):
// daemon tidak bergantung pada paket @lakar/sync (arah dependensi EDGES), hanya pada `ws`.
import WebSocket from 'ws';
import { ErrorCode, LAKAR_VERSION, LakarDocument, LakarError, OPS_MAX, SCHEMA_VERSION, sanitizePeerDisplayName, type ApiResult, type DocOp } from '@lakar/schema';
import { DocTransport, applySeeded, type CommitBuild, type DocCommitOutcome, type DocTransportBackend, type DocTransportOptions } from './doc-transport.js';

// ---------------------------------------------------------------------------
// Pesan server → klien (mirror services/sync/src/protocol.ts — diduplikasi tipis
// supaya daemon tidak menarik modul @lakar/sync).
// ---------------------------------------------------------------------------

export type RoomPeer = { peerId: string; name: string; kind: 'human' | 'agent'; access: 'edit' | 'view'; presence?: unknown; locks?: string[] };
type OpErrorBody = { code: string; message: string; hint?: string };

export type ServerMessage =
  | { type: 'welcome'; peerId: string; rev: number; doc: unknown; peers: RoomPeer[] }
  | { type: 'peer_join'; peer: RoomPeer }
  | { type: 'peer_leave'; peerId: string }
  | { type: 'ack'; rev: number; refs: Record<string, string>; created: unknown[]; seed: string; at: string }
  | { type: 'ops'; rev: number; ops: DocOp[]; seed: string; at: string; from: { peerId: string; name: string; kind: string } }
  | { type: 'rejected'; rev: number }
  | { type: 'opError'; error: OpErrorBody }
  | { type: 'peer'; peerId: string; presence: unknown }
  | { type: 'locked'; peerId?: string; by?: string; nodeIds: string[] }
  | { type: 'unlocked'; peerId: string; nodeIds: string[] };

/** `detailCode` penolakan ops karena node sedang di-lock peer lain (viewer memetakannya ke teks UI). */
export const NODE_LOCKED_DETAIL = 'NODE_LOCKED';
/** Batas lock per peer yang disimpan (payload jaringan tidak dipercaya). */
export const PEER_LOCKS_MAX = 500;

/** ID node valid dari daftar mentah jaringan: string non-kosong ≤200 karakter, unik, dibatasi `PEER_LOCKS_MAX`. */
const cleanIds = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].slice(0, PEER_LOCKS_MAX) : [];

/** Salinan peer dengan `locks` bersih (tanpa field bila kosong). */
const withLocks = (peer: RoomPeer, locks: string[]): RoomPeer => {
  const { locks: _old, ...rest } = peer;
  return locks.length ? { ...rest, locks } : rest;
};

/** Kode close WS: token tak dikenal/salah (CLOSE_BAD_TOKEN di @lakar/sync). */
const CLOSE_BAD_TOKEN = 4001;

/** Error fatal permanen yang dilihat pemanggil (token salah, skew skema). */
export type RoomFatal = { code: ErrorCode; message: string; hint?: string };

/** Hook peristiwa room untuk registry/UI; semua dipanggil dari rantai pesan serial. */
export type RoomClientHooks = {
  /** Replika berganti (welcome/resync/ops broadcast/commit kita); `prev` = replika sebelumnya (undefined = welcome pertama). */
  onDoc?: (doc: LakarDocument, prev: LakarDocument | undefined) => void;
  /** Daftar peer berubah atau status koneksi berubah — dipakai chip presence di viewer. */
  onPeers?: (peers: RoomPeer[], connected: boolean) => void;
  /** Presence peer tertentu berubah (kursor/seleksi jarak jauh). */
  onPresence?: (peerId: string, presence: unknown) => void;
  /** Error permanen (token salah / room diarsip / skew skema). */
  onFatal?: (fatal: RoomFatal) => void;
};

type PendingCommit = {
  /** Pembangun payload ops — dipanggil pada replika TERKINI setiap kali ops akan dikirim (DocTransport). */
  build: CommitBuild;
  /** Payload terakhir yang dikirim: ops + deskripsi + baseRev = rev dokumen dasar build (bukan replika kini). */
  built: { ops: DocOp[]; description: string; baseRev: number } | undefined;
  /** Sudah dicoba ulang sekali sesudah `rejected`+resync (maksimal satu retry). */
  retried: boolean;
  /** Menunggu welcome hasil `resync` sebelum payload dibangun ulang pada replika segar. */
  resend: boolean;
  /** Generasi kirim: `go` tertunda (sendDelayMs) dibatalkan bila pengiriman baru dijadwalkan. */
  gen: number;
  /** ack ter-ack tapi apply lokal gagal → menunggu welcome resync supaya outcome membawa doc ASLI (bounded). */
  awaitDoc: { created: unknown[]; refs: Record<string, string>; timer: NodeJS.Timeout } | undefined;
  resolve: (o: DocCommitOutcome) => void;
  reject: (e: unknown) => void;
};

export type RoomClientOptions = {
  /** Nama peer saat join (default: `peerName` agen, `name`, lalu 'lakar'). */
  name?: string;
  /** Jenis peer yang dilaporkan ke room (default 'human'; mcp memakai 'agent'). */
  kind?: 'human' | 'agent';
  /** Slug yang dilaporkan `DocTransport` di responsnya (default: `doc.id` replika, 'room' sebelum welcome). */
  slug?: string;
  /** Nama klien untuk sesi `DocTransport` (riwayat/author lokal; default 'lakar-viewer'). */
  client?: string;
  /** Backoff reconnect: awal (default 250ms), digandakan sampai `max` (default 30s), reset saat welcome. */
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Hook tes: tunda pengiriman ops (ms) — memaksa race commit untuk menguji jalur `rejected`. */
  sendDelayMs?: number;
  /** Hook tes: dipanggil setiap kali klien meminta resync. */
  onResync?: () => void;
  /** Opsi diteruskan ke `DocTransport` (mis. katalog ikon palsu untuk tes). */
  transport?: DocTransportOptions;
  /**
   * Dipanggil sesudah payload ops dibangun dan sebelum dikirim (unggah gambar yang dibawanya, spec-room-assets).
   * undefined = kirim langsung. Penolakan diabaikan: edit tidak gagal karena gambar.
   */
  beforeSend?: (ops: readonly DocOp[]) => Promise<void> | undefined;
  /** Peristiwa room (ops, peer, presence, fatal) untuk ActivityBus/UI. */
  hooks?: RoomClientHooks;
  /**
   * Nilai header `Authorization` saat menyambung (room tim: session akun). Dibaca ulang setiap sambungan supaya
   * sign-in ulang atau sign-out langsung berlaku. undefined → tanpa header (perilaku room biasa).
   */
  authorization?: () => Promise<string | undefined>;
};

/** Error retryable saat koneksi putus (server down / menyambung ulang). */
const unavailable = (url: string) =>
  new LakarError('EXEC_ERROR', `sync server ${url} tidak terjangkau (koneksi terputus, menyambung ulang)`, {
    hint: 'tool gagal sementara selama server down; koneksi tersambung kembali otomatis begitu server hidup',
    retryable: true,
  });

/** Token room adalah capability — di log/status hanya 6 karakter pertama + elipsis. */
export const maskToken = (token: string): string => `${token.slice(0, 6)}…`;

/**
 * Normalisasi URL server room → origin `ws(s)://` tanpa path, userinfo, maupun garis miring di ujung.
 * Dipakai `this.url` (jadi status/list/error tidak pernah membawa kredensial — auth room lewat token,
 * userinfo malah merusak WS) dan dedup join `RoomRegistry` (server sama dengan ejaan berbeda → satu room).
 */
export function normalizeRoomServer(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`URL server tidak valid ${JSON.stringify(url)} (contoh: wss://sync.lakar.dev atau http://127.0.0.1:7575)`);
  }
  const proto = { 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'ws:', 'wss:': 'wss:' }[parsed.protocol];
  if (!proto) throw new Error(`protokol ${parsed.protocol} tidak didukung — pakai ws(s):// atau http(s)://`);
  parsed.protocol = proto;
  // Path non-root akan dijatuhkan URL join `/room/<token>` — gagal cepat, bukan loop reconnect diam-diam.
  if (parsed.pathname !== '/') {
    throw new Error(`URL ${JSON.stringify(url)} berisi path ${JSON.stringify(parsed.pathname)} — pakai origin saja, mis. ${parsed.origin}`);
  }
  // Kredensial URL bukan bagian identitas server: dibuang supaya tidak bocor ke status()/list()/pesan error.
  parsed.username = '';
  parsed.password = '';
  return parsed.toString().replace(/\/+$/, '');
}

/** Nama peer aman di wire/log: hanya ASCII tampak + spasi, dipangkas, maks 64 karakter; kosong → undefined. */
export const sanitizePeerName = (name: string | undefined): string | undefined => {
  const v = name
    ?.replace(/[^ -~]/g, '')
    .trim()
    .slice(0, 64)
    .trim();
  return v || undefined;
};


// ---------------------------------------------------------------------------
// Validasi bentuk pesan server. Server sync adalah peer tepercaya-relatif, tetapi schemaVersion room bisa
// maju dan token share membuat jaringan peer berada dalam model ancaman; pesan berbentuk salah harus di-drop,
// bukan mengalir sebagai undefined ke state UI/replika.
// ---------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 512): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isRev = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isId = (v: unknown): v is string => isStr(v, 200);
const isPresenceSize = (v: unknown): boolean => {
  try {
    const j = JSON.stringify(v);
    return typeof j === 'string' && j.length <= PRESENCE_JSON_MAX;
  } catch {
    return false;
  }
};

function validPeer(v: unknown): RoomPeer | undefined {
  if (!isObj(v) || !isId(v.peerId) || !isStr(v.name, 200)) return undefined;
  if (v.kind !== 'human' && v.kind !== 'agent') return undefined;
  if (v.access !== 'edit' && v.access !== 'view') return undefined;
  // Nama peer adalah teks tampil tak tepercaya: Cc/Cf (bidi/zero-width) dibuang, whitespace dinormalisasi,
  // dan panjangnya mengikuti batas nama outbound; nama yang habis tersanitasi memakai fallback netral.
  const name = sanitizePeerDisplayName(v.name) ?? 'peer';
  const out: RoomPeer = { peerId: v.peerId, name, kind: v.kind, access: v.access };
  if (v.presence !== undefined && isPresenceSize(v.presence)) out.presence = v.presence;
  const locks = cleanIds(v.locks);
  if (locks.length) out.locks = locks;
  return out;
}

function validRefs(v: unknown): Record<string, string> {
  if (!isObj(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, 200)) if (isId(k) && isId(x)) out[k] = x;
  return out;
}

function validNodeIds(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > PEER_LOCKS_MAX) return undefined;
  const ids = v.filter((x): x is string => isId(x));
  return ids.length === v.length ? ids : undefined;
}

/** Batas wire presence (`peer`) — presence JSON valid maks. 16 KiB plus amplop kecil. */
export const PRESENCE_WIRE_MAX = 20 * 1024;
/** Batas wire pesan kontrol/peer lain (welcome/ops/ack bukan kontrol kecil). */
export const CONTROL_WIRE_MAX = 128 * 1024;
/** Batas wire absolut pesan pembawa dokumen (welcome/ops/ack); juga dipasang sebagai maxPayload ws. */
export const DOCUMENT_WIRE_MAX = 16 * 1024 * 1024;

const DOCUMENT_WIRE_TYPES = new Set(['welcome', 'ops', 'ack']);

/**
 * Jenis pesan dari prefix wire TANPA parse JSON. Server protokol menulis `type` sebagai field pertama;
 * frame ber-whitespace raksasa sebelum `type` sengaja tidak diakui sehingga tidak bisa menghindari cap kecil.
 */
function wireType(text: string): string | undefined {
  return /^\s*\{\s*"type"\s*:\s*"([A-Za-z_]+)"\s*[,}]/.exec(text.slice(0, 256))?.[1];
}

/** Cap karakter wire untuk jenis pesan ini; jenis tak dikenal memakai cap kontrol. */
function wireCap(type: string | undefined): number {
  if (type === 'peer') return PRESENCE_WIRE_MAX;
  return type !== undefined && DOCUMENT_WIRE_TYPES.has(type) ? DOCUMENT_WIRE_MAX : CONTROL_WIRE_MAX;
}

/** Panjang byte wire mentah tanpa men-decode frame besar (ws default memberi Buffer). */
function wireBytes(raw: unknown): number {
  if (typeof raw === 'string') return Buffer.byteLength(raw);
  if (Buffer.isBuffer(raw)) return raw.length;
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  if (ArrayBuffer.isView(raw)) return raw.byteLength;
  if (Array.isArray(raw)) return raw.reduce((n, x) => n + wireBytes(x), 0);
  return Buffer.byteLength(String(raw));
}

/** Prefix ASCII/UTF-8 kecil untuk mengenali `type` tanpa men-decode seluruh frame. */
function wirePrefix(raw: unknown): string {
  if (typeof raw === 'string') return raw.slice(0, 256);
  if (Buffer.isBuffer(raw)) return raw.subarray(0, 256).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw, 0, Math.min(256, raw.byteLength)).toString('utf8');
  if (ArrayBuffer.isView(raw)) return Buffer.from(raw.buffer, raw.byteOffset, Math.min(256, raw.byteLength)).toString('utf8');
  return String(raw).slice(0, 256);
}

/** Parse + validasi batas luar pesan JSON server. `doc`/`ops` tetap divalidasi schema/core di titik konsumsi. */
export function parseServerMessage(raw: unknown): ServerMessage | undefined {
  // Cap byte ditegakkan dari panjang wire mentah SEBELUM decode penuh maupun JSON.parse: frame presence/kontrol
  // raksasa tidak boleh memakan memori/CPU parse. maxPayload ws adalah backstop absolut untuk pesan dokumen.
  if (wireBytes(raw) > wireCap(wireType(wirePrefix(raw)))) return undefined;
  const text = String(raw);
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObj(v) || typeof v.type !== 'string') return undefined;
  switch (v.type) {
    case 'welcome': {
      if (!isId(v.peerId) || !isRev(v.rev) || !isObj(v.doc) || !Array.isArray(v.peers) || v.peers.length > 500) return undefined;
      const peers = v.peers.map(validPeer).filter((x): x is RoomPeer => x !== undefined);
      return { type: 'welcome', peerId: v.peerId, rev: v.rev, doc: v.doc, peers };
    }
    case 'peer_join': {
      const peer = validPeer(v.peer);
      return peer ? { type: 'peer_join', peer } : undefined;
    }
    case 'peer_leave':
      return isId(v.peerId) ? { type: 'peer_leave', peerId: v.peerId } : undefined;
    case 'ack':
      if (!isRev(v.rev) || !Array.isArray(v.created) || v.created.length > 500 || !isStr(v.seed, 200) || !isStr(v.at, 100)) return undefined;
      return { type: 'ack', rev: v.rev, refs: validRefs(v.refs), created: v.created, seed: v.seed, at: v.at };
    case 'ops':
      if (!isRev(v.rev) || !Array.isArray(v.ops) || v.ops.length > OPS_MAX || !isStr(v.seed, 200) || !isStr(v.at, 100) || !isObj(v.from) || !isId(v.from.peerId) || typeof v.from.name !== 'string' || typeof v.from.kind !== 'string') return undefined;
      return { type: 'ops', rev: v.rev, ops: v.ops as DocOp[], seed: v.seed, at: v.at, from: { peerId: v.from.peerId, name: sanitizePeerDisplayName(v.from.name) ?? 'peer', kind: v.from.kind.slice(0, 50) } };
    case 'rejected':
      return isRev(v.rev) ? { type: 'rejected', rev: v.rev } : undefined;
    case 'opError':
      if (!isObj(v.error) || !isStr(v.error.code, 100) || typeof v.error.message !== 'string' || v.error.message.length > 2000) return undefined;
      return { type: 'opError', error: { code: v.error.code, message: v.error.message, hint: typeof v.error.hint === 'string' ? v.error.hint.slice(0, 1000) : undefined } };
    case 'peer':
      return isId(v.peerId) ? { type: 'peer', peerId: v.peerId, presence: v.presence } : undefined;
    case 'locked': {
      const nodeIds = validNodeIds(v.nodeIds);
      return nodeIds ? { type: 'locked', peerId: isId(v.peerId) ? v.peerId : undefined, by: typeof v.by === 'string' ? (sanitizePeerDisplayName(v.by) ?? 'peer') : undefined, nodeIds } : undefined;
    }
    case 'unlocked': {
      const nodeIds = validNodeIds(v.nodeIds);
      return nodeIds && isId(v.peerId) ? { type: 'unlocked', peerId: v.peerId, nodeIds } : undefined;
    }
    default:
      return undefined;
  }
}


/** Batas ukuran payload presence satu peer (ephemeral; dokumen/ops tidak dibatasi di sini). */
export const PRESENCE_JSON_MAX = 16 * 1024;
/** Batas pesan presence per peer: klien viewer normal mengirim ≈20 Hz; 30 Hz memberi ruang tetapi menghentikan flood. */
export const PRESENCE_RATE_MAX = 30;
export const PRESENCE_RATE_WINDOW_MS = 1000;

/** Payload presence cukup kecil untuk disimpan/diteruskan UI? (presence ephemeral, jadi payload besar dibuang). */
export function presenceWithinLimit(presence: unknown): boolean {
  if (presence === undefined) return false;
  try {
    return (JSON.stringify(presence)?.length ?? 0) <= PRESENCE_JSON_MAX;
  } catch {
    return false;
  }
}

/** Laju presence agregat berkelanjutan per koneksi (token bucket). */
export const PRESENCE_GLOBAL_RATE_MAX = 120;
/** Burst presence agregat per koneksi; cukup untuk welcome berisi banyak presence awal. */
export const PRESENCE_GLOBAL_BURST_MAX = 240;
/** Batas peerId yang dilacak limiter (memori tetap meski peer rejoin dengan id baru terus). */
export const PRESENCE_TRACKED_PEERS_MAX = 256;

/**
 * Rate limiter presence masuk: window per peer + token bucket agregat per koneksi.
 * Batas ini hanya pertahanan sisi klien: peerId bisa dipilih ulang saat rejoin, jadi ketahanan
 * rejoin sejati tetap membutuhkan penegakan di sync server (sudah dicatat di deferred-work). Bucket
 * agregat memastikan rejoin tidak menambah anggaran presence total koneksi ini.
 */
export class PresenceRateLimiter {
  readonly #hits = new Map<string, number[]>();
  #tokens = PRESENCE_GLOBAL_BURST_MAX;
  #at: number;
  constructor(private readonly now: () => number = () => Date.now()) {
    this.#at = now();
  }

  #refill(t: number): void {
    const elapsed = Math.max(0, t - this.#at);
    this.#at = t;
    this.#tokens = Math.min(PRESENCE_GLOBAL_BURST_MAX, this.#tokens + (elapsed * PRESENCE_GLOBAL_RATE_MAX) / 1000);
  }

  /** Ingat hits peer sebagai entri paling baru; evict tertua di atas cap. */
  #remember(peerId: string, hits: number[]): void {
    this.#hits.delete(peerId);
    this.#hits.set(peerId, hits);
    while (this.#hits.size > PRESENCE_TRACKED_PEERS_MAX) {
      const oldest = [...this.#hits.keys()].find((id) => id !== peerId);
      if (oldest === undefined) break;
      this.#hits.delete(oldest);
    }
  }

  /** Satu presence dari peer boleh lewat? Kostenya dihitung per peer DAN bucket agregat koneksi. */
  allow(peerId: string): boolean {
    const t = this.now();
    this.#refill(t);
    const hits = (this.#hits.get(peerId) ?? []).filter((x) => t - x < PRESENCE_RATE_WINDOW_MS);
    if (this.#tokens < 1) {
      this.#remember(peerId, hits);
      return false;
    }
    if (hits.length >= PRESENCE_RATE_MAX) {
      this.#remember(peerId, hits);
      return false;
    }
    this.#tokens -= 1;
    hits.push(t);
    this.#remember(peerId, hits);
    return true;
  }

  /** Lepas state peer yang keluar room. */
  evict(peerId: string): void {
    this.#hits.delete(peerId);
  }

  /** Welcome authoritative: hanya peer dalam daftar itu yang masih dilacak. */
  retain(peerIds: readonly string[]): void {
    const keep = new Set(peerIds);
    for (const id of [...this.#hits.keys()]) if (!keep.has(id)) this.#hits.delete(id);
  }
}

/**
 * `RoomClient` menjaga replika dokumen room dan menjadi `DocTransportBackend` bagi `backend`
 * (DocTransport): route `/execute`, `/pages`, `/comments`, `/analyze`, `/viewer/undo|redo`,
 * `/viewer/export-code`, `/viewer/documents` berjalan pada replika; route lain → NOT_SUPPORTED.
 */
export class RoomClient implements DocTransportBackend {
  readonly url: string;
  readonly token: string;
  /** Mesin route (baca replika + tulis lewat ops) — sama dengan yang dipakai transport file/daemon. */
  readonly backend: DocTransport;
  readonly #opts: Required<Pick<RoomClientOptions, 'reconnectBaseMs' | 'reconnectMaxMs'>> & RoomClientOptions;
  #ws: WebSocket | undefined;
  #replica: { doc: LakarDocument; rev: number } | undefined;
  #peerId: string | undefined;
  readonly #peers = new Map<string, RoomPeer>();
  #connected = false;
  /** Error permanen (token salah / room diarsip / skew skema): semua call menjawab ini, tanpa reconnect. */
  #fatal: RoomFatal | undefined;
  /** Rantai serial `#onMessage`: satu pesan diproses tuntas (termasuk await apply) sebelum berikutnya. */
  #tail: Promise<void> = Promise.resolve();
  #stopped = false;
  #attempt = 0;
  #timer: NodeJS.Timeout | undefined;
  /** Commit ops yang sedang menunggu jawaban server (satu in-flight; sisanya di `#queue`). */
  #pending: PendingCommit | undefined;
  readonly #queue: PendingCommit[] = [];
  /** Penyedia nama peer/agensi dinamis (mis. header agen tiap panggilan di mcp). */
  #peerNameFn: (() => string | undefined) | undefined;
  /** Penunggu `waitReady()` (resolve saat welcome, reject saat fatal). */
  readonly #readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  readonly #startedAt = new Date();
  readonly #presenceRate = new PresenceRateLimiter();

  constructor(url: string, token: string, options: RoomClientOptions = {}) {
    if (!token) throw new Error('klien room butuh capability token room (field `token` untuk edit, `viewToken` untuk baca)');
    this.token = token;
    this.url = normalizeRoomServer(url);
    // Destruktur dengan default (bukan spread sesudahnya): `reconnectBaseMs: undefined` eksplisit
    // tidak menimpa default → tanpa NaN pada jadwal backoff.
    const { reconnectBaseMs = 250, reconnectMaxMs = 30_000 } = options;
    this.#opts = { ...options, reconnectBaseMs, reconnectMaxMs };
    this.backend = new DocTransport(this, { client: this.#opts.client ?? 'lakar-viewer', ...options.transport });
    this.#connect();
  }

  /** Nama peer saat join: `peerNameFn` (nama agen dinamis) → `name` → 'lakar'. */
  #peerName(): string {
    try {
      return sanitizePeerName(this.#peerNameFn?.()) ?? this.#opts.name ?? 'lakar';
    } catch {
      return this.#opts.name ?? 'lakar';
    }
  }

  /** URL WS join: `/room/<token>?name=<peer>&kind=<kind>`. */
  #wsUrl(): string {
    const u = new URL(`${this.url}/room/${encodeURIComponent(this.token)}`);
    u.searchParams.set('name', this.#peerName());
    u.searchParams.set('kind', this.#opts.kind ?? 'human');
    return u.toString();
  }

  /** Buka koneksi WS baru (dipanggil ulang oleh penjadwal reconnect). */
  #connect(): void {
    if (this.#stopped || this.#fatal) return;
    const auth = this.#opts.authorization;
    if (!auth) return this.#open(undefined);
    void auth()
      .catch(() => undefined)
      .then((header) => {
        if (!this.#stopped && !this.#fatal) this.#open(header);
      });
  }

  #open(authorization: string | undefined): void {
    // `followRedirects` default mati di `ws`: header session tidak pernah ikut ke host lain.
    const ws = new WebSocket(this.#wsUrl(), { maxPayload: DOCUMENT_WIRE_MAX, ...(authorization ? { headers: { authorization } } : {}) });
    this.#ws = ws;
    // Serial: handler async tidak boleh berjalan bersamaan — apply yang tersuspend tidak boleh
    // memasang replika basi DI ATAS welcome/resync yang sudah memasang state lebih baru.
    ws.on('message', (raw) => {
      this.#tail = this.#tail.then(() => this.#onMessage(raw)).catch(() => {});
    });
    ws.on('close', (code) => this.#onClose(code));
    // Error socket tanpa listener membunuh proses; event close selalu menyusul.
    ws.on('error', () => {});
  }

  /** Penjadwalan reconnect dengan backoff eksponensial (reset percobaan saat welcome). */
  #scheduleReconnect(): void {
    if (this.#stopped || this.#fatal) return;
    const delay = Math.min(this.#opts.reconnectBaseMs * 2 ** this.#attempt, this.#opts.reconnectMaxMs);
    this.#attempt += 1;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#connect();
    }, delay);
    this.#timer.unref();
  }

  /** Minta state segar: server menjawab welcome baru yang menggantikan replika + daftar peer. */
  #resync(): void {
    this.#opts.onResync?.();
    this.#send({ type: 'resync' });
  }

  #send(msg: Record<string, unknown>): void {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(msg));
  }

  /**
   * Terapkan ops pada replika dengan kontrak deterministik (seed + at). Gagal apply atau gap rev →
   * replika divergen → resync (welcome baru mengoreksi state).
   */
  async #applyOps(ops: DocOp[], seed: string, at: string): Promise<DocCommitOutcome | undefined> {
    const base = this.#replica;
    if (!base) return undefined;
    try {
      const outcome = await applySeeded(base.doc, ops, seed, at, `room-${this.#peerId ?? 'join'}`, 'room broadcast');
      // Stale-apply guard: replika diganti selama apply (welcome/resync lebih baru) → hasil basi
      // dibuang; state welcome sudah authoritative, resync berjaga-jaga bila ada yang terlewat.
      if (this.#replica !== base) {
        this.#resync();
        return undefined;
      }
      this.#replica = { doc: outcome.doc, rev: outcome.doc.rev };
      this.#opts.hooks?.onDoc?.(outcome.doc, base.doc);
      return outcome;
    } catch {
      this.#resync();
      return undefined;
    }
  }

  /** Presence masuk boleh dipakai UI? Ukuran dan kuota per-peer+agregat dihitung sekali di sini. */
  #acceptPresence(peerId: string, presence: unknown): boolean {
    return presenceWithinLimit(presence) && this.#presenceRate.allow(peerId);
  }

  /** Peer dari welcome/peer_join: presence yang dibawanya juga memakan kuota agregat (anti bypass rejoin). */
  #admitPeer(peer: RoomPeer): RoomPeer {
    if (peer.presence === undefined || this.#acceptPresence(peer.peerId, peer.presence)) return peer;
    const { presence: _drop, ...rest } = peer;
    return rest;
  }

  async #onMessage(raw: unknown): Promise<void> {
    let msg: ServerMessage | undefined;
    try {
      msg = parseServerMessage(raw);
    } catch {
      return;
    }
    if (!msg) return;
    switch (msg.type) {
      case 'welcome': {
        // Dokumen room dipastikan skema terkini oleh server (create menolak versi lama); validasi
        // `LakarDocument.parse` di sini menangkap skew skema daemon/server secara eksplisit (→ fatal).
        let doc: LakarDocument;
        try {
          doc = LakarDocument.parse(msg.doc);
        } catch (e) {
          this.#fatal = {
            code: 'VERSION_MISMATCH',
            message: `dokumen room tidak cocok dengan skema lakard ini: ${e instanceof LakarError ? e.message : String(e)}`,
            hint: 'perbarui lakard atau minta dokumen disimpan dengan versi terkini',
          };
          this.#opts.hooks?.onFatal?.(this.#fatal);
          // Join langsung gagal dengan alasan ini, bukan menunggu batas waktu welcome.
          const err = new LakarError(this.#fatal.code, this.#fatal.message, { hint: this.#fatal.hint });
          for (const w of this.#readyWaiters.splice(0)) w.reject(err);
          this.#ws?.close();
          return;
        }
        const prevDoc = this.#replica?.doc;
        this.#replica = { doc, rev: msg.rev };
        this.#peerId = msg.peerId;
        this.#peers.clear();
        this.#presenceRate.retain([msg.peerId, ...msg.peers.map((p) => p.peerId)]);
        for (const p of msg.peers) {
          const admitted = this.#admitPeer(p);
          this.#peers.set(admitted.peerId, withLocks(admitted, cleanIds(admitted.locks)));
        }
        this.#connected = true;
        this.#attempt = 0;
        this.#opts.hooks?.onDoc?.(doc, prevDoc);
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], true);
        for (const w of this.#readyWaiters.splice(0)) w.resolve();
        const pending = this.#pending;
        if (pending?.awaitDoc) {
          // Welcome resync untuk commit yang apply-nya gagal pasca-ack: kembalikan doc ASLI
          // (bukan doc tiruan) supaya rev/docId yang diteruskan ke respons route selalu valid.
          const { created, refs, timer } = pending.awaitDoc;
          clearTimeout(timer);
          pending.awaitDoc = undefined;
          this.#pending = undefined;
          pending.resolve({ doc, inverse: [], created: created as DocCommitOutcome['created'], refs });
          this.#pump();
        } else if (pending?.resend) {
          // Commit yang ditolak (`rejected`) dikirim ulang dengan payload BARU pada replika segar — SEKALI.
          pending.resend = false;
          this.#sendOps(pending);
        }
        return;
      }
      case 'ops': {
        if (!this.#replica) return;
        if (msg.rev !== this.#replica.rev + 1) {
          // Gap rev = broadcast terlewat → resync alih-alih menerapkan di atas state basi.
          this.#resync();
          return;
        }
        await this.#applyOps(msg.ops, msg.seed, msg.at);
        return;
      }
      case 'ack': {
        const pending = this.#pending;
        if (!pending) return;
        if (this.#replica && this.#replica.rev !== msg.rev - 1) {
          // Replika meleset dari rev yang di-ack (broadcast terlewat) → resync dan gagalkan commit.
          this.#pending = undefined;
          this.#resync();
          pending.reject(new LakarError('CONFLICT', 'replika tertinggal dari rev ack server; dokumen disegarkan lewat resync', { hint: 'ulangi perubahan ini', retryable: true }));
          this.#pump();
          return;
        }
        const outcome = await this.#applyOps(pending.built?.ops ?? [], msg.seed, msg.at);
        if (outcome) {
          this.#pending = undefined;
          pending.resolve({ ...outcome, created: msg.created as DocCommitOutcome['created'], refs: msg.refs });
          this.#pump();
          return;
        }
        // Apply lokal gagal → resync sudah diminta dari #applyOps; ops tetap ter-commit di server.
        // Tunggu welcome resync (bounded 10s) supaya outcome.doc = doc ASLI, bukan replika tiruan.
        pending.awaitDoc = {
          created: msg.created,
          refs: msg.refs,
          timer: setTimeout(() => {
            if (this.#pending !== pending || !pending.awaitDoc) return;
            pending.awaitDoc = undefined;
            this.#pending = undefined;
            pending.reject(
              new LakarError('EXEC_ERROR', 'commit ter-ack server tetapi state segar (resync) tidak tiba dalam 10 detik', {
                hint: 'perubahan mungkin sudah diterapkan server; inspect/list_boards untuk keadaan kini',
                retryable: true,
              }),
            );
            this.#pump();
          }, 10_000),
        };
        pending.awaitDoc.timer.unref();
        return;
      }
      case 'rejected': {
        const pending = this.#pending;
        if (!pending) return;
        if (!pending.retried) {
          // baseRev basi: resync lalu BANGUN ULANG payload pada replika segar SEKALI (retry kedua →
          // CONFLICT). Ops lama tidak di-replay verbatim — op turunan-konten (setComments, execute)
          // dibangun dari doc segar supaya tidak menimpa edit peer yang mendarat selama resync.
          pending.retried = true;
          pending.resend = true;
          pending.built = undefined;
          this.#resync();
          return;
        }
        this.#pending = undefined;
        pending.reject(
          new LakarError('CONFLICT', `ops ditolak server dua kali (rev room kini ${msg.rev}) — dokumen disegarkan`, {
            hint: 'perubahan lain lebih dulu masuk; inspect/list_boards untuk keadaan kini lalu ulangi',
            retryable: false,
          }),
        );
        this.#pump();
        return;
      }
      case 'opError': {
        const pending = this.#pending;
        this.#pending = undefined;
        // Kode wire dari server divalidasi ke enum — kode asing dipetakan ke EXEC_ERROR retryable.
        const parsed = ErrorCode.safeParse(msg.error.code);
        const code = parsed.success ? parsed.data : 'EXEC_ERROR';
        pending?.reject(
          new LakarError(code, msg.error.message, {
            hint: msg.error.hint,
            retryable: code === 'EXEC_ERROR',
          }),
        );
        this.#pump();
        return;
      }
      case 'locked': {
        // Bentuk penolakan (`by`): ops kita menyentuh node yang di-lock peer lain (advisory, TTL 2s).
        if (msg.by !== undefined && this.#pending) {
          const pending = this.#pending;
          this.#pending = undefined;
          pending.reject(
            new LakarError('CONFLICT', `ops menyentuh node yang sedang di-lock peer ${msg.by} (${cleanIds(msg.nodeIds).join(', ')})`, {
              hint: 'lock bersifat sementara (TTL 2 detik); ulangi sebentar lagi',
              retryable: true,
              detailCode: NODE_LOCKED_DETAIL,
            }),
          );
          this.#pump();
          return;
        }
        // Bentuk siaran (`peerId`, tanpa `by`): peer lain mulai mengedit node ini → simpan di `locks` peer itu.
        if (msg.by === undefined) this.#updateLocks(msg.peerId, msg.nodeIds, true);
        return;
      }
      case 'peer_join': {
        const admitted = this.#admitPeer(msg.peer);
        this.#peers.set(admitted.peerId, withLocks(admitted, cleanIds(admitted.locks)));
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
        return;
      }
      case 'peer_leave':
        this.#peers.delete(msg.peerId);
        this.#presenceRate.evict(msg.peerId);
        this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
        return;
      case 'peer': {
        // Presence ephemeral dan tidak dipercaya: payload raksasa/flood dibuang di tepi klien sebelum
        // ActivityBus/React menyimpannya. Pesan dokumen/ops tidak lewat jalur ini.
        if (!this.#acceptPresence(msg.peerId, msg.presence)) return;
        const p = this.#peers.get(msg.peerId);
        if (p) p.presence = msg.presence;
        this.#opts.hooks?.onPresence?.(msg.peerId, msg.presence);
        return;
      }
      case 'unlocked':
        this.#updateLocks(msg.peerId, msg.nodeIds, false);
        return;
      default:
        return;
    }
  }

  /**
   * Tambah/lepas lock node milik peer lain (siaran `locked`/`unlocked`) lalu kabari `onPeers`. Peer tak dikenal,
   * diri sendiri, atau tanpa perubahan → diam (tidak ada event peers kosong).
   */
  #updateLocks(peerId: unknown, nodeIds: unknown, add: boolean): void {
    if (typeof peerId !== 'string' || peerId === this.#peerId) return;
    const peer = this.#peers.get(peerId);
    if (!peer) return;
    const ids = cleanIds(nodeIds);
    const prev = peer.locks ?? [];
    const next = add ? [...new Set([...prev, ...ids])].slice(0, PEER_LOCKS_MAX) : prev.filter((id) => !ids.includes(id));
    if (next.length === prev.length && next.every((id, i) => id === prev[i])) return;
    this.#peers.set(peerId, withLocks(peer, next));
    this.#opts.hooks?.onPeers?.([...this.#peers.values()], this.#connected);
  }

  /** Tolak commit di udara + antrean (koneksi putus, fatal, atau klien ditutup). Idempotent. */
  #failInFlight(err: Error): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending?.awaitDoc) {
      clearTimeout(pending.awaitDoc.timer);
      pending.awaitDoc = undefined;
    }
    pending?.reject(err);
    for (const p of this.#queue.splice(0)) p.reject(err);
  }

  #onClose(code: number): void {
    const wasConnected = this.#connected;
    this.#connected = false;
    this.#ws = undefined;
    if (!this.#stopped && code === CLOSE_BAD_TOKEN) {
      // Token salah/room tidak ada = permanen: cek SEBELUM gagal generik supaya commit di udara
      // dan waiter waitReady dijawab FORBIDDEN (bukan EXEC_ERROR "tidak terjangkau").
      this.#fatal = {
        code: 'FORBIDDEN',
        message: 'token join ditolak sync server (room tidak ada, token salah, atau room sudah diarsip)',
        hint: 'pakai token room dari respons create (field `token` untuk edit, `viewToken` untuk baca)',
      };
      const err = new LakarError('FORBIDDEN', this.#fatal.message, { hint: this.#fatal.hint });
      this.#opts.hooks?.onFatal?.(this.#fatal);
      this.#failInFlight(err);
      for (const w of this.#readyWaiters.splice(0)) w.reject(err);
      return;
    }
    // Commit di udara dan antrean gagal retryable — kondisi dokumen tidak berubah dari sisi klien.
    this.#failInFlight(unavailable(this.url));
    if (this.#stopped) return;
    if (wasConnected || this.#peers.size) this.#opts.hooks?.onPeers?.([...this.#peers.values()], false);
    this.#scheduleReconnect();
  }

  /** Antre commit ops (FIFO satu in-flight); dipanggil DocTransport lewat `backend.commit`. */
  #enqueueCommit(build: CommitBuild): Promise<DocCommitOutcome> {
    if (this.#fatal) return Promise.reject(new LakarError(this.#fatal.code, this.#fatal.message, { hint: this.#fatal.hint }));
    if (!this.#connected || !this.#replica) return Promise.reject(unavailable(this.url));
    return new Promise<DocCommitOutcome>((resolve, reject) => {
      const pending: PendingCommit = { build, built: undefined, retried: false, resend: false, gen: 0, awaitDoc: undefined, resolve, reject };
      if (this.#pending) {
        // Jalur tulis sudah diserialkan DocumentLocks DocTransport — antre defensif bila pemakaian lain.
        this.#queue.push(pending);
        return;
      }
      this.#pending = pending;
      this.#sendOps(pending);
    });
  }

  /** Proses antrean commit berikutnya (dipanggil tiap settle: ack/rejected/opError/locked). */
  #pump(): void {
    if (this.#pending || !this.#connected) return;
    const next = this.#queue.shift();
    if (!next) return;
    this.#pending = next;
    this.#sendOps(next);
  }

  /**
   * Bangun payload ops pada replika terkini lalu kirim `{type:'ops', baseRev, ops, desc}`.
   * `baseRev` SELALU rev dokumen yang dipakai `build` (ditangkap sebelum await) — broadcast yang
   * mendarat antara build dan kirim paling-paling membuat server menjawab `rejected` (resync +
   * build ulang di replika segar), tidak pernah ops dibangun di R dikirim dengan baseRev R+1.
   */
  #sendOps(pending: PendingCommit): void {
    const gen = ++pending.gen;
    const go = async () => {
      if (this.#pending !== pending || pending.gen !== gen || pending.resend) return;
      const base = this.#replica?.doc;
      if (!base) return;
      let payload;
      try {
        payload = await pending.build(base);
      } catch (e) {
        // Payload gagal dibangun pada replika ini (mutator/preview melempar) → gagalkan commit, bukan kirim.
        if (this.#pending === pending) {
          this.#pending = undefined;
          pending.reject(e);
          this.#pump();
        }
        return;
      }
      if (this.#pending !== pending || pending.gen !== gen || pending.resend || !this.#replica) return;
      if (payload === null) {
        // Tidak ada yang perlu ditulis pada replika segar (mis. resolve idempoten pasca-resync):
        // commit selesai tanpa rev baru, outcome = replika apa adanya (doc asli, bukan tiruan).
        const { doc } = this.#replica;
        this.#pending = undefined;
        pending.resolve({ doc, inverse: [], created: [], refs: {} });
        this.#pump();
        return;
      }
      const wait = payload.ops.length ? this.#opts.beforeSend?.(payload.ops) : undefined;
      if (wait) {
        await wait.catch(() => undefined);
        if (this.#pending !== pending || pending.gen !== gen || pending.resend || !this.#replica) return;
        // Peer lain meng-commit selama menunggu: bangun ulang di replika kini, bukan membuang jatah retry `rejected`.
        if (this.#replica.doc !== base) return this.#sendOps(pending);
      }
      pending.built = { ...payload, baseRev: base.rev };
      const send = () => {
        if (this.#pending !== pending || pending.gen !== gen || pending.resend || pending.built === undefined) return;
        this.#send({ type: 'ops', baseRev: pending.built.baseRev, ops: pending.built.ops, desc: pending.built.description });
      };
      // Payload dibangun SEGERA (basis = intent pemanggil); hanya pengiriman yang ditunda hook tes.
      const delay = this.#opts.sendDelayMs;
      if (delay === undefined) send();
      else setTimeout(send, delay).unref();
    };
    void go();
  }

  // -------------------------------------------------------------------------
  // DocTransportBackend (DocTransport memanggil ini langsung — jangan lempar lewat API publik)
  // -------------------------------------------------------------------------

  doc(): LakarDocument {
    if (!this.#replica) throw unavailable(this.url);
    return this.#replica.doc;
  }

  slug(): string {
    return this.#opts.slug ?? this.#replica?.doc.id ?? 'room';
  }

  commit(build: CommitBuild): Promise<DocCommitOutcome> {
    return this.#enqueueCommit(build);
  }

  // -------------------------------------------------------------------------
  // API publik (registry + wrapper mcp)
  // -------------------------------------------------------------------------

  /** Penyedia nama agen dinamis (mcp: header harness); juga diteruskan ke DocTransport. */
  setAgent(provider: () => string | undefined): void {
    this.#peerNameFn = provider;
    this.backend.setAgent(() => provider());
  }

  /** Kirim presence klien ini (kursor/seleksi viewer) ke seluruh peer. */
  sendPresence(presence: unknown): void {
    this.#send({ type: 'presence', presence });
  }

  /**
   * Commit ops mentah apa adanya (route `/viewer/docs/:slug/ops` gaya viewer): ops eksplisit dari klien
   * dikirim verbatim — juga saat kirim ulang pasca-rejected+resync (klien meminta ops itu, bukan turunan
   * dokumen). Mutasi TURUNAN replika (`setComments` replace penuh, `insertPage` ber-ID mint) WAJIB lewat
   * `commit(build)` supaya payload dibangun ulang pada replika segar dan tidak menimpa edit peer.
   */
  commitOps(ops: DocOp[], description: string): Promise<DocCommitOutcome> {
    return this.#enqueueCommit(async () => ({ ops, description }));
  }

  /** Status transport room (bentuk `/status` + field `transport:'server'`, server, room, rev, peers). */
  async status<T>(): Promise<ApiResult<T>> {
    return {
      ok: true,
      data: {
        version: LAKAR_VERSION,
        schemaVersion: SCHEMA_VERSION,
        node: process.version,
        pid: process.pid,
        startedAt: this.#startedAt.toISOString(),
        uptimeSec: Math.floor((Date.now() - this.#startedAt.getTime()) / 1000),
        transport: 'server',
        server: this.url,
        room: maskToken(this.token),
        connected: this.#connected,
        ...(this.#replica ? { rev: this.#replica.rev } : {}),
        peers: this.#peers.size,
      } as T,
    };
  }

  /** Route → DocTransport pada replika (error jelas saat fatal/terputus). */
  async call<T>(path: string, body: unknown = {}): Promise<ApiResult<T>> {
    if (this.#fatal) {
      return { ok: false, error: { code: this.#fatal.code, message: this.#fatal.message, hint: this.#fatal.hint ?? '', retryable: false } };
    }
    if (!this.#connected || !this.#replica) {
      const e = unavailable(this.url);
      return { ok: false, error: { code: e.code, message: e.message, hint: e.hint, retryable: true } };
    }
    return this.backend.call<T>(path, body);
  }

  // -------------------------------------------------------------------------
  // Akses registry/tes
  // -------------------------------------------------------------------------

  /** Replika dokumen tersimpan terkini (undefined sebelum welcome pertama). */
  get replica(): LakarDocument | undefined {
    return this.#replica?.doc;
  }

  /** Rev replika (sama dengan `doc.rev`). */
  get rev(): number | undefined {
    return this.#replica?.rev;
  }

  /** Daftar peer di room termasuk klien ini. */
  get peerList(): RoomPeer[] {
    return [...this.#peers.values()];
  }

  /** peerId klien ini (dikenal sesudah welcome). */
  get peerId(): string | undefined {
    return this.#peerId;
  }

  /** Akses klien ini di room (`edit` = token edit, `view` = viewToken); dikenal sesudah welcome. */
  get access(): 'edit' | 'view' | undefined {
    return this.#peerId !== undefined ? this.#peers.get(this.#peerId)?.access : undefined;
  }

  /** Jumlah peer di room termasuk klien ini. */
  get peers(): number {
    return this.#peers.size;
  }

  /** true bila koneksi WS hidup dan welcome sudah diterima. */
  get connected(): boolean {
    return this.#connected;
  }

  /** Error permanen (token salah / skew skema), bila ada. */
  get fatal(): RoomFatal | undefined {
    return this.#fatal;
  }

  /** Tunggu welcome pertama/berikutnya (join/tes). Reject saat fatal (token salah) atau klien ditutup. */
  waitReady(): Promise<void> {
    if (this.#fatal) return Promise.reject(new Error(this.#fatal.message));
    if (this.#connected) return Promise.resolve();
    return new Promise((resolve, reject) => this.#readyWaiters.push({ resolve, reject }));
  }

  /** Hentikan klien: tutup WS, tolak commit tertunda + waiter waitReady, matikan reconnect. */
  close(): void {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    // Ditolak eksplisit di sini (bukan hanya lewat #onClose): ws mungkin belum pernah OPEN sehingga
    // event close tidak selalu terpicu — waiter dan commit jangan sampai menggantung selamanya.
    this.#failInFlight(unavailable(this.url));
    for (const w of this.#readyWaiters.splice(0)) w.reject(new Error('RoomClient ditutup sebelum welcome'));
    this.#opts.hooks?.onPeers?.([], false);
    this.#ws?.close();
    this.#ws = undefined;
  }
}
