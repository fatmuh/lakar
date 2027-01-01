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
import type { DocOp } from '@lakar/schema';
import { readAsset, rasterType, writeAsset, type AssetMeta } from './assets.js';
import type { ActivityBus } from './events.js';
import { httpBaseOf } from './room-share.js';
import type { RoomEntry } from './rooms.js';

/** Batas satu gambar; sama dengan batas unggah viewer dan sync server. */
export const ROOM_ASSET_MAX = 20 * 1024 * 1024;
/** Ops menunggu unggahan gambarnya paling lama segini, lalu tetap dikirim (unggahan berlanjut di belakang). */
export const SEND_WAIT_MS = 20_000;
/** Total unduhan per room selama daemon hidup: server room dari link orang lain tidak boleh memenuhi disk. */
const DOWNLOAD_BUDGET = 1024 * 1024 * 1024;
const LIST_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 120_000;
/** Jeda sebelum menyamakan sesudah dokumen berubah (menggabungkan rentetan edit). */
const SETTLE_MS = 300;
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
const RemotePhoto = z.object({
  ref: z.string().regex(/^unsplash:[A-Za-z0-9_-]{6,32}$/),
  url: Https,
  downloadLocation: Https,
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

/** Gambar yang tidak bisa dibagikan: kuota server penuh, atau ditolak server (terlalu besar). */
export type Unshared = { count: number; reason: 'quota' | 'rejected' };

type Outcome = 'ok' | 'quota' | 'rejected' | 'absent' | 'retry';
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
  /** Sudah pernah ditunggu `beforeSend`: ops tidak ditahan dua kali untuk gambar yang sama. */
  waited: Set<string>;
  uploads: Map<string, Promise<Outcome>>;
  /** Diminta render/viewer tetapi belum ada: dikabarkan begitu tiba. */
  missed: Set<string>;
  refs: { doc: unknown; ids: Set<string> } | undefined;
  downloaded: number;
  retries: number;
  timer: NodeJS.Timeout | undefined;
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
      st = { server: undefined, listedAt: 0, listing: undefined, unsupported: false, settled: new Set(), failed: new Map(), waited: new Set(), uploads: new Map(), missed: new Set(), refs: undefined, downloaded: 0, retries: 0, timer: undefined, running: false, again: false };
      this.#states.set(entry, st);
    }
    return st;
  }

  // ---- Kait RoomRegistry ----

  /** Replika room berubah (welcome, ops peer, commit sendiri). */
  docChanged(entry: RoomEntry): void {
    const st = this.#state(entry);
    st.retries = 0;
    this.#schedule(entry, st, SETTLE_MS);
  }

  /** Koneksi putus: isi server, hak akses, dan kuota bisa berubah sebelum tersambung lagi. */
  disconnected(entry: RoomEntry): void {
    const st = this.#state(entry);
    st.server = undefined;
    st.unsupported = false;
    st.failed.clear();
  }

  /** Unggah gambar baru yang dibawa `ops`; undefined = tidak ada yang perlu ditunggu. Tidak pernah menolak. */
  beforeSend(entry: RoomEntry, ops: readonly DocOp[]): Promise<void> | undefined {
    const st = this.#state(entry);
    if (st.unsupported || entry.client.access !== 'edit') return undefined;
    const ids = [...assetRefs(ops)].filter((id) => !st.server?.has(id) && !st.waited.has(id) && !st.failed.has(id));
    if (ids.length === 0) return undefined;
    for (const id of ids) st.waited.add(id);
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.#opts.sendWaitMs ?? SEND_WAIT_MS);
      timer.unref();
    });
    const push = async () => {
      if (!st.server && !(await this.#list(entry, st))) return;
      await pool(ids.filter((id) => !st.server?.has(id)), async (id) => void (await this.#upload(entry, st, id)));
      this.#report(entry, st);
    };
    return Promise.race([push().catch(() => undefined), limit]).finally(() => clearTimeout(timer));
  }

  /** Gambar file ini yang tidak bisa dibagikan. */
  unshared(entry: RoomEntry): Unshared | undefined {
    const failed = [...(this.#states.get(entry)?.failed.values() ?? [])];
    return failed.length ? { count: failed.length, reason: failed.includes('quota') ? 'quota' : 'rejected' } : undefined;
  }

  /** Ambil gambar yang tidak ada di sini dari room yang merujuknya; `true` bila sekarang ada. */
  async resolve(id: string): Promise<boolean> {
    for (const entry of this.#opts.rooms()) {
      const st = this.#state(entry);
      if (st.unsupported || !this.#refs(entry, st).has(id)) continue;
      if (!st.server?.has(id) && Date.now() - st.listedAt > LIST_FRESH_MS) await this.#list(entry, st);
      if (st.server?.has(id) && (await this.#download(entry, st, id))) return true;
      if (st.unsupported) continue;
      st.missed.add(id);
      if (!st.timer && !st.running) this.#retry(entry, st);
    }
    return false;
  }

  close(): void {
    this.#abort.abort();
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  // ---- Penyamaan ----

  #refs(entry: RoomEntry, st: State): Set<string> {
    const doc = entry.client.replica;
    if (!doc) return new Set();
    if (st.refs?.doc !== doc) st.refs = { doc, ids: assetRefs(doc) };
    return st.refs.ids;
  }

  #schedule(entry: RoomEntry, st: State, ms: number): void {
    if (this.#abort.signal.aborted) return;
    if (st.timer) {
      clearTimeout(st.timer);
      this.#timers.delete(st.timer);
    }
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      st.timer = undefined;
      void this.#run(entry, st);
    }, ms);
    timer.unref();
    st.timer = timer;
    this.#timers.add(timer);
  }

  #retry(entry: RoomEntry, st: State): void {
    const ms = (this.#opts.retryMs ?? RETRY_MS)[st.retries++];
    if (ms !== undefined) this.#schedule(entry, st, ms);
  }

  async #run(entry: RoomEntry, st: State): Promise<void> {
    if (st.running) {
      st.again = true;
      return;
    }
    st.running = true;
    let pending = false;
    try {
      pending = await this.#sync(entry, st);
    } catch {
      pending = true;
    } finally {
      st.running = false;
    }
    if (st.again) {
      st.again = false;
      this.#schedule(entry, st, SETTLE_MS);
    } else if (pending && !st.timer) this.#retry(entry, st);
  }

  /** Satu putaran; `true` = masih ada yang perlu dicoba lagi. */
  async #sync(entry: RoomEntry, st: State): Promise<boolean> {
    // Putus atau ditinggalkan: welcome berikutnya memulai lagi.
    if (!entry.client.connected) return false;
    const todo = [...this.#refs(entry, st)].filter((id) => !st.settled.has(id) && !st.failed.has(id));
    if (todo.length === 0) return false;
    if (todo.some((id) => !st.server?.has(id)) && !(await this.#list(entry, st))) return !st.unsupported;
    let pending = false;
    const arrived: string[] = [];
    await pool(todo, async (id) => {
      if (st.server?.has(id)) {
        const had = await this.#hasLocal(id);
        if (had || (await this.#download(entry, st, id))) {
          st.settled.add(id);
          if (st.missed.delete(id)) arrived.push(id);
        } else pending = true;
        return;
      }
      const out = await this.#upload(entry, st, id);
      if (out === 'absent' || out === 'retry') pending = true;
    });
    if (arrived.length) this.#opts.activity?.assets({ slug: entry.slug, arrived });
    this.#report(entry, st);
    return pending;
  }

  /** Kabari viewer bila jumlah gambar yang tidak terbagikan berubah. */
  #report(entry: RoomEntry, st: State): void {
    const unshared = this.unshared(entry);
    if (unshared && unshared.count !== this.#reported.get(st)) this.#opts.activity?.assets({ slug: entry.slug, unshared });
    this.#reported.set(st, unshared?.count ?? 0);
  }
  readonly #reported = new WeakMap<State, number>();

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
      if (!res) return false;
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        st.unsupported = true;
        return false;
      }
      const body = res.ok ? ((await res.json().catch(() => undefined)) as { data?: { assets?: unknown } } | undefined) : undefined;
      const assets = body?.data?.assets;
      if (!Array.isArray(assets)) return false;
      st.server = new Map(
        assets.flatMap((a: { id?: unknown; size?: unknown; remote?: unknown }) => (typeof a?.id === 'string' ? [[a.id, { size: typeof a.size === 'number' ? a.size : 0, ...(a.remote ? { remote: a.remote } : {}) }] as const] : [])),
      );
      st.listedAt = Date.now();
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
    if (asset && asset.body.byteLength > ROOM_ASSET_MAX) {
      st.failed.set(id, 'rejected');
      return 'rejected';
    }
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
    const code = ((await res.json().catch(() => undefined)) as { error?: { code?: string } } | undefined)?.error?.code;
    if (code === 'QUOTA_EXCEEDED') {
      st.failed.set(id, 'quota');
      return 'quota';
    }
    if (res.status === 400 || res.status === 413) {
      st.failed.set(id, 'rejected');
      return 'rejected';
    }
    return 'retry';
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
    if (st.downloaded + (info?.size ?? 0) > DOWNLOAD_BUDGET) return false;
    const res = await this.#fetch(entry, `/${id}`, {}, TRANSFER_TIMEOUT_MS);
    if (!res?.ok) {
      await res?.body?.cancel().catch(() => {});
      return false;
    }
    const bytes = await readCapped(res, ROOM_ASSET_MAX);
    st.downloaded += bytes?.byteLength ?? ROOM_ASSET_MAX;
    if (!bytes || !rasterType(bytes) || sha256(bytes) !== id) return false;
    await writeAsset(this.#opts.dataDir, bytes);
    return true;
  }
}
