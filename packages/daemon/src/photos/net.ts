// Outbound HTTP client for stock photos (the SSRF security core). Only https/443 to hardcoded allowlisted hosts per
// request kind; redirects followed manually (max 3 hops, each revalidated); non-public IPs rejected in
// the connection's DNS lookup (not before fetch, so there is no DNS rebinding gap); bodies are streamed with a byte
// limit (content-length is not trusted). Error messages carry no headers, query, or credentials.
import { request as httpsRequest } from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';

/** Request kind: selects the host allowlist. */
export type FetchKind = 'api' | 'thumb' | 'image';

/** Host allowlist per kind (string = exact host, RegExp = full host pattern). */
export type HostAllowlist = Readonly<Record<FetchKind, readonly (string | RegExp)[]>>;

// `images.unsplash.com` only: `plus.unsplash.com` (Unsplash+ / premium) is deliberately outside the allowlist.
const IMAGE_HOSTS = ['images.unsplash.com', 'images.pexels.com', 'live.staticflickr.com', /^farm\d{1,2}\.staticflickr\.com$/, 'upload.wikimedia.org', 'thumb.wikimedia.org'] as const;

/** Production allowlist (hardcoded; not read from config). */
export const DEFAULT_ALLOWLIST: HostAllowlist = {
  api: ['api.unsplash.com', 'api.pexels.com', 'commons.wikimedia.org', 'api.openverse.org'],
  thumb: [...IMAGE_HOSTS, 'api.openverse.org'],
  image: [...IMAGE_HOSTS],
};

/**
 * User-Agent of all outbound requests (Wikimedia User-Agent policy: descriptive). Deliberately without email, name,
 * hostname, or other personal data.
 */
export const USER_AGENT = 'Lakar/0.1 (internal design tool)';

/** Hosts that may receive the `Authorization` header (Unsplash `Client-ID …` key, Pexels key). */
export const AUTH_HOSTS: readonly string[] = ['api.unsplash.com', 'api.pexels.com'];

export const MAX_REDIRECTS = 3;

/**
 * Accept header for thumbnails/images. Must include `*\/*`: the Openverse thumbnail endpoint (DRF content negotiation)
 * answers 406 to `image/*` alone. Content is still validated by magic bytes (`rasterType`), not content-type.
 */
export const IMAGE_ACCEPT = 'image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.8';

export type NetErrorKind = 'blocked' | 'http' | 'timeout' | 'too-large' | 'network' | 'bad-response';

/** Sanitized network error: `message` only holds host + path without query. */
export class NetError extends Error {
  readonly kind: NetErrorKind;
  readonly status: number | undefined;
  readonly retryable: boolean;
  constructor(kind: NetErrorKind, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'NetError';
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable ?? (kind === 'timeout' || kind === 'network' || (kind === 'http' && (opts.status === 429 || (opts.status ?? 0) >= 500)));
  }
}

/** Non-public IP ranges: loopback, private, link-local, CGNAT, ULA, multicast, and other special ranges. */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  // IPv4-compatible `::a.b.c.d` (deprecated): the IPv4 embedded in the last 32 bits can be private.
  ['::', 96],
  ['64:ff9b::', 96],
  // Local NAT64 prefix (RFC 8215): the embedded IPv4 can be private.
  ['64:ff9b:1::', 48],
  ['100::', 64],
  // Teredo `2001:0000::/32` (2001:db8 documentation stays separate below).
  ['2001::', 32],
  ['2001:db8::', 32],
  // 6to4 `2002::/16`: the embedded IPv4 can be private.
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** true if `ip` is not a public address (or not a valid IP). IPv4-mapped IPv6 is checked as IPv4. */
export function isBlockedIp(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) return BLOCKED.check(ip, 'ipv4');
  if (fam === 6) {
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
    if (mapped) return BLOCKED.check(mapped[1]!, 'ipv4');
    if (/^::ffff:/i.test(ip)) return true;
    return BLOCKED.check(ip, 'ipv6');
  }
  return true;
}

/** Raw resolver (default `dns.lookup` all:true). */
export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => dnsLookup(hostname, { all: true }, (err, addrs) => (err ? reject(err) : resolve(addrs))));

/** Request function (default `https.request`); tests may swap the transport, not its validation. */
export type Transport = (opts: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;

export type SafeNetOptions = {
  /** Tests only: replacement allowlist. */
  allowlist?: HostAllowlist;
  /** Tests only: replacement DNS resolver (results are still filtered by `blockIp`). */
  resolve?: Resolver;
  /** Tests only: replacement blocked IP predicate (default `isBlockedIp`). */
  blockIp?: (ip: string) => boolean;
  /** Tests only: replacement transport (e.g. http to a local server). */
  transport?: Transport;
};

export type FetchOptions = {
  kind: FetchKind;
  maxBytes: number;
  timeoutMs: number;
  headers?: Record<string, string>;
  /** Outer time limit (e.g. total import); aborted → NetError timeout. */
  signal?: AbortSignal;
};

/** Response headers passed to the caller (the rest dropped): Unsplash rate limit and Cache-Control. */
export const PASSED_HEADERS = ['x-ratelimit-remaining', 'cache-control'] as const;

export type FetchResult = { status: number; url: string; contentType: string; body: Buffer; headers: Partial<Record<(typeof PASSED_HEADERS)[number], string>> };

/** `host + path` without query/credentials, for error messages. */
export function describeUrl(u: URL | string): string {
  try {
    const url = typeof u === 'string' ? new URL(u) : u;
    const path = url.pathname.length > 80 ? `${url.pathname.slice(0, 80)}…` : url.pathname;
    return `${url.hostname}${path}`;
  } catch {
    return '(invalid URL)';
  }
}

export class SafeNet {
  readonly #allow: HostAllowlist;
  readonly #resolve: Resolver;
  readonly #blockIp: (ip: string) => boolean;
  readonly #transport: Transport;

  constructor(opts: SafeNetOptions = {}) {
    this.#allow = opts.allowlist ?? DEFAULT_ALLOWLIST;
    this.#resolve = opts.resolve ?? systemResolver;
    this.#blockIp = opts.blockIp ?? isBlockedIp;
    this.#transport = opts.transport ?? ((o, cb) => httpsRequest(o, cb));
  }

  /** Is the host allowed for `kind`. */
  hostAllowed(kind: FetchKind, host: string): boolean {
    const h = host.toLowerCase();
    return this.#allow[kind].some((p) => (typeof p === 'string' ? p === h : p.test(h)));
  }

  /** Validate a URL (https, 443, no credentials, allowlisted host) or throw a blocked NetError. */
  check(kind: FetchKind, raw: string | URL): URL {
    let url: URL;
    try {
      url = typeof raw === 'string' ? new URL(raw) : raw;
    } catch {
      throw new NetError('blocked', 'invalid URL', { retryable: false });
    }
    if (url.protocol !== 'https:') throw new NetError('blocked', `only https is allowed (${url.protocol})`, { retryable: false });
    if (url.username || url.password) throw new NetError('blocked', `URL with credentials rejected (${url.hostname})`, { retryable: false });
    if (url.port !== '' && url.port !== '443') throw new NetError('blocked', `port ${url.port} rejected (${url.hostname})`, { retryable: false });
    if (!this.hostAllowed(kind, url.hostname)) throw new NetError('blocked', `host ${url.hostname} is not in the allowlist`, { retryable: false });
    return url;
  }

  /** Connection lookup: resolve, then reject if there is a non-public address. */
  #lookup = (hostname: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void): void => {
    const all = typeof options === 'object' && options !== null && options.all === true;
    this.#resolve(hostname).then(
      (addrs) => {
        const bad = addrs.find((a) => this.#blockIp(a.address));
        if (!addrs.length) return callback(Object.assign(new Error(`DNS ${hostname}: no address`), { code: 'ENOTFOUND' }));
        if (bad) return callback(Object.assign(new Error(`host ${hostname} resolves to a non-public address`), { code: 'LAKAR_BLOCKED_IP' }));
        if (all) return callback(null, addrs);
        return callback(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: unknown) => callback(err),
    );
  };

  /** GET one URL with per-hop validation, byte limit, and time limit. */
  async fetch(raw: string, opts: FetchOptions): Promise<FetchResult> {
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, opts.timeoutMs);
    const outer = opts.signal;
    const onOuter = () => {
      timedOut = true;
      ac.abort();
    };
    if (outer) {
      if (outer.aborted) onOuter();
      else outer.addEventListener('abort', onOuter, { once: true });
    }
    try {
      let url = this.check(opts.kind, raw);
      // Authorization only to the first request's host (and only if that host is in AUTH_HOSTS): redirects do not carry the key.
      const authHost = url.hostname;
      for (let hop = 0; ; hop++) {
        const res = await this.#once(url, opts, ac.signal, authHost).catch((e: unknown) => {
          if (timedOut) throw new NetError('timeout', `time limit of ${opts.timeoutMs} ms exceeded (${url.hostname})`);
          throw e;
        });
        if (res.status >= 300 && res.status < 400 && res.status !== 304) {
          res.stream.resume();
          if (hop >= MAX_REDIRECTS) throw new NetError('blocked', `more than ${MAX_REDIRECTS} redirects (${url.hostname})`, { retryable: false });
          const loc = res.location;
          if (!loc) throw new NetError('bad-response', `redirect without Location (${url.hostname})`, { retryable: false });
          let next: URL;
          try {
            next = new URL(loc, url);
          } catch {
            throw new NetError('blocked', `redirect to an invalid URL (${url.hostname})`, { retryable: false });
          }
          url = this.check(opts.kind, next);
          continue;
        }
        if (res.status < 200 || res.status >= 300) {
          res.stream.resume();
          throw new NetError('http', `HTTP ${res.status} from ${describeUrl(url)}`, { status: res.status });
        }
        const body = await this.#readBody(res.stream, opts.maxBytes, url).catch((e: unknown) => {
          if (timedOut) throw new NetError('timeout', `time limit of ${opts.timeoutMs} ms exceeded (${url.hostname})`);
          throw e;
        });
        return { status: res.status, url: url.toString(), contentType: res.contentType, body, headers: res.headers };
      }
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
    }
  }

  #once(
    url: URL,
    opts: FetchOptions,
    signal: AbortSignal,
    authHost: string,
  ): Promise<{ status: number; location: string | undefined; contentType: string; stream: IncomingMessage; headers: FetchResult['headers'] }> {
    // Authorization header only to AUTH_HOSTS (rechecked every hop, so redirects do not carry the key).
    const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: opts.kind === 'api' ? 'application/json' : IMAGE_ACCEPT };
    for (const [k, v] of Object.entries(opts.headers ?? {})) {
      if (k.toLowerCase() === 'authorization' && (url.hostname !== authHost || !AUTH_HOSTS.includes(url.hostname))) continue;
      headers[k] = v;
    }
    return new Promise((resolve, reject) => {
      let req: ClientRequest;
      try {
        req = this.#transport(
          {
            protocol: 'https:',
            hostname: url.hostname,
            port: 443,
            path: `${url.pathname}${url.search}`,
            method: 'GET',
            headers,
            signal,
            lookup: this.#lookup as unknown as RequestOptions['lookup'],
            agent: false,
          },
          (res) => {
            const ct = res.headers['content-type'];
            const passed: FetchResult['headers'] = {};
            for (const h of PASSED_HEADERS) {
              const v = res.headers[h];
              if (typeof v === 'string') passed[h] = v;
            }
            resolve({
              headers: passed,
              status: res.statusCode ?? 0,
              location: typeof res.headers.location === 'string' ? res.headers.location : undefined,
              contentType: typeof ct === 'string' ? ct : '',
              stream: res,
            });
          },
        );
      } catch (e) {
        reject(new NetError('network', `request failed (${url.hostname}): ${sanitize(e)}`));
        return;
      }
      req.on('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'LAKAR_BLOCKED_IP') reject(new NetError('blocked', `host ${url.hostname} resolves to a non-public address`, { retryable: false }));
        else reject(new NetError('network', `connection to ${url.hostname} failed: ${e.code ?? sanitize(e)}`));
      });
      req.end();
    });
  }

  async #readBody(stream: IncomingMessage, maxBytes: number, url: URL): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for await (const chunk of stream) {
        const b = chunk as Buffer;
        total += b.length;
        if (total > maxBytes) {
          stream.destroy();
          throw new NetError('too-large', `response of ${describeUrl(url)} exceeds the limit of ${maxBytes} bytes`, { retryable: false });
        }
        chunks.push(b);
      }
    } catch (e) {
      if (e instanceof NetError) throw e;
      throw new NetError('network', `body of ${url.hostname} was cut off: ${sanitize(e)}`);
    }
    return Buffer.concat(chunks, total);
  }
}

/** Error message without URL/query (only the safe first word). */
function sanitize(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string') return code;
  const name = (e as { name?: unknown })?.name;
  return typeof name === 'string' ? name : 'error';
}
