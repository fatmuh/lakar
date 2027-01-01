// Room invite links (spec-web-client): public form `https://app.lakar.dev/r/<name>#t=<token>[&s=<server>]`
// for rooms on the Lakar Cloud sync server, deep link `lakar://join?server=…&token=…` for the desktop app, and
// a parser accepting web links, old `/app/#/join?…` links, and deep links (pasted into the Join room dialog).
// The token is a capability: always in the `#` fragment (not sent with HTTP requests, never in server/CDN logs).
// Pure module without DOM — used by the viewer (Share/Join dialogs) and packages/web (/r/ page).

/** Origin of the official web client. */
export const WEB_APP_ORIGIN = 'https://app.lakar.dev';
/** The web client's default sync server (rooms without `s=` in the link). */
export const DEFAULT_SYNC_SERVER = 'wss://sync.lakar.dev';
/** Sync server host served by the official web client; other servers (self-hosted) use the old `/app/#/join` link. */
const WEB_SYNC_HOSTS = new Set(['sync.lakar.dev']);

/** Limit of the name in the link path (cosmetic, like Figma; the server ignores it). */
const NAME_SLUG_MAX = 60;

export type Invite = { server: string; token: string; name?: string };

/** A reasonable capability token: URL-safe characters, 1–200. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

/** Display name → cosmetic path segment (`My Landing Page` → `My-Landing-Page`). Empty → undefined. */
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

/** Server host (`wss://sync.lakar.dev` → `sync.lakar.dev`); invalid URL → undefined. */
function hostOf(server: string): string | undefined {
  try {
    return new URL(server).host;
  } catch {
    return undefined;
  }
}

/** The room server is served by the official web client (Lakar Cloud), whatever the http(s)/ws(s) scheme. */
export const servedByWebApp = (server: string): boolean => {
  const h = hostOf(server);
  return h !== undefined && WEB_SYNC_HOSTS.has(h);
};

/** Same as the web client's default server (the link needs no `s=`). */
const isDefaultServer = (server: string): boolean => hostOf(server) === hostOf(DEFAULT_SYNC_SERVER);

/**
 * Web link `https://app.lakar.dev/r/<name>#t=<token>`; undefined when the server is not Lakar Cloud (self-hosted has no
 * web client — the caller falls back to the old `/app/#/join` link).
 */
export function webJoinLink(server: string, token: string, name?: string, origin = WEB_APP_ORIGIN): string | undefined {
  if (!servedByWebApp(server)) return undefined;
  const slug = nameSlug(name);
  const q = new URLSearchParams({ t: token });
  if (!isDefaultServer(server)) q.set('s', server);
  return `${origin.replace(/\/+$/, '')}/r/${slug ? `${encodeURIComponent(slug)}` : ''}#${q.toString()}`;
}

/**
 * A team invite (spec-teams) uses the same link form as a file invite; its token has this prefix. So web links,
 * `lakar://join` deep links, and the Join field recognize it with no new path, and `server` still comes along.
 */
const TEAM_PREFIX = 'team-invite_';
export const teamInviteToken = (token: string): string => `${TEAM_PREFIX}${token}`;
/** Team invite token of an invite; undefined = ordinary file invite. */
export const teamTokenOf = (invite: Pick<Invite, 'token'>): string | undefined => (invite.token.startsWith(TEAM_PREFIX) && invite.token.length > TEAM_PREFIX.length ? invite.token.slice(TEAM_PREFIX.length) : undefined);

/**
 * Desktop app deep link (`tauri-plugin-deep-link`, `lakar` scheme): the Join room dialog is filled, the user still clicks Join.
 * `name` (optional, cosmetic) becomes the room title in the app — the sync protocol does not carry a title to joiners yet.
 */
export const appDeepLink = (server: string, token: string, name?: string): string => {
  const q = new URLSearchParams({ server, token });
  const n = name?.trim();
  if (n) q.set('name', n.slice(0, NAME_MAX));
  return `lakar://join?${q.toString()}`;
};

/** File name length limit in the deep link (matches `MAX_NAME_CHARS` in deeplink.rs). */
const NAME_MAX = 120;

/** Cosmetic name from the query parameter: trimmed, without control characters; empty → undefined. */
function cleanName(raw: string | null): string | undefined {
  // eslint-disable-next-line no-control-regex
  const n = raw?.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX).trim();
  return n || undefined;
}

/** Valid invite server: http(s)/ws(s) without path and without credentials. */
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

/** Name from the web link path segment (`My-Landing-Page` → `My Landing Page`). */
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
 * Invite from any known link: web (`…/r/<name>#t=…&s=…`), old (`…/app/#/join?server=…&token=…`),
 * or deep link (`lakar://join?server=…&token=…`). Unknown/invalid → undefined.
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
    // `lakar://join?…` → host `join`; some platforms normalize to path `//join`.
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
 * Join field content: any known invite link, or a bare room token (room on the default sync server).
 * Unknown → undefined.
 */
export function parseJoinInput(text: string): Invite | undefined {
  const v = text.trim();
  if (TOKEN_PATTERN.test(v)) return { server: DEFAULT_SYNC_SERVER, token: v };
  return parseInvite(v);
}
