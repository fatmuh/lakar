// Share-link snapshot v1 (spec-collab-cloud story 1): `POST /viewer/docs/:slug/share` renders a PNG of
// each board through the same RenderPort pipeline as `/export`, then POSTs to the @lakar/api service
// (`LAKAR_CLOUD_URL` + `LAKAR_CLOUD_KEY`). Routes under `/viewer/*` → Origin guard automatically.
// No account: the service returns a capability URL `{token,url}`, passed on as is.
import type { FastifyInstance } from 'fastify';
import type { IconCatalogPort, RenderPort } from '@lakar/ports';
import { iconRefs } from '@lakar/render';
import { LakarError, SLUG_PATTERN, errorMessage, resolveDocument, type IconGlyph, type LakarDocument, type ResolvedDocument } from '@lakar/schema';
import { z } from 'zod';
import { assertIconRefs } from './custom-icons.js';
import { notFound } from './errors.js';
import { readPngSize } from './png.js';
import type { ActivityBus } from './events.js';
import { cloudAuth, cloudBase, type SessionStore } from './session.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';
import { boardLike } from './free-nodes.js';

const ShareBody = z
  .object({ permissions: z.object({ comment: z.boolean(), download: z.boolean() }).strict().optional() })
  .strict()
  .optional();
const SHARE_HINT = 'send {permissions?} with {comment?, download?} booleans; both default to true';
const PatchShareBody = z
  .object({
    permissions: z.object({ comment: z.boolean().optional(), download: z.boolean().optional() }).strict().optional(),
    // ISO 8601 datetime only — the service rejects other forms (in line with ExpiresAt in @lakar/api).
    expiresAt: z.union([z.iso.datetime({ error: 'expiresAt must be an ISO 8601 datetime (e.g. 2026-12-24T00:00:00Z)' }), z.null()]).optional(),
  })
  .strict();
const PATCH_SHARE_HINT = 'send {permissions?: {comment?, download?}, expiresAt?: "<ISO>" | null}; null = never expires';
const RefreshShareBody = z.object({ slug: z.string() }).strict();
const REFRESH_SHARE_HINT = 'send {slug} — the local document to re-render for this share snapshot';

export type ShareRoutesOptions = {
  /** Daemon memory copies (AD-1); read only. */
  docs: ReadonlyMap<string, LakarDocument>;
  store: DocStore;
  render: RenderPort<ResolvedDocument>;
  icons: IconCatalogPort<string, IconGlyph>;
  /**
   * Replica of a joined room document (slug `room-*`). Rooms do not live in DocStore, so without
   * this a share snapshot of a room file fails with NOT_FOUND. Optional — old tests without rooms still apply.
   */
  roomDoc?: (slug: string) => LakarDocument | undefined;
  /** Team file: its content is for members only, so it must not become a public link. */
  isTeamFile?: (slug: string) => boolean;
  /** Cloud configuration source (default `process.env`); for tests. */
  env?: NodeJS.ProcessEnv;
  /** Fetch to the service (default global `fetch`); for tests. */
  fetchFn?: typeof fetch;
  /**
   * The user's cloud session (spec-cloud-auth story C): the session Bearer takes priority over
   * `LAKAR_CLOUD_KEY` for all service calls. Empty → old behaviour (env key only).
   */
  session?: SessionStore;
  /**
   * SSE bus (spec-first-run-signin task B): a cleared 401 session emits `auth`
   * `{signedIn:false, reason:'expired'}` so the viewer shows the expired toast + chip.
   */
  activity?: ActivityBus;
};

export type ShareUploadResult = { token: string; url: string; boards: number };

const cloudMissing = () =>
  new LakarError('EXPORT_FAILED', 'LAKAR_CLOUD_URL is not set', {
    hint: 'set LAKAR_CLOUD_URL (and LAKAR_CLOUD_KEY) to the @lakar/api service and try again',
  });

/** Total upload fetch limit (board rendering stays outside it). */
const UPLOAD_TIMEOUT_MS = 60_000;
/** Rough projection of the upload body (doc JSON + pngB64 + field overhead); the service bodyLimit is 64 MB. */
const UPLOAD_BODY_LIMIT = 50 * 1024 * 1024;

type Snapshot = {
  stored: LakarDocument;
  boards: { id: string; name: string; x: number; y: number; w: number; h: number; pngB64: string }[];
};

/** Resolve + render a PNG per board of `slug` — shared material for upload (POST) and refresh (PUT). */
async function renderSnapshot({ docs, store, render, icons, roomDoc, isTeamFile }: ShareRoutesOptions, slug: string): Promise<Snapshot> {
  if (isTeamFile?.(slug)) throw new LakarError('NOT_SUPPORTED', `${slug} is a team file, so it cannot be shared with a public link`, { hint: 'invite the person to the team, or export an image' });
  const stored = docs.get(slug) ?? roomDoc?.(slug) ?? (await peekDocument(store, slug));
  if (!stored) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
  const doc = resolveDocument(stored);
  const boards = doc.pages.flatMap((p) => p.children);
  if (!boards.length) throw notFound(`document ${slug} has no board yet`, 'create a board first with execute');
  const rendered: Snapshot['boards'] = [];
  // Free nodes (v20) are snapshotted like boards (drawn at their page position).
  for (const board of boards) {
    // AD-9: icon unknown to the catalog → ICON_UNKNOWN + suggestions before render (same as /export).
    assertIconRefs(icons, doc, iconRefs(boardLike(board)));
    const png = await render.screenshot(doc, board.id);
    // Size from the PNG (scale 1 = CSS px) so `height:'hug'` boards carry their measured height.
    const { width, height } = readPngSize(png);
    rendered.push({ id: board.id, name: board.name, x: board.x ?? 0, y: board.y ?? 0, w: width, h: height, pngB64: Buffer.from(png).toString('base64') });
  }
  return { stored, boards: rendered };
}

/** Rough projection of the upload body (doc JSON + pngB64 + field overhead); the service bodyLimit is 64 MB. */
function assertBodySize(docJson: string, boards: Snapshot['boards']) {
  let projected = docJson.length + 256;
  for (const b of boards) projected += b.pngB64.length + b.id.length + b.name.length + 128;
  if (projected > UPLOAD_BODY_LIMIT) {
    throw new LakarError('EXPORT_FAILED', `snapshot is too large to upload (~${Math.ceil(projected / 1024 / 1024)} MB, limit ~50 MB)`, {
      hint: 'reduce the number or size of boards in the document; the @lakar/api service bodyLimit is 64 MB',
    });
  }
}

/**
 * JSON call to the share service: `${LAKAR_CLOUD_URL}<path>` (sign-in session Bearer, falling back to
 * `LAKAR_CLOUD_KEY` — compat AD-4), total timeout. Network/service errors are mapped to LakarError
 * EXPORT_FAILED — an unconfigured cloud or dead service never kills the daemon.
 */
async function cloudCall(
  { env = process.env, fetchFn = fetch, session, activity }: ShareRoutesOptions,
  path: string,
  init: { method: string; body?: string; timeoutMs?: number },
): Promise<Record<string, unknown> | undefined> {
  const timeoutMs = init.timeoutMs ?? UPLOAD_TIMEOUT_MS;
  const cloudUrl = cloudBase(env);
  if (!cloudUrl) throw cloudMissing();
  const { authorization, session: used } = await cloudAuth(session, env);
  let res: Response;
  try {
    res = await fetchFn(`${cloudUrl}${path}`, {
      method: init.method,
      headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new LakarError(
      'EXPORT_FAILED',
      timeout ? `share service ${cloudUrl} did not respond within ${timeoutMs / 1000} seconds` : `share service ${cloudUrl} cannot be reached: ${errorMessage(e)}`,
      {
        hint: 'check the @lakar/api service and LAKAR_CLOUD_URL, then try again',
        retryable: true,
      },
    );
  }
  let payload: { ok?: boolean; data?: Record<string, unknown>; error?: { message?: string; hint?: string } };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    payload = {};
  }
  // DELETE → 204 without a body.
  if (res.status === 204) return undefined;
  if (!res.ok || payload.ok !== true) {
    const detail = payload.error?.message ?? `HTTP ${res.status}`;
    // 401 with a session Bearer = stale session.json (expired/revoked): clear it so the next
    // call falls back to LAKAR_CLOUD_KEY or forces a new sign-in — do not keep using
    // a dead session. Tell the viewer: session expired (expired chip + toast), not a
    // voluntary logout — `reason:'expired'` only when a session file was actually stored before.
    if (res.status === 401 && used) {
      await session?.clear().catch(() => {});
      activity?.auth({ signedIn: false, reason: 'expired' });
    }
    throw new LakarError('EXPORT_FAILED', `share service rejected ${init.method} ${path}: ${detail}`, {
      hint:
        payload.error?.hint ||
        (res.status === 401
          ? used
            ? 'session token expired or revoked — sign in again from the Lakar app, or check LAKAR_CLOUD_KEY'
            : 'check LAKAR_CLOUD_KEY'
          : 'check the @lakar-api service log, then try again'),
      retryable: res.status >= 500,
    });
  }
  return payload.data;
}

/**
 * Upload a snapshot of `slug` to the share service: render a PNG per board → POST `${LAKAR_CLOUD_URL}/api/shares`.
 * The service returns a capability URL `{token,url}` (guest page `/s/:token`), passed on as is.
 */
export async function shareUpload(
  opts: ShareRoutesOptions,
  slug: string,
  body: { permissions?: { comment: boolean; download: boolean } } | undefined,
): Promise<ShareUploadResult> {
  const { stored, boards: rendered } = await renderSnapshot(opts, slug);
  const permissions = { comment: body?.permissions?.comment ?? true, download: body?.permissions?.download ?? true };
  const docJson = JSON.stringify(stored);
  assertBodySize(docJson, rendered);
  const data = await cloudCall(
    opts,
    '/api/shares',
    {
      method: 'POST',
      body: `{"title":${JSON.stringify(slug)},"slug":${JSON.stringify(slug)},"doc":${docJson},"boards":${JSON.stringify(rendered)},"permissions":${JSON.stringify(permissions)}}`,
    },
  );
  const token = typeof data?.token === 'string' ? data.token : undefined;
  const url = typeof data?.url === 'string' ? data.url : undefined;
  if (!token || !url) {
    throw new LakarError('EXPORT_FAILED', 'share service answered the upload without token/url', { hint: 'check the @lakar/api service version', retryable: true });
  }
  return { token, url, boards: rendered.length };
}

/** One share row for the viewer dialog: service meta + guest page `url` from LAKAR_CLOUD_URL. */
export type ShareListEntry = Record<string, unknown> & { token: string; url: string };
export type ShareListResult = { configured: boolean; host?: string; shares: ShareListEntry[] };

/** `GET /viewer/docs/:slug/shares`: service shares whose slug = this document. */
export async function shareList(opts: ShareRoutesOptions, slug: string, timeoutMs?: number): Promise<ShareListResult> {
  const cloudUrl = cloudBase(opts.env ?? process.env);
  if (!cloudUrl) return { configured: false, shares: [] };
  const data = await cloudCall(opts, '/api/shares', { method: 'GET', ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
  // A service answering ok:true with `shares` not an array = broken response → EXPORT_FAILED
  // (better than a meaningless .filter TypeError).
  const raw = data?.shares;
  if (raw !== undefined && !Array.isArray(raw)) {
    throw new LakarError('EXPORT_FAILED', 'share service answered the list without a `shares` array', { hint: 'check the @lakar/api service version', retryable: true });
  }
  const all = (raw ?? []) as Record<string, unknown>[];
  const host = new URL(cloudUrl).host;
  const shares = all
    .filter((s) => s.slug === slug && typeof s.token === 'string')
    .map((s) => ({ ...s, url: `${cloudUrl}/s/${s.token as string}` }));
  return { configured: true, host, shares: shares as ShareListEntry[] };
}

/** `PATCH /viewer/shares/:token`: forward the permission/expiry patch to the service (key stays in the daemon). */
export async function sharePatch(opts: ShareRoutesOptions, token: string, body: z.infer<typeof PatchShareBody>): Promise<Record<string, unknown>> {
  const data = await cloudCall(opts, `/api/shares/${encodeURIComponent(token)}`, { method: 'PATCH', body: JSON.stringify(body) });
  return data ?? {};
}

/** `DELETE /viewer/shares/:token`: revoke — all public GETs of that share are 404 right away. */
export async function shareDelete(opts: ShareRoutesOptions, token: string, timeoutMs?: number): Promise<void> {
  await cloudCall(opts, `/api/shares/${encodeURIComponent(token)}`, { method: 'DELETE', ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
}

/** Time limit per revoke-on-delete call: a local delete must not be held up long by the service. */
export const REVOKE_TIMEOUT_MS = 10_000;

/**
 * Revoke all shares of `slug` (spec-collab-backlog-gaps): called after a document is permanently deleted so
 * public links are not orphaned. Best-effort — without a cloud (`LAKAR_CLOUD_URL` off) or credentials (not signed in
 * and no `LAKAR_CLOUD_KEY`) it is silently skipped; list/revoke failures are logged through `log` and never thrown.
 * Returns the number of shares revoked.
 */
export async function revokeSharesForSlug(opts: ShareRoutesOptions, slug: string, log: (message: string) => void = (m) => console.warn(m)): Promise<number> {
  try {
    const env = opts.env ?? process.env;
    if (!cloudBase(env)) return 0;
    const { authorization } = await cloudAuth(opts.session, env);
    if (!authorization) return 0;
    const { shares } = await shareList(opts, slug, REVOKE_TIMEOUT_MS);
    const results = await Promise.allSettled(shares.map((s) => shareDelete(opts, s.token, REVOKE_TIMEOUT_MS)));
    let revoked = 0;
    for (const [i, r] of results.entries()) {
      if (r.status === 'fulfilled') revoked++;
      else log(`lakard: failed to revoke share ${shares[i]!.token} of ${slug}: ${errorMessage(r.reason)}`);
    }
    return revoked;
  } catch (e) {
    log(`lakard: failed to read the shares of ${slug} for revoke: ${errorMessage(e)}`);
    return 0;
  }
}

/**
 * `POST /viewer/shares/:token/refresh` ("Update snapshot"): re-render document `slug` then
 * PUT to the service — token/URL and comments stay, board PNGs + doc are replaced in one transaction.
 */
export async function shareRefresh(opts: ShareRoutesOptions, slug: string, token: string): Promise<ShareUploadResult> {
  const { stored, boards: rendered } = await renderSnapshot(opts, slug);
  const docJson = JSON.stringify(stored);
  assertBodySize(docJson, rendered);
  const data = await cloudCall(opts, `/api/shares/${encodeURIComponent(token)}`, {
    method: 'PUT',
    body: `{"title":${JSON.stringify(slug)},"slug":${JSON.stringify(slug)},"doc":${docJson},"boards":${JSON.stringify(rendered)}}`,
  });
  const url = typeof data?.url === 'string' ? data.url : undefined;
  if (!url) {
    throw new LakarError('EXPORT_FAILED', 'share service answered the refresh without a url', { hint: 'check the @lakar/api service version', retryable: true });
  }
  return { token, url, boards: rendered.length };
}

export function registerShareRoutes(app: FastifyInstance, opts: ShareRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/share', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    const r = ShareBody.safeParse(req.body ?? undefined);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: SHARE_HINT });
    }
    return reply.code(200).send({ ok: true, data: await shareUpload(opts, slug, r.data) });
  });

  // Share dialog proxy (plan-share-link-ui): everything is forwarded to the service with the key from env
  // (the viewer never holds LAKAR_CLOUD_KEY). `/viewer/*` routes → Origin guard automatically.

  app.get<{ Params: { slug: string } }>('/viewer/docs/:slug/shares', async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    return reply.code(200).send({ ok: true, data: await shareList(opts, slug) });
  });

  app.patch<{ Params: { token: string } }>('/viewer/shares/:token', async (req, reply) => {
    const r = PatchShareBody.safeParse(req.body ?? {});
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: PATCH_SHARE_HINT });
    }
    return reply.code(200).send({ ok: true, data: await sharePatch(opts, req.params.token, r.data) });
  });

  app.delete<{ Params: { token: string } }>('/viewer/shares/:token', async (req, reply) => {
    await shareDelete(opts, req.params.token);
    return reply.code(200).send({ ok: true, data: { token: req.params.token, revoked: true } });
  });

  app.post<{ Params: { token: string } }>('/viewer/shares/:token/refresh', async (req, reply) => {
    const r = RefreshShareBody.safeParse(req.body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: REFRESH_SHARE_HINT });
    }
    const { slug } = r.data;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, { hint: `slug must match the pattern ${SLUG_PATTERN.source}` });
    }
    return reply.code(200).send({ ok: true, data: await shareRefresh(opts, slug, req.params.token) });
  });
}
