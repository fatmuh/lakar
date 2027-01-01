// Validasi URL publik yang dikendalikan pengguna (spec-daemon-render-hardening). Dipakai fetch impor URL;
// halaman render dokumen sendiri internal-only dan dijaga di chromium.ts. Dua lapis anti-SSRF:
// literal IP/hostname lokal ditolak sebelum request, lalu semua alamat hasil DNS ditolak di lookup koneksi.
import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { NetError, isBlockedIp, type Resolver } from './photos/net.js';

/** Kode detail aditif untuk input yang diblokir kebijakan SSRF (code HTTP lama tetap SCHEMA_INVALID). */
export const URL_BLOCKED_DETAIL = 'URL_BLOCKED';

/** Akhiran hostname yang tidak pernah publik untuk keperluan fetch atas permintaan pengguna. */
const LOCAL_SUFFIXES = ['localhost', 'local', 'lan', 'home', 'corp', 'internal', 'intranet'] as const;

/** Normalisasi hostname URL: huruf kecil, tanpa titik akhir, dan tanpa kurung IPv6. */
export function normalizeHostname(hostname: string): string {
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  return bare.toLowerCase().replace(/\.+$/, '');
}

/** true untuk hostname lokal/intranet (`localhost`, `*.local`, host tanpa titik, dsb.). */
export function isBlockedHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return true;
  const zoneless = host.split('%', 1)[0]!;
  if (isIP(zoneless)) return false;
  if (!host.includes('.')) return true;
  return LOCAL_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Validasi URL http(s) publik: tanpa kredensial, host ada, hostname lokal ditolak, dan literal IP non-publik
 * (loopback, privat, link-local, CGNAT, ULA, multicast, rentang dokumentasi/metadata) ditolak sebelum ada request.
 * Hostname publik biasa tetap wajib difilter lagi di `guardedLookup` karena DNS bisa berubah/bercampur.
 */
export function checkPublicHttpUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw) : raw;
  } catch {
    throw new NetError('blocked', 'URL tidak valid', { retryable: false });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NetError('blocked', `hanya http(s) yang diizinkan (${url.protocol || 'tanpa skema'})`, { retryable: false });
  }
  if (url.username || url.password) throw new NetError('blocked', `URL berkredensial ditolak (${url.hostname})`, { retryable: false });
  if (!url.hostname) throw new NetError('blocked', 'URL tanpa host', { retryable: false });
  const host = normalizeHostname(url.hostname).split('%', 1)[0]!;
  if (isIP(host) && isBlockedIp(host)) {
    throw new NetError('blocked', `alamat non-publik ditolak (${url.hostname})`, { retryable: false });
  }
  if (!isIP(host) && isBlockedHostname(host)) {
    throw new NetError('blocked', `hostname lokal/non-publik ditolak (${url.hostname})`, { retryable: false });
  }
  return url;
}

export const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => dnsLookup(hostname, { all: true }, (err, addrs) => (err ? reject(err) : resolve(addrs))));

/** Lookup koneksi: resolve lebih dulu, lalu tolak bila satu pun alamat non-publik (tanpa celah DNS rebinding). */
export const guardedLookup =
  (resolve: Resolver, blockIp: (ip: string) => boolean) =>
  (hostname: string, options: { all?: boolean } | number | undefined, callback: (...args: unknown[]) => void): void => {
    const all = typeof options === 'object' && options !== null && options.all === true;
    resolve(hostname).then(
      (addrs) => {
        const bad = addrs.find((a) => blockIp(a.address));
        if (!addrs.length) return callback(Object.assign(new Error(`DNS ${hostname}: tanpa alamat`), { code: 'ENOTFOUND' }));
        if (bad) return callback(Object.assign(new Error(`host ${hostname} resolve ke alamat non-publik`), { code: 'LAKAR_BLOCKED_IP' }));
        if (all) return callback(null, addrs);
        return callback(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: unknown) => callback(err),
    );
  };
