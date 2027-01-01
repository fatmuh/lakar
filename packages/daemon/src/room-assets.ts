// Gambar file bersama (spec-room-assets): dokumen room hanya membawa `assetId` (sha256), bytenya ada di disk tiap
// perangkat. Modul ini menyamakan store aset lokal dengan `/api/rooms/<token>/assets` di sync server room itu:
// gambar lokal yang belum ada di server diunggah (akses edit), gambar yang belum ada di sini diunduh.
//
// - `beforeSend` menahan ops yang membawa gambar baru sampai gambarnya terunggah (dibatasi `SEND_WAIT_MS`), supaya peer
//   yang menerima ops selalu bisa langsung memuatnya.
// - Byte dari server tidak dipercaya: ukuran dibatasi, magic bytes dan sha256 dicek sebelum ditulis.
// - Session akun hanya untuk file tim dan hanya ke server yang diizinkan `authorization`; redirect tidak pernah diikuti.
// - Server tanpa route ini (404) → diam: perilaku sama dengan sebelum fitur ini ada.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ASSET_ID_PATTERN, type DocOp } from '@lakar/schema';
import { assetType, fontType, readAsset, writeAsset, writeFontAsset, type AssetMeta } from './assets.js';
import type { ActivityBus } from './events.js';
import { httpBaseOf } from './room-share.js';
import type { RoomEntry } from './rooms.js';

/** Batas satu gambar; sama dengan batas unggah viewer dan sync server. */
export const ROOM_ASSET_MAX = 20 * 1024 * 1024;
/** Ops menunggu unggahan gambarnya paling lama segini, lalu tetap dikirim (unggahan berlanjut di belakang). */
export const SEND_WAIT_MS = 20_000;
/** Total unduhan per room selama daemon hidup: server room dari link orang lain tidak boleh memenuhi disk. */
const DOWNLOAD_BUDGET = 1024 * 1024 * 1024;
/** Respons JSON (daftar gambar) dibatasi: server room tidak dipercaya, dan `fetch` membuka kompresi. */
const JSON_MAX = 16 * 1024 * 1024;
/** `GET /assets/:hash` menunggu unduhan paling lama segini; render dan koneksi browser tidak boleh tertahan. */
export const RESOLVE_WAIT_MS = 3_000;
/** Sesudah kuota penuh, unggahan room itu berhenti selama ini lalu dicoba lagi. */
const QUOTA_COOLDOWN_MS = 10 * 60_000;
/** Sesudah satu ops habis waktu tunggunya, ops berikutnya tidak menunggu lagi selama ini (antrean tidak menumpuk). */
const SEND_BACKOFF_MS = 60_000;
const LIST_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 120_000;
/** Paling sering satu putaran per jeda ini selama dokumen terus berubah. */
const SETTLE_MS = 400;
/** Jeda ulang untuk gambar yang belum ada di mana pun atau gagal karena jaringan. */
const RETRY_MS = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000, 300_000] as const;
/** Daftar server lebih muda dari ini tidak diambil ulang untuk gambar yang belum ada. */
const LIST_FRESH_MS = 2_000;
const PARALLEL = 3;

const ASSET_REF = /"assetId":"([0-9a-f]{64})"|\/assets\/([0-9a-f]{64})(?![0-9a-f])/g;
/** Semua sha256 gambar yang dirujuk `value` (fill, dan `/assets/<sha>` di HTML prototype). */
export function assetRefs(value: unknown): Set<string> {
  const out = new Set<string>();
  for (const m of JSON.stringify(value)?.matchAll(ASSET_REF) ?? []) out.add((m[1] ?? m[2])!);
  return out;
}

const Https = z.string().max(2048).refine((s) => URL.canParse(s) && new URL(s).protocol === 'https:');
/** Aturan yang sama dengan server: id foto asli tidak boleh dipetakan ke gambar dari tempat lain. */
const httpsAt = (host: string) => Https.refine((s) => URL.canParse(s) && new URL(s).host === host && !new URL(s).username);
const RemotePhoto = z.object({
  ref: z.string().regex(/^unsplash:[A-Za-z0-9_-]{6,32}$/),
  url: httpsAt('images.unsplash.com'),
  downloadLocation: httpsAt('api.unsplash.com'),
  sourcePageUrl: Https,
  creator: z.string().max(200),
  creatorUrl: Https.optional(),
  license: z.string().max(200),
  licenseUrl: Https.optional(),
  attribution: z.string().max(500),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  avgColor: z.string().max(32).optional(),
});
type RemotePhoto = z.infer<typeof RemotePhoto>;
/** Entri daftar server; `remote` divalidasi baru saat dipakai. */
type ServerAsset = { size: number; remote?: unknown };

const toWire = (m: AssetMeta & { remote: NonNullable<AssetMeta['remote']> }): RemotePhoto => ({
  ref: m.ref,
  url: m.remote.url,
  downloadLocation: m.remote.downloadLocation,
  sourcePageUrl: m.sourcePageUrl,
  creator: m.creator.slice(0, 200),
  ...(m.creatorUrl ? { creatorUrl: m.creatorUrl } : {}),
  license: m.license,
  ...(m.licenseUrl ? { licenseUrl: m.licenseUrl } : {}),
  attribution: m.attribution.slice(0, 500),
  width: Math.max(1, m.width),
  height: Math.max(1, m.height),
  ...(m.avgColor ? { avgColor: m.avgColor } : {}),
});
const fromWire = (p: RemotePhoto): AssetMeta => ({
  ref: p.ref,
  provider: 'unsplash',
  sourcePageUrl: p.sourcePageUrl,
  downloadUrl: p.url,
  creator: p.creator,
  ...(p.creatorUrl ? { creatorUrl: p.creatorUrl } : {}),
  license: p.license,
  ...(p.licenseUrl ? { licenseUrl: p.licenseUrl } : {}),
  attribution: p.attribution,
  width: p.width,
  height: p.height,
  bytes: 0,
  mime: 'image/jpeg',
  importedAt: new Date().toISOString(),
  ...(p.avgColor ? { avgColor: p.avgColor } : {}),
  remote: { provider: 'unsplash', url: p.url, downloadLocation: p.downloadLocation },
});

/** Gambar yang tidak bisa dibagikan: kuota server penuh, terlalu besar, atau ditolak server. `count` 0 = sudah beres. */
export type Unshared = { count: number; reason: 'quota' | 'size' | 'rejected' };

type Outcome = 'ok' | 'failed' | 'absent' | 'retry';
type State = {
  /** Isi server; undefined = belum diambil sejak tersambung. */
  server: Map<string, ServerAsset> | undefined;
  listedAt: number;
  listing: Promise<boolean> | undefined;
  /** Server lama tanpa route gambar (dicek ulang tiap tersambung). */
  unsupported: boolean;
  /** Ada di server dan di sini. */
  settled: Set<string>;
  failed: Map<string, Unshared['reason']>;
  /** Kuota penuh: tidak mengunggah apa pun sampai saat ini. */
  quotaUntil: number;
  /** Sudah dicoba dan belum beres (belum ada di server, atau jaringan gagal): hanya dicoba lagi oleh jadwal ulang. */
  tried: Set<string>;
  /** Sudah pernah ditunggu `beforeSend`: ops tidak ditahan dua kali untuk gambar yang sama. */
  waited: Set<string>;
  noWaitUntil: number;
  uploads: Map<string, Promise<Outcome>>;
  /** Diminta render/viewer tetapi belum ada: dikabarkan begitu tiba. */
  missed: Set<string>;
  refs: { doc: unknown; ids: Set<string> } | undefined;
  downloaded: number;
  peers: number;
  retries: number;
  timer: NodeJS.Timeout | undefined;
  retry: { timer: NodeJS.Timeout | undefined; at: number } | undefined;
  quotaTimer: NodeJS.Timeout | undefined;
  /** Jumlah gagal yang terakhir dikabarkan ke viewer. */
  reported: number;
  running: boolean;
  /** Dokumen berubah selama satu putaran berjalan. */
  again: boolean;
};

export type RoomAssetsOptions = {
  dataDir: string;
  /** Room yang sedang terdaftar. */
  rooms: () => Iterable<RoomEntry>;
  /** Header session untuk file tim di `server`; undefined = server bukan milik konfigurasi atau belum sign-in. */
  authorization?: (server: string) => Promise<string | undefined>;
  /** Foto hotlink (Unsplash): hanya metadatanya yang berpindah. */
  photos?: { remoteMeta(id: string): Promise<AssetMeta | undefined>; adoptRemote(id: string, meta: AssetMeta): Promise<void> };
  activity?: ActivityBus;
  fetchFn?: typeof fetch;
  sendWaitMs?: number;
  resolveWaitMs?: number;
  retryMs?: readonly number[];
};

const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** Body respons sampai `max` byte; lebih dari itu → undefined. */
async function readCapped(res: Response, max: number): Promise<Buffer | undefined> {
  if (!res.body) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(res: Response, max = JSON_MAX): Promise<unknown> {
  const body = await readCapped(res, max).catch(() => undefined);
  try {
    return body && JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/** Jalankan `fn` untuk semua `items`, paling banyak `PARALLEL` bersamaan. */
async function pool<T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
    }),
  );
}

export class RoomAssets {
  readonly #opts: RoomAssetsOptions;
  readonly #states = new WeakMap<RoomEntry, State>();
  /** Unduhan berjalan per sha (dua room bisa merujuk gambar yang sama). */
  readonly #downloads = new Map<string, Promise<boolean>>();
  readonly #timers = new Set<NodeJS.Timeout>();
  readonly #abort = new AbortController();

  constructor(opts: RoomAssetsOptions) {
    this.#opts = opts;
  }

  #state(entry: RoomEntry): State {
    let st = this.#states.get(entry);
    if (!st) {
      st = { server: undefined, listedAt: 0, listing: undefined, unsupported: false, settled: new Set(), failed: new Map(), quotaUntil: 0, tried: new Set(), waited: new Set(), noWaitUntil: 0, uploads: new Map(), missed: new Set(), refs: undefined, downloaded: 0, peers: 0, retries: 0, timer: undefined, retry: undefined, quotaTimer: undefined, reported: 0, running: false, again: false };
      this.#states.set(entry, st);
    }
    return st;
  }

  // ---- Kait RoomRegistry ----

  /** Replika room berubah (welcome, ops peer, commit sendiri). */
  docChanged(entry: RoomEntry): void {
    const st = this.#state(entry);
    st.timer ??= this.#after(SETTLE_MS, () => {
      st.timer = undefined;
      void this.#run(entry, st, false);
    });
  }

  /**
   * Peer atau koneksi berubah. Putus: isi server dan hak akses bisa berubah sebelum tersambung lagi (kuota tidak: jeda
   * ulangnya jalan sendiri). Peer baru: mungkin pemilik gambar yang belum ada, jadi pencarian dimulai lagi.
   */
  peersChanged(entry: RoomEntry, peers: number, connected: boolean): void {
    const st = this.#state(entry);
    if (!connected) {
      st.server = undefined;
      st.unsupported = false;
      st.tried.clear();
      for (const [id, reason] of st.failed) if (reason !== 'quota') st.failed.delete(id);
    } else if (peers > st.peers && st.tried.size > 0) {
      st.retries = 0;
      this.#retry(entry, st);
    }
    st.peers = connected ? peers : 0;
  }

  /** Unggah gambar baru yang dibawa `ops`; undefined = tidak ada yang perlu ditunggu. Tidak pernah menolak. */
  beforeSend(entry: RoomEntry, ops: readonly DocOp[]): Promise<void> | undefined {
    const st = this.#state(entry);
    if (st.unsupported || entry.client.access !== 'edit' || Date.now() < st.noWaitUntil) return undefined;
    const ids = [...assetRefs(ops)].filter((id) => !st.server?.has(id) && !st.waited.has(id) && !st.failed.has(id));
    if (ids.length === 0) return undefined;
    for (const id of ids) st.waited.add(id);
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        st.noWaitUntil = Date.now() + SEND_BACKOFF_MS;
        resolve();
      }, this.#opts.sendWaitMs ?? SEND_WAIT_MS);
      timer.unref();
    });
    const push = async () => {
      if (!st.server && !(await this.#list(entry, st))) return;
      await pool(ids.filter((id) => !st.server?.has(id)), async (id) => void (await this.#upload(entry, st, id)));
      this.#report(entry, st);
    };
    return Promise.race([push().catch(() => undefined), limit]).finally(() => clearTimeout(timer));
  }

  /** Gambar yang masih dipakai file ini tetapi tidak bisa dibagikan. */
  unshared(entry: RoomEntry): Unshared | undefined {
    const st = this.#states.get(entry);
    if (!st?.failed.size) return undefined;
    const refs = this.#refs(entry, st);
    const reasons = [...st.failed].flatMap(([id, reason]) => (refs.has(id) ? [reason] : []));
    return reasons.length ? { count: reasons.length, reason: (['quota', 'size', 'rejected'] as const).find((r) => reasons.includes(r))! } : undefined;
  }

  /**
   * Ambil gambar yang tidak ada di sini dari room yang merujuknya; `true` bila sekarang ada. Menunggu paling lama
   * `RESOLVE_WAIT_MS`: unduhan yang lebih lama berlanjut dan viewer dikabari saat tiba.
   */
  async resolve(id: string): Promise<boolean> {
    const rooms = [...this.#opts.rooms()].filter((e) => e.client.connected && !this.#state(e).unsupported && this.#refs(e, this.#state(e)).has(id));
    if (rooms.length === 0) return false;
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), this.#opts.resolveWaitMs ?? RESOLVE_WAIT_MS);
      timer.unref();
    });
    const pull = async () => {
      for (const entry of rooms) {
        const st = this.#state(entry);
        if (!st.server?.has(id) && Date.now() - st.listedAt > LIST_FRESH_MS) await this.#list(entry, st);
        if (st.server?.has(id) && (await this.#download(entry, st, id))) return true;
      }
      return false;
    };
    const job = pull();
    const found = await Promise.race([job, limit]).finally(() => clearTimeout(timer));
    if (found) return true;
    for (const entry of rooms) {
      const st = this.#state(entry);
      if (st.unsupported) continue;
      st.missed.add(id);
      this.#retry(entry, st);
    }
    // Selesai tepat sesudah batas waktu: unduhannya sendiri tidak melihat `missed` yang baru ditambahkan.
    void job.then((late) => late && rooms.forEach((entry) => this.#arrived(entry, this.#state(entry), id)));
    return false;
  }

  close(): void {
    this.#abort.abort();
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  /** Kabari viewer bahwa gambar yang tadi diminta sudah bisa dimuat. */
  #arrived(entry: RoomEntry, st: State, id: string): void {
    if (st.missed.delete(id)) this.#opts.activity?.assets({ slug: entry.slug, arrived: [id] });
  }

  // ---- Penyamaan ----

  #refs(entry: RoomEntry, st: State): Set<string> {
    const doc = entry.client.replica;
    if (!doc) return new Set();
    if (st.refs?.doc !== doc) st.refs = { doc, ids: assetRefs(doc) };
    return st.refs.ids;
  }

  #after(ms: number, fn: () => void): NodeJS.Timeout | undefined {
    if (this.#abort.signal.aborted) return undefined;
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      fn();
    }, ms);
    timer.unref();
    this.#timers.add(timer);
    return timer;
  }

  /** Jadwalkan putaran ulang. Jadwal yang lebih awal menang, jadi permintaan beruntun tidak menundanya terus. */
  #retry(entry: RoomEntry, st: State): void {
    const ms = (this.#opts.retryMs ?? RETRY_MS)[st.retries];
    if (ms === undefined || (st.retry && st.retry.at <= Date.now() + ms)) return;
    clearTimeout(st.retry?.timer);
    st.retries++;
    const timer = this.#after(ms, () => {
      st.retry = undefined;
      void this.#run(entry, st, true);
    });
    st.retry = { timer, at: Date.now() + ms };
  }

  async #run(entry: RoomEntry, st: State, retry: boolean): Promise<void> {
    if (st.running) {
      st.again = true;
      return;
    }
    st.running = true;
    let pending = false;
    try {
      pending = await this.#sync(entry, st, retry);
    } catch {
      pending = true;
    } finally {
      st.running = false;
    }
    this.#report(entry, st);
    if (st.again) {
      st.again = false;
      this.docChanged(entry);
    }
    if (pending) this.#retry(entry, st);
    const cooldown = st.quotaUntil - Date.now();
    if (cooldown > 0 && !st.quotaTimer) {
      st.quotaTimer = this.#after(cooldown, () => {
        st.quotaTimer = undefined;
        void this.#run(entry, st, true);
      });
    }
  }

  /** Satu putaran; `true` = masih ada yang perlu dicoba lagi. `retry` = coba lagi juga yang tadi belum beres. */
  async #sync(entry: RoomEntry, st: State, retry: boolean): Promise<boolean> {
    // Putus atau ditinggalkan: welcome berikutnya memulai lagi.
    if (!entry.client.connected || st.unsupported) return false;
    if (Date.now() >= st.quotaUntil) for (const [id, reason] of st.failed) if (reason === 'quota') st.failed.delete(id);
    const todo = [...this.#refs(entry, st)].filter((id) => !st.settled.has(id) && !st.failed.has(id) && (retry || !st.tried.has(id)));
    if (todo.length === 0) return false;
    if (todo.some((id) => !st.tried.has(id))) st.retries = 0;
    for (const id of todo) st.tried.add(id);
    if (todo.some((id) => !st.server?.has(id)) && !(await this.#list(entry, st))) return !st.unsupported;
    let pending = false;
    await pool(todo, async (id) => {
      if (st.server?.has(id)) {
        if ((await this.#hasLocal(id)) || (await this.#download(entry, st, id))) {
          st.settled.add(id);
          this.#arrived(entry, st, id);
        } else pending = true;
      } else {
        const out = await this.#upload(entry, st, id);
        if (out === 'absent' || out === 'retry') pending = true;
      }
      if (st.settled.has(id) || st.failed.has(id)) st.tried.delete(id);
    });
    return pending;
  }

  /** Kabari viewer bila jumlah gambar yang tidak terbagikan berubah, termasuk kembali ke nol. */
  #report(entry: RoomEntry, st: State): void {
    const unshared = this.unshared(entry) ?? { count: 0, reason: 'quota' as const };
    if (unshared.count === st.reported) return;
    st.reported = unshared.count;
    this.#opts.activity?.assets({ slug: entry.slug, unshared });
  }

  async #hasLocal(id: string): Promise<boolean> {
    const file = await stat(join(this.#opts.dataDir, 'assets', id)).catch(() => undefined);
    return file?.isFile() === true || (await this.#opts.photos?.remoteMeta(id)) !== undefined;
  }

  // ---- Jaringan ----

  async #fetch(entry: RoomEntry, path: string, init: { method?: 'PUT'; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }, timeoutMs: number): Promise<Response | undefined> {
    const authorization = entry.team ? await this.#opts.authorization?.(entry.server).catch(() => undefined) : undefined;
    if (entry.team && !authorization) return undefined;
    try {
      return await (this.#opts.fetchFn ?? fetch)(`${httpBaseOf(entry.server)}/api/rooms/${encodeURIComponent(entry.client.token)}/assets${path}`, {
        ...init,
        headers: { ...init.headers, ...(authorization ? { authorization } : {}) },
        redirect: 'manual',
        signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(timeoutMs)]),
      });
    } catch {
      return undefined;
    }
  }

  /** Ambil daftar gambar server (satu permintaan untuk semua penunggu). `false` = tidak tersedia. */
  #list(entry: RoomEntry, st: State): Promise<boolean> {
    st.listing ??= (async () => {
      const res = await this.#fetch(entry, '', {}, LIST_TIMEOUT_MS);
      // Dicatat juga saat gagal: server yang menggantung tidak ditanya ulang oleh setiap permintaan gambar.
      st.listedAt = Date.now();
      if (!res) return false;
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        st.unsupported = true;
        return false;
      }
      const body = (await readJson(res)) as { data?: { assets?: unknown } } | undefined;
      const assets = body?.data?.assets;
      if (!Array.isArray(assets)) return false;
      st.server = new Map(
        assets.flatMap((a: { id?: unknown; size?: unknown; remote?: unknown } | null) => {
          if (typeof a?.id !== 'string' || !ASSET_ID_PATTERN.test(a.id)) return [];
          if (a.remote) return [[a.id, { size: 0, remote: a.remote }] as const];
          // Ukuran yang tidak masuk akal = entri tidak dipakai; kalau tidak, anggaran unduhan bisa dikelabui.
          return Number.isSafeInteger(a.size) && (a.size as number) > 0 && (a.size as number) <= ROOM_ASSET_MAX ? [[a.id, { size: a.size as number }] as const] : [];
        }),
      );
      return true;
    })().finally(() => (st.listing = undefined));
    return st.listing;
  }

  #upload(entry: RoomEntry, st: State, id: string): Promise<Outcome> {
    let job = st.uploads.get(id);
    if (!job) {
      job = this.#put(entry, st, id)
        .catch((): Outcome => 'retry')
        .finally(() => st.uploads.delete(id));
      st.uploads.set(id, job);
    }
    return job;
  }

  async #put(entry: RoomEntry, st: State, id: string): Promise<Outcome> {
    if (entry.client.access !== 'edit') return 'absent';
    const asset = await readAsset(this.#opts.dataDir, id);
    const meta = asset ? undefined : await this.#opts.photos?.remoteMeta(id);
    if (!asset && !meta?.remote) return 'absent';
    if (asset && asset.body.byteLength > ROOM_ASSET_MAX) return this.#fail(st, id, 'size');
    if (Date.now() < st.quotaUntil) return this.#fail(st, id, 'quota');
    const init = asset
      ? { headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(asset.body) }
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ remote: toWire({ ...meta!, remote: meta!.remote! }) }) };
    const res = await this.#fetch(entry, `/${id}`, { method: 'PUT', ...init }, TRANSFER_TIMEOUT_MS);
    if (!res) return 'retry';
    if (res.ok) {
      await res.body?.cancel().catch(() => {});
      st.server?.set(id, { size: asset?.body.byteLength ?? 0 });
      st.settled.add(id);
      return 'ok';
    }
    const code = ((await readJson(res, 64 * 1024)) as { error?: { code?: string } } | undefined)?.error?.code;
    if (code === 'QUOTA_EXCEEDED') {
      st.quotaUntil = Date.now() + QUOTA_COOLDOWN_MS;
      return this.#fail(st, id, 'quota');
    }
    if (res.status === 413) return this.#fail(st, id, 'size');
    if (res.status === 400) return this.#fail(st, id, 'rejected');
    return 'retry';
  }

  #fail(st: State, id: string, reason: Unshared['reason']): 'failed' {
    st.failed.set(id, reason);
    return 'failed';
  }

  #download(entry: RoomEntry, st: State, id: string): Promise<boolean> {
    let job = this.#downloads.get(id);
    if (!job) {
      job = this.#get(entry, st, id)
        .catch(() => false)
        .finally(() => this.#downloads.delete(id));
      this.#downloads.set(id, job);
    }
    return job;
  }

  async #get(entry: RoomEntry, st: State, id: string): Promise<boolean> {
    const info = st.server?.get(id);
    if (info?.remote) {
      const photo = RemotePhoto.safeParse(info.remote);
      if (!photo.success || sha256(photo.data.ref) !== id || !this.#opts.photos) return false;
      await this.#opts.photos.adoptRemote(id, fromWire(photo.data));
      return true;
    }
    if (!info || st.downloaded + info.size > DOWNLOAD_BUDGET) return false;
    // Dipesan sebelum mulai (unduhan berjalan paralel), dan body tidak boleh melebihi ukuran yang dijanjikan.
    st.downloaded += info.size;
    const res = await this.#fetch(entry, `/${id}`, {}, TRANSFER_TIMEOUT_MS);
    if (!res?.ok) {
      st.downloaded -= info.size;
      await res?.body?.cancel().catch(() => {});
      return false;
    }
    const bytes = await readCapped(res, info.size);
    if (!bytes || !assetType(bytes) || sha256(bytes) !== id) return false;
    await (fontType(bytes) ? writeFontAsset : writeAsset)(this.#opts.dataDir, bytes);
    return true;
  }
}
