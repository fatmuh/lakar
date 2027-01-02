// Stock photo provider adapters: Unsplash (with a key; primary, remote photos), Pexels (with a key; only old
// ref lookups), Wikimedia Commons (no key) and Openverse (no key; fallback, CC0/PDM/CC BY from Flickr/Wikimedia).
// API responses are mapped to `PhotoCandidate`. Keys are only sent in the Authorization header to api.unsplash.com / api.pexels.com.
import { NetError, type SafeNet } from './net.js';

export type ProviderName = 'unsplash' | 'pexels' | 'wikimedia' | 'openverse';
export type Orientation = 'landscape' | 'portrait' | 'square';

/** Limit of API JSON bodies. */
export const API_MAX_BYTES = 2 * 1024 * 1024;
export const API_TIMEOUT_MS = 8000;
/** Image download size limit (also used to filter Openverse `filesize`). */
export const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
/** Pexels download width: enough for a 1440 board at scale 2. */
export const PEXELS_DOWNLOAD_WIDTH = 2880;

export const REF_PATTERN = /^(unsplash|pexels|wikimedia|openverse):([A-Za-z0-9_-]{1,64})$/;
const UNSPLASH_ID = /^[A-Za-z0-9_-]{6,32}$/;
const PEXELS_ID = /^\d{1,20}$/;
const WIKIMEDIA_ID = /^\d{1,12}$/;
const OPENVERSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Normalized photo candidate (search result cache + source of import metadata). */
export type PhotoCandidate = {
  ref: string;
  provider: ProviderName;
  width: number;
  height: number;
  alt: string;
  avgColor?: string;
  creator: string;
  creatorUrl?: string;
  license: string;
  licenseUrl?: string;
  sourcePageUrl: string;
  credit: string;
  /** Provider attribution text (Openverse) if any. */
  attribution?: string;
  downloadUrl: string;
  thumbUrl: string;
  /** Unsplash: download trigger endpoint (called when the photo is used; required by the Unsplash API guidelines). */
  downloadLocation?: string;
};

export type SearchQuery = { query: string; orientation?: Orientation; limit: number };

export interface PhotoProvider {
  readonly name: ProviderName;
  search(q: SearchQuery): Promise<PhotoCandidate[]>;
  byId(id: string): Promise<PhotoCandidate | undefined>;
}

/** Ref valid in format and per provider. */
export function parseRef(ref: string): { provider: ProviderName; id: string } | undefined {
  const m = REF_PATTERN.exec(ref);
  if (!m) return undefined;
  const provider = m[1] as ProviderName;
  const id = m[2]!;
  const valid = provider === 'unsplash' ? UNSPLASH_ID : provider === 'pexels' ? PEXELS_ID : provider === 'wikimedia' ? WIKIMEDIA_ID : OPENVERSE_ID;
  if (!valid.test(id)) return undefined;
  return { provider, id };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

function parseJson(body: Buffer, what: string): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new NetError('bad-response', `${what} response is not JSON`, { retryable: true });
  }
}

/** Add a query to a URL (without overwriting an existing one). */
function withQuery(raw: string, params: Record<string, string>): string {
  const u = new URL(raw);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

// ---------------------------------------------------------------------------
// Unsplash
// ---------------------------------------------------------------------------

export const UNSPLASH_API = 'https://api.unsplash.com';
export const UNSPLASH_LICENSE = 'Unsplash License';
export const UNSPLASH_LICENSE_URL = 'https://unsplash.com/license';
/** Unsplash remote photo width: enough for a 1440 board at scale 2. */
export const UNSPLASH_WIDTH = 2880;
const UNSPLASH_ORIENTATION: Record<Orientation, string> = { landscape: 'landscape', portrait: 'portrait', square: 'squarish' };

type UnsplashPhoto = {
  id?: unknown;
  width?: unknown;
  height?: unknown;
  color?: unknown;
  alt_description?: unknown;
  description?: unknown;
  premium?: unknown;
  plus?: unknown;
  urls?: { raw?: unknown; thumb?: unknown };
  links?: { html?: unknown; download_location?: unknown };
  user?: { name?: unknown; links?: { html?: unknown } };
};

/** Add `utm_source=<app>&utm_medium=referral` (Unsplash attribution guidelines). */
export function unsplashUtm(raw: string, appName: string): string {
  return withQuery(raw, { utm_source: appName, utm_medium: 'referral' });
}

/** Mapping + filter: no premium/Unsplash+ (`plus.unsplash.com`), image/thumbnail URLs must be on allowlisted hosts. */
export function mapUnsplash(p: UnsplashPhoto, net: SafeNet, appName: string): PhotoCandidate | undefined {
  const id = str(p.id);
  const raw = str(p.urls?.raw);
  const thumb = str(p.urls?.thumb);
  const dl = str(p.links?.download_location);
  if (!id || !UNSPLASH_ID.test(id) || !raw || !thumb || !dl || p.premium === true || p.plus === true) return undefined;
  let downloadUrl: string;
  try {
    // urls.raw already carries `ixid` (must be kept): size parameters are added, not replacing.
    downloadUrl = withQuery(raw, { w: String(UNSPLASH_WIDTH), q: '80', fm: 'jpg', fit: 'max' });
    net.check('image', downloadUrl);
    net.check('thumb', thumb);
    net.check('api', dl);
  } catch {
    return undefined;
  }
  const creator = str(p.user?.name) ?? 'Unsplash';
  const userHtml = str(p.user?.links?.html);
  const pageHtml = str(p.links?.html) ?? `https://unsplash.com/photos/${id}`;
  let creatorUrl: string | undefined;
  let sourcePageUrl: string;
  try {
    creatorUrl = userHtml ? unsplashUtm(userHtml, appName) : undefined;
    sourcePageUrl = unsplashUtm(pageHtml, appName);
  } catch {
    return undefined;
  }
  const color = str(p.color);
  return {
    ref: `unsplash:${id}`,
    provider: 'unsplash',
    width: num(p.width),
    height: num(p.height),
    alt: str(p.alt_description) ?? str(p.description) ?? '',
    ...(color && /^#[0-9a-f]{6}$/i.test(color) ? { avgColor: color.toUpperCase() } : {}),
    creator,
    ...(creatorUrl ? { creatorUrl } : {}),
    license: UNSPLASH_LICENSE,
    licenseUrl: UNSPLASH_LICENSE_URL,
    sourcePageUrl,
    credit: `Photo: ${creator} / Unsplash`,
    downloadUrl,
    thumbUrl: thumb,
    downloadLocation: dl,
  };
}

export class UnsplashProvider implements PhotoProvider {
  readonly name = 'unsplash' as const;
  readonly #net: SafeNet;
  readonly #key: string;
  readonly #app: string;
  readonly #base: string;
  /** `X-Ratelimit-Remaining` of the last API response (undefined = unknown yet). */
  remaining: number | undefined;

  constructor(net: SafeNet, key: string, appName: string, base = UNSPLASH_API) {
    this.#net = net;
    this.#key = key;
    this.#app = appName;
    this.#base = base;
  }

  async #get(path: string): Promise<unknown> {
    const r = await this.#net.fetch(`${this.#base}${path}`, {
      kind: 'api',
      maxBytes: API_MAX_BYTES,
      timeoutMs: API_TIMEOUT_MS,
      headers: { Authorization: `Client-ID ${this.#key}`, 'Accept-Version': 'v1' },
    });
    const rem = r.headers['x-ratelimit-remaining'];
    if (rem !== undefined && /^\d+$/.test(rem.trim())) this.remaining = Number(rem.trim());
    return parseJson(r.body, 'Unsplash');
  }

  async search(q: SearchQuery): Promise<PhotoCandidate[]> {
    const params = new URLSearchParams({ query: q.query, per_page: String(Math.min(12, q.limit)), content_filter: 'high' });
    if (q.orientation) params.set('orientation', UNSPLASH_ORIENTATION[q.orientation]);
    const data = (await this.#get(`/search/photos?${params}`)) as { results?: unknown };
    const results = Array.isArray(data.results) ? (data.results as UnsplashPhoto[]) : [];
    return results.flatMap((p) => mapUnsplash(p, this.#net, this.#app) ?? []).slice(0, q.limit);
  }

  async byId(id: string): Promise<PhotoCandidate | undefined> {
    if (!UNSPLASH_ID.test(id)) return undefined;
    try {
      return mapUnsplash((await this.#get(`/photos/${id}`)) as UnsplashPhoto, this.#net, this.#app);
    } catch (e) {
      if (e instanceof NetError && e.status === 404) return undefined;
      throw e;
    }
  }

  /** Call `download_location` (Unsplash download trigger) with the key; only the Unsplash API host. */
  async trackDownload(downloadLocation: string): Promise<void> {
    const u = this.#net.check('api', downloadLocation);
    if (u.hostname !== new URL(this.#base).hostname) throw new NetError('blocked', `download_location is outside ${new URL(this.#base).hostname}`, { retryable: false });
    await this.#net.fetch(u.toString(), {
      kind: 'api',
      maxBytes: API_MAX_BYTES,
      timeoutMs: API_TIMEOUT_MS,
      headers: { Authorization: `Client-ID ${this.#key}`, 'Accept-Version': 'v1' },
    });
  }
}

// ---------------------------------------------------------------------------
// Pexels
// ---------------------------------------------------------------------------

export const PEXELS_API = 'https://api.pexels.com/v1';
export const PEXELS_LICENSE = 'Pexels License';
export const PEXELS_LICENSE_URL = 'https://www.pexels.com/license/';

type PexelsPhoto = {
  id?: unknown;
  width?: unknown;
  height?: unknown;
  url?: unknown;
  photographer?: unknown;
  photographer_url?: unknown;
  avg_color?: unknown;
  alt?: unknown;
  src?: { original?: unknown; tiny?: unknown };
};

export function mapPexels(p: PexelsPhoto, net: SafeNet): PhotoCandidate | undefined {
  const id = typeof p.id === 'number' || typeof p.id === 'string' ? String(p.id) : undefined;
  const original = str(p.src?.original);
  const tiny = str(p.src?.tiny);
  if (!id || !PEXELS_ID.test(id) || !original || !tiny) return undefined;
  let downloadUrl: string;
  try {
    downloadUrl = withQuery(original, { auto: 'compress', cs: 'tinysrgb', w: String(PEXELS_DOWNLOAD_WIDTH) });
    net.check('image', downloadUrl);
    net.check('thumb', tiny);
  } catch {
    return undefined;
  }
  const creator = str(p.photographer) ?? 'Pexels';
  const avg = str(p.avg_color);
  const creatorUrl = str(p.photographer_url);
  return {
    ref: `pexels:${id}`,
    provider: 'pexels',
    width: num(p.width),
    height: num(p.height),
    alt: str(p.alt) ?? '',
    ...(avg ? { avgColor: avg } : {}),
    creator,
    ...(creatorUrl ? { creatorUrl } : {}),
    license: PEXELS_LICENSE,
    licenseUrl: PEXELS_LICENSE_URL,
    sourcePageUrl: str(p.url) ?? `https://www.pexels.com/photo/${id}/`,
    credit: `Photo: ${creator} / Pexels`,
    downloadUrl,
    thumbUrl: tiny,
  };
}

export class PexelsProvider implements PhotoProvider {
  readonly name = 'pexels' as const;
  readonly #net: SafeNet;
  readonly #key: string;
  readonly #base: string;

  constructor(net: SafeNet, key: string, base = PEXELS_API) {
    this.#net = net;
    this.#key = key;
    this.#base = base;
  }

  async #get(path: string): Promise<unknown> {
    const r = await this.#net.fetch(`${this.#base}${path}`, { kind: 'api', maxBytes: API_MAX_BYTES, timeoutMs: API_TIMEOUT_MS, headers: { Authorization: this.#key } });
    return parseJson(r.body, 'Pexels');
  }

  async search(q: SearchQuery): Promise<PhotoCandidate[]> {
    const params = new URLSearchParams({ query: q.query, per_page: String(Math.min(12, q.limit)), locale: 'id-ID' });
    if (q.orientation) params.set('orientation', q.orientation);
    const data = (await this.#get(`/search?${params}`)) as { photos?: unknown };
    const photos = Array.isArray(data.photos) ? (data.photos as PexelsPhoto[]) : [];
    return photos.flatMap((p) => mapPexels(p, this.#net) ?? []).slice(0, q.limit);
  }

  async byId(id: string): Promise<PhotoCandidate | undefined> {
    if (!PEXELS_ID.test(id)) return undefined;
    try {
      return mapPexels((await this.#get(`/photos/${id}`)) as PexelsPhoto, this.#net);
    } catch (e) {
      if (e instanceof NetError && e.status === 404) return undefined;
      throw e;
    }
  }
}

// ---------------------------------------------------------------------------
// Openverse
// ---------------------------------------------------------------------------

export const OPENVERSE_API = 'https://api.openverse.org/v1';
/** Fixed filters: photos only, CC0/PDM/CC BY licenses, Flickr/Wikimedia sources, no adult content. */
export const OPENVERSE_FILTER = { source: 'flickr,wikimedia', license: 'cc0,pdm,by', category: 'photograph', mature: 'false' } as const;
const OPENVERSE_LICENSES = new Set(['cc0', 'pdm', 'by']);
const ASPECT: Record<Orientation, string> = { landscape: 'wide', portrait: 'tall', square: 'square' };

type OpenverseImage = {
  id?: unknown;
  title?: unknown;
  url?: unknown;
  thumbnail?: unknown;
  creator?: unknown;
  creator_url?: unknown;
  license?: unknown;
  license_version?: unknown;
  license_url?: unknown;
  foreign_landing_url?: unknown;
  filesize?: unknown;
  width?: unknown;
  height?: unknown;
  attribution?: unknown;
};

const licenseLabel = (license: string, version: string | undefined) =>
  license === 'cc0' ? 'CC0 1.0' : license === 'pdm' ? 'Public Domain Mark 1.0' : `CC BY ${version ?? ''}`.trim();

export function mapOpenverse(img: OpenverseImage, net: SafeNet): PhotoCandidate | undefined {
  const id = str(img.id);
  const url = str(img.url);
  const thumb = str(img.thumbnail);
  const license = str(img.license)?.toLowerCase();
  if (!id || !OPENVERSE_ID.test(id) || !url || !thumb || !license || !OPENVERSE_LICENSES.has(license)) return undefined;
  if (typeof img.filesize === 'number' && img.filesize > IMAGE_MAX_BYTES) return undefined;
  try {
    net.check('image', url);
    net.check('thumb', thumb);
  } catch {
    return undefined;
  }
  const creator = str(img.creator) ?? 'unknown';
  const label = licenseLabel(license, str(img.license_version));
  const attribution = str(img.attribution);
  const creatorUrl = str(img.creator_url);
  const licenseUrl = str(img.license_url);
  return {
    ref: `openverse:${id}`,
    provider: 'openverse',
    width: num(img.width),
    height: num(img.height),
    alt: str(img.title) ?? '',
    creator,
    ...(creatorUrl ? { creatorUrl } : {}),
    license: label,
    ...(licenseUrl ? { licenseUrl } : {}),
    sourcePageUrl: str(img.foreign_landing_url) ?? `https://openverse.org/image/${id}`,
    credit: attribution ?? `Photo: ${creator} (${label})`,
    ...(attribution ? { attribution } : {}),
    downloadUrl: url,
    thumbUrl: thumb,
  };
}

export class OpenverseProvider implements PhotoProvider {
  readonly name = 'openverse' as const;
  readonly #net: SafeNet;
  readonly #base: string;

  constructor(net: SafeNet, base = OPENVERSE_API) {
    this.#net = net;
    this.#base = base;
  }

  async #get(path: string): Promise<unknown> {
    const r = await this.#net.fetch(`${this.#base}${path}`, { kind: 'api', maxBytes: API_MAX_BYTES, timeoutMs: API_TIMEOUT_MS });
    return parseJson(r.body, 'Openverse');
  }

  async search(q: SearchQuery): Promise<PhotoCandidate[]> {
    // Ask for a few more: some candidates may be dropped (host not allowlisted / file too large).
    const params = new URLSearchParams({ q: q.query, ...OPENVERSE_FILTER, page_size: String(Math.min(20, q.limit * 2)) });
    if (q.orientation) params.set('aspect_ratio', ASPECT[q.orientation]);
    const data = (await this.#get(`/images/?${params}`)) as { results?: unknown };
    const results = Array.isArray(data.results) ? (data.results as OpenverseImage[]) : [];
    return results.flatMap((r) => mapOpenverse(r, this.#net) ?? []).slice(0, q.limit);
  }

  async byId(id: string): Promise<PhotoCandidate | undefined> {
    if (!OPENVERSE_ID.test(id)) return undefined;
    try {
      return mapOpenverse((await this.#get(`/images/${id}/`)) as OpenverseImage, this.#net);
    } catch (e) {
      if (e instanceof NetError && e.status === 404) return undefined;
      throw e;
    }
  }
}

// ---------------------------------------------------------------------------
// Wikimedia Commons
// ---------------------------------------------------------------------------

export const WIKIMEDIA_API = 'https://commons.wikimedia.org/w/api.php';
/** Preview thumbnail width (a standard Wikimedia bucket). */
export const WIKIMEDIA_PREVIEW_WIDTH = 330;
/** Standard Wikimedia thumbnail buckets: other sizes are answered with HTTP 400. */
export const WIKIMEDIA_BUCKETS = [20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920, 3840] as const;
/** Maximum import width per type (target ≥ 2880 for a 1440 board at scale 2; PNG is heavier → 1920). */
const WIKIMEDIA_IMPORT_MAX = { jpeg: 3840, png: 1920 } as const;
const WIKIMEDIA_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const WIKIMEDIA_PROPS = {
  prop: 'imageinfo',
  iiprop: 'url|size|mime|extmetadata',
  iiextmetadatafilter: 'LicenseShortName|License|LicenseUrl|Artist|ObjectName|Categories|NonFree',
  iiurlwidth: String(WIKIMEDIA_PREVIEW_WIDTH),
  maxlag: '5',
} as const;
/** Titles/categories that are not photos (diagrams, maps, logos, reproduced artworks, scans, …). */
export const WIKIMEDIA_NON_PHOTO =
  /\b(?:maps?|diagrams?|charts?|logos?|icons?|screenshots?|infographics?|coats? of arms|flags? of|drawings?|illustrations?|paintings?|artworks?|PD-Art|engravings?|lithographs?|posters?|scans?|scanned|plans? of|svg)\b/i;
const WIKIMEDIA_QUALITY = /Featured pictures|Quality images|Valued images/i;
const WIKIMEDIA_STOCKISH = /Files from Pexels|Images from Unsplash|Food photography|Portrait photographs/i;
const WIKIMEDIA_OLD = /Black and white|PD-old|Library of Congress|Fortepan|19th century|Historical/i;
/** Max candidates per creator (one uploader's series does not fill the results). */
export const WIKIMEDIA_PER_CREATOR = 2;
const UNKNOWN_CREATOR = 'unknown';
const MIN_LONG_SIDE = 1200;
const MIN_SHORT_SIDE = 800;
const MAX_ASPECT = 2.2;

/** MediaWiki API `maxlag` error (HTTP 200 + `Retry-After`): treated as a retryable 503. */
export class WikimediaMaxlagError extends NetError {
  constructor() {
    super('http', 'Wikimedia Commons is busy (maxlag)', { status: 503, retryable: true });
  }
}

type LicenseClass = 'free' | 'by' | 'by-sa';

/** Safe license classes from the `License` / `LicenseShortName` code; NC/ND/GFDL-only/unknown → undefined. */
export function wikimediaLicenseClass(code: string | undefined, short: string | undefined): LicenseClass | undefined {
  const restricted = (raw: string | undefined) => /\bnc\b|-nc\b|\bnd\b|-nd\b|non-?commercial|no ?deriv/.test(raw?.trim().toLowerCase() ?? '');
  // NC/ND in the code OR the short name → reject (do not fall through to a short name that looks free).
  if (restricted(code) || restricted(short)) return undefined;
  const one = (raw: string | undefined): LicenseClass | undefined => {
    const v = raw?.trim().toLowerCase();
    if (!v) return undefined;
    if (v.startsWith('cc0') || v.startsWith('pd') || v.includes('public domain')) return 'free';
    if (/^cc[- ]by[- ]sa\b/.test(v)) return 'by-sa';
    if (/^cc[- ]by\b/.test(v)) return 'by';
    return undefined;
  };
  return one(code) ?? one(short);
}

/** Plain text from extmetadata HTML (tags dropped, entities decoded, spaces tidied). */
export function plainText(html: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
      }
      return named[e.toLowerCase()] ?? m;
    })
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Drop `utm_*` parameters from a URL. */
export function stripUtm(raw: string): string {
  const u = new URL(raw);
  for (const k of [...u.searchParams.keys()]) if (k.toLowerCase().startsWith('utm_')) u.searchParams.delete(k);
  return u.toString();
}

/** Largest standard bucket ≤ `max` and < original width (Wikimedia does not upscale thumbnails). */
function importBucket(width: number, max: number): number | undefined {
  const fit = WIKIMEDIA_BUCKETS.filter((b) => b <= max && b < width);
  return fit.at(-1);
}

/**
 * Import URL: always a standard bucket thumbnail (derived from the preview thumbnail path, `/330px-` → largest bucket < original width,
 * max 3840 JPEG/WebP, 1920 PNG). The original `upload.wikimedia.org` file is never downloaded: Wikimedia answers automated
 * clients with 429 and asks for standard size thumbnails (https://w.wiki/GHai). Derivation failed → undefined.
 */
export function wikimediaImportUrl(info: { url: string; thumbUrl: string; width: number; size: number; mime: string }): string | undefined {
  const max = info.mime === 'image/png' ? WIKIMEDIA_IMPORT_MAX.png : WIKIMEDIA_IMPORT_MAX.jpeg;
  const bucket = importBucket(info.width, max);
  const seg = `/${WIKIMEDIA_PREVIEW_WIDTH}px-`;
  if (!bucket || bucket < WIKIMEDIA_PREVIEW_WIDTH || !info.thumbUrl.includes(seg)) return undefined;
  const u = new URL(info.thumbUrl);
  const i = u.pathname.lastIndexOf(seg);
  if (i < 0) return undefined;
  u.pathname = `${u.pathname.slice(0, i)}/${bucket}px-${u.pathname.slice(i + seg.length)}`;
  return u.toString();
}

type Ext = { value?: unknown };
type WikimediaPage = {
  pageid?: unknown;
  title?: unknown;
  index?: unknown;
  missing?: unknown;
  imageinfo?: {
    size?: unknown;
    width?: unknown;
    height?: unknown;
    thumburl?: unknown;
    url?: unknown;
    descriptionurl?: unknown;
    mime?: unknown;
    extmetadata?: Record<string, Ext | undefined>;
  }[];
};

/** Wikimedia candidate + ranking data (internal). */
export type WikimediaHit = { candidate: PhotoCandidate; index: number; licenseClass: LicenseClass; categories: string; mime: string };

const extStr = (m: Record<string, Ext | undefined> | undefined, k: string): string | undefined => {
  const v = m?.[k]?.value;
  return typeof v === 'string' ? str(v) : undefined;
};

/** Mapping + safety filters (mime, NonFree, license, URL allowlist). Quality filters are in `wikimediaQualityOk`. */
export function mapWikimedia(page: WikimediaPage, net: SafeNet): WikimediaHit | undefined {
  const id = typeof page.pageid === 'number' || typeof page.pageid === 'string' ? String(page.pageid) : undefined;
  const ii = Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
  if (!id || !WIKIMEDIA_ID.test(id) || page.missing || !ii) return undefined;
  const mime = str(ii.mime)?.toLowerCase();
  if (!mime || !WIKIMEDIA_MIMES.has(mime)) return undefined;
  const meta = ii.extmetadata;
  const nonFree = extStr(meta, 'NonFree');
  if (nonFree && nonFree.toLowerCase() !== 'false' && nonFree !== '0') return undefined;
  const code = extStr(meta, 'License');
  const short = extStr(meta, 'LicenseShortName');
  const licenseClass = wikimediaLicenseClass(code, short);
  if (!licenseClass) return undefined;
  const rawUrl = str(ii.url);
  const rawThumb = str(ii.thumburl);
  const width = num(ii.width);
  const height = num(ii.height);
  const size = num(ii.size);
  if (!rawUrl || !rawThumb) return undefined;
  let downloadUrl: string | undefined;
  let thumbUrl: string;
  try {
    const url = stripUtm(rawUrl);
    thumbUrl = stripUtm(rawThumb);
    downloadUrl = wikimediaImportUrl({ url, thumbUrl, width, size, mime });
    if (!downloadUrl) return undefined;
    net.check('image', downloadUrl);
    net.check('thumb', thumbUrl);
  } catch {
    return undefined;
  }
  const title = str(page.title) ?? '';
  const alt = title.replace(/^File:/i, '').replace(/\.[A-Za-z0-9]{2,5}$/, '').trim();
  const artist = plainText(extStr(meta, 'Artist') ?? '').slice(0, 120).trim();
  const creator = artist || UNKNOWN_CREATOR;
  const license = short ?? code ?? (licenseClass === 'free' ? 'Public domain' : 'CC BY');
  const licenseUrl = extStr(meta, 'LicenseUrl');
  let sourcePageUrl = `https://commons.wikimedia.org/?curid=${id}`;
  const desc = str(ii.descriptionurl);
  if (desc) {
    try {
      sourcePageUrl = stripUtm(desc);
    } catch {
      // Invalid source page URL → use curid.
    }
  }
  const index = typeof page.index === 'number' && page.index > 0 ? page.index : Number.MAX_SAFE_INTEGER;
  return {
    candidate: {
      ref: `wikimedia:${id}`,
      provider: 'wikimedia',
      width,
      height,
      alt,
      creator,
      license,
      ...(licenseUrl ? { licenseUrl } : {}),
      sourcePageUrl,
      credit: `Photo: ${creator} / Wikimedia Commons (${license})`,
      attribution: `"${alt}" by ${creator}, ${license}, via Wikimedia Commons`,
      downloadUrl,
      thumbUrl,
    },
    index,
    licenseClass,
    categories: extStr(meta, 'Categories') ?? '',
    mime,
  };
}

/** Search quality filter: resolution, ratio, orientation, and non-photo patterns in title/categories. */
export function wikimediaQualityOk(h: WikimediaHit, orientation: Orientation | undefined): boolean {
  const { width: w, height: hh, alt } = h.candidate;
  if (!w || !hh) return false;
  if (Math.max(w, hh) < MIN_LONG_SIDE || Math.min(w, hh) < MIN_SHORT_SIDE) return false;
  if (Math.max(w, hh) / Math.min(w, hh) > MAX_ASPECT) return false;
  if (orientation === 'landscape' && w < 1.1 * hh) return false;
  if (orientation === 'portrait' && hh < 1.1 * w) return false;
  if (orientation === 'square' && (w / hh < 0.9 || w / hh > 1.1)) return false;
  if (WIKIMEDIA_NON_PHOTO.test(alt) || WIKIMEDIA_NON_PHOTO.test(h.categories)) return false;
  return true;
}

/** Ranking score: Cirrus relevance + license + quality categories − old/black-and-white photos − PNG. */
export function wikimediaScore(h: WikimediaHit, total: number): number {
  const n = Math.max(1, total);
  const relevance = h.index === Number.MAX_SAFE_INTEGER ? 0 : 1 - (h.index - 1) / n;
  let s = relevance + (h.licenseClass === 'free' ? 0.25 : h.licenseClass === 'by' ? 0.1 : 0);
  if (WIKIMEDIA_QUALITY.test(h.categories)) s += 0.3;
  if (WIKIMEDIA_STOCKISH.test(h.categories)) s += 0.15;
  if (WIKIMEDIA_OLD.test(h.categories)) s -= 0.35;
  if (h.mime === 'image/png') s -= 0.1;
  return s;
}

/** Filter, rank, and limit per creator; take the top `limit`. */
export function rankWikimedia(hits: readonly WikimediaHit[], total: number, orientation: Orientation | undefined, limit: number): PhotoCandidate[] {
  const scored = hits
    .filter((h) => wikimediaQualityOk(h, orientation))
    .map((h) => ({ h, s: wikimediaScore(h, total) }))
    .sort((a, b) => b.s - a.s || a.h.index - b.h.index);
  const perCreator = new Map<string, number>();
  const out: PhotoCandidate[] = [];
  for (const { h } of scored) {
    if (out.length >= limit) break;
    const who = h.candidate.creator.toLowerCase();
    // An unknown creator is not one person: no per-creator limit.
    if (who === UNKNOWN_CREATOR) {
      out.push(h.candidate);
      continue;
    }
    const k = perCreator.get(who) ?? 0;
    if (k >= WIKIMEDIA_PER_CREATOR) continue;
    perCreator.set(who, k + 1);
    out.push(h.candidate);
  }
  return out;
}

export class WikimediaProvider implements PhotoProvider {
  readonly name = 'wikimedia' as const;
  readonly #net: SafeNet;
  readonly #base: string;
  /** Queue: one Wikimedia API request runs at a time (API policy: serial requests). */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(net: SafeNet, base = WIKIMEDIA_API) {
    this.#net = net;
    this.#base = base;
  }

  #get(params: Record<string, string>): Promise<unknown> {
    const qs = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', ...params, ...WIKIMEDIA_PROPS });
    const run = async () => {
      const r = await this.#net.fetch(`${this.#base}?${qs}`, { kind: 'api', maxBytes: API_MAX_BYTES, timeoutMs: API_TIMEOUT_MS });
      const data = parseJson(r.body, 'Wikimedia Commons') as { error?: { code?: unknown } };
      if (data && typeof data === 'object' && data.error) {
        if (data.error.code === 'maxlag') throw new WikimediaMaxlagError();
        throw new NetError('bad-response', 'Wikimedia Commons response contains an error', { retryable: false });
      }
      return data;
    };
    const p = this.#queue.then(run, run);
    this.#queue = p.catch(() => undefined);
    return p;
  }

  async search(q: SearchQuery): Promise<PhotoCandidate[]> {
    const data = (await this.#get({
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `${q.query} filetype:bitmap filew:>799`,
      gsrlimit: q.orientation ? '50' : '40',
    })) as { query?: { pages?: unknown } };
    const pages = Array.isArray(data.query?.pages) ? (data.query.pages as WikimediaPage[]) : [];
    const hits = pages.flatMap((p) => mapWikimedia(p, this.#net) ?? []);
    return rankWikimedia(hits, pages.length, q.orientation, q.limit);
  }

  async byId(id: string): Promise<PhotoCandidate | undefined> {
    if (!WIKIMEDIA_ID.test(id)) return undefined;
    const data = (await this.#get({ pageids: id })) as { query?: { pages?: unknown } };
    const pages = Array.isArray(data.query?.pages) ? (data.query.pages as WikimediaPage[]) : [];
    const page = pages.find((p) => String(p.pageid) === id);
    return page ? mapWikimedia(page, this.#net)?.candidate : undefined;
  }
}
