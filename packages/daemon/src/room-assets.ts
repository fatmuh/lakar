// Shared file images (spec-room-assets): a room document only carries `assetId` (sha256), the bytes are on each
// device's disk. This module keeps the local asset store in step with `/api/rooms/<token>/assets` on that room's sync server:
// local images the server lacks are uploaded (edit access), images missing here are downloaded.
//
// - `beforeSend` holds ops that carry new images until the images are uploaded (limited by `SEND_WAIT_MS`), so a peer
//   receiving the ops can always load them right away.
// - Bytes from the server are not trusted: size is limited, magic bytes and sha256 checked before writing.
// - The account session only for team files and only to servers allowed by `authorization`; redirects are never followed.
// - A server without this route (404) → silent: behaviour is the same as before this feature existed.
import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ASSET_ID_PATTERN, type DocOp } from '@lakar/schema';
import { assetType, fontType, readAsset, writeAsset, writeFontAsset, type AssetMeta } from './assets.js';
import type { ActivityBus } from './events.js';
import { httpBaseOf } from './room-share.js';
import type { RoomEntry } from './rooms.js';

/** Limit of one image; same as the viewer and sync server upload limit. */
export const ROOM_ASSET_MAX = 20 * 1024 * 1024;
/** Ops wait at most this long for their image upload, then are sent anyway (the upload continues behind). */
export const SEND_WAIT_MS = 20_000;
/** Total download per room while the daemon lives: a room server from someone else's link must not fill the disk. */
const DOWNLOAD_BUDGET = 1024 * 1024 * 1024;
/** JSON responses (image lists) are limited: the room server is not trusted, and `fetch` decompresses. */
const JSON_MAX = 16 * 1024 * 1024;
/** `GET /assets/:hash` waits at most this long for a download; render and browser connections must not be held. */
export const RESOLVE_WAIT_MS = 3_000;
/** After a full quota, that room's uploads stop for this long and are then retried. */
const QUOTA_COOLDOWN_MS = 10 * 60_000;
/** After one op used up its wait, later ops do not wait again for this long (the queue does not pile up). */
const SEND_BACKOFF_MS = 60_000;
const LIST_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 120_000;
/** At most one pass per this interval while the document keeps changing. */
const SETTLE_MS = 400;
/** Retry interval for images not available anywhere yet or failed by network. */
const RETRY_MS = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000, 300_000] as const;
/** A server list younger than this is not fetched again for a missing image. */
const LIST_FRESH_MS = 2_000;
const PARALLEL = 3;

const ASSET_REF = /"assetId":"([0-9a-f]{64})"|\/assets\/([0-9a-f]{64})(?![0-9a-f])/g;
/** All image sha256 referenced by `value` (fills, and `/assets/<sha>` in prototype HTML). */
export function assetRefs(value: unknown): Set<string> {
  const out = new Set<string>();
  for (const m of JSON.stringify(value)?.matchAll(ASSET_REF) ?? []) out.add((m[1] ?? m[2])!);
  return out;
}

const Https = z.string().max(2048).refine((s) => URL.canParse(s) && new URL(s).protocol === 'https:');
/** Same rule as the server: an original photo id must not be mapped to an image from elsewhere. */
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
/** Server list entry; `remote` is validated only when used. */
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

/** Images that cannot be shared: server quota full, too large, or rejected by the server. `count` 0 = resolved. */
export type Unshared = { count: number; reason: 'quota' | 'size' | 'rejected' };

type Outcome = 'ok' | 'failed' | 'absent' | 'retry';
type State = {
  /** Server content; undefined = not fetched since connecting. */
  server: Map<string, ServerAsset> | undefined;
  listedAt: number;
  listing: Promise<boolean> | undefined;
  /** Old server without the image route (rechecked on every connect). */
  unsupported: boolean;
  /** On the server and here. */
  settled: Set<string>;
  failed: Map<string, Unshared['reason']>;
  /** Quota full: upload nothing until this time. */
  quotaUntil: number;
  /** Tried and not resolved (not on the server yet, or network failed): retried only by the retry schedule. */
  tried: Set<string>;
  /** Already waited on by `beforeSend`: ops are not held twice for the same image. */
  waited: Set<string>;
  noWaitUntil: number;
  uploads: Map<string, Promise<Outcome>>;
  /** Requested by render/viewer but not available yet: announced as soon as it arrives. */
  missed: Set<string>;
  refs: { doc: unknown; ids: Set<string> } | undefined;
  downloaded: number;
  peers: number;
  retries: number;
  timer: NodeJS.Timeout | undefined;
  retry: { timer: NodeJS.Timeout | undefined; at: number } | undefined;
  quotaTimer: NodeJS.Timeout | undefined;
  /** Failure count last announced to the viewer. */
  reported: number;
  running: boolean;
  /** The document changed while a pass was running. */
  again: boolean;
};

export type RoomAssetsOptions = {
  dataDir: string;
  /** Currently registered rooms. */
  rooms: () => Iterable<RoomEntry>;
  /** Session header for team files on `server`; undefined = server not ours by configuration, or not signed in. */
  authorization?: (server: string) => Promise<string | undefined>;
  /** Hotlink photos (Unsplash): only their metadata travels. */
  photos?: { remoteMeta(id: string): Promise<AssetMeta | undefined>; adoptRemote(id: string, meta: AssetMeta): Promise<void> };
  activity?: ActivityBus;
  fetchFn?: typeof fetch;
  sendWaitMs?: number;
  resolveWaitMs?: number;
  retryMs?: readonly number[];
};

const sha256 = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** Response body up to `max` bytes; larger → undefined. */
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

/** Run `fn` for all `items`, at most `PARALLEL` at once. */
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
  /** Downloads in progress per sha (two rooms may reference the same image). */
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

  // ---- RoomRegistry hooks ----

  /** Room replica changed (welcome, peer ops, own commit). */
  docChanged(entry: RoomEntry): void {
    const st = this.#state(entry);
    st.timer ??= this.#after(SETTLE_MS, () => {
      st.timer = undefined;
      void this.#run(entry, st, false);
    });
  }

  /**
   * Peers or connection changed. Disconnect: server content and access rights may change before reconnecting (quota not: its
   * retry interval runs on its own). New peer: maybe the owner of a missing image, so the search starts again.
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

  /** Upload new images carried by `ops`; undefined = nothing to wait for. Never rejects. */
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

  /** Images still used by this file that cannot be shared. */
  unshared(entry: RoomEntry): Unshared | undefined {
    const st = this.#states.get(entry);
    if (!st?.failed.size) return undefined;
    const refs = this.#refs(entry, st);
    const reasons = [...st.failed].flatMap(([id, reason]) => (refs.has(id) ? [reason] : []));
    return reasons.length ? { count: reasons.length, reason: (['quota', 'size', 'rejected'] as const).find((r) => reasons.includes(r))! } : undefined;
  }

  /**
   * Fetch an image missing here from the rooms that reference it; `true` if it is now present. Waits at most
   * `RESOLVE_WAIT_MS`: longer downloads continue and the viewer is told when they arrive.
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
    // Finished right after the time limit: the download itself did not see the newly added `missed`.
    void job.then((late) => late && rooms.forEach((entry) => this.#arrived(entry, this.#state(entry), id)));
    return false;
  }

  close(): void {
    this.#abort.abort();
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  /** Tell the viewer that a previously requested image can now be loaded. */
  #arrived(entry: RoomEntry, st: State, id: string): void {
    if (st.missed.delete(id)) this.#opts.activity?.assets({ slug: entry.slug, arrived: [id] });
  }

  // ---- Syncing ----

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

  /** Schedule another pass. An earlier schedule wins, so a burst of requests does not keep postponing it. */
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

  /** One pass; `true` = something still needs retrying. `retry` = also retry what was unresolved before. */
  async #sync(entry: RoomEntry, st: State, retry: boolean): Promise<boolean> {
    // Disconnected or left: the next welcome starts again.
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

  /** Tell the viewer when the number of unshared images changes, including back to zero. */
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

  // ---- Network ----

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

  /** Fetch the server image list (one request for all waiters). `false` = not available. */
  #list(entry: RoomEntry, st: State): Promise<boolean> {
    st.listing ??= (async () => {
      const res = await this.#fetch(entry, '', {}, LIST_TIMEOUT_MS);
      // Recorded on failure too: a hanging server is not asked again by every image request.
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
          // A nonsensical size = the entry is not used; otherwise the download budget could be fooled.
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
    // Reserved before starting (downloads run in parallel), and the body must not exceed the promised size.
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
