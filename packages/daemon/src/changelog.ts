// Route `GET /viewer/changelog?channel=stable|nightly` (spec-changelog-screen): release history for the
// Settings → Changelog screen. lakard fetches the GitHub Releases of the public repo (no auth) — `v*` = stable,
// `nightly-*` = nightly — then parses the release notes (`generate-notes` / `git log` fallback) into
// category-labelled entries. The viewer never calls GitHub directly: one cache + one rate limit budget.
// The last successful copy is stored per channel (memory + `dataDir/changelog.json`), so a failed
// refresh never empties a list that was loaded before; the response carries `error` + `savedAt`.
// A GitHub failure is NOT a route HTTP error (always 200): the viewer tells "never loaded" (no
// `savedAt`) apart from "saved copy" through the data fields. Only an invalid channel → 400 SCHEMA_INVALID.
import { LakarError } from '@lakar/schema';
import type { FastifyInstance } from 'fastify';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type ChangelogChannel = 'stable' | 'nightly';
export const CHANGELOG_CHANNELS: readonly ChangelogChannel[] = ['stable', 'nightly'];

/** Badge categories (display order = order of this array; Breaking always on top). */
export type ChangeBadge = 'breaking' | 'new' | 'improved' | 'fixed' | 'other';
export const BADGE_ORDER: readonly ChangeBadge[] = ['breaking', 'new', 'improved', 'fixed', 'other'];

export type ChangeEntry = { badge: ChangeBadge; text: string; pr?: number; url?: string };

export type ChangelogRelease = {
  tag: string;
  /** Display version: stable = tag (`v0.2.0`), nightly = raw version from the asset name (`0.2.1-nightly.<ts>`). */
  version: string;
  /** Release `published_at` (ISO UTC); the viewer formats it to the local time zone. */
  publishedAt: string;
  /** Release page on GitHub. */
  url: string;
  /** Short SHA of the build commit (nightly uses `--target <sha>`); absent when the target is a branch name. */
  commit?: string;
  prerelease: boolean;
  changes: ChangeEntry[];
};

export type ChangelogErrorKind = 'network' | 'timeout' | 'rate-limited' | 'http';

export type ChangelogData = {
  channel: ChangelogChannel;
  /** Newest first. Empty + no `savedAt` = never loaded successfully. */
  releases: ChangelogRelease[];
  /** When this copy was fetched from GitHub (ISO); absent = never. */
  savedAt?: string;
  /** The last refresh failed; `releases` (if present) is the saved copy. */
  error?: { kind: ChangelogErrorKind; message: string };
  /** GitHub releases page of the repo (GitHub button in the toolbar). */
  releasesUrl: string;
};

export const CHANGELOG_REPO = 'fatmuh/lakar';
const PER_PAGE = 100;
const MAX_PAGES = 3;
export const CHANGELOG_TTL_MS = 10 * 60 * 1000;
/** Total fetch limit (all pages) — the viewer switches to the error state before 10 seconds. */
export const CHANGELOG_TIMEOUT_MS = 8000;

// ---- Categories ----

const TYPE_BADGE: Record<string, ChangeBadge | null> = {
  feat: 'new',
  feature: 'new',
  perf: 'improved',
  refactor: 'improved',
  style: 'improved',
  polish: 'improved',
  fix: 'fixed',
  chore: null,
  ci: null,
  test: null,
  tests: null,
};

/** Headings in hand-written release notes → badge. */
const HEADING_BADGE: Record<string, ChangeBadge | undefined> = { 'before you update': 'breaking', new: 'new', improved: 'improved', fixed: 'fixed' };

const capitalize = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/**
 * PR/commit title → badge + text. The conventional commit prefix picks the category (`feat` New,
 * `perf/refactor/style/polish` Improved, `fix` Fixed, `!` or "BREAKING" Breaking, others Other);
 * `chore/ci/test` → null (hidden). Text = title without prefix/scope, first letter capitalised, without
 * the `(spec-…)`/`(story …)` tail.
 */
export function categorize(title: string): { badge: ChangeBadge; text: string } | null {
  let t = title.trim();
  const m = /^([a-z]+)(\([^)]*\))?(!)?:\s*(.+)$/i.exec(t);
  let badge: ChangeBadge = 'other';
  if (m) {
    const type = m[1]!.toLowerCase();
    const mapped = TYPE_BADGE[type];
    if (mapped === null && !m[3]) return null;
    badge = m[3] ? 'breaking' : (mapped ?? 'other');
    t = m[4]!.trim();
  }
  if (/\bBREAKING\b/.test(title)) badge = 'breaking';
  t = t.replace(/^BREAKING( CHANGE)?:\s*/i, '');
  // Parenthetical tails that are only process notes (spec-…, story …) are removed repeatedly.
  for (;;) {
    const next = t.replace(/\s*\((?:spec-[^)]*|story[^)]*)\)\s*$/i, '');
    if (next === t) break;
    t = next;
  }
  t = t.trim();
  return t ? { badge, text: capitalize(t) } : null;
}

/** Entry order within a release: Breaking → New → Improved → Fixed → Other, then original order (stable). */
export function sortChanges(changes: ChangeEntry[]): ChangeEntry[] {
  return changes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => BADGE_ORDER.indexOf(a.c.badge) - BADGE_ORDER.indexOf(b.c.badge) || a.i - b.i)
    .map((x) => x.c);
}

/**
 * Release body → change entries. `generate-notes` format (`* title by @user in <url pull/N>`) and the
 * `git log` fallback (`- title (#N)`); the "New Contributors" section, headings, and "Full Changelog" lines are ignored.
 * Bullet lines without a prefix (hand-written notes, `apps/desktop/release-notes/`) → badge from their heading
 * (`HEADING_BADGE`), otherwise Other.
 */
export function parseNotes(body: string | null | undefined): ChangeEntry[] {
  if (!body) return [];
  const out: ChangeEntry[] = [];
  let skip = false;
  let section: ChangeBadge | undefined;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      skip = /new contributors/i.test(h[1]!);
      section = HEADING_BADGE[h[1]!.trim().toLowerCase()];
      continue;
    }
    if (skip) continue;
    const b = /^[*-]\s+(.+)$/.exec(line);
    if (!b) continue;
    let text = b[1]!;
    let pr: number | undefined;
    let url: string | undefined;
    const by = /\s+by\s+@[\w-]+(?:\[bot\])?\s+in\s+(https?:\/\/\S+)\s*$/.exec(text);
    if (by) {
      url = by[1]!;
      const n = /\/pull\/(\d+)/.exec(url);
      if (n) pr = Number(n[1]);
      text = text.slice(0, by.index);
    } else {
      const ref = /\s*\(#(\d+)\)\s*$/.exec(text);
      if (ref) {
        pr = Number(ref[1]);
        text = text.slice(0, ref.index);
      }
    }
    const c = categorize(text);
    if (!c) continue;
    if (c.badge === 'other' && section) c.badge = section;
    out.push({ ...c, ...(pr !== undefined ? { pr } : {}), ...(url ? { url } : pr !== undefined ? { url: `https://github.com/${CHANGELOG_REPO}/pull/${pr}` } : {}) });
  }
  return sortChanges(out);
}

// ---- GitHub releases ----

/** The used part of the `GET /repos/{repo}/releases` response. */
export type GithubRelease = {
  tag_name: string;
  name?: string | null;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  created_at?: string | null;
  html_url?: string;
  target_commitish?: string;
  assets?: { name: string }[];
};

/** Channel from the tag: `v<digit>…` stable, `nightly-<ts>` nightly, others (e.g. the old rolling `nightly` tag) null. */
export function channelOf(tag: string): ChangelogChannel | null {
  if (/^v\d/.test(tag)) return 'stable';
  if (/^nightly-\d+$/.test(tag)) return 'nightly';
  return null;
}

/** Raw nightly version from the asset name (`Lakar_0.2.1-nightly.202612010139_x64-setup.exe`); falls back to the tag. */
function nightlyVersion(r: GithubRelease): string {
  for (const a of r.assets ?? []) {
    const m = /_(\d+\.\d+\.\d+-nightly\.\d+)_/.exec(a.name);
    if (m) return m[1]!;
  }
  return r.tag_name;
}

export function toRelease(r: GithubRelease, channel: ChangelogChannel): ChangelogRelease | null {
  const publishedAt = r.published_at ?? r.created_at;
  if (!publishedAt) return null;
  const sha = r.target_commitish && /^[0-9a-f]{7,40}$/i.test(r.target_commitish) ? r.target_commitish.slice(0, 7) : undefined;
  return {
    tag: r.tag_name,
    version: channel === 'nightly' ? nightlyVersion(r) : r.tag_name,
    publishedAt,
    url: r.html_url ?? `https://github.com/${CHANGELOG_REPO}/releases/tag/${encodeURIComponent(r.tag_name)}`,
    ...(sha ? { commit: sha } : {}),
    prerelease: r.prerelease === true,
    changes: parseNotes(r.body),
  };
}

/** GitHub release list → two lists per channel (drafts dropped), newest first. */
export function splitReleases(list: GithubRelease[]): Record<ChangelogChannel, ChangelogRelease[]> {
  const out: Record<ChangelogChannel, ChangelogRelease[]> = { stable: [], nightly: [] };
  for (const r of list) {
    if (r.draft) continue;
    const ch = channelOf(r.tag_name);
    if (!ch) continue;
    const rel = toRelease(r, ch);
    if (rel) out[ch].push(rel);
  }
  for (const ch of CHANGELOG_CHANNELS) out[ch].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return out;
}

// ---- Service + cache ----

class FetchFailure extends Error {
  constructor(
    readonly kind: ChangelogErrorKind,
    message: string,
  ) {
    super(message);
  }
}

type Saved = { releases: ChangelogRelease[]; savedAt: string };

export type ChangelogServiceOptions = {
  /** lakard data folder; absent = cache in memory only. */
  dataDir?: string;
  fetch?: typeof fetch;
  repo?: string;
  ttlMs?: number;
  timeoutMs?: number;
  now?: () => number;
};

export class ChangelogService {
  readonly #fetch: typeof fetch;
  readonly #repo: string;
  readonly #ttl: number;
  readonly #timeout: number;
  readonly #now: () => number;
  readonly #file: string | undefined;
  #saved: Partial<Record<ChangelogChannel, Saved>> = {};
  #loaded: Promise<void> | undefined;
  /** One fetch shared by both channels (single-flight). */
  #inflight: Promise<void> | undefined;
  #lastError: Partial<Record<ChangelogChannel, { kind: ChangelogErrorKind; message: string }>> = {};

  constructor(o: ChangelogServiceOptions = {}) {
    this.#fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.#repo = o.repo ?? CHANGELOG_REPO;
    this.#ttl = o.ttlMs ?? CHANGELOG_TTL_MS;
    this.#timeout = o.timeoutMs ?? CHANGELOG_TIMEOUT_MS;
    this.#now = o.now ?? Date.now;
    this.#file = o.dataDir ? join(o.dataDir, 'changelog.json') : undefined;
  }

  get releasesUrl(): string {
    return `https://github.com/${this.#repo}/releases`;
  }

  /** The disk copy is read once (broken/missing file → empty). */
  #load(): Promise<void> {
    this.#loaded ??= (async () => {
      if (!this.#file) return;
      try {
        const v = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<Record<ChangelogChannel, Saved>>;
        for (const ch of CHANGELOG_CHANNELS) {
          const s = v?.[ch];
          if (s && Array.isArray(s.releases) && typeof s.savedAt === 'string') this.#saved[ch] = s;
        }
      } catch {
        // no copy yet
      }
    })();
    return this.#loaded;
  }

  async #persist(): Promise<void> {
    if (!this.#file) return;
    try {
      await mkdir(join(this.#file, '..'), { recursive: true });
      const tmp = `${this.#file}.tmp`;
      await writeFile(tmp, JSON.stringify(this.#saved));
      await rename(tmp, this.#file);
    } catch {
      // disk copy is best-effort; the memory cache still applies
    }
  }

  async #fetchAll(): Promise<GithubRelease[]> {
    const signal = AbortSignal.timeout(this.#timeout);
    const all: GithubRelease[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      let res: Response;
      try {
        res = await this.#fetch(`https://api.github.com/repos/${this.#repo}/releases?per_page=${PER_PAGE}&page=${page}`, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'lakard-changelog', 'x-github-api-version': '2022-11-28' },
          signal,
        });
      } catch (e) {
        const name = (e as { name?: string })?.name;
        if (name === 'TimeoutError' || name === 'AbortError' || signal.aborted) throw new FetchFailure('timeout', `GitHub did not respond within ${Math.round(this.#timeout / 1000)} seconds`);
        throw new FetchFailure('network', `cannot reach GitHub: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
        throw new FetchFailure('rate-limited', `GitHub is rate limiting requests (HTTP ${res.status})`);
      }
      if (!res.ok) throw new FetchFailure('http', `GitHub menjawab HTTP ${res.status}`);
      let list: unknown;
      try {
        list = await res.json();
      } catch {
        throw new FetchFailure('http', 'GitHub response is not JSON');
      }
      if (!Array.isArray(list)) throw new FetchFailure('http', 'GitHub response is not a release list');
      all.push(...(list as GithubRelease[]).filter((r) => r && typeof r.tag_name === 'string'));
      if (list.length < PER_PAGE) break;
    }
    return all;
  }

  /** Refetch from GitHub (shared by both channels); the result is stored, failures are recorded per channel. */
  #refresh(): Promise<void> {
    this.#inflight ??= (async () => {
      try {
        const split = splitReleases(await this.#fetchAll());
        const savedAt = new Date(this.#now()).toISOString();
        for (const ch of CHANGELOG_CHANNELS) {
          this.#saved[ch] = { releases: split[ch], savedAt };
          delete this.#lastError[ch];
        }
        await this.#persist();
      } catch (e) {
        const f = e instanceof FetchFailure ? e : new FetchFailure('network', e instanceof Error ? e.message : String(e));
        for (const ch of CHANGELOG_CHANNELS) this.#lastError[ch] = { kind: f.kind, message: f.message };
      }
    })().finally(() => {
      this.#inflight = undefined;
    });
    return this.#inflight;
  }

  /**
   * Channel data: a fresh copy (< TTL) is used directly; otherwise (or on `refresh`) refetch. On failure →
   * the last saved copy (if any) + `error`.
   */
  async get(channel: ChangelogChannel, { refresh = false }: { refresh?: boolean } = {}): Promise<ChangelogData> {
    await this.#load();
    const saved = this.#saved[channel];
    const fresh = saved && this.#now() - Date.parse(saved.savedAt) < this.#ttl && !this.#lastError[channel];
    if (!fresh || refresh) await this.#refresh();
    const s = this.#saved[channel];
    const err = this.#lastError[channel];
    return {
      channel,
      releases: s?.releases ?? [],
      ...(s ? { savedAt: s.savedAt } : {}),
      ...(err ? { error: err } : {}),
      releasesUrl: this.releasesUrl,
    };
  }
}

export function registerChangelogRoutes(app: FastifyInstance, { service }: { service: ChangelogService }): void {
  app.get<{ Querystring: { channel?: string; refresh?: string } }>('/viewer/changelog', async (req, reply) => {
    const channel = req.query.channel ?? 'stable';
    if (channel !== 'stable' && channel !== 'nightly') {
      throw new LakarError('SCHEMA_INVALID', `unknown channel ${channel}`, { hint: 'use channel=stable or channel=nightly' });
    }
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await service.get(channel, { refresh });
    return reply.code(200).send({ ok: true, data });
  });
}
