// Pure file management and hash routing logic (no React; the only relative import is the pure module
// inviteLink.ts, plus pure helpers from @lakar/schema, so it is still tested directly in Node).
// `slugify`/`withSuffix` are copies of packages/daemon/src/files.ts (copied so the bundle does not pull in zod);
// the daemon stays the source of truth, the dialog preview is only an estimate.

import { viewerDocHash, viewerDocUrl } from '@lakar/schema';
import { webJoinLink } from './inviteLink.js';

export const SLUG_MAX = 64;

/** Free-form name → kebab-case slug (`My Landing` → `my-landing`); empty when the name cannot be used. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/, '');
}

/** `base` with suffix `-n` (n ≥ 2), still ≤ 64 characters. */
export function withSuffix(base: string, n: number): string {
  if (n <= 1) return base;
  const sfx = `-${n}`;
  return `${base.slice(0, SLUG_MAX - sfx.length).replace(/-+$/, '')}${sfx}`;
}

/** New file slug preview: the first unused slug (`-2`, `-3`, …; `taken` includes the archive when loaded); '' when the name is invalid. */
export function previewSlug(name: string, taken: ReadonlySet<string>): string {
  const base = slugify(name);
  if (!base) return '';
  for (let n = 1; ; n++) {
    const s = withSuffix(base, n);
    if (!taken.has(s)) return s;
  }
}

export type PresetId = 'blank' | 'desktop' | 'tablet' | 'mobile' | 'custom';
export const PRESETS: { id: PresetId; label: string; width?: number; height?: number; detail?: string }[] = [
  { id: 'blank', label: 'Blank', detail: 'Empty canvas' },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024 },
  { id: 'mobile', label: 'Mobile', width: 375, height: 812 },
  { id: 'custom', label: 'Custom' },
];
export const SIZE_MAX = 10000;

export type BoardChoice = { preset: Exclude<PresetId, 'custom'> } | { preset: 'custom'; width: number; height: number };

/** Valid custom size: integer 1..10000. */
export const validSize = (v: number) => Number.isInteger(v) && v >= 1 && v <= SIZE_MAX;

// ---- Routing hash ----

export type Route =
  | { name: 'recents' }
  | { name: 'files'; folder?: string }
  | { name: 'archive' }
  | { name: 'team'; id: string }
  | { name: 'settings' }
  | { name: 'connections' }
  | { name: 'updates' }
  | { name: 'changelog'; channel?: 'stable' | 'nightly' }
  | { name: 'join'; server?: string; token?: string; title?: string }
  | { name: 'viewer'; slug: string }
  | { name: 'present'; slug: string; flow?: string; board?: string };

/** Hash of the Settings → General page. */
export const SETTINGS_HASH = '#/settings';
/** Hash of Settings → Connections (App.tsx re-exports it from here). */
export const CONNECTIONS_HASH = '#/settings/connections';
/** Hash of Settings → Updates (only meaningful in the desktop app). */
export const UPDATES_HASH = '#/settings/updates';
/** Settings → Changelog hash (spec-changelog-screen); `?channel=nightly|stable` opens a given tab. */
export const CHANGELOG_HASH = '#/settings/changelog';

/**
 * `#/` Recents, `#/files`, `#/files/<id>` folder, `#/team/<id>` team, `#/archive`, `#/settings` (= `#/settings/general`) General,
 * `#/settings/connections`, `#/settings/updates`, `#/settings/changelog[?channel=…]`, `#/d/<slug>` Viewer, `#/p/<slug>` Present (prototype mode);
 * anything else is Recents.
 */
export function parseRoute(hash: string): Route {
  if (/^#\/settings\/connections\/?$/.test(hash)) return { name: 'connections' };
  if (/^#\/settings\/updates\/?$/.test(hash)) return { name: 'updates' };
  const cl = /^#\/settings\/changelog\/?(?:\?([^#]*))?$/.exec(hash);
  if (cl) {
    const ch = new URLSearchParams(cl[1] ?? '').get('channel');
    return ch === 'stable' || ch === 'nightly' ? { name: 'changelog', channel: ch } : { name: 'changelog' };
  }
  if (/^#\/settings(\/general)?\/?$/.test(hash)) return { name: 'settings' };
  if (/^#\/files\/?$/.test(hash)) return { name: 'files' };
  const f = /^#\/files\/([^/?#]+)\/?$/.exec(hash);
  if (f) {
    try {
      return { name: 'files', folder: decodeURIComponent(f[1]!) };
    } catch {
      return { name: 'files' };
    }
  }
  if (/^#\/archive\/?$/.test(hash)) return { name: 'archive' };
  const t = /^#\/team\/([^/?#]+)\/?$/.exec(hash);
  if (t) {
    try {
      return { name: 'team', id: decodeURIComponent(t[1]!) };
    } catch {
      return { name: 'recents' };
    }
  }
  // `#/join?server=<url>&token=<token>[&name=<file name>]` — join room dialog (optional query: prefill from an invite
  // link; `name` from a desktop deep link becomes the room title).
  const j = /^#\/join(?:\?([^#]*))?\/?$/.exec(hash);
  if (j) {
    const q = new URLSearchParams(j[1] ?? '');
    const title = q.get('name')?.trim();
    return { name: 'join', ...(q.get('server') ? { server: q.get('server')! } : {}), ...(q.get('token') ? { token: q.get('token')! } : {}), ...(title ? { title } : {}) };
  }
  const m = /^#\/d\/([^/?#]+)/.exec(hash);
  if (m) {
    try {
      return { name: 'viewer', slug: decodeURIComponent(m[1]!) };
    } catch {
      // broken hash → dashboard
    }
  }
  const p = /^#\/p\/([^/?#]+)\/?(?:\?(.*))?$/.exec(hash);
  if (p) {
    try {
      const q = new URLSearchParams(p[2] ?? '');
      const flow = q.get('f');
      const board = q.get('b');
      return { name: 'present', slug: decodeURIComponent(p[1]!), ...(flow ? { flow } : {}), ...(board ? { board } : {}) };
    } catch {
      // broken hash → dashboard
    }
  }
  return { name: 'recents' };
}

/** Viewer hash `#/d/<slug>`: one source with the MCP "Open in Lakar" link (`viewerDocUrl` @lakar/schema). */
export const docHash = viewerDocHash;

/** Present mode hash (`#/p/<slug>`; `?f=<flowId>` picks the start flow, `?b=<boardId>` the start board; spec-prototype-mode). */
export const presentHash = (slug: string, start: { flow?: string | undefined; board?: string | undefined } = {}) => {
  const q = start.board ? `?b=${encodeURIComponent(start.board)}` : start.flow ? `?f=${encodeURIComponent(start.flow)}` : '';
  return `#/p/${encodeURIComponent(slug)}${q}`;
};

/** Folder page hash (`#/files/<id>`); without id → Files page (root). */
export const folderHash = (id?: string | null) => (id ? `#/files/${encodeURIComponent(id)}` : '#/files');

/** Team page hash (`#/team/<id>`). */
export const teamHash = (id: string) => `#/team/${encodeURIComponent(id)}`;

// ---- Folder ----

/** Meta Folder Item: `Empty`, `1 file`, `N files`. */
export const folderMeta = (n: number) => (n <= 0 ? 'Empty' : n === 1 ? '1 file' : `${n} files`);

/** Folder of `slug` (null = root). Own properties only: a slug like `constructor` does not read Object.prototype. */
export const memberOf = (membership: Readonly<Record<string, string>>, slug: string): string | null => (Object.hasOwn(membership, slug) ? membership[slug]! : null);

/** Files in folder `folder` (null = root: files not in any folder). List order is kept. */
export function inFolder<T extends { slug: string }>(docs: readonly T[], membership: Readonly<Record<string, string>>, folder: string | null): T[] {
  return docs.filter((d) => memberOf(membership, d.slug) === folder);
}

/** Current viewer document URL (base for relative links); without `location` (tests/SSR) → default lakard viewer. */
const currentViewerUrl = () => (typeof location !== 'undefined' && location.href ? location.href : 'http://127.0.0.1:7466/app/');

/**
 * Old room invite link: `<current viewer document directory>#/join?server=…&token=…` — `…/app/#/join?…` on local
 * lakard (desktop), `<origin>/#/join?…` when the viewer is served at the root (cloud gateway, spec-web-root-url), and
 * `<origin>/r/#/join?…` in the `/r/<name>` web client (`parseInvite` reads `#/join?` on any path). Built relative to
 * the current document (query/hash dropped), so the right port is carried over when the desktop fell back to another port. A
 * loopback link only works for joining on the same machine — used for self-hosted sync servers without a web client.
 */
export const localJoinLink = (server: string, token: string, viewerUrl = currentViewerUrl()) =>
  `${new URL('.', viewerUrl).href}#/join?server=${encodeURIComponent(server)}&token=${encodeURIComponent(token)}`;

/**
 * Room invite link to share (spec-web-client): a Lakar Cloud room → `https://app.lakar.dev/r/<name>#t=…`
 * (anyone can open it in a browser, with an offer to open in the app); self-hosted server → the old local link.
 */
export const joinLink = (server: string, token: string, name?: string) => webJoinLink(server, token, name) ?? localJoinLink(server, token);

/** Default project for files without a folder: every file is always in a project (a folder or Drafts). */
export const DRAFTS_NAME = 'Drafts';
/** Route id of the Drafts project page (`#/files/drafts`); not a real folder id. */
export const DRAFTS_ID = 'drafts';

/** File link for Copy link: `http://127.0.0.1:<port>/app/#/d/<slug>`. */
export const docLink = (port: number, slug: string) => `http://127.0.0.1:${port}/app/${docHash(slug)}`;

/** Cloud workspace file link for Copy link: `<origin>/#/d/<slug>` (e.g. `https://app.lakar.dev`; the cloud viewer is at the root). */
export const cloudDocLink = viewerDocUrl;

/** Sort/filter label: case-sensitive display name if present, slug as fallback. */
const sortLabel = (d: { slug: string; name?: string }) => d.name ?? d.slug;

/** Sort by display name (Files page); equal/identical → slug so it is deterministic. */
export const byName = <T extends { slug: string; name?: string }>(docs: readonly T[]): T[] =>
  [...docs].sort((a, b) => sortLabel(a).localeCompare(sortLabel(b)) || a.slug.localeCompare(b.slug));

/** Sidebar Search results: files whose slug contains `query` (case-insensitive), list order kept, ≤ `limit`. Empty query → []. */
export function searchDocs<T extends { slug: string; name?: string }>(docs: readonly T[], query: string, limit = 8): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: T[] = [];
  for (const d of docs) {
    // Match the slug or the display name (e.g. "My Landing" is found by both "landing" and "my landing").
    if (!d.slug.toLowerCase().includes(q) && !d.name?.toLowerCase().includes(q)) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}

/** Next (`dir` 1) / previous (-1) row index, wrapping in a list of `n` rows; `n` 0 → 0. */
export function wrapIndex(current: number, n: number, dir: 1 | -1): number {
  if (n <= 0) return 0;
  return (((current + dir) % n) + n) % n;
}

// ---- Files page sorting ----

export type SortKey = 'edited' | 'name';
export const SORT_LABEL: Record<SortKey, string> = { edited: 'Last edited', name: 'Name' };
export const SORT_KEYS: readonly SortKey[] = ['edited', 'name'];
/** Stored value → sort key; unknown → `edited` (design "Files" default: "Last edited"). */
export const parseSort = (v: string | null | undefined): SortKey => (v === 'name' ? 'name' : 'edited');

/** Most recently edited first (ties: display name, then slug). */
export const byEdited = <T extends { slug: string; name?: string; updatedAt: string }>(docs: readonly T[]): T[] =>
  [...docs].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : sortLabel(a).localeCompare(sortLabel(b)) || a.slug.localeCompare(b.slug)));

export const sortDocs = <T extends { slug: string; name?: string; updatedAt: string }>(docs: readonly T[], key: SortKey): T[] => (key === 'name' ? byName(docs) : byEdited(docs));

// ---- File management error messages ----

export type FileOp = 'load' | 'create' | 'rename' | 'duplicate' | 'archive' | 'unarchive' | 'delete' | 'move' | 'folder' | 'copy' | 'leave';

const INTERNAL_PREFIX = 'internal daemon error: ';

/**
 * English error messages for Dashboard actions. Daemon messages are written for agents and
 * must not show in the UI: AD-11 codes (`code`) are mapped per action. `slug` = target file (rename: target slug).
 * Errors without a code (network, offline, clipboard) use the caller's `fallback` (e.g. `errorText`).
 */
export function fileErrorText(e: unknown, op: FileOp, slug: string | undefined, fallback: (e: unknown) => string): string {
  const err = (typeof e === 'object' && e !== null ? e : {}) as { code?: unknown; message?: unknown; retryable?: unknown };
  const code = typeof err.code === 'string' ? err.code : undefined;
  if (op === 'copy' && !code) return 'Couldn’t copy to the clipboard. Select the text and copy it manually.';
  if (!code) return fallback(e);
  const message = typeof err.message === 'string' ? err.message : '';
  const name = slug ? `“${slug}”` : 'This file';
  switch (code) {
    case 'CONFLICT':
      if (err.retryable === true) return 'Another file with this name was just created. Try again.';
      if (op === 'rename' || op === 'create')
        return message.includes('in the archive') ? `An archived file is already named ${name}. Choose another name, or delete it from Archive first.` : `A file named ${name} already exists. Choose another name.`;
      if (op === 'unarchive') return `A file named ${name} is already in your files. Rename or delete it first, then unarchive.`;
      if (op === 'folder') return 'A folder with this name already exists.';
      return `${name} changed in another window. Reload and try again.`;
    case 'NOT_FOUND':
      if (op === 'leave') return 'This room is no longer joined. It may have been left in another window.';
      if (op === 'move' || op === 'folder') return 'This folder or file no longer exists. It may have been deleted in another window.';
      return `${name} no longer exists. It may have been renamed or deleted in another window.`;
    case 'SCHEMA_INVALID':
      if (op === 'create' || op === 'rename' || op === 'folder') return 'That name or size isn’t valid. Use letters or numbers, and board sizes from 1 to 10000 px.';
      return 'Lakar rejected this request. Reload the app and try again.';
    case 'EXEC_ERROR': {
      // Unexpected daemon error (e.g. EPERM from the file system): include the system message (English, from Node).
      const detail = message.startsWith(INTERNAL_PREFIX) ? message.slice(INTERNAL_PREFIX.length) : '';
      return `Lakar couldn’t save this change${detail ? ` (${detail})` : ''}. Try again.`;
    }
    default:
      if (op === 'leave') return 'Couldn’t leave this room. Check your connection and try again.';
      return `Something went wrong (${code}). Try again.`;
  }
}
