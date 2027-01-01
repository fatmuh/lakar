// Daemon stock photo service: search (Unsplash with a key → Wikimedia Commons → Openverse fallback) with a keyword
// ladder, search result cache (memory + disk `<dataDir>/cache/photo-search/`), on-demand import, and a synchronous `resolve` for
// the snippet function `photo(ref)` (AD-7: snippets are synchronous; network happens in the daemon before the snippet).
// - Wikimedia/Openverse (and old Pexels refs): bytes downloaded to the hash-addressed asset store + sidecar metadata.
// - Unsplash: **remote assets** (official hotlink). Meta keeps the URL from the API, no bytes in `assets/`; the
//   `/assets/<id>` route serves them through the render cache `<dataDir>/cache/remote-images/` (Cache-Control, ≤ 30 days,
//   ≤ 256 MB, may be deleted at any time); cold cache + network failure → placeholder PNG in the photo's color.
//   `download_location` is called once per (ref, docId).
// Keys are only read from files (mode 600, owned by the daemon uid), re-read when changed, and never go into error
// messages, status, metadata, caches, indexes, or logs.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PhotoInfo, PhotoLibraryPort } from '@lakar/ports';
import { LakarError } from '@lakar/schema';
import { imageSize, rasterType, readAssetMeta, solidPng, writeAsset, writeAssetMeta, writeFileAtomic, type AssetMeta } from '../assets.js';
import { NetError, SafeNet } from './net.js';
import {
  IMAGE_MAX_BYTES,
  OpenverseProvider,
  PexelsProvider,
  UnsplashProvider,
  WikimediaMaxlagError,
  WikimediaProvider,
  parseRef,
  type Orientation,
  type PhotoCandidate,
  type PhotoProvider,
  type ProviderName,
} from './providers.js';

export const THUMB_MAX_BYTES = 512 * 1024;
export const THUMB_TIMEOUT_MS = 5000;
export const IMAGE_TIMEOUT_MS = 20_000;
/** Fetch a remote image for render (cold cache): time limit so render does not hang. */
export const REMOTE_TIMEOUT_MS = 10_000;
/** Import per execute: max new refs, parallelism, and total time limit. */
export const IMPORT_MAX_REFS = 6;
export const IMPORT_PARALLEL = 3;
export const IMPORT_TOTAL_MS = 30_000;
export const SEARCH_CACHE_MAX = 200;
export const SEARCH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Disk search cache (survives restart): max entries. */
export const SEARCH_DISK_MAX = 500;
export const SEARCH_LIMIT_DEFAULT = 6;
export const SEARCH_LIMIT_MAX = 12;
/** Max keyword ladder steps per provider. */
export const LADDER_MAX = 3;
/** Max preview thumbnails per search. */
export const THUMBNAILS_MAX = 6;
/** Total byte limit of the in-memory thumbnail cache. */
const THUMB_CACHE_BYTES = 24 * 1024 * 1024;
/** Remote image render cache: max age and total bytes (LRU by access time). */
export const REMOTE_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const REMOTE_CACHE_DEFAULT_AGE_MS = 24 * 60 * 60 * 1000;
export const REMOTE_CACHE_MAX_BYTES = 256 * 1024 * 1024;
/** Unsplash `X-Ratelimit-Remaining` = 0 → Unsplash is skipped for this long (its limit is per hour). */
export const UNSPLASH_COOLDOWN_MS = 60 * 60 * 1000;
export const DEFAULT_UNSPLASH_APP_NAME = 'lakar';

export type KeyFileState = 'present' | 'absent' | 'insecure' | 'invalid';
/** Why the earlier provider was skipped (key/Unsplash → provider `wikimedia`; Wikimedia → provider `openverse`). */
export type FallbackReason =
  | 'no-key'
  | 'key-insecure'
  | 'key-invalid'
  | 'unsplash-401'
  | 'unsplash-429'
  | 'unsplash-5xx'
  | 'unsplash-timeout'
  | 'unsplash-error'
  | 'unsplash-empty'
  | 'pexels-401'
  | 'pexels-429'
  | 'pexels-5xx'
  | 'pexels-timeout'
  | 'pexels-error'
  | 'pexels-empty'
  | 'wikimedia-5xx'
  | 'wikimedia-429'
  | 'wikimedia-timeout'
  | 'wikimedia-maxlag'
  | 'wikimedia-error'
  | 'wikimedia-empty';

/** Candidate for the client (without provider download/thumbnail URLs). */
export type PhotoResult = {
  ref: string;
  width: number;
  height: number;
  alt: string;
  avgColor?: string;
  creator: string;
  license: string;
  sourcePageUrl: string;
  credit: string;
};
export type Thumbnail = { ref: string; mimeType: string; data: string };
/** One ladder step tried: provider + query (+ orientation). */
export type Tried = { provider: ProviderName; query: string; orientation?: Orientation };
export type SearchResponse = {
  provider: ProviderName;
  fallbackReason?: FallbackReason;
  /** Query that produced the candidates (may be simpler than the request). */
  query: string;
  /** Ladder steps tried, in order (the last = the one used). */
  tried: Tried[];
  results: PhotoResult[];
  thumbnails: Thumbnail[];
};
export type PhotoStatus = { provider: ProviderName; keyFile: KeyFileState; imported: number };

export type PhotoServiceOptions = {
  dataDir: string;
  /** Path of the legacy Pexels key file (config `pexels_key_file`): only for old `pexels:` ref lookups, not search. */
  keyFile: string;
  /** Path of the Unsplash key file (config `unsplash_key_file`); absent → Wikimedia → Openverse chain. */
  unsplashKeyFile?: string;
  /** `utm_source` of the Unsplash attribution (config `unsplash_app_name`, default `lakar`). */
  unsplashAppName?: string;
  /** Tests only: network client (allowlist/lookup/transport injected). */
  net?: SafeNet;
  /** Tests only: expected owner uid (default the process uid). */
  uid?: number;
  /** Tests only: clock. */
  now?: () => number;
};

type CacheEntry<T> = { at: number; value: T };

/** Simple LRU based on Map insertion order, with TTL. */
class Lru<T> {
  readonly #max: number;
  readonly #ttl: number;
  readonly #now: () => number;
  readonly #map = new Map<string, CacheEntry<T>>();
  constructor(max: number, ttl: number, now: () => number) {
    this.#max = max;
    this.#ttl = ttl;
    this.#now = now;
  }
  get(k: string): T | undefined {
    const e = this.#map.get(k);
    if (!e) return undefined;
    if (this.#now() - e.at > this.#ttl) {
      this.#map.delete(k);
      return undefined;
    }
    this.#map.delete(k);
    this.#map.set(k, e);
    return e.value;
  }
  set(k: string, value: T, at = this.#now()): void {
    this.#map.delete(k);
    this.#map.set(k, { at, value });
    while (this.#map.size > this.#max) this.#map.delete(this.#map.keys().next().value!);
  }
}

type IndexFile = { version: 1; refs: Record<string, string> };
type DiskSearchEntry = { v: 1; key: string; at: number; results: PhotoCandidate[] };
type RemoteCacheMeta = { v: 1; url: string; type: string; bytes: number; expires: number };

const RETRY_HINT = 'try again in a moment';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** NetError → LakarError (message already sanitized). */
function netToLakar(e: unknown, what: string, provider?: ProviderName): LakarError {
  if (e instanceof LakarError) return e;
  if (e instanceof NetError) {
    if (e.kind === 'blocked') {
      return new LakarError('EXEC_ERROR', `${what} rejected: ${e.message}`, { hint: 'this source is rejected by the daemon network policy; pick another candidate from photo_search', retryable: false });
    }
    if (e.kind === 'too-large') return new LakarError('EXEC_ERROR', `${what}: ${e.message}`, { hint: 'pick another candidate from photo_search', retryable: false });
    if (e.status === 429) {
      const hint =
        provider === 'openverse'
          ? 'Openverse anonymous request limit reached; wait about 1 minute and repeat, and reuse refs from earlier photo_search results (kept 24 hours)'
          : provider === 'wikimedia'
            ? 'Wikimedia Commons request limit reached; wait a moment and repeat, and reuse refs from earlier photo_search results (kept 24 hours)'
            : `provider request limit reached; ${RETRY_HINT}`;
      return new LakarError('EXEC_ERROR', `${what}: ${e.message}`, { hint, retryable: true });
    }
    return new LakarError('EXEC_ERROR', `${what}: ${e.message}`, { hint: e.retryable ? RETRY_HINT : 'pick another candidate from photo_search', retryable: e.retryable });
  }
  return new LakarError('EXEC_ERROR', `${what}: kesalahan tak terduga`, { hint: RETRY_HINT, retryable: true });
}

function wikimediaReason(e: unknown): FallbackReason {
  if (e instanceof WikimediaMaxlagError) return 'wikimedia-maxlag';
  if (e instanceof NetError) {
    if (e.status === 429) return 'wikimedia-429';
    if ((e.status ?? 0) >= 500) return 'wikimedia-5xx';
    if (e.kind === 'timeout') return 'wikimedia-timeout';
  }
  return 'wikimedia-error';
}

function unsplashReason(e: unknown): FallbackReason {
  if (e instanceof NetError) {
    if (e.status === 401 || e.status === 403) return 'unsplash-401';
    if (e.status === 429) return 'unsplash-429';
    if ((e.status ?? 0) >= 500) return 'unsplash-5xx';
    if (e.kind === 'timeout') return 'unsplash-timeout';
  }
  return 'unsplash-error';
}

const toResult = (c: PhotoCandidate): PhotoResult => ({
  ref: c.ref,
  width: c.width,
  height: c.height,
  alt: c.alt,
  ...(c.avgColor ? { avgColor: c.avgColor } : {}),
  creator: c.creator,
  license: c.license,
  sourcePageUrl: c.sourcePageUrl,
  credit: c.credit,
});

/** Run `fn` over `items` with parallelism `n`; all run to completion (allSettled). */
async function pool<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: 'fulfilled', value: await fn(items[i]!) };
      } catch (reason) {
        out[i] = { status: 'rejected', reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// Keyword ladder
// ---------------------------------------------------------------------------

/** Filler words dropped before simplifying the query. */
const STOP = new Set(['a', 'an', 'the', 'of', 'with', 'and', 'in', 'on', 'at', 'for', 'to', 'by', 'from', 'photo', 'photos', 'image', 'picture', 'stock', 'unsplash', 'yang', 'dan', 'di', 'foto']);
/** People words: category of the last ladder step = `portrait`. */
const PERSON =
  /^(portrait|portraits|person|people|man|men|woman|women|girl|boy|guy|lady|owner|chef|cook|farmer|doctor|nurse|teacher|student|worker|barista|baker|waiter|waitress|mechanic|driver|founder|ceo|manager|customer|staff|team|employee|entrepreneur|seller|vendor|artist|designer|developer|engineer|athlete|runner|coach|mother|father|family|couple|child|kid|senior|elderly|smiling|headshot|face|orang|pria|wanita|pemilik|koki|petani|guru|dokter)$/;

/**
 * Ladder steps (max 3, distinct): (1) the query as is; (2) the first two content words if ≥ 3 content words; (3) a category word
 * (people word → `portrait`, otherwise the last content word) without orientation.
 */
export function queryLadder(query: string, orientation?: Orientation): { query: string; orientation?: Orientation }[] {
  const q = query.trim().replace(/\s+/g, ' ');
  const words = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w && !STOP.has(w));
  const steps: { query: string; orientation?: Orientation }[] = [{ query: q, ...(orientation ? { orientation } : {}) }];
  if (words.length >= 3) steps.push({ query: words.slice(0, 2).join(' '), ...(orientation ? { orientation } : {}) });
  const cat = words.some((w) => PERSON.test(w)) ? 'portrait' : (words.at(-1) ?? q);
  steps.push({ query: cat });
  const seen = new Set<string>();
  return steps
    .filter((s) => {
      const k = `${s.query.toLowerCase()}|${s.orientation ?? ''}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, LADDER_MAX);
}

/** `Cache-Control` → cache age (ms, ≤ 30 days); `no-store` → 0. */
export function cacheAge(cc: string | undefined): number {
  if (cc && /(?:^|,)\s*no-store\b/i.test(cc)) return 0;
  const m = cc ? /(?:^|,)\s*(?:s-)?max-age=(\d+)/i.exec(cc) : null;
  const ms = m ? Number(m[1]) * 1000 : REMOTE_CACHE_DEFAULT_AGE_MS;
  return Math.min(ms, REMOTE_CACHE_MAX_AGE_MS);
}

/** `#RRGGBB` → RGB (default neutral gray). */
function rgbOf(hex: string | undefined): [number, number, number] {
  const m = hex ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) : null;
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : [0xd0, 0xd5, 0xdd];
}

export class PhotoService implements PhotoLibraryPort {
  readonly #dataDir: string;
  readonly #pexelsKeyFile: string;
  readonly #unsplashKeyFile: string | undefined;
  readonly #appName: string;
  readonly #net: SafeNet;
  readonly #uid: number | undefined;
  readonly #now: () => number;
  readonly #wikimedia: WikimediaProvider;
  readonly #openverse: OpenverseProvider;
  readonly #search: Lru<PhotoCandidate[]>;
  readonly #candidates: Lru<PhotoCandidate>;
  readonly #thumbs = new Map<string, { mimeType: string; data: string; bytes: number }>();
  #thumbBytes = 0;
  /** ref → info of the imported photo (from index + meta). */
  readonly #imported = new Map<string, PhotoInfo>();
  /** assetId → remote asset (Unsplash) meta. */
  readonly #remote = new Map<string, AssetMeta>();
  /** `ref|docId` that already triggered `download_location`. */
  readonly #tracked = new Set<string>();
  readonly #inflight = new Map<string, Promise<void>>();
  readonly #remoteInflight = new Map<string, Promise<{ type: string; body: Buffer; maxAge: number } | undefined>>();
  /** assetId → last time served as a placeholder (removed once the real photo is served). */
  readonly #placeholders = new Map<string, number>();
  #indexWrite: Promise<void> = Promise.resolve();
  #metaWrite: Promise<void> = Promise.resolve();
  readonly #keys = new Map<string, { sig: string; state: KeyFileState; key?: string }>();
  #pexels: { key: string; provider: PexelsProvider } | undefined;
  #unsplash: { key: string; provider: UnsplashProvider } | undefined;
  /** Unsplash is skipped until this time (X-Ratelimit-Remaining = 0). */
  #unsplashBlockedUntil = 0;

  constructor(opts: PhotoServiceOptions) {
    this.#dataDir = opts.dataDir;
    this.#pexelsKeyFile = opts.keyFile;
    this.#unsplashKeyFile = opts.unsplashKeyFile;
    this.#appName = opts.unsplashAppName?.trim() || DEFAULT_UNSPLASH_APP_NAME;
    this.#net = opts.net ?? new SafeNet();
    this.#uid = opts.uid ?? process.getuid?.();
    this.#now = opts.now ?? Date.now;
    this.#wikimedia = new WikimediaProvider(this.#net);
    this.#openverse = new OpenverseProvider(this.#net);
    this.#search = new Lru(SEARCH_CACHE_MAX, SEARCH_CACHE_TTL_MS, this.#now);
    this.#candidates = new Lru(SEARCH_CACHE_MAX * SEARCH_LIMIT_MAX, SEARCH_CACHE_TTL_MS, this.#now);
    this.#loadIndex();
  }

  get indexPath(): string {
    return join(this.#dataDir, 'photos', 'index.json');
  }
  get #searchDir(): string {
    return join(this.#dataDir, 'cache', 'photo-search');
  }
  get #remoteDir(): string {
    return join(this.#dataDir, 'cache', 'remote-images');
  }

  #loadIndex(): void {
    let idx: IndexFile;
    try {
      idx = JSON.parse(readFileSync(this.indexPath, 'utf8')) as IndexFile;
    } catch {
      return;
    }
    for (const [ref, sha] of Object.entries(idx.refs ?? {})) {
      if (!parseRef(ref) || !/^[a-f0-9]{64}$/.test(sha)) continue;
      try {
        const meta = JSON.parse(readFileSync(join(this.#dataDir, 'assets', 'meta', `${sha}.json`), 'utf8')) as AssetMeta;
        this.#imported.set(ref, infoFrom(sha, meta));
        if (meta.remote) {
          this.#remote.set(sha, meta);
          for (const d of meta.downloads ?? []) this.#tracked.add(`${ref}|${d.docId}`);
        }
      } catch {
        // Meta missing/broken: the ref counts as not imported (imported again when used).
      }
    }
  }

  /** Key file status (default: Unsplash key). Re-read only when mtime/size/inode/mode/uid change. */
  keyState(file: string | undefined = this.#unsplashKeyFile): { state: KeyFileState; key?: string } {
    if (!file) return { state: 'absent' };
    let st;
    try {
      st = statSync(file);
    } catch {
      this.#keys.delete(file);
      return { state: 'absent' };
    }
    const sig = `${st.ino}:${st.size}:${st.mtimeMs}:${st.mode}:${st.uid}`;
    const cached = this.#keys.get(file);
    if (cached?.sig === sig) return cached;
    let next: { sig: string; state: KeyFileState; key?: string };
    if (!st.isFile() || (st.mode & 0o077) !== 0 || (this.#uid !== undefined && st.uid !== this.#uid)) next = { sig, state: 'insecure' };
    else {
      let raw: string | undefined;
      try {
        raw = readFileSync(file, 'utf8');
      } catch {
        raw = undefined;
      }
      const key = raw?.trim() ?? '';
      if (raw === undefined) next = { sig, state: 'absent' };
      else if (/^[\x21-\x7e]{8,200}$/.test(key)) next = { sig, state: 'present', key };
      else next = { sig, state: key ? 'invalid' : 'absent' };
    }
    this.#keys.set(file, next);
    return next;
  }

  #pexelsProvider(): PexelsProvider | undefined {
    const k = this.keyState(this.#pexelsKeyFile);
    if (k.state !== 'present' || !k.key) return undefined;
    if (this.#pexels?.key !== k.key) this.#pexels = { key: k.key, provider: new PexelsProvider(this.#net, k.key) };
    return this.#pexels.provider;
  }

  #unsplashProvider(): UnsplashProvider | undefined {
    const k = this.keyState();
    if (k.state !== 'present' || !k.key) return undefined;
    if (this.#unsplash?.key !== k.key) this.#unsplash = { key: k.key, provider: new UnsplashProvider(this.#net, k.key, this.#appName) };
    return this.#unsplash.provider;
  }

  status(): PhotoStatus {
    const k = this.keyState();
    return { provider: k.state === 'present' ? 'unsplash' : 'wikimedia', keyFile: k.state, imported: this.#imported.size };
  }

  // -------------------------------------------------------------------------
  // Search cache (memory + disk)
  // -------------------------------------------------------------------------

  /** Disk cache entry (result + save time, so reading does not renew the TTL). */
  async #diskGet(key: string): Promise<{ results: PhotoCandidate[]; at: number } | undefined> {
    try {
      const e = JSON.parse(await readFile(join(this.#searchDir, `${sha256(key)}.json`), 'utf8')) as DiskSearchEntry;
      if (e.v !== 1 || e.key !== key || !Array.isArray(e.results) || typeof e.at !== 'number') return undefined;
      if (this.#now() - e.at > SEARCH_CACHE_TTL_MS) return undefined;
      return { results: e.results.filter((c) => c && typeof c.ref === 'string' && parseRef(c.ref)), at: e.at };
    } catch {
      return undefined;
    }
  }

  async #diskSet(key: string, results: PhotoCandidate[]): Promise<void> {
    try {
      await mkdir(this.#searchDir, { recursive: true });
      const entry: DiskSearchEntry = { v: 1, key, at: this.#now(), results };
      await writeFileAtomic(join(this.#searchDir, `${sha256(key)}.json`), JSON.stringify(entry));
      const names = (await readdir(this.#searchDir)).filter((n) => n.endsWith('.json'));
      if (names.length > SEARCH_DISK_MAX) {
        const withTime = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(this.#searchDir, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
        withTime.sort((a, b) => a.t - b.t);
        for (const { n } of withTime.slice(0, names.length - SEARCH_DISK_MAX)) await rm(join(this.#searchDir, n), { force: true });
      }
    } catch {
      // The cache is optional: a write failure does not fail the search.
    }
  }

  async #cachedSearch(p: PhotoProvider, query: string, orientation: Orientation | undefined, limit: number): Promise<PhotoCandidate[]> {
    const key = `${p.name}|${orientation ?? ''}|${limit}|${query.trim().toLowerCase()}`;
    // Memory hits are returned as is; disk hits keep their original save time: the 24 h TTL is not renewed by reading.
    const mem = this.#search.get(key);
    if (mem) return mem;
    const disk = await this.#diskGet(key);
    let res: PhotoCandidate[];
    if (disk) {
      res = disk.results;
      this.#search.set(key, res, disk.at);
    } else {
      res = await p.search({ query: query.trim(), ...(orientation ? { orientation } : {}), limit });
      await this.#diskSet(key, res);
      this.#search.set(key, res);
    }
    for (const c of res) this.#candidates.set(c.ref, c);
    return res;
  }

  /**
   * Search photos. Chain: Unsplash (if the key is valid and not rate limited) → Wikimedia Commons → Openverse. For each
   * provider all keyword ladder steps (`queryLadder`) are tried; a provider error → straight to the next provider.
   * The first provider + step that returns ≥ 1 candidate is used. All empty → NOT_FOUND (listing what was
   * tried); none empty and all failed → EXEC_ERROR from the last error.
   */
  async search(q: { query: string; orientation?: Orientation; limit?: number; preview?: boolean }): Promise<SearchResponse> {
    const limit = q.limit ?? SEARCH_LIMIT_DEFAULT;
    let fallbackReason: FallbackReason | undefined;
    const chain: PhotoProvider[] = [];
    const unsplash = this.#unsplashProvider();
    if (unsplash && this.#now() < this.#unsplashBlockedUntil) fallbackReason = 'unsplash-429';
    else if (unsplash) chain.push(unsplash);
    else {
      const st = this.keyState().state;
      fallbackReason = st === 'insecure' ? 'key-insecure' : st === 'invalid' ? 'key-invalid' : 'no-key';
    }
    chain.push(this.#wikimedia, this.#openverse);
    const ladder = queryLadder(q.query, q.orientation);
    const tried: Tried[] = [];
    let provider: ProviderName = chain[0]!.name;
    let found: { results: PhotoCandidate[]; query: string } | undefined;
    let anyEmpty = false;
    let lastError: { error: unknown; provider: ProviderName } | undefined;
    outer: for (const [i, p] of chain.entries()) {
      provider = p.name;
      const last = i === chain.length - 1;
      for (const step of ladder) {
        tried.push({ provider: p.name, query: step.query, ...(step.orientation ? { orientation: step.orientation } : {}) });
        let res: PhotoCandidate[];
        try {
          res = await this.#cachedSearch(p, step.query, step.orientation, limit);
        } catch (e) {
          lastError = { error: e, provider: p.name };
          if (!last) fallbackReason = p.name === 'unsplash' ? unsplashReason(e) : wikimediaReason(e);
          continue outer;
        } finally {
          // `remaining` 0 is used once: a cache hit after the wait does not block again.
          if (p instanceof UnsplashProvider && p.remaining === 0) {
            this.#unsplashBlockedUntil = this.#now() + UNSPLASH_COOLDOWN_MS;
            p.remaining = undefined;
          }
        }
        if (res.length) {
          found = { results: res, query: step.query };
          break outer;
        }
        anyEmpty = true;
      }
      if (!last) fallbackReason = p.name === 'unsplash' ? 'unsplash-empty' : 'wikimedia-empty';
    }
    if (!found) {
      if (!anyEmpty && lastError) throw netToLakar(lastError.error, 'photo search failed', lastError.provider);
      const list = tried.map((t) => `${t.provider}:"${t.query}"${t.orientation ? `/${t.orientation}` : ''}`).join(', ');
      throw new LakarError('NOT_FOUND', `no photos for ${JSON.stringify(q.query)} (tried: ${list})`, {
        hint: 'the keywords were already simplified automatically; do not repeat the search: use a substitute visual (see the interface skill)',
      });
    }
    // Previews only for the top candidates (MCP clients show max 6) so the thumbnail quota is not wasted.
    const thumbnails = q.preview === false ? [] : await this.#thumbnails(found.results.slice(0, THUMBNAILS_MAX));
    return { provider, ...(fallbackReason ? { fallbackReason } : {}), query: found.query, tried, results: found.results.map(toResult), thumbnails };
  }

  async #thumbnails(cands: readonly PhotoCandidate[]): Promise<Thumbnail[]> {
    const settled = await pool(cands, cands.length, async (c): Promise<Thumbnail | undefined> => {
      const hit = this.#thumbs.get(c.thumbUrl);
      if (hit) return { ref: c.ref, mimeType: hit.mimeType, data: hit.data };
      const r = await this.#net.fetch(c.thumbUrl, { kind: 'thumb', maxBytes: THUMB_MAX_BYTES, timeoutMs: THUMB_TIMEOUT_MS });
      const mimeType = rasterType(r.body);
      if (!mimeType) return undefined;
      const data = r.body.toString('base64');
      this.#thumbs.set(c.thumbUrl, { mimeType, data, bytes: data.length });
      this.#thumbBytes += data.length;
      while (this.#thumbBytes > THUMB_CACHE_BYTES && this.#thumbs.size) {
        const [k, v] = this.#thumbs.entries().next().value!;
        this.#thumbs.delete(k);
        this.#thumbBytes -= v.bytes;
      }
      return { ref: c.ref, mimeType, data };
    });
    // Failed thumbnails are skipped: previews are optional, results are still useful without images.
    return settled.flatMap((s) => (s.status === 'fulfilled' && s.value ? [s.value] : []));
  }

  // -------------------------------------------------------------------------
  // Import
  // -------------------------------------------------------------------------

  /** Info of an imported photo (synchronous; used by `photo(ref)` in snippets). Remote assets have no file in `assets/`. */
  resolve(ref: string): PhotoInfo | undefined {
    const info = this.#imported.get(ref);
    if (!info) return undefined;
    if (!this.#remote.has(info.assetId) && !existsSync(join(this.#dataDir, 'assets', info.assetId))) return undefined;
    return { ...info };
  }

  /**
   * Import refs (once; refs already in the index are not downloaded again). Invalid ref → SCHEMA_INVALID; more than
   * `IMPORT_MAX_REFS` new refs → SCHEMA_INVALID; unknown ref → NOT_FOUND; download failure → EXEC_ERROR.
   * `docId`: a used Unsplash photo triggers `download_location` once per (ref, docId); failure → recorded in meta.
   */
  async importRefs(refs: readonly string[], ctx: { docId?: string } = {}): Promise<void> {
    const unique = [...new Set(refs)];
    for (const ref of unique) {
      if (!parseRef(ref)) {
        throw new LakarError('SCHEMA_INVALID', `invalid photo ref: ${JSON.stringify(ref)}`, {
          hint: "use a ref from photo_search as is, e.g. photo('unsplash:<id>'), photo('wikimedia:<id>') or photo('openverse:<uuid>')",
        });
      }
    }
    const need = unique.filter((r) => !this.resolve(r));
    if (need.length > IMPORT_MAX_REFS) {
      throw new LakarError('SCHEMA_INVALID', `the snippet uses ${need.length} new photos (max ${IMPORT_MAX_REFS} per execute)`, {
        hint: `use at most ${IMPORT_MAX_REFS} new photos per execute; already imported photos do not count`,
      });
    }
    if (need.length) {
      const signal = AbortSignal.timeout(IMPORT_TOTAL_MS);
      const settled = await pool(need, IMPORT_PARALLEL, (ref) => this.#importOnce(ref, signal));
      const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
      if (failed) throw failed.reason instanceof LakarError ? failed.reason : netToLakar(failed.reason, 'photo import failed');
    }
    if (ctx.docId) {
      const docId = ctx.docId;
      await Promise.all(unique.filter((r) => r.startsWith('unsplash:') && !this.#tracked.has(`${r}|${docId}`)).map((r) => this.#trackDownload(r, docId)));
    }
  }

  /** Call `download_location` once per (ref, docId); the result (or sanitized error) is recorded in meta. */
  async #trackDownload(ref: string, docId: string): Promise<void> {
    const k = `${ref}|${docId}`;
    if (this.#tracked.has(k)) return;
    this.#tracked.add(k);
    const info = this.#imported.get(ref);
    const meta = info ? this.#remote.get(info.assetId) : undefined;
    if (!info || !meta?.remote) return;
    const at = new Date(this.#now()).toISOString();
    let error: string | undefined;
    const unsplash = this.#unsplashProvider();
    if (!unsplash) error = `key Unsplash ${this.keyState().state}`;
    else {
      try {
        await unsplash.trackDownload(meta.remote.downloadLocation);
      } catch (e) {
        error = e instanceof NetError ? e.message : 'kesalahan tak terduga';
      }
    }
    if (error) meta.downloadErrors = [...(meta.downloadErrors ?? []), { docId, at, error }];
    else meta.downloads = [...(meta.downloads ?? []), { docId, at }];
    const write = () => writeAssetMeta(this.#dataDir, info.assetId, meta).then(() => undefined);
    this.#metaWrite = this.#metaWrite.then(write, write);
    await this.#metaWrite.catch(() => undefined);
  }

  #importOnce(ref: string, signal: AbortSignal): Promise<void> {
    let p = this.#inflight.get(ref);
    if (!p) {
      p = this.#importOne(ref, signal).finally(() => this.#inflight.delete(ref));
      this.#inflight.set(ref, p);
    }
    return p;
  }

  async #candidate(ref: string): Promise<PhotoCandidate> {
    const hit = this.#candidates.get(ref);
    if (hit) return hit;
    const parsed = parseRef(ref)!;
    const notFound = () =>
      new LakarError('NOT_FOUND', `unknown photo ${ref}`, { hint: "use a literal ref from the latest photo_search results, e.g. photo('unsplash:<id>')" });
    let provider: PhotoProvider | undefined;
    if (parsed.provider === 'pexels') {
      provider = this.#pexelsProvider();
      if (!provider) throw new LakarError('NOT_FOUND', `unknown photo ${ref} (the Pexels provider is not active)`, { hint: 'run photo_search and use a ref from its results' });
    } else if (parsed.provider === 'unsplash') {
      provider = this.#unsplashProvider();
      if (!provider) throw new LakarError('NOT_FOUND', `unknown photo ${ref} (the Unsplash provider is not active)`, { hint: 'run photo_search and use a ref from its results' });
    } else provider = parsed.provider === 'wikimedia' ? this.#wikimedia : this.#openverse;
    let c: PhotoCandidate | undefined;
    try {
      c = await provider.byId(parsed.id);
    } catch (e) {
      throw netToLakar(e, `lookup of photo ${ref} failed`, parsed.provider);
    }
    if (!c) throw notFound();
    this.#candidates.set(ref, c);
    return c;
  }

  async #importOne(ref: string, signal: AbortSignal): Promise<void> {
    if (this.resolve(ref)) return;
    const c = await this.#candidate(ref);
    if (c.provider === 'unsplash') return this.#importRemote(ref, c);
    let body: Buffer;
    try {
      body = (await this.#net.fetch(c.downloadUrl, { kind: 'image', maxBytes: IMAGE_MAX_BYTES, timeoutMs: IMAGE_TIMEOUT_MS, signal })).body;
    } catch (e) {
      throw netToLakar(e, `download of photo ${ref} failed`, c.provider);
    }
    if (!rasterType(body)) {
      throw new LakarError('EXEC_ERROR', `the download of photo ${ref} is not a PNG/JPEG/WebP/GIF image`, { hint: 'pick another candidate from photo_search', retryable: false });
    }
    const { sha, mime } = await writeAsset(this.#dataDir, body);
    const size = imageSize(body) ?? { width: c.width, height: c.height };
    const meta: AssetMeta = {
      ref,
      provider: c.provider,
      sourcePageUrl: c.sourcePageUrl,
      downloadUrl: c.downloadUrl,
      creator: c.creator,
      ...(c.creatorUrl ? { creatorUrl: c.creatorUrl } : {}),
      license: c.license,
      ...(c.licenseUrl ? { licenseUrl: c.licenseUrl } : {}),
      attribution: c.attribution ?? c.credit,
      width: size.width,
      height: size.height,
      bytes: body.byteLength,
      mime,
      importedAt: new Date(this.#now()).toISOString(),
    };
    await writeAssetMeta(this.#dataDir, sha, meta);
    this.#imported.set(ref, { ...infoFrom(sha, meta), credit: c.credit });
    await this.#saveIndex();
  }

  /** Unsplash remote asset: meta only (URL from the API, credit), no bytes in `assets/`. */
  async #importRemote(ref: string, c: PhotoCandidate): Promise<void> {
    if (!c.downloadLocation) throw new LakarError('EXEC_ERROR', `photo ${ref} has no download_location`, { hint: 'pick another candidate from photo_search', retryable: false });
    const sha = sha256(ref);
    const ratio = c.width && c.height ? c.height / c.width : 2 / 3;
    const width = c.width ? Math.min(c.width, 2880) : 2880;
    const meta: AssetMeta = {
      ref,
      provider: c.provider,
      sourcePageUrl: c.sourcePageUrl,
      downloadUrl: c.downloadUrl,
      creator: c.creator,
      ...(c.creatorUrl ? { creatorUrl: c.creatorUrl } : {}),
      license: c.license,
      ...(c.licenseUrl ? { licenseUrl: c.licenseUrl } : {}),
      attribution: c.credit,
      width,
      height: Math.round(width * ratio),
      bytes: 0,
      mime: 'image/jpeg',
      importedAt: new Date(this.#now()).toISOString(),
      ...(c.avgColor ? { avgColor: c.avgColor } : {}),
      remote: { provider: 'unsplash', url: c.downloadUrl, downloadLocation: c.downloadLocation },
    };
    await writeAssetMeta(this.#dataDir, sha, meta);
    this.#remote.set(sha, meta);
    this.#imported.set(ref, infoFrom(sha, meta));
    await this.#saveIndex();
  }

  /** Write the ref → sha index (atomic, serialized). */
  #saveIndex(): Promise<void> {
    const run = async () => {
      const refs: Record<string, string> = {};
      for (const [ref, info] of this.#imported) refs[ref] = info.assetId;
      await mkdir(join(this.#dataDir, 'photos'), { recursive: true });
      await writeFileAtomic(this.indexPath, `${JSON.stringify({ version: 1, refs } satisfies IndexFile, null, 2)}\n`);
    };
    this.#indexWrite = this.#indexWrite.then(run, run);
    return this.#indexWrite;
  }

  // -------------------------------------------------------------------------
  // Remote assets for render (render HTTP cache + placeholder)
  // -------------------------------------------------------------------------

  /** true if `assetId` is a remote (Unsplash) asset. */
  isRemote(assetId: string): boolean {
    return this.#remote.has(assetId);
  }

  /** Remote asset meta; one received from a shared file (outside the ref index) is read from its sidecar. */
  async remoteMeta(assetId: string): Promise<AssetMeta | undefined> {
    const known = this.#remote.get(assetId);
    if (known) return known;
    const meta = await readAssetMeta(this.#dataDir, assetId);
    if (!meta?.remote) return undefined;
    this.#remote.set(assetId, meta);
    return meta;
  }

  /**
   * Accept remote photo meta from a shared file (spec-room-assets). Does not overwrite existing entries and does not go into
   * the ref index: `photo(ref)` here still fetches its own data from the API.
   */
  async adoptRemote(assetId: string, meta: AssetMeta): Promise<void> {
    if (await this.remoteMeta(assetId)) return;
    await writeAssetMeta(this.#dataDir, assetId, meta);
    this.#remote.set(assetId, meta);
  }

  /**
   * Bytes of a remote asset for the `/assets/<id>` route: fresh render cache → fetch the official hotlink URL (10 s timeout)
   * → stale cache → placeholder PNG in the photo's color. undefined when `assetId` is not a remote asset.
   */
  async remoteAsset(assetId: string): Promise<{ type: string; body: Buffer; placeholder: boolean } | undefined> {
    const meta = await this.remoteMeta(assetId);
    if (!meta?.remote) return undefined;
    const url = meta.remote.url;
    const key = sha256(url);
    const file = join(this.#remoteDir, key);
    const cached = await this.#remoteCached(key);
    if (cached && cached.fresh) {
      this.#placeholders.delete(assetId);
      return { type: cached.type, body: cached.body, placeholder: false };
    }
    let fetched = this.#remoteInflight.get(url);
    if (!fetched) {
      fetched = this.#fetchRemote(url).finally(() => this.#remoteInflight.delete(url));
      this.#remoteInflight.set(url, fetched);
    }
    const got = await fetched;
    if (got) {
      if (got.maxAge > 0) await this.#remoteStore(key, file, url, got);
      this.#placeholders.delete(assetId);
      return { type: got.type, body: got.body, placeholder: false };
    }
    if (cached) {
      this.#placeholders.delete(assetId);
      return { type: cached.type, body: cached.body, placeholder: false };
    }
    this.#placeholders.set(assetId, this.#now());
    return { type: 'image/png', body: solidPng(16, 16, rgbOf(meta.avgColor)), placeholder: true };
  }

  /** Assets in `ids` last served as a placeholder (additive note in screenshot/export responses). */
  placeholders(ids: Iterable<string>): string[] {
    return [...new Set(ids)].filter((id) => this.#placeholders.has(id));
  }

  async #fetchRemote(url: string): Promise<{ type: string; body: Buffer; maxAge: number } | undefined> {
    try {
      const r = await this.#net.fetch(url, { kind: 'image', maxBytes: IMAGE_MAX_BYTES, timeoutMs: REMOTE_TIMEOUT_MS });
      const type = rasterType(r.body);
      if (!type) return undefined;
      return { type, body: r.body, maxAge: cacheAge(r.headers['cache-control']) };
    } catch {
      return undefined;
    }
  }

  async #remoteCached(key: string): Promise<{ type: string; body: Buffer; fresh: boolean } | undefined> {
    try {
      const file = join(this.#remoteDir, key);
      const m = JSON.parse(await readFile(`${file}.json`, 'utf8')) as RemoteCacheMeta;
      const body = await readFile(file);
      const type = rasterType(body);
      if (m.v !== 1 || !type || body.byteLength !== m.bytes) return undefined;
      const t = new Date(this.#now());
      await utimes(file, t, t).catch(() => undefined);
      return { type, body, fresh: this.#now() < m.expires };
    } catch {
      return undefined;
    }
  }

  async #remoteStore(key: string, file: string, url: string, got: { type: string; body: Buffer; maxAge: number }): Promise<void> {
    try {
      await mkdir(this.#remoteDir, { recursive: true });
      await writeFileAtomic(file, got.body);
      const m: RemoteCacheMeta = { v: 1, url, type: got.type, bytes: got.body.byteLength, expires: this.#now() + got.maxAge };
      await writeFileAtomic(`${file}.json`, JSON.stringify(m));
      // LRU by access time (the image file mtime is updated when served from cache).
      const names = (await readdir(this.#remoteDir)).filter((n) => /^[a-f0-9]{64}$/.test(n));
      const entries = await Promise.all(
        names.map(async (n) => {
          const st = await stat(join(this.#remoteDir, n)).catch(() => undefined);
          return { n, size: st?.size ?? 0, t: st?.mtimeMs ?? 0 };
        }),
      );
      let total = entries.reduce((a, e) => a + e.size, 0);
      entries.sort((a, b) => a.t - b.t);
      for (const e of entries) {
        if (total <= REMOTE_CACHE_MAX_BYTES) break;
        if (e.n === key) continue;
        await rm(join(this.#remoteDir, e.n), { force: true });
        await rm(join(this.#remoteDir, `${e.n}.json`), { force: true });
        total -= e.size;
      }
    } catch {
      // The cache is optional: a write failure does not fail the render.
    }
  }
}

function infoFrom(sha: string, meta: AssetMeta): PhotoInfo {
  const credit =
    meta.provider === 'unsplash'
      ? `Photo: ${meta.creator} / Unsplash`
      : meta.provider === 'pexels'
        ? `Photo: ${meta.creator} / Pexels`
        : meta.provider === 'wikimedia'
          ? `Photo: ${meta.creator} / Wikimedia Commons (${meta.license})`
          : meta.attribution;
  return {
    assetId: sha,
    width: meta.width,
    height: meta.height,
    credit,
    license: meta.license,
    creator: meta.creator,
    sourcePageUrl: meta.sourcePageUrl,
  };
}
