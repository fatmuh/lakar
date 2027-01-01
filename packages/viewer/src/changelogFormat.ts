// Logika murni layar Settings → Changelog (spec-changelog-screen, board ay0Rc "spec"): format tanggal lokal,
// label relatif hari, perbandingan versi, state dot rail, dan penanda rilis stable di antara nightly.
// Tanpa impor relatif (pola updates.ts/files.ts): dites langsung di Node lewat tsconfig.test.json.

export type Channel = 'stable' | 'nightly';
export type Badge = 'breaking' | 'new' | 'improved' | 'fixed' | 'other';

export const BADGE_LABEL: Record<Badge, string> = { breaking: 'Breaking', new: 'New', improved: 'Improved', fixed: 'Fixed', other: 'Other' };

/** Maks entri per rilis sebelum "Show all N changes"; rilis per halaman sebelum "Show older releases". */
export const MAX_CHANGES = 8;
export const PAGE_SIZE = 10;

const DATE_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const TIME_FMT = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** `MMM D, YYYY · HH:mm` zona waktu lokal, 24 jam (mis. `Dec 1, 2026 · 01:39`). */
export function formatReleaseDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${DATE_FMT.format(d)} · ${TIME_FMT.format(d)}`;
}

/** Jam lokal `HH:mm`. */
export function formatTime(d: Date): string {
  return TIME_FMT.format(d);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Tooltip tanggal: ISO lokal dengan offset, mis. `2026-12-01 01:39 (UTC+07:00)`. */
export function isoTooltip(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (UTC${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)})`;
}

/** Selisih hari kalender lokal (`now` − `iso`); NaN bila tanggal tidak valid. */
export function daysAgo(iso: string, now: number): number {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return Number.NaN;
  const n = new Date(now);
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  return Math.round((day(n) - day(d)) / 86_400_000);
}

/** Label relatif: Today · Yesterday · N days ago (≤ 6), lalu tanpa label. */
export function relativeDay(iso: string, now: number): string | undefined {
  const n = daysAgo(iso, now);
  if (!Number.isFinite(n) || n < 0) return undefined;
  if (n === 0) return 'Today';
  if (n === 1) return 'Yesterday';
  return n <= 6 ? `${n} days ago` : undefined;
}

type Parsed = { core: number[]; pre: string[] };

function parse(v: string): Parsed | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim());
  if (!m) return undefined;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
}

/** Bandingkan versi semver (prefix `v` diabaikan; pra-rilis < rilis dengan inti sama). <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return a === b ? 0 : a < b ? -1 : 1;
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!;
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) - Number(q);
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

/** Kanal sebuah versi: `-nightly` → nightly, selain itu stable. */
export function channelOfVersion(v: string): Channel {
  return /-nightly(\.|$)/.test(v) ? 'nightly' : 'stable';
}

/** Versi rilis sama dengan versi terpasang (prefix `v` diabaikan). */
export function sameVersion(a: string, b: string): boolean {
  return a.replace(/^v/, '') === b.replace(/^v/, '');
}

export type DotState = 'installed' | 'newer' | 'older';

/**
 * Dot rail: hijau = terpasang, accent = lebih baru dari build terpasang (kanal yang sama), abu = lainnya.
 * Versi terpasang tidak diketahui (browser) atau beda kanal → semua abu.
 */
export function dotState(version: string, installed: string | undefined, channel: Channel): DotState {
  if (!installed) return 'older';
  if (sameVersion(version, installed)) return 'installed';
  if (channelOfVersion(installed) !== channel) return 'older';
  return compareVersions(version, installed) > 0 ? 'newer' : 'older';
}

/** Nightly terbuka bawaan: hari ini dan kemarin; lainnya terlipat. */
export function nightlyOpenByDefault(iso: string, now: number): boolean {
  const n = daysAgo(iso, now);
  return n === 0 || n === 1;
}

/**
 * Penanda "vX stable released" di antara nightly: untuk tiap nightly ke-i (terbaru di atas), rilis stable yang
 * terbit setelah nightly ke-(i+1) dan sebelum/sama dengan nightly ke-i → ditampilkan di bawah nightly ke-i.
 * Stable yang lebih tua dari nightly terakhir di daftar tidak ditandai (di luar jendela yang tampil).
 */
export function stableMarkers<T extends { publishedAt: string }>(nightlies: { publishedAt: string }[], stables: T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (let i = 0; i < nightlies.length - 1; i++) {
    const hi = Date.parse(nightlies[i]!.publishedAt);
    const lo = Date.parse(nightlies[i + 1]!.publishedAt);
    const hits = stables.filter((s) => {
      const t = Date.parse(s.publishedAt);
      return t > lo && t <= hi;
    });
    if (hits.length) out.set(i, hits);
  }
  return out;
}

/** "1 change" / "N changes". */
export function changeCount(n: number): string {
  return `${n} change${n === 1 ? '' : 's'}`;
}
