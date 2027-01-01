// Link undangan room (spec-web-client): bentuk publik `https://app.lakar.dev/r/<nama>#t=<token>[&s=<server>]`
// untuk room di sync server Lakar Cloud, deep link `lakar://join?server=…&token=…` untuk aplikasi desktop, dan
// parser yang menerima link web, link `/app/#/join?…` lama, maupun deep link (tempel di dialog Join room).
// Token adalah capability: selalu di fragment `#` (tidak ikut request HTTP, tidak masuk log server/CDN).
// Modul murni tanpa DOM — dipakai viewer (dialog Share/Join) dan packages/web (halaman /r/).

/** Origin web client resmi. */
export const WEB_APP_ORIGIN = 'https://app.lakar.dev';
/** Sync server bawaan web client (room tanpa `s=` di link). */
export const DEFAULT_SYNC_SERVER = 'wss://sync.lakar.dev';
/** Host sync server yang dilayani web client resmi; server lain (self-host) memakai link `/app/#/join` lama. */
const WEB_SYNC_HOSTS = new Set(['sync.lakar.dev']);

/** Batas nama di path link (kosmetik, seperti Figma; server mengabaikannya). */
const NAME_SLUG_MAX = 60;

export type Invite = { server: string; token: string; name?: string };

/** Token capability yang wajar: karakter URL-safe, 1–200. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

/** Nama tampilan → segmen path kosmetik (`My Landing Page` → `My-Landing-Page`). Kosong → undefined. */
export function nameSlug(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, NAME_SLUG_MAX)
    .replace(/-+$/g, '');
  return s || undefined;
}

/** Host server (`wss://sync.lakar.dev` → `sync.lakar.dev`); URL tidak valid → undefined. */
function hostOf(server: string): string | undefined {
  try {
    return new URL(server).host;
  } catch {
    return undefined;
  }
}

/** Server room dilayani web client resmi (Lakar Cloud), terlepas dari skema http(s)/ws(s). */
export const servedByWebApp = (server: string): boolean => {
  const h = hostOf(server);
  return h !== undefined && WEB_SYNC_HOSTS.has(h);
};

/** Sama dengan server bawaan web client (link tidak perlu `s=`). */
const isDefaultServer = (server: string): boolean => hostOf(server) === hostOf(DEFAULT_SYNC_SERVER);

/**
 * Link web `https://app.lakar.dev/r/<nama>#t=<token>`; undefined bila server bukan Lakar Cloud (self-host tidak
 * punya web client — pemanggil jatuh ke link `/app/#/join` lama).
 */
export function webJoinLink(server: string, token: string, name?: string, origin = WEB_APP_ORIGIN): string | undefined {
  if (!servedByWebApp(server)) return undefined;
  const slug = nameSlug(name);
  const q = new URLSearchParams({ t: token });
  if (!isDefaultServer(server)) q.set('s', server);
  return `${origin.replace(/\/+$/, '')}/r/${slug ? `${encodeURIComponent(slug)}` : ''}#${q.toString()}`;
}

/**
 * Undangan tim (spec-teams) memakai bentuk link yang sama dengan undangan file; tokennya berprefiks ini. Jadi link web,
 * deep link `lakar://join`, dan kolom Join mengenalinya tanpa jalur baru, dan `server` tetap ikut terbawa.
 */
const TEAM_PREFIX = 'team-invite_';
export const teamInviteToken = (token: string): string => `${TEAM_PREFIX}${token}`;
/** Token undangan tim dari sebuah undangan; undefined = undangan file biasa. */
export const teamTokenOf = (invite: Pick<Invite, 'token'>): string | undefined => (invite.token.startsWith(TEAM_PREFIX) && invite.token.length > TEAM_PREFIX.length ? invite.token.slice(TEAM_PREFIX.length) : undefined);

/**
 * Deep link aplikasi desktop (`tauri-plugin-deep-link`, skema `lakar`): dialog Join room terisi, user tetap klik Join.
 * `name` (opsional, kosmetik) menjadi judul room di aplikasi — protokol sync belum membawa judul untuk joiner.
 */
export const appDeepLink = (server: string, token: string, name?: string): string => {
  const q = new URLSearchParams({ server, token });
  const n = name?.trim();
  if (n) q.set('name', n.slice(0, NAME_MAX));
  return `lakar://join?${q.toString()}`;
};

/** Batas panjang nama file di deep link (selaras `MAX_NAME_CHARS` di deeplink.rs). */
const NAME_MAX = 120;

/** Nama kosmetik dari parameter query: dipangkas, tanpa karakter kontrol; kosong → undefined. */
function cleanName(raw: string | null): string | undefined {
  // eslint-disable-next-line no-control-regex
  const n = raw?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX).trim();
  return n || undefined;
}

/** Server undangan valid: http(s)/ws(s) tanpa path dan tanpa kredensial. */
function validServer(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return undefined;
    return raw.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

/** Nama dari segmen path link web (`My-Landing-Page` → `My Landing Page`). */
function nameFromPath(seg: string | undefined): string | undefined {
  if (!seg) return undefined;
  let v: string;
  try {
    v = decodeURIComponent(seg);
  } catch {
    return undefined;
  }
  const n = v.replace(/-+/g, ' ').trim();
  return n ? n.slice(0, NAME_SLUG_MAX) : undefined;
}

/**
 * Undangan dari link apa pun yang dikenal: web (`…/r/<nama>#t=…&s=…`), lama (`…/app/#/join?server=…&token=…`),
 * atau deep link (`lakar://join?server=…&token=…`). Tidak dikenal/tidak valid → undefined.
 */
export function parseInvite(link: string): Invite | undefined {
  const text = link.trim();
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return undefined;
  }
  if (u.protocol === 'lakar:') {
    // `lakar://join?…` → host `join`; beberapa platform menormalkan ke path `//join`.
    const target = (u.host || u.pathname.replace(/^\/+/, '')).replace(/\/+$/, '');
    if (target !== 'join') return undefined;
    const server = validServer(u.searchParams.get('server'));
    const token = u.searchParams.get('token') ?? '';
    const name = cleanName(u.searchParams.get('name'));
    return server && TOKEN_PATTERN.test(token) ? { server, token, ...(name ? { name } : {}) } : undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  const legacy = /^#\/join\?(.*)$/.exec(u.hash);
  if (legacy) {
    const q = new URLSearchParams(legacy[1]);
    const server = validServer(q.get('server'));
    const token = q.get('token') ?? '';
    const name = cleanName(q.get('name'));
    return server && TOKEN_PATTERN.test(token) ? { server, token, ...(name ? { name } : {}) } : undefined;
  }
  const path = /^\/r(?:\/([^/]*))?\/?$/.exec(u.pathname);
  if (!path || !u.hash.startsWith('#')) return undefined;
  const q = new URLSearchParams(u.hash.slice(1));
  const token = q.get('t') ?? '';
  if (!TOKEN_PATTERN.test(token)) return undefined;
  const s = q.get('s');
  const server = s === null ? DEFAULT_SYNC_SERVER : validServer(s);
  if (!server) return undefined;
  const name = nameFromPath(path[1]);
  return { server, token, ...(name ? { name } : {}) };
}

/**
 * Isi kolom Join: link undangan apa pun yang dikenal, atau token room polos (room di sync server default).
 * Tidak dikenal → undefined.
 */
export function parseJoinInput(text: string): Invite | undefined {
  const v = text.trim();
  if (TOKEN_PATTERN.test(v)) return { server: DEFAULT_SYNC_SERVER, token: v };
  return parseInvite(v);
}
