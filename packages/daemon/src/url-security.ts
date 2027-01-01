// Validation of user-controlled public URLs (spec-daemon-render-hardening). Used by URL import fetch;
// the document render page itself is internal-only and guarded in chromium.ts. Two anti-SSRF layers:
// literal IPs/local hostnames are rejected before the request, then all DNS results are rejected in the connection lookup.
import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { NetError, isBlockedIp, type Resolver } from './photos/net.js';

/** Additive detail code for input blocked by the SSRF policy (old HTTP code stays SCHEMA_INVALID). */
export const URL_BLOCKED_DETAIL = 'URL_BLOCKED';

/** Hostname suffixes that are never public for fetches on user request. */
const LOCAL_SUFFIXES = ['localhost', 'local', 'lan', 'home', 'corp', 'internal', 'intranet'] as const;

/** Normalise a URL hostname: lowercase, no trailing dot, no IPv6 brackets. */
export function normalizeHostname(hostname: string): string {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return bare.toLowerCase().replace(/\.+$/, '');
}

/** true for local/intranet hostnames (`localhost`, `*.local`, dotless hosts, etc.). */
export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  const zoneless = host.split('%', 1)[0]!;
  if (isIP(zoneless)) return false;
  if (!host.includes('.')) return true;
  return LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Validate a public http(s) URL: no credentials, host present, local hostnames rejected, and non-public IP literals
 * (loopback, private, link-local, CGNAT, ULA, multicast, documentation/metadata ranges) rejected before any request.
 * Ordinary public hostnames must still be filtered in `guardedLookup` because DNS can change or be mixed.
 */
export function checkPublicHttpUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw;
  } catch {
    throw new NetError('blocked', 'invalid URL', { retryable: false });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NetError('blocked', `only http(s) is allowed (${url.protocol || 'no scheme'})`, { retryable: false });
  }
  if (url.username || url.password) throw new NetError('blocked', `URL with credentials rejected (${url.hostname})`, { retryable: false });
  if (!url.hostname) throw new NetError('blocked', 'URL without a host', { retryable: false });
  const host = normalizeHostname(url.hostname).split('%', 1)[0]!;
  if (isIP(host) && isBlockedIp(host)) {
    throw new NetError('blocked', `non-public address rejected (${url.hostname})`, { retryable: false });
  }
  if (!isIP(host) && isBlockedHostname(host)) {
    throw new NetError('blocked', `local/non-public hostname rejected (${url.hostname})`, { retryable: false });
  }
  return url;
}

export const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => dnsLookup(hostname, { all: true }, (err, addrs) => (err ? reject(err) : resolve(addrs))));

/** Connection lookup: resolve first, then reject if any address is non-public (no DNS rebinding gap). */
export const guardedLookup =
  (resolve: Resolver, blockIp: (ip: string) => boolean) =>
  (hostname: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void): void => {
    const all = typeof options === 'object' && options !== null && options.all === true;
    resolve(hostname).then(
      (addrs) => {
        const bad = addrs.find((a) => blockIp(a.address));
        if (!addrs.length) return callback(Object.assign(new Error(`DNS ${hostname}: no addresses`), { code: 'ENOTFOUND' }));
        if (bad) return callback(Object.assign(new Error(`host ${hostname} resolves to a non-public address`), { code: 'LAKAR_BLOCKED_IP' }));
        if (all) return callback(null, addrs);
        return callback(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: unknown) => callback(err),
    );
  };
