// Web page fetch for URL import (open-pencil adoption epic story 8). Network policy is the same as SafeNet
// (`photos/net.ts`), adjusted for public pages on explicit user/agent request:
// - Only http/https, no credentials; any port as long as the host is public.
// - Non-public IPs are rejected in two layers: literals in `checkPageUrl` (no request) and DNS results in the connection `lookup`
//   (no DNS rebinding gap), re-verified on every redirect hop (max 3).
// - Total time limit 15 seconds, streamed body max 10 MB, `accept-encoding: identity` (no decompression).
// - Error messages never contain queries, headers, or credentials.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { NetError, USER_AGENT, describeUrl, isBlockedIp, type Resolver, type Transport } from './photos/net.js';
import { checkPublicHttpUrl, guardedLookup, systemResolver } from './url-security.js';

/** Total fetch time limit (including redirects), per design note section 11. */
export const URL_FETCH_TIMEOUT_MS = 15_000;
/** Maximum body size (design: 10 MB); enforced while streaming, not from content-length. */
export const URL_FETCH_MAX_BYTES = 10 * 1024 * 1024;
/** Maximum redirect hops (same as SafeNet). */
export const URL_FETCH_MAX_REDIRECTS = 3;
/** Maximum URL length accepted by the route (characters). */
export const URL_FETCH_URL_MAX = 2048;

/** Fetched page for the HTML importer. */
export type FetchedPage = { html: string; finalUrl: string; status: number; contentType: string; title?: string; bytes: number };

export type PageFetchOptions = {
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Tests only: replacement DNS resolver (results are still filtered by `blockIp`). */
  resolve?: Resolver;
  /** Tests only: replacement blocked-IP predicate (default `isBlockedIp`). */
  blockIp?: (ip: string) => boolean;
  /** Tests only: replacement transport (default `http.request`/`https.request` by scheme). */
  transport?: Transport;
};

/** Fetch injection point in the route (`opts.page`); tests replace it without touching validation. */
export type PageFetch = (raw: string, opts?: PageFetchOptions) => Promise<FetchedPage>;

/**
 * Page URL validation (shared from `url-security.ts` so route and fetcher use the same rules).
 * Still exported from this module for compatibility with older tests/internals.
 */
export const checkPageUrl = checkPublicHttpUrl;

/** Accepted `content-type` of an HTML page (parameters ignored); no header → treated as HTML. */
const isHtmlType = (ct: string) => ct === '' || /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(ct);

/** Body charset from content-type; default utf-8 (latin1/windows-1252 supported). */
const charsetOf = (ct: string): BufferEncoding => (/charset\s*=\s*"?(?:latin1|iso-8859-1|windows-1252)/i.test(ct) ? 'latin1' : 'utf8');

/** First `<title>` (≤ 120 characters, basic entities decoded); used as the default board name. */
export function pageTitle(html: string): string | undefined {
  // Step by step, as one pattern would start again at every `<title` of a hostile page.
  const head = html.slice(0, 128 * 1024);
  const open = head.search(/<title[\s>]/i);
  const from = open < 0 ? 0 : head.indexOf('>', open) + 1;
  const end = from ? head.slice(from).search(/<\/title>/i) : -1;
  if (end < 0) return undefined;
  const t = head
    .slice(from, from + end)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t ? t.slice(0, 120) : undefined;
}

/** Contents of one public address: used for the page and its supporting files (CSS, images, fonts). */
export type FetchedResource = { body: Buffer; finalUrl: string; status: number; contentType: string };
/** Fetch of supporting files of the imported page; tests inject a fake. */
export type ResourceFetch = (raw: string, opts?: PageFetchOptions) => Promise<FetchedResource>;

/** GET a public HTML page `raw` (see `fetchPublic`). Only called on explicit request (URL import route). */
export async function fetchPageHtml(raw: string, opts: PageFetchOptions = {}): Promise<FetchedPage> {
  const r = await fetchPublic(raw, opts, isHtmlType);
  const html = r.body.toString(charsetOf(r.contentType));
  const title = pageTitle(html);
  return { html, finalUrl: r.finalUrl, status: r.status, contentType: r.contentType, ...(title ? { title } : {}), bytes: r.body.length };
}

/**
 * GET `raw` and its redirects (max `URL_FETCH_MAX_REDIRECTS` hops, each revalidated through `checkPageUrl`).
 * The anti-SSRF policy at the top of this file applies to every hop. `accept` filters the HTML page type.
 */
export async function fetchPublic(raw: string, opts: PageFetchOptions = {}, accept?: (contentType: string) => boolean): Promise<FetchedResource> {
  const timeoutMs = opts.timeoutMs ?? URL_FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? URL_FETCH_MAX_BYTES;
  const resolve = opts.resolve ?? systemResolver;
  const blockIp = opts.blockIp ?? isBlockedIp;
  const transport = opts.transport ?? ((o: RequestOptions, cb: (res: IncomingMessage) => void) => (o.protocol === 'https:' ? httpsRequest(o, cb) : httpRequest(o, cb)));
  const lookup = guardedLookup(resolve, blockIp);

  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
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
    let url = checkPageUrl(raw);
    for (let hop = 0; ; hop++) {
      const res = await once(transport, lookup, url, ac.signal).catch((e: unknown) => {
        if (timedOut) throw new NetError('timeout', `time limit of ${timeoutMs} ms exceeded (${url.hostname})`);
        throw e;
      });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        res.stream.resume();
        if (hop >= URL_FETCH_MAX_REDIRECTS) throw new NetError('blocked', `more than ${URL_FETCH_MAX_REDIRECTS} redirects (${url.hostname})`, { retryable: false });
        const loc = res.location;
        if (!loc) throw new NetError('bad-response', `redirect without Location (${url.hostname})`, { retryable: false });
        let next: URL;
        try {
          next = new URL(loc, url);
        } catch {
          throw new NetError('blocked', `redirect to an invalid URL (${url.hostname})`, { retryable: false });
        }
        url = checkPageUrl(next);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        res.stream.resume();
        throw new NetError('http', `HTTP ${res.status} from ${describeUrl(url)}`, { status: res.status });
      }
      if (accept && !accept(res.contentType)) {
        res.stream.resume();
        throw new NetError('bad-response', `response from ${describeUrl(url)} is not HTML (${res.contentType.split(';')[0]})`, { retryable: false });
      }
      const body = await readBody(res.stream, maxBytes, url).catch((e: unknown) => {
        if (timedOut) throw new NetError('timeout', `time limit of ${timeoutMs} ms exceeded (${url.hostname})`);
        throw e;
      });
      return { body, finalUrl: url.toString(), status: res.status, contentType: res.contentType };
    }
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuter);
  }
}

function once(
  transport: Transport,
  lookup: (hostname: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void) => void,
  url: URL,
  signal: AbortSignal,
): Promise<{ status: number; location: string | undefined; contentType: string; stream: IncomingMessage }> {
  const headers = { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-encoding': 'identity' };
  // IPv6 host without brackets for the transport; lookup still filters literals (second layer after checkPageUrl).
  const hostname = url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname;
  return new Promise((resolve, reject) => {
    let req: ClientRequest;
    try {
      req = transport(
        {
          protocol: url.protocol,
          hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers,
          signal,
          lookup: lookup as unknown as RequestOptions['lookup'],
          agent: false,
        },
        (res) => {
          const ct = res.headers['content-type'];
          resolve({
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

async function readBody(stream: IncomingMessage, maxBytes: number, url: URL): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      const b = chunk as Buffer;
      total += b.length;
      if (total > maxBytes) {
        stream.destroy();
        throw new NetError('too-large', `response from ${describeUrl(url)} exceeds the ${maxBytes} byte limit`, { retryable: false });
      }
      chunks.push(b);
    }
  } catch (e) {
    if (e instanceof NetError) throw e;
    throw new NetError('network', `body of ${url.hostname} was cut off: ${sanitize(e)}`);
  }
  return Buffer.concat(chunks, total);
}

/** Error message without URL/query (only the first word is safe). */
function sanitize(e: unknown): string {
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string') return code;
  const name = (e as { name?: unknown })?.name;
  return typeof name === 'string' ? name : 'error';
}
