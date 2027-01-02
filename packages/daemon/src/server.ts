// lakard HTTP API (fastify, default 127.0.0.1; cloud mode AD-C3 in cloud.ts). Response shape AD-11: {ok:true,data} | {ok:false,error}.
import type { SystemFontLookup } from './system-fonts.js';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { changedNodeIds, touchedRoots, boundsOf, glyphScan } from '@lakar/check';
import { DocumentLocks, applyOps, createDocument, transact } from '@lakar/core';
import { photoRefsInCode, runSnippet } from '@lakar/exec';
import { parseDtcgTokens } from '@lakar/codegen';
import { IconCatalog } from '@lakar/icons';
import type { IconCatalogPort, RenderPort } from '@lakar/ports';
import { iconRefs, parseCssVariables } from '@lakar/render';
import { RETIRED_SKILLS, SKILL_NAMES, SKILLS_DIR, listSkills, readSkill } from '@lakar/skills';
import {
  ANIMATION_PRESETS,
  ICON_LIBS,
  NODE_ICON_LIBS,
  ICON_SEARCH_MAX_LIMIT,
  LAKAR_VERSION,
  LakarError,
  SCHEMA_VERSION,
  SLUG_PATTERN,
  SESSION_HEADER,
  errorMessage,
  VERSION_HINT,
  findBoard,
  resolveDocument,
  summarizeFindings,
  type AnyNode,
  type ApiErrorBody,
  type IconGlyph,
  type LakarDocument,
  type ResolvedDocument,
  pageBoards,
} from '@lakar/schema';
import { assertIconRefs, registerCustomIconRoutes, searchIcons } from './custom-icons.js';
import { boardLike, freeNodesField, rootIconRefs } from './free-nodes.js';
import { z } from 'zod';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { imageSize, readAsset, writeAsset } from './assets.js';
import { IMAGE_MAX_BYTES } from './photos/providers.js';
import { PhotoService, SEARCH_LIMIT_MAX } from './photos/service.js';
import { STATUS, notFound } from './errors.js';
import { runCheck, runRootChecks } from './check.js';
import { CheckLedger } from './checks.js';
import { RENDER_PAGE_BOOTSTRAP_JS, RENDER_PAGE_CSP, RENDER_PAGE_HTML, readMediabunnyBundle, readRenderModule } from './chromium.js';
import type { DaemonConfig } from './config.js';
import { FontRegistry } from './fonts.js';
import { INSPECT_DEPTH_DEFAULT, INSPECT_DEPTH_MAX, WIP_PREFIX, boundsMap, inspectFit, locateNode, openCommentCounts } from './inspect.js';
import { readPngSize } from './png.js';
import { NO_ACTIVE_DOC_HINT, Sessions, UnknownSessionError, activePageIndex, authorOf, logExecute, recallFailed, rememberFailed, setActiveDoc } from './sessions.js';
import { registerAgentPageRoutes } from './agent-pages.js';
import { registerAnalyzeRoutes } from './analyze.js';
import { registerPerceptionRoutes } from './perception.js';
import { registerCommentRoutes, registerViewerCommentRoutes } from './comments.js';
import { DocStore } from './store.js';
import { ActivityBus, VIEWER_CLIENT, agentOf, modelOf, registerActivityHooks } from './events.js';
import { RoomAssets } from './room-assets.js';
import { RoomRegistry, registerRoomRoutes, roomCall } from './rooms.js';
import { ChangelogService, registerChangelogRoutes } from './changelog.js';
import { registerConnectionRoutes } from './connections.js';
import { registerHarnessRoutes, type HarnessDeps } from './harnesses.js';
import { FILES_LOCK, freeSlugFor, registerFileRoutes, slugClaimed, slugify } from './files.js';
import { FocusStore, registerFocusRoutes } from './focus.js';
import { registerPageRoutes } from './pages.js';
import { registerOpsRoutes } from './ops.js';
import { AgentSteps, registerAgentUndoRoutes } from './agent-undo.js';
import { registerFixCheckRoutes } from './fix-check.js';
import { registerPasteRoutes, type HtmlSnapshotter } from './paste.js';
import { registerAppPreviewRoutes } from './app-preview.js';
import { registerCodePrototypeRoutes, type PrototypeShooter } from './code-prototypes.js';
import { registerWriteHtmlRoutes } from './write-html.js';
import { registerUrlImportRoutes, type PageCapturer } from './url-import.js';
import type { PageFetch, ResourceFetch } from './url-fetch.js';
import { SelectionStore, registerSelectionRoutes } from './selection.js';
import { registerRenderDepsRoutes } from './render-deps.js';
import { ignoredStylesAfter } from './ignored-styles.js';
import { registerExportRoutes } from './export.js';
import { registerAuthRoutes } from './auth.js';
import { connectHost, registerCloudGate, registerWorkspaceAuth } from './cloud.js';
import { OnboardingStore } from './onboarding.js';
import { SessionStore } from './session.js';
import { registerShareRoutes, revokeSharesForSlug, type ShareRoutesOptions } from './share.js';
import { registerRoomShareRoutes } from './room-share.js';
import { registerTeamRoutes, teamAuthorization } from './teams.js';
import { registerVisualDiffRoutes } from './visual-diff.js';
import { VideoTimingShape, videoSettings } from './video.js';
import { HugHeights } from './hug-heights.js';
import { registerCodeExportRoutes } from './code-export.js';
import { ANIMATION_DESCRIPTION, ANIMATION_HINT, AnimationBody, AnimationPresetsBody, KEYFRAMES_DESCRIPTION, KEYFRAMES_HINT, KeyframesBody, animationOps, keyframesOps } from './animation-ops.js';
import { VIEWER_DIST_DIR, peekDocument, registerViewerRoutes } from './viewer.js';

/** CSS variables import parser (@lakar/render) for `importCssVariables` in execute (exec does not depend on render, AD-17). */
const CSS_VARIABLES = { parse: parseCssVariables };
const DTCG = { parse: parseDtcgTokens };

const SVG_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
const xmlAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Catalog glyph → standalone SVG (neutral color, readable on dark and light themes). */
function glyphSvg(g: IconGlyph): string {
  const paint = g.kind === 'stroke' ? 'fill="none" stroke="#8A8A8A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' : 'fill="#8A8A8A"';
  const body = g.nodes
    .filter(([tag]) => SVG_TAGS.has(tag))
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => /^[a-z-]+$/i.test(k)).map(([k, v]) => `${k}="${xmlAttr(String(v))}"`).join(' ')}/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${g.viewBox.join(' ')}" ${paint}>${body}</svg>`;
}

/** Static routes (render modules, fonts, assets): `<what> does not exist`. */
const fileNotFound = (what: string) => notFound(`${what} does not exist`, 'check the path');

/** assetId of image fills in subtree `n` (for the remote asset placeholder note). */
function imageAssetIds(n: unknown, out: Set<string> = new Set()): Set<string> {
  const node = n as { fills?: { type?: string; assetId?: string }[]; children?: unknown[] };
  for (const f of node.fills ?? []) if (f.type === 'image' && typeof f.assetId === 'string') out.add(f.assetId);
  for (const c of node.children ?? []) imageAssetIds(c, out);
  return out;
}

/** First board on the first page: default for screenshot/export without an id. */
const firstBoardId = (doc: { pages: readonly { children: readonly { id: string; type: string }[] }[] }): string | undefined => doc.pages[0]?.children.find((c) => c.type === 'board')?.id;

// No `.strict()`, as before (other keys are ignored). No slug = the viewer's focused document, or a new document.
// `name` is only validated when there is no slug: with a slug, other keys are ignored as before (AD-4).
export const OpenBody = z.union([
  z.object({ slug: z.string() }),
  z.object({ slug: z.undefined().optional(), name: z.string().max(200, 'name must be at most 200 characters').optional() }),
]);
export const OPEN_HINT = 'send {} (the document open in the Lakar app, or a new document), {name} (name for the new document when none is open), or {slug} (a specific file)';
/** Name of a new document from `open_doc` with no slug and no name (same as the viewer's New file default). */
export const DEFAULT_DOC_NAME = 'Untitled';
export const ListDocumentsBody = z.object({}).strict().optional();
export const ExecuteBody = z
  .object({
    code: z.string().min(1).optional(),
    description: z.string().optional(),
    editId: z.string().optional(),
    edits: z.array(z.object({ find: z.string().min(1), replace: z.string() }).strict()).optional(),
    // Story 9.5: preview — transaction + check run on a copy; the result (diff + findings) is returned without a commit.
    dryRun: z.boolean().optional(),
  })
  .strict();
export const EXECUTE_BODY_HINT =
  "send {code, description} (description of 3–8 words, e.g. 'add coffee landing hero'), a repair {editId, edits:[{find, replace}], description?}, or a preview without commit {code, description, dryRun:true}";
export const DESCRIPTION_EXAMPLE = "e.g. description: 'add coffee landing hero'";

type NodeRef = { id: string; type: string; name?: string; pageId: string; boardId: string };
export type NodeChanges = {
  added: NodeRef[];
  updated: (NodeRef & { props: string[] })[];
  deleted: NodeRef[];
  moved: NodeRef[];
  other: string[];
  counts: { added: number; updated: number; deleted: number; moved: number };
};

/** Stringify that ignores key order (replace/buildNode can reorder keys with the same values → phantom updated). */
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x as Record<string, unknown>).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));

/** Structural diff of stored documents (story 9.5, execute dry run): added/updated/deleted/moved per node with page+board. */
export function nodeChanges(before: LakarDocument, after: LakarDocument): NodeChanges {
  type Ent = { node: AnyNode; pageId: string; boardId: string; parentId: string; index: number };
  const mapOf = (doc: LakarDocument) => {
    const out = new Map<string, Ent>();
    const walk = (n: AnyNode, pageId: string, boardId: string, parentId: string, index: number) => {
      out.set(n.id, { node: n, pageId, boardId, parentId, index });
      if ('children' in n) n.children.forEach((c, i) => walk(c, pageId, boardId, n.id, i));
      if (n.type === 'instance') for (const kids of Object.values(n.slots ?? {})) kids.forEach((c, i) => walk(c, pageId, boardId, n.id, i));
    };
    for (const p of doc.pages) p.children.forEach((b, i) => walk(b, p.id, b.id, p.id, i));
    return out;
  };
  const old = mapOf(before);
  const now = mapOf(after);
  const refOf = (id: string, node: AnyNode, pageId: string, boardId: string): NodeRef => ({ id, type: node.type, ...(typeof node.name === 'string' ? { name: node.name } : {}), pageId, boardId });
  const added: NodeRef[] = [];
  const updated: (NodeRef & { props: string[] })[] = [];
  const moved: NodeRef[] = [];
  for (const [id, { node, pageId, boardId, parentId, index }] of now) {
    const ref = refOf(id, node, pageId, boardId);
    const prev = old.get(id);
    if (!prev) {
      added.push(ref);
      continue;
    }
    if (prev.parentId !== parentId || prev.index !== index) moved.push(ref);
    const cur = node as unknown as Record<string, unknown>;
    const was = prev.node as unknown as Record<string, unknown>;
    const props = [...new Set([...Object.keys(cur), ...Object.keys(was)])].filter((k) => stableJson(cur[k]) !== stableJson(was[k]));
    if (props.length) updated.push({ ...ref, props });
  }
  const deleted: NodeRef[] = [];
  for (const [id, { node, pageId, boardId }] of old) if (!now.has(id)) deleted.push(refOf(id, node, pageId, boardId));
  // Outside the node tree: top-level keys besides pages/rev (tokens, comments, name) + page order/names.
  const other: string[] = [];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== 'pages' && k !== 'rev').sort();
  for (const k of keys) if (stableJson((before as unknown as Record<string, unknown>)[k]) !== stableJson((after as unknown as Record<string, unknown>)[k])) other.push(k);
  if (stableJson(before.pages.map((p) => [p.id, p.name])) !== stableJson(after.pages.map((p) => [p.id, p.name]))) other.push('pages');
  return { added, updated, deleted, moved, other, counts: { added: added.length, updated: updated.length, deleted: deleted.length, moved: moved.length } };
}

export const EMPTY_CHANGES: NodeChanges = { added: [], updated: [], deleted: [], moved: [], other: [], counts: { added: 0, updated: 0, deleted: 0, moved: 0 } };

/** The history label must be 3–8 words (AD-7). */
export function descriptionProblem(description: string | undefined): string | undefined {
  if (description === undefined || !description.trim()) return 'description is required (history label of 3–8 words)';
  const words = description.trim().split(/\s+/).length;
  if (words < 3 || words > 8) return `description must be 3–8 words, not ${words} words: ${JSON.stringify(description)}`;
  return undefined;
}

/** Apply find/replace edits in order; each `find` must occur exactly once in the text at that point. */
export function applyEdits(code: string, edits: { find: string; replace: string }[]): string {
  let out = code;
  edits.forEach(({ find, replace }, i) => {
    let count = 0;
    let at = -1;
    for (let pos = out.indexOf(find); pos !== -1; pos = out.indexOf(find, pos + 1)) {
      if (count === 0) at = pos;
      count++;
    }
    if (count !== 1) {
      throw new LakarError(
        'SCHEMA_INVALID',
        count === 0 ? `edits[${i}].find was not found in the snippet: ${JSON.stringify(find)}` : `edits[${i}].find occurs ${count} times in the snippet (must occur exactly once): ${JSON.stringify(find)}`,
        {
          hint:
            count === 0
              ? 'find must be an exact piece of the snippet (including spaces and quotes), after earlier edits are applied; editId stays valid'
              : 'extend find with surrounding text so it is unique; editId stays valid',
        },
      );
    }
    out = out.slice(0, at) + replace + out.slice(at + find.length);
  });
  return out;
}
const ScreenshotBody = z
  .object({ boardId: z.string().optional(), nodeId: z.string().optional(), scale: z.union([z.literal(1), z.literal(2)]).optional(), time: z.number().finite().min(0).max(600000).optional() })
  .strict()
  .optional();
const SCREENSHOT_HINT = 'send {boardId?} (board; empty = first board) OR {nodeId} (capture one node), not both; scale 1 or 2 (default 1), optional time in ms for an animation poster';
const SessionBody = z.object({ client: z.string().max(64).optional(), version: z.string().max(64).optional(), schemaVersion: z.number().int().optional() }).strict().optional();
export const InspectBody = z.object({ id: z.string().min(1), depth: z.number().int().min(0).max(INSPECT_DEPTH_MAX).optional() }).strict();
const ExportBody = z
  .object({
    id: z.string().min(1).optional(),
    scale: z.union([z.literal(1), z.literal(2)]).optional(),
    type: z.enum(['image', 'video']).optional(),
    format: z.enum(['png', 'mp4', 'webm']).optional(),
    ...VideoTimingShape,
  })
  .strict()
  .optional();
export const BoardsBody = z.object({}).strict().optional();
export const SkillBody = z.object({ name: z.string().optional() }).strict().optional();
/** Maximum sessions shown in `/status`. */
export const STATUS_SESSIONS_MAX = 10;
const LayoutCheckBody = z.object({ boardId: z.string().optional() }).strict().optional();
/** Limit of `bounds` entries in the execute response. */
const BOUNDS_MAX = 60;
export const NOT_COMMITTED = 'document not committed (a touched board failed to render for the check)';
export const IconSearchBody = z
  .object({
    query: z.string().trim().min(1, 'query is required (non-empty string)'),
    lib: z.enum(NODE_ICON_LIBS).optional(),
    limit: z.number().int().min(1).max(ICON_SEARCH_MAX_LIMIT).optional(),
  })
  .strict();
const PhotoSearchBody = z
  .object({
    query: z.string().trim().min(1, 'query is required (non-empty string)').max(100, 'query must be at most 100 characters'),
    orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
    limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
    preview: z.boolean().optional(),
  })
  .strict();
const PHOTO_SEARCH_HINT = `send {query, orientation?, limit?, preview?}, e.g. {query:'hotel room', orientation:'landscape'}; limit 1–${SEARCH_LIMIT_MAX} (default 6)`;
const PhotoImportBody = z
  .object({
    path: z.string().min(1, 'path must not be empty'),
    dataBase64: z.string().min(1, 'dataBase64 must not be empty'),
  })
  .partial()
  .strict()
  .refine((b) => (b.path === undefined) !== (b.dataBase64 === undefined), { message: 'send exactly one: path or dataBase64' });
const PHOTO_IMPORT_HINT = `send {path} (local file on the daemon's machine) OR {dataBase64} (base64 image bytes) — exactly one; PNG/JPEG/WebP/GIF raster ≤ ${IMAGE_MAX_BYTES / 1024 / 1024} MB`;
export const ICON_SEARCH_HINT = "send {query, lib?, limit?}, e.g. {query:'dumbbell'} or {query:'github', lib:'simple-icons'}; limit 1–50 (default 10)";

export type BuildOptions = {
  config: DaemonConfig;
  render: RenderPort<ResolvedDocument>;
  /** Font registry served at `/fonts/...` (default: loaded from the Fontsource packages). */
  fonts?: FontRegistry;
  /** Icon catalog (default: installed lucide-static + simple-icons). */
  icons?: IconCatalogPort<string, IconGlyph>;
  /** Skill file directory (default `SKILLS_DIR` from @lakar/skills). */
  skillsDir?: string;
  /** Stock photo service (default: Unsplash → Wikimedia → Openverse with the key from `config.unsplashKeyFile`). */
  photos?: PhotoService;
  /** `/viewer/events` SSE heartbeat interval (default 15 s; for tests). */
  activityHeartbeatMs?: number;
  /** Detection/IO dependencies of the harness routes (`/viewer/connections/harnesses*`); partial, for tests (fake home/env). */
  harnessDeps?: Partial<HarnessDeps>;
  /** Page fetch for URL import (default `fetchPageHtml`; for tests, without touching route validation). */
  pageFetch?: PageFetch;
  /** CSS/image/font fetch for imported pages; tests inject a fake. */
  resourceFetch?: ResourceFetch;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
  /** Changelog service (`GET /viewer/changelog`); by default reads GitHub Releases with a cache in `dataDir`. For tests: fake fetch. */
  changelog?: ChangelogService;
  /** Official `--headless` mode (spec-collab-cloud story 6): the static viewer `/app/` is not served; the API stays complete. */
  headless?: boolean;
};

export type Daemon = {
  app: FastifyInstance;
  store: DocStore;
  sessions: Sessions;
  fonts: FontRegistry;
  icons: IconCatalogPort<string, IconGlyph>;
  photos: PhotoService;
  /** Viewer activity event bus (`GET /viewer/events`). */
  activity: ActivityBus;
  /** Joined `@lakar/sync` rooms (slug `room-<token6>`; spec-collab-cloud story 5). */
  rooms: RoomRegistry;
  /** The user's cloud session `dataDir/session.json` (spec-cloud-auth story C). */
  cloudSession: SessionStore;
  /** Onboarding marker `dataDir/onboarding.json` (spec-first-run-signin task A). */
  onboarding: OnboardingStore;
  /** Ephemeral canvas selection per document (AD-9). */
  selections: SelectionStore;
  /** Document focused by each viewer window (spec-agent-open-doc). */
  focus: FocusStore;
  startedAt: string;
};

export function buildServer({
  config,
  render,
  fonts = FontRegistry.load(),
  icons = IconCatalog.load(),
  skillsDir = SKILLS_DIR,
  photos = new PhotoService({ dataDir: config.dataDir, keyFile: config.pexelsKeyFile, unsplashKeyFile: config.unsplashKeyFile, unsplashAppName: config.unsplashAppName }),
  activityHeartbeatMs,
  harnessDeps,
  pageFetch,
  resourceFetch,
  systemFonts,
  changelog,
  headless = false,
}: BuildOptions): Daemon {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  // Cloud mode AD-C3: workspace token = the EARLIEST onRequest hook (+ the always-present `GET /healthz`), then the gate
  // for desktop-only routes when in a cloud workspace. Without cloud env neither installs a hook.
  registerWorkspaceAuth(app, config.workspaceToken);
  if (config.cloudWorkspace) registerCloudGate(app);
  const startedAt = new Date();
  const store = new DocStore(config.dataDir);
  /** Cloud sign-in session (spec-cloud-auth story C): `dataDir/session.json`, Bearer on share calls. */
  const cloudSession = new SessionStore(config.dataDir);
  /** Sign-in onboarding gate marker (spec-first-run-signin task A): `dataDir/onboarding.json`. */
  const onboarding = new OnboardingStore(config.dataDir);
  const sessions = new Sessions();
  const activity = new ActivityBus();
  const checks = new CheckLedger();
  /** Measured height of `height:'hug'` boards per document (spec-board-hug-height). */
  const hugs = new HugHeights();
  const docLocks = new DocumentLocks();
  /** Single-owner daemon (AD-1): latest copy per slug. */
  const docs = new Map<string, LakarDocument>();
  /** Canvas selection per slug, in memory only (AD-9). */
  const selections = new SelectionStore();
  /** Document shown in each viewer window, in memory only. */
  const focus = new FocusStore();
  /** Agent undo/redo stack per session per document, in memory only (spec-agent-undo). */
  const agentSteps = new AgentSteps();

  // Cloud rooms (spec-collab-cloud story 5): joined `@lakar/sync` documents are mapped to slug
  // `room-<token6>` — a local in-memory replica (no DocStore); writes go to the room sequencer as ops.
  /** Display name of the signed-in cloud account (name, or local part of the email); undefined when not signed in. */
  const accountName = async (): Promise<string | undefined> => {
    const user = (await cloudSession.load().catch(() => undefined))?.user;
    return user ? (user.name ?? user.email.split('@')[0]) : undefined;
  };
  // Shared file images (spec-room-assets): the local store is kept in step with each room's sync server.
  const roomAssets: RoomAssets = new RoomAssets({
    dataDir: config.dataDir,
    rooms: () => rooms.entries(),
    authorization: (server) => teamAuthorization(server, cloudSession, process.env),
    photos,
    activity,
  });
  /** Document images: local store → remote photo → sync server of the rooms that reference them. */
  const assetOf = async (hash: string): Promise<{ type: string; body: Buffer; cache: string } | undefined> => {
    for (let n = 0; ; n++) {
      const asset = await readAsset(config.dataDir, hash);
      if (asset) return { ...asset, cache: 'public, max-age=31536000, immutable' };
      const remote = await photos.remoteAsset(hash);
      if (remote) return { ...remote, cache: remote.placeholder ? 'no-store' : 'no-cache' };
      if (n > 0 || !(await roomAssets.resolve(hash))) return undefined;
    }
  };
  const rooms: RoomRegistry = new RoomRegistry({
    assets: roomAssets,
    activity,
    transport: { icons },
    client: VIEWER_CLIENT,
    // Default peer name = the signed-in cloud account (not 'Lakar'), so Join needs no name field.
    peerName: accountName,
    // Joined rooms are remembered across restarts (a file moved into a room must not disappear from the list).
    stateFile: join(config.dataDir, 'rooms.json'),
    // Team files (spec-teams): the account session goes only to the configured sync server.
    teamAuthorization: (server) => teamAuthorization(server, cloudSession, process.env),
    accountId: async () => (await cloudSession.load())?.user.id,
    // Two-way slug collision check: join does not mount over a local file (memory/disk/archive),
    // and the slug helper in files.ts in turn avoids slugs of mounted rooms.
    claimed: (slug) => slugClaimed(docs, store, slug),
    touched: (prev, next) => touchedRoots(resolveDocument(prev), resolveDocument(next)),
    // Leave releases sessions pinned to that room (like a local delete) and drops its focus/selection.
    onLeave: (slug) => {
      sessions.retarget(slug, undefined);
      selections.onFileChange({ kind: 'delete', slug });
      focus.onFileChange({ kind: 'delete', slug });
    },
  });
  // Sign-out, expired session, or account switch: the previous account's team files are closed on this device.
  activity.subscribeAll((e) => {
    if (e.type !== 'auth') return;
    const userId = e.auth.signedIn ? e.auth.user?.id : undefined;
    if (e.auth.signedIn && userId === undefined) return;
    rooms.leaveTeams((t) => t.userId !== userId);
  });
  /** Local document OR room replica for read/render routes (the replica may be used by the render pool, design note). */
  const docOf = (slug: string): LakarDocument | undefined => rooms.doc(slug) ?? docs.get(slug);

  const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });
  /** Additive note: remote photos shown as placeholders (cold cache + network failure). */
  const placeholderNote = (node: unknown): { photos?: { placeholders: string[]; note: string } } => {
    const ids = photos.placeholders(imageAssetIds(node));
    return ids.length
      ? { photos: { placeholders: ids, note: 'remote photos could not be fetched yet (network); shown as a block of the photo color, repeat screenshot/export later' } }
      : {};
  };
  const fail = (reply: FastifyReply, err: ApiErrorBody, status: number) => reply.code(status).send({ ok: false, error: err });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof LakarError) {
      // Unknown session → 401 so the client knows to create a new session.
      const status = err instanceof UnknownSessionError ? 401 : STATUS[err.code];
      return fail(reply, err.toBody(), status);
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return fail(reply, { code: 'SCHEMA_INVALID', message: e.message ?? 'invalid request', hint: 'send a JSON body that matches the API', retryable: false }, 400);
    }
    req.log.error(err);
    return fail(
      reply,
      { code: 'EXEC_ERROR', message: `internal daemon error: ${errorMessage(err)}`, hint: 'try again; check the lakard log', retryable: true },
      500,
    );
  });

  // Viewer activity stream (Viewer B slice 2): a hook outside the handlers + `GET /viewer/events`. Registered
  // before the routes so the hook applies to every tool route.
  registerActivityHooks(app, { sessions, bus: activity, focusedSlug: () => focus.current(), onViewerGone: (o) => focus.drop(o), ...(activityHeartbeatMs !== undefined ? { heartbeatMs: activityHeartbeatMs } : {}) });

  /** Actually bound loopback port (0 in config = random port at listen); used by the Origin guard and auth callback. */
  const boundPort = () => {
    const addr = app.server.address();
    return addr && typeof addr === 'object' ? addr.port : config.port;
  };

  // `/viewer/*` write routes have no session: reject cross-site requests. Browsers always send `Origin` on POST/DELETE
  // (also `mode:'no-cors'` without preflight); any origin other than the daemon → 403. No Origin (CLI, tests, MCP) is still allowed.
  // `LAKAR_PUBLIC_ORIGIN` (AD-C3) is accepted exactly (scheme+host+port) besides the loopback origins.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || !req.url.startsWith('/viewer/')) return;
    const origin = req.headers.origin;
    if (origin === undefined) return;
    if (config.publicOrigin !== undefined && origin === config.publicOrigin) return;
    const port = boundPort();
    let host: string | undefined;
    try {
      host = new URL(origin).host;
    } catch {
      host = undefined;
    }
    if (host === `127.0.0.1:${port}` || host === `localhost:${port}`) return;
    return fail(reply, { code: 'SCHEMA_INVALID', message: `origin ${origin} is not allowed`, hint: `open the viewer from http://127.0.0.1:${port}/app/`, retryable: false }, 403);
  });

  const parse = <T>(schema: z.ZodType<T>, body: unknown, hint: string): T => {
    const r = schema.safeParse(body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
    }
    return r.data;
  };

  const activeDoc = (header: string | string[] | undefined) => {
    const session = sessions.require(header);
    if (!session.activeSlug) {
      throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    }
    const slug = session.activeSlug;
    return { session, slug };
  };

  const nodeNotFound = (id: string, slug: string) => notFound(`node ${id} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');

  /** An old document icon unknown to the catalog → ICON_UNKNOWN + 3 suggestions before rendering (AD-9). */
  // Board or free node (v20; wrapped in a pseudo board for the icon walker).
  const assertIcons = (doc: ResolvedDocument, board: ResolvedDocument['pages'][number]['children'][number]) => {
    assertIconRefs(icons, doc, iconRefs(boardLike(board)));
  };

  // Daemon status without a session (AD-11 `status`): version, render pool, fonts, icons, sessions.
  app.get('/status', async (_req, reply) => {
    const addr = app.server.address();
    const port = addr && typeof addr === 'object' ? addr.port : config.port;
    return ok(reply, {
      version: LAKAR_VERSION,
      schemaVersion: SCHEMA_VERSION,
      node: process.version,
      pid: process.pid,
      startedAt: startedAt.toISOString(),
      uptimeSec: Math.floor((Date.now() - startedAt.getTime()) / 1000),
      host: config.host,
      port,
      dataDir: config.dataDir,
      ...(headless ? { headless: true } : {}),
      // Cloud mode AD-C3 (additive): present only when its env is set.
      ...(config.cloudWorkspace ? { cloud: true } : {}),
      ...(config.mcpPublicUrl !== undefined ? { mcpUrl: config.mcpPublicUrl } : {}),
      // AD-C6 (additive): the cloud workspace's public origin, base of the "Open in Lakar" viewer links in MCP tool results.
      ...(config.publicOrigin !== undefined ? { publicOrigin: config.publicOrigin } : {}),
      // Build identity (additive): present only when LAKAR_BUILD_VERSION/LAKAR_BUILD_COMMIT is set (cloud image).
      ...(config.build ? { build: config.build } : {}),
      pool: render.status?.() ?? null,
      fonts: { families: fonts.families(), entries: fonts.entries(), missing: [...fonts.missing] },
      icons: { ...icons.versions },
      photos: photos.status(),
      sessions: {
        count: sessions.count,
        active: sessions.recent(STATUS_SESSIONS_MAX).map((x) => ({
          id: x.id.slice(0, 8),
          ...(x.activeSlug ? { activeSlug: x.activeSlug } : {}),
          createdAt: x.createdAt,
          ...(x.lastAt ? { lastAt: x.lastAt } : {}),
          executes: x.executes,
        })),
      },
    });
  });

  // New session (AD-17). A client that sends a different version/schemaVersion → VERSION_MISMATCH.
  app.post('/sessions', async (req, reply) => {
    const body = parse(SessionBody, req.body ?? undefined, 'send {client?, version?, schemaVersion?}');
    const versionDiff = body?.version !== undefined && body.version !== LAKAR_VERSION;
    const schemaDiff = body?.schemaVersion !== undefined && body.schemaVersion !== SCHEMA_VERSION;
    if (versionDiff || schemaDiff) {
      const who = body?.client ?? 'client';
      throw new LakarError(
        'VERSION_MISMATCH',
        `version mismatch: lakard ${LAKAR_VERSION} (schema ${SCHEMA_VERSION}), ${who} ${body?.version ?? '?'} (schema ${body?.schemaVersion ?? '?'})`,
        { hint: VERSION_HINT },
      );
    }
    return ok(reply, {
      sessionId: sessions.create(body?.client, agentOf(req.headers), modelOf(req.headers)).id,
      version: LAKAR_VERSION,
      schemaVersion: SCHEMA_VERSION,
      // AD-C6 (additive): same as `/status`; MCP reads it here so viewer links need no extra request.
      ...(config.publicOrigin !== undefined ? { publicOrigin: config.publicOrigin } : {}),
    });
  });

  /** Target of a write response: the document actually changed (session pin), so the agent knows where it is working. */
  const targetOf = (slug: string, doc: LakarDocument) => ({ slug, name: slug, boardIds: doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) });
  /** The Lakar app is connected (at least one `/viewer/events` stream). */
  const viewerOpen = () => activity.viewerCount > 0;
  const VIEWER_CLOSED_HINT = 'the Lakar app is not open: ask the user to open the Lakar app to see the design live';

  /** Open `slug` (load from disk, or create empty when missing) under the document lock. */
  const openOrCreate = (slug: string) =>
    docLocks.run(slug, async () => {
      let doc = docs.get(slug);
      let created = false;
      if (!doc) {
        doc = await store.read(slug);
        if (!doc) {
          doc = createDocument();
          await store.write(slug, doc);
          created = true;
        }
        docs.set(slug, doc);
      }
      return { doc, created };
    });

  /** New document from `open_doc` without a slug: a free slug (archive included) from `name`, under the file management lock. */
  const createFresh = (name: string) => {
    const base = slugify(name);
    if (!base || !SLUG_PATTERN.test(base)) {
      throw new LakarError('SCHEMA_INVALID', `name ${JSON.stringify(name)} does not produce a valid file name`, { hint: 'use letters or digits, e.g. "My Landing" → my-landing' });
    }
    return docLocks.run(FILES_LOCK, async () => {
      const slug = await freeSlugFor(docs, store, base, rooms);
      return docLocks.run(slug, async () => {
        if (await slugClaimed(docs, store, slug, rooms)) throw new LakarError('CONFLICT', `document ${slug} was just created`, { hint: 'try again', retryable: true });
        const doc = createDocument();
        await store.dropOrphanHistory(slug);
        await store.write(slug, doc);
        docs.set(slug, doc);
        return { slug, doc };
      });
    });
  };

  // open_doc: {slug} = old behaviour (open or create); no slug = the viewer's focused document, or a new document that
  // the viewer opens as a tab. The session is pinned to that document (`activeSlug`) until the next open_doc; switching tabs
  // in the viewer does not move the pin.
  app.post('/docs/open', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body: { slug?: string; name?: string } = parse(OpenBody, req.body ?? {}, OPEN_HINT);
    let result: { doc: LakarDocument; slug: string; created: boolean; source: 'slug' | 'viewer' | 'created' };
    if (body.slug !== undefined) {
      const slug = body.slug;
      if (!SLUG_PATTERN.test(slug)) {
        throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
          hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
        });
      }
      const roomDoc = rooms.doc(slug);
      result = roomDoc ? { doc: roomDoc, slug, created: false, source: 'slug' } : { ...(await openOrCreate(slug)), slug, source: 'slug' };
    } else {
      const focused = focus.current();
      // The focused document can vanish from disk between the report and open (deleted outside the app): create a new one.
      const hit = focused !== undefined && (docs.has(focused) || rooms.has(focused) || (await store.exists(focused))) ? focused : undefined;
      const hitRoom = hit !== undefined ? rooms.doc(hit) : undefined;
      if (hitRoom && hit !== undefined) result = { doc: hitRoom, slug: hit, created: false, source: 'viewer' };
      else if (hit !== undefined) result = { ...(await openOrCreate(hit)), slug: hit, source: 'viewer' };
      else result = { ...(await createFresh(body.name?.trim() || DEFAULT_DOC_NAME)), created: true, source: 'created' };
    }
    const { doc, slug, created, source } = result;
    setActiveDoc(session, slug);
    const open = viewerOpen();
    // A new document from open_doc without a slug: appears in any window's Dashboard and opens as a tab.
    // open_doc {slug} still emits no event, as before.
    if (source === 'created') activity.change({ kind: 'create', slug, rev: doc.rev });
    if (source === 'created' && open) {
      // Only windows whose stream is still open; otherwise any window.
      const last = focus.lastOrigin();
      const origin = last !== undefined && activity.hasViewer(last) ? last : undefined;
      activity.openTab({ slug, ...(origin ? { origin } : {}) });
    }
    return ok(reply, {
      docId: doc.id,
      slug,
      rev: doc.rev,
      created,
      source,
      target: targetOf(slug, doc),
      viewerOpen: open,
      ...(open ? {} : { hint: VIEWER_CLOSED_HINT }),
    });
  });

  // MCP tool list_documents: active documents (not archived) + open/focused status in the viewer + session pin (`active`).
  app.post('/viewer/documents', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    parse(ListDocumentsBody, req.body ?? undefined, 'send {} (no arguments)');
    const focused = focus.current();
    const seen = new Set<string>();
    type Entry = { slug: string; name: string; rev: number; updatedAt: string; open: boolean; focused: boolean; active?: true; title?: string; folder?: string; remote?: true; server?: string; peers?: number };
    const documents: Entry[] = [];
    const push = (slug: string, doc: LakarDocument, mtimeMs: number) => {
      seen.add(slug);
      documents.push({
        slug,
        name: slug,
        rev: doc.rev,
        updatedAt: new Date(mtimeMs).toISOString(),
        open: focus.isOpen(slug),
        focused: slug === focused,
        ...(slug === session.activeSlug ? { active: true as const } : {}),
      });
    };
    for (const { slug, mtimeMs } of await store.list()) {
      try {
        const doc = docs.get(slug) ?? (await peekDocument(store, slug));
        if (doc) push(slug, doc, mtimeMs);
      } catch {
        // broken files are skipped (same as the viewer list)
      }
    }
    // Documents that exist only in memory (file deleted outside, copy still used by a session).
    for (const [slug, doc] of docs) if (!seen.has(slug)) push(slug, doc, Date.now());
    // Joined room documents (spec-collab-cloud story 5; fields remote/server/peers are additive).
    for (const r of rooms.list()) {
      documents.push({ slug: r.slug, name: r.name, rev: r.rev, updatedAt: r.updatedAt, open: focus.isOpen(r.slug), focused: r.slug === focused, remote: true, server: r.server, peers: r.peers, ...(r.slug === session.activeSlug ? { active: true as const } : {}) });
    }
    // `name` stays the slug (backward compatible); the name users see is in `title`. Folder is written as a name.
    const { folders, membership } = await files.folderState();
    const folderNames = new Map(folders.map((f) => [f.id, f.name]));
    const counts = new Map<string, number>();
    for (const d of documents) {
      const title = d.remote ? d.name : await store.readName(d.slug);
      if (title && title !== d.slug) d.title = title;
      const id = Object.hasOwn(membership, d.slug) ? membership[d.slug]! : undefined;
      const folder = id !== undefined ? folderNames.get(id) : undefined;
      if (id === undefined || folder === undefined) continue;
      d.folder = folder;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    documents.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.slug.localeCompare(b.slug)));
    return ok(reply, {
      documents,
      folders: folders.map((f) => ({ id: f.id, name: f.name, documents: counts.get(f.id) ?? 0 })),
      focused: focused ?? null,
      ...(session.activeSlug ? { active: session.activeSlug } : {}),
    });
  });

  app.post('/execute', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    // Room documents: snippet → ops through the replica's DocTransport (full parity including editId/dryRun).
    const room = rooms.get(slug);
    if (room) return roomCall(room, '/execute', req.body ?? {}, reply, agentOf(req.headers));
    const body = parse(ExecuteBody, req.body, EXECUTE_BODY_HINT);
    if (body.code !== undefined && body.editId !== undefined) {
      throw new LakarError('SCHEMA_INVALID', 'send code OR editId, not both', {
        hint: 'new snippet → {code, description}; repair of a failed snippet → {editId, edits:[{find, replace}]}',
      });
    }
    if (body.code === undefined && body.editId === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'code or editId is required', { hint: EXECUTE_BODY_HINT });
    }
    if (body.edits !== undefined && body.editId === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'edits only applies together with editId', { hint: 'send {editId, edits:[{find, replace}]} with the editId from an earlier execute error' });
    }

    // 1. Resolve the code.
    let code: string;
    let description: string | undefined;
    if (body.editId !== undefined) {
      const prev = recallFailed(session, body.editId);
      if (!prev) {
        throw notFound(
          `editId ${body.editId} is unknown in this session`,
          'editId only works in the same session and is lost when the daemon restarts; resend the full snippet: execute({code, description})',
        );
      }
      code = applyEdits(prev.code, body.edits ?? []);
      description = body.description ?? prev.description;
    } else {
      code = body.code!;
      description = body.description;
    }

    // Failure after the code is known: keep the snippet and give it an editId so it can be repaired without resending.
    const failWith = (err: LakarError, rev: number, extraHint?: string): LakarError => {
      const editId = rememberFailed(session, { code, description });
      logExecute(session, { at: new Date().toISOString(), description: description ?? '', ok: false, code: err.code, rev });
      const repair = `repair without resending the code: execute({editId:'${editId}', edits:[{find:'<exact old piece>', replace:'<replacement>'}]})`;
      const hint = [err.hint, extraHint ?? repair].filter(Boolean).join('; ');
      return new LakarError(err.code, err.message, { hint, retryable: err.retryable, editId });
    };

    // 2. Validate description.
    const problem = descriptionProblem(description);
    if (problem) {
      throw failWith(new LakarError('SCHEMA_INVALID', problem, { hint: DESCRIPTION_EXAMPLE }), docs.get(slug)!.rev, 'resend without the code: execute({editId, description})');
    }
    const label = description!.trim();

    // 3. Pre-import literal `photo('<ref>')` photos (AD-7/AD-10): network only here, outside the document lock.
    const refs = photoRefsInCode(code);
    if (refs.length) {
      try {
        await photos.importRefs(refs, { docId: docs.get(slug)!.id });
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, docs.get(slug)!.rev);
        throw e;
      }
    }

    // 4. Transaction + snippet → commit → save → keep.
    const data = await docLocks.run(slug, async () => {
      // A rename/archive/delete queued earlier on this lock can release the slug from the session: same as the first check.
      const doc = docs.get(slug);
      if (!doc) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
      // The session's active page (story 9.2): target of add(null)/children(null)/place; deleted page → NOT_FOUND + cleared.
      const activePageId = doc.pages[activePageIndex(session, doc)]!.id;
      // `height:'hug'` boards: the height measured at this rev for `place`/`measuredHeight` (render only if not yet recorded).
      const boardHeights = await hugs.ensure(render, resolveDocument(doc));
      let committed;
      try {
        // AD-4: uncaught error in the snippet → throw inside the body → full rollback by `transact`.
        committed = await transact(doc, { sessionId: session.id, description: label }, async (tx) => {
          const run = await runSnippet(code, tx, { timeoutMs: config.execTimeoutMs, memoryBytes: config.execMemoryBytes, keep: session.keep, icons, photos, cssVariables: CSS_VARIABLES, dtcg: DTCG, boardHeights, activePageId });
          if (!run.ok) throw run.error;
          return run;
        });
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, doc.rev);
        throw e;
      }
      const run = committed.value;
      const ignoredStyles = ignoredStylesAfter(committed.doc, committed.updates);
      let result = { docId: doc.id, rev: doc.rev, created: committed.created };
      let checked: { check: unknown; bounds: unknown; boundsTruncated?: number; checkMs: number; summary: ReturnType<typeof summarizeFindings> } | undefined;
      // No successful op (read-only snippet): no new revision, file and history untouched, no check.
      if (committed.entry !== null) {
        // AD-8: render touched boards on the working copy + check once, THEN commit. Findings do not
        // block the commit; a render error (document cannot be rendered) → rollback (nothing written yet).
        const t0 = performance.now();
        const before = resolveDocument(doc);
        const after = resolveDocument(committed.doc);
        const touched = touchedRoots(before, after);
        let ran;
        try {
          for (const id of touched) assertIconRefs(icons, after, rootIconRefs(after, id));
          ran = await runRootChecks(render, after, touched, boardHeights);
        } catch (e) {
          if (e instanceof LakarError) {
            throw failWith(new LakarError(e.code, e.message, { hint: [e.hint, NOT_COMMITTED].filter(Boolean).join('; '), retryable: e.retryable }), doc.rev);
          }
          throw e;
        }
        const ids = [...touched, ...committed.created.map((c) => c.id), ...changedNodeIds(before, after, touched)];
        const { bounds, truncated } = boundsOf(ran.measures, ids, BOUNDS_MAX);
        // AD-8: execute carries errors and warnings; info findings (layer names, convention counts) only in layout_check.
        const findings = ran.findings.filter((f) => f.level !== 'info');
        const summary = summarizeFindings(findings);
        checked = {
          check: { boards: ran.boards.map((b) => b.id), summary, findings },
          bounds,
          ...(truncated > 0 ? { boundsTruncated: truncated } : {}),
          checkMs: Math.round((performance.now() - t0) * 10) / 10,
          summary,
        };
        if (body.dryRun !== true) {
          // Session client and harness are recorded too (optional) so History and the Dashboard's "Last agent" stay readable
          // after a restart.
          await store.commit(slug, committed.doc, { ...committed.entry, ...authorOf(session) });
          docs.set(slug, committed.doc);
          // Single agent write hook: undo step (spec-agent-undo) + visual_diff baseline (spec-agent-visual-diff).
          agentSteps.onAgentWrite(session, committed.doc.id, doc.rev, committed.doc.rev, committed.inverse, label);
          checks.record(committed.doc.id, doc.rev, committed.doc.rev, ran.boards);
          hugs.record(after, ran.measures, doc.rev);
          result = { docId: committed.doc.id, rev: committed.doc.rev, created: committed.created };
        }
      }
      // dryRun (story 9.5): transaction and check already ran on a copy; the diff is returned without a commit,
      // without history/snapshot, without an undo step, and without writing session.keep.
      if (body.dryRun === true) {
        return {
          docId: doc.id,
          slug,
          rev: doc.rev,
          dryRun: true,
          changes: committed.entry !== null ? nodeChanges(doc, committed.doc) : EMPTY_CHANGES,
          created: committed.created,
          target: targetOf(slug, doc),
          ...(ignoredStyles.length ? { ignoredStyles } : {}),
          ...(run.value !== undefined ? { value: run.value } : {}),
          ...(run.valueTruncated ? { valueTruncated: true } : {}),
          ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
          ...(checked
            ? { check: checked.check, bounds: checked.bounds, ...(checked.boundsTruncated !== undefined ? { boundsTruncated: checked.boundsTruncated } : {}) }
            : {}),
        };
      }
      session.keep = run.keep;
      logExecute(session, {
        at: new Date().toISOString(),
        description: label,
        ok: true,
        rev: result.rev,
        ...(checked ? { checkMs: checked.checkMs, summary: checked.summary } : {}),
      });
      return {
        ...result,
        ...(ignoredStyles.length ? { ignoredStyles } : {}),
        target: targetOf(slug, docs.get(slug)!),
        ...(run.value !== undefined ? { value: run.value } : {}),
        ...(run.valueTruncated ? { valueTruncated: true } : {}),
        ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
        ...(checked
          ? { check: checked.check, bounds: checked.bounds, ...(checked.boundsTruncated !== undefined ? { boundsTruncated: checked.boundsTruncated } : {}) }
          : {}),
      };
    });
    return ok(reply, data);
  });

  app.post('/viewer/animation-presets', async (req, reply) => {
    parse(AnimationPresetsBody, req.body ?? {}, 'send {} (no arguments)');
    return ok(reply, { presets: Object.values(ANIMATION_PRESETS) });
  });

  /** Commit pure animation ops on the active document (local or room), then emit an edit event like the ops route. */
  const commitViewerOps = async (session: { id: string }, slug: string, ops: import('@lakar/schema').DocOp[], description: string) => {
    const room = rooms.get(slug);
    if (room) {
      const r = await room.client.commitOps(ops as never, description);
      return { doc: r.doc, inverse: r.inverse, created: r.created, refs: r.refs };
    }
    const data = await docLocks.run(slug, async () => {
      const current = docOf(slug) ?? (await store.read(slug));
      if (!current) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
      const committed = await transact(current, { sessionId: session.id, description }, (tx) => applyOps(tx, ops));
      const entry = committed.entry!;
      await store.commit(slug, committed.doc, { ...entry, ...authorOf(session as never) });
      docs.set(slug, committed.doc);
      return { doc: committed.doc, inverse: committed.inverse, created: committed.created, refs: committed.value.refs, boards: touchedRoots(resolveDocument(current), resolveDocument(committed.doc)) };
    });
    const { boards, ...out } = data;
    if (boards?.length) activity.change({ kind: 'edit', slug, rev: out.doc.rev, boards });
    return out;
  };

  app.post('/viewer/keyframes', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(KeyframesBody, req.body, KEYFRAMES_HINT);
    const { ops, changed } = keyframesOps(body);
    const r = await commitViewerOps(session, slug, ops, body.description ?? KEYFRAMES_DESCRIPTION);
    return ok(reply, { docId: r.doc.id, slug, rev: r.doc.rev, keyframes: Object.keys(r.doc.keyframes ?? {}), changed, target: targetOf(slug, r.doc) });
  });

  app.post('/viewer/animation', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(AnimationBody, req.body, ANIMATION_HINT);
    let built: ReturnType<typeof animationOps>;
    try {
      built = animationOps(body);
    } catch (e) {
      throw new LakarError('SCHEMA_INVALID', errorMessage(e), { hint: ANIMATION_HINT });
    }
    const r = await commitViewerOps(session, slug, built.ops, body.description ?? ANIMATION_DESCRIPTION);
    return ok(reply, { docId: r.doc.id, slug, rev: r.doc.rev, updated: built.updated, target: targetOf(slug, r.doc) });
  });

  app.post('/screenshot', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ScreenshotBody, req.body ?? undefined, SCREENSHOT_HINT);
    if (body?.boardId !== undefined && body.nodeId !== undefined) {
      throw new LakarError('SCHEMA_INVALID', 'send boardId OR nodeId, not both', { hint: SCREENSHOT_HINT });
    }
    // AD-6/AD-16: render only accepts a resolved document; tokens are resolved in the daemon.
    const doc = resolveDocument(docOf(slug)!);
    // scale 2 = review zoom (pixels 2× bounds); default 1 = old behaviour.
    const scaleOpt = { ...(body?.scale === 2 ? { scale: 2 as const } : {}), ...(body?.time !== undefined ? { time: body.time } : {}) };
    if (body?.nodeId !== undefined) {
      const hit = locateNode(doc, body.nodeId);
      if (!hit) throw nodeNotFound(body.nodeId, slug);
      assertIcons(doc, hit.board);
      const png = await render.screenshot(doc, hit.board.id, { ...scaleOpt, ...(hit.node.id === hit.board.id ? {} : { nodeId: hit.node.id }) });
      const size = readPngSize(png);
      return ok(reply, { boardId: hit.board.id, nodeId: hit.node.id, ...size, mimeType: 'image/png', png: Buffer.from(png).toString('base64'), ...placeholderNote(hit.node) });
    }
    const boardId = body?.boardId ?? firstBoardId(doc);
    const board = boardId ? findBoard(doc, boardId) : undefined;
    if (!boardId || !board) {
      throw boardId
        ? notFound(`board ${boardId} does not exist in document ${slug}`, 'use a board ID from execute created[]')
        : notFound(`document ${slug} has no board yet`, 'create a board first with execute: add(null,{type:"board",...})');
    }
    // AD-9: an icon unknown to the catalog (e.g. an old document on disk) → ICON_UNKNOWN + 3 suggestions before rendering.
    assertIcons(doc, board);
    const png = await render.screenshot(doc, board.id, scaleOpt);
    // Hug board: height = render result (scale 1 PNG = CSS px).
    const dims = body?.scale === 2 || typeof board.height !== 'number' ? readPngSize(png) : { width: board.width, height: board.height };
    return ok(reply, { boardId: board.id, ...dims, mimeType: 'image/png', png: Buffer.from(png).toString('base64'), ...placeholderNote(board) });
  });

  // Board list of the active document (AD-11 `list_boards`).
  app.post('/boards', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    parse(BoardsBody, req.body ?? undefined, 'send {} (no arguments)');
    const stored = docOf(slug)!;
    const resolved = resolveDocument(stored);
    // Hug board: `height` = measured height (a number, like a fixed board) + `heightMode:'hug'`; render failure → 0.
    const heights = await hugs.ensure(render, resolved);
    const boards = resolved.pages.flatMap((p) =>
      pageBoards(p).map((b) => ({
        id: b.id,
        name: b.name,
        page: p.name,
        screen: b.screen,
        x: b.x,
        y: b.y,
        width: b.width,
        height: HugHeights.heightOf(b, heights) ?? 0,
        ...(b.height === 'hug' ? { heightMode: 'hug' as const } : {}),
        ...(b.expectedSize ? { expectedSize: b.expectedSize } : {}),
        // v19 additive: breakpoint provenance for the agent/viewer (the override map is passed through as is).
        ...(b.breakpoint ? { breakpoint: b.breakpoint } : {}),
        wip: b.name.startsWith(WIP_PREFIX),
        childCount: b.children.length,
      })),
    );
    return ok(reply, { docId: stored.id, slug, rev: stored.rev, boards, ...freeNodesField(resolved) });
  });

  // Inspect node/board (AD-11): stored properties (tokens as is) + measured bounds + children down to depth.
  app.post('/inspect', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(InspectBody, req.body, `send {id, depth?} (depth 0–${INSPECT_DEPTH_MAX}, default ${INSPECT_DEPTH_DEFAULT})`);
    const stored = docOf(slug)!;
    const resolved = resolveDocument(stored);
    const hit = locateNode(stored, body.id);
    // Page root: a board, or a free node (v20; rendered on its own, wrapped in a pseudo board for the glyph walker).
    const rRoot = hit ? resolved.pages.flatMap((p) => p.children).find((r) => r.id === hit.board.id) : undefined;
    const rBoard = rRoot ? boardLike(rRoot) : undefined;
    if (!hit || !rBoard) throw nodeNotFound(body.id, slug);
    assertIcons(resolved, rBoard);
    // allowGlyphs (AD-8): text with emoji/icon glyphs is still measured; that finding belongs to layout_check.
    const measure = await render.measure(resolved, rBoard.id, { allowGlyphs: glyphScan(rBoard).allowGlyphs });
    hugs.record(resolved, new Map([[rBoard.id, measure]]));
    const fit = inspectFit(hit.node, boundsMap(rBoard.id, measure), body.depth ?? INSPECT_DEPTH_DEFAULT, undefined, openCommentCounts(stored));
    return ok(reply, { docId: stored.id, rev: stored.rev, boardId: rBoard.id, node: fit.node, ...(fit.truncated ? { truncated: true, depth: fit.depth } : {}) });
  });

  // Export PNG to disk (AD-11 `export`): `<dataDir>/exports/<slug>/<id>-r<rev>@<scale>x.png`, written atomically.
  app.post('/export', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ExportBody, req.body ?? undefined, 'send {id?, scale?}: board/node id (default first board), scale 1 or 2 (default 1), optional time in ms for an animation poster');
    const stored = docOf(slug)!;
    const doc = resolveDocument(stored);
    const id = body?.id ?? firstBoardId(doc);
    if (!id) throw notFound(`document ${slug} has no board yet`, 'create a board first with execute');
    const hit = locateNode(doc, id);
    if (!hit) throw nodeNotFound(id, slug);
    assertIcons(doc, hit.board);
    const scale = body?.scale ?? 1;
    const wantsVideo = body?.type === 'video' || body?.format === 'mp4' || body?.format === 'webm';
    const badVideoCombination =
      (body?.type === 'video' && body?.format === 'png') ||
      (body?.type === 'image' && (body?.format === 'mp4' || body?.format === 'webm')) ||
      (!wantsVideo && (body?.durationSeconds !== undefined || body?.fps !== undefined));
    if (badVideoCombination) {
      throw new LakarError('SCHEMA_INVALID', 'invalid video type/format combination', { hint: 'image: format png without durationSeconds/fps; video: type video or format mp4/webm' });
    }
    const nodeOpts = hit.node.id !== hit.board.id ? { nodeId: hit.node.id } : {};
    let data: Uint8Array;
    let width: number;
    let height: number;
    let ext = 'png';
    let videoMeta: Record<string, number | string> = {};
    if (wantsVideo) {
      if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer does not support video export', { hint: 'use a daemon with the Chromium WebCodecs renderer', retryable: false });
      const settings = videoSettings({ format: body?.format === 'webm' ? 'webm' : 'mp4', durationSeconds: body?.durationSeconds, fps: body?.fps });
      const video = await render.video(doc, hit.board.id, { scale, ...nodeOpts, format: settings.format, durationSeconds: body?.durationSeconds, fps: body?.fps });
      data = video.data;
      width = video.width;
      height = video.height;
      ext = settings.format;
      videoMeta = { type: 'video', format: video.format, codec: video.codec, fps: video.fps, frames: video.frames, durationSeconds: video.durationSeconds };
    } else {
      const png = await render.screenshot(doc, hit.board.id, { scale, ...nodeOpts });
      data = png;
      ({ width, height } = readPngSize(png));
    }
    const dir = join(config.dataDir, 'exports', slug);
    const path = join(dir, `${id}-r${stored.rev}@${scale}x.${ext}`);
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tmp, data);
      await rename(tmp, path);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => {});
      throw new LakarError('EXPORT_FAILED', `failed to write ${path}: ${errorMessage(e)}`, {
        hint: `check permissions and disk space of ${join(config.dataDir, 'exports')}; try again`,
        retryable: true,
      });
    }
    return ok(reply, { path, id, name: hit.node.name, rev: stored.rev, scale, width, height, bytes: data.byteLength, ...videoMeta, ...placeholderNote(hit.node) });
  });

  // Skills (AD-11 `read_skill`): no name → list; a name outside the list / missing file → NOT_FOUND.
  app.post('/skills/read', async (req, reply) => {
    sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(SkillBody, req.body ?? undefined, `send {name?}; name is one of: ${SKILL_NAMES.join(', ')}`);
    const skills = listSkills(skillsDir);
    if (body?.name === undefined) return ok(reply, { skills });
    const content = await readSkill(body.name, skillsDir);
    if (content === undefined) {
      const available = skills.filter((x) => x.available).map((x) => x.name);
      const retired = Object.hasOwn(RETIRED_SKILLS, body.name) ? `: ${RETIRED_SKILLS[body.name]}` : '';
      throw notFound(
        `skill ${JSON.stringify(body.name)} does not exist${retired}`,
        `known skills: ${SKILL_NAMES.join(', ')}; available: ${available.length ? available.join(', ') : '-'}`,
      );
    }
    return ok(reply, { name: body.name, content });
  });

  // Full check (AD-8) on the boards of the active document, including info findings. Documents are immutable: read without a lock.
  app.post('/layout-check', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(LayoutCheckBody, req.body ?? undefined, 'send {boardId?} (no boardId = all boards of the active document)');
    const stored = docOf(slug)!;
    const doc = resolveDocument(stored);
    let boardIds: string[];
    if (body?.boardId !== undefined) {
      if (!findBoard(doc, body.boardId)) {
        throw notFound(
          `board ${body.boardId} does not exist in document ${slug}`,
          'use a board ID from execute created[], or call layout_check without boardId for all boards',
        );
      }
      boardIds = [body.boardId];
    } else boardIds = doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id));
    for (const id of boardIds) assertIcons(doc, findBoard(doc, id)!);
    const ran = await runCheck(render, doc, boardIds, hugs.known(doc));
    checks.record(stored.id, stored.rev, stored.rev, ran.boards);
    hugs.record(doc, ran.measures);
    return ok(reply, { docId: stored.id, rev: stored.rev, boards: ran.boards, summary: summarizeFindings(ran.findings), findings: ran.findings });
  });

  // Icon search (AD-9): no active document, a session is required like other endpoints.
  app.post('/icons/search', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(IconSearchBody, req.body, ICON_SEARCH_HINT);
    // Icons of the active document (if any) come before the catalog.
    const results = searchIcons(icons, session.activeSlug ? docOf(session.activeSlug) : undefined, body);
    return ok(reply, { query: body.query, results });
  });

  // Stock photo search: attributed candidates + preview thumbnails (base64). Use via photo('<ref>') in execute.
  app.post('/photos/search', async (req, reply) => {
    sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(PhotoSearchBody, req.body, PHOTO_SEARCH_HINT);
    const res = await photos.search({
      query: body.query,
      ...(body.orientation ? { orientation: body.orientation } : {}),
      ...(body.limit !== undefined ? { limit: body.limit } : {}),
      ...(body.preview !== undefined ? { preview: body.preview } : {}),
    });
    return ok(reply, res);
  });

  // Agent image import (spec-mcp-import-image): {path|dataBase64} raster → asset store → assetId for an {type:'image'} fill.
  app.post('/photos/import', async (req, reply) => {
    sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(PhotoImportBody, req.body, PHOTO_IMPORT_HINT);
    let bytes: Buffer;
    if (body.path !== undefined) {
      bytes = await readFile(body.path).catch(() => {
        throw fileNotFound(`file ${body.path}`);
      });
    } else {
      bytes = Buffer.from(body.dataBase64!, 'base64');
    }
    if (bytes.byteLength > IMAGE_MAX_BYTES) {
      throw new LakarError('SCHEMA_INVALID', `image of ${bytes.byteLength} bytes exceeds the limit of ${IMAGE_MAX_BYTES}`, { hint: PHOTO_IMPORT_HINT });
    }
    const { sha, mime } = await writeAsset(config.dataDir, bytes).catch(() => {
      throw new LakarError('SCHEMA_INVALID', 'not a PNG/JPEG/WebP/GIF raster image', { hint: 'only raster bytes can become an image fill; check the file/data content' });
    });
    const size = imageSize(bytes);
    return ok(reply, { assetId: sha, mime, bytes: bytes.byteLength, ...(size ? { width: size.width, height: size.height } : {}) });
  });

  // Render page for Chromium (loaded by the ChromiumRenderer adapter).
  app.get('/render/page', async (_req, reply) =>
    reply.type('text/html; charset=utf-8').header('content-security-policy', RENDER_PAGE_CSP).send(RENDER_PAGE_HTML),
  );
  app.get('/render/page.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-store').send(RENDER_PAGE_BOOTSTRAP_JS));
  app.get('/render/mediabunny.js', async (_req, reply) => {
    const js = await readMediabunnyBundle();
    if (js === undefined) throw fileNotFound('bundle mediabunny');
    return reply.type('text/javascript; charset=utf-8').header('cache-control', 'no-store').send(js);
  });
  app.get<{ Params: { file: string } }>('/render/:file', async (req, reply) => {
    const js = await readRenderModule(req.params.file);
    if (js === undefined) throw fileNotFound(`render module ${req.params.file}`);
    return reply.type('text/javascript; charset=utf-8').send(js);
  });
  // Local fonts (AD-10): only woff2 files from the registry; other paths → 404.
  app.get<{ Params: { pkg: string; file: string } }>('/fonts/:pkg/:file', async (req, reply) => {
    const path = fonts.filePath(req.params.pkg, req.params.file);
    if (!path) throw fileNotFound(`font ${req.params.pkg}/${req.params.file}`);
    return reply.type('font/woff2').header('cache-control', 'public, max-age=31536000, immutable').send(await readFile(path));
  });

  // Read-only viewer (Viewer B slice 1): `/viewer/*` and `/app/*`. Old routes are unchanged.
  registerViewerRoutes(app, { docs, store, sessions, checks, distDir: config.viewerDir ?? VIEWER_DIST_DIR, serveStatic: !headless, ...(config.cloudWorkspace ? {} : { appFramePort: () => boundPort() }), rooms });
  // Shared share options: the share route and revoke-on-delete of files use the same cloud credential/session.
  const shareOpts: ShareRoutesOptions = { docs, store, render, icons, roomDoc: (slug) => rooms.doc(slug), isTeamFile: (slug) => rooms.get(slug)?.team !== undefined, session: cloudSession, activity };
  const files = registerFileRoutes(app, {
    docs,
    store,
    sessions,
    docLocks,
    activity,
    dataDir: config.dataDir,
    rooms,
    onChange: (c) => {
      selections.onFileChange(c);
      focus.onFileChange(c);
    },
    revokeShares: (slug) => revokeSharesForSlug(shareOpts, slug),
  });
  registerFocusRoutes(app, { docs, store, focus, rooms });
  registerPageRoutes(app, { docs, store, docLocks, activity, rooms });
  registerAgentPageRoutes(app, { docs, store, docLocks, activeDoc, rooms });
  registerCommentRoutes(app, { docs, store, docLocks, sessions, activeDoc, rooms });
  // Comments from the app (story 9.4): user author + `change` event for other windows.
  registerViewerCommentRoutes(app, { docs, store, docLocks, activity, rooms, userName: accountName });
  registerAnalyzeRoutes(app, { docs, activeDoc, rooms });
  // Read-only perception (spec-perceptual-parity): computed-styles, find-nodes, tokens.
  registerPerceptionRoutes(app, { docs, activeDoc, rooms, render, assertIcons, hugs });
  registerOpsRoutes(app, { docs, store, docLocks, activity, icons, rooms });
  registerRoomRoutes(app, { rooms });
  registerFixCheckRoutes(app, { docs, store, docLocks, sessions, render, hugs, checks, agentSteps, icons, rooms });
  // Paste HTML (story 4): isolated render through the Chromium renderer when present (fake test renderer → RENDER_FAILED).
  const snapshotter = typeof (render as Partial<HtmlSnapshotter>).snapshotHtml === 'function' ? (render as unknown as HtmlSnapshotter) : undefined;
  registerPasteRoutes(app, {
    docs,
    store,
    docLocks,
    sessions,
    activity,
    rooms,
    ...(snapshotter ? { html: snapshotter, measure: (doc, boardId, allowGlyphs) => render.measure(doc, boardId, { allowGlyphs }) } : {}),
    fonts: (family) => fonts.entry(family),
    ...(systemFonts ? { systemFonts } : {}),
    dataDir: config.dataDir,
    agentSteps,
  });
  // Agent write_html: pure inline-style parser (no Chromium) → core ops.
  registerWriteHtmlRoutes(app, {
    docs,
    store,
    docLocks,
    sessions,
    rooms,
    fonts: (family) => fonts.entry(family),
    dataDir: config.dataDir,
    agentSteps,
  });
  // Code prototypes on the canvas (spec-code-prototype): written via core ops, captured in an isolated browser.
  registerCustomIconRoutes(app, { docs, store, docLocks, sessions, rooms, agentSteps });
  registerCodePrototypeRoutes(app, {
    docs,
    store,
    docLocks,
    sessions,
    rooms,
    agentSteps,
    ...(typeof (render as Partial<PrototypeShooter>).shootPrototype === 'function' ? { shooter: render as unknown as PrototypeShooter } : {}),
    asset: assetOf,
  });
  // Running apps on the canvas (spec-app-preview): iframe wrapper page + address check.
  registerAppPreviewRoutes(app, { port: boundPort });
  // Page import from URL (open-pencil adoption epic story 8): anti-SSRF fetch + the same snapshotter as paste.
  registerUrlImportRoutes(app, {
    docs,
    store,
    docLocks,
    sessions,
    activity,
    rooms,
    ...(snapshotter ? { html: snapshotter } : {}),
    fonts: (family) => fonts.entry(family),
    dataDir: config.dataDir,
    agentSteps,
    ...(snapshotter ? { measure: (doc, boardId, allowGlyphs) => render.measure(doc, boardId, { allowGlyphs }) } : {}),
    ...(typeof (render as Partial<PageCapturer>).capturePage === 'function' ? { capturer: render as unknown as PageCapturer } : {}),
    // Built together with the viewer (`packages/viewer/scripts/build-extension.mjs`).
    reader: () => readFile(join(config.viewerDir ?? VIEWER_DIST_DIR, 'page-capture.js'), 'utf8').catch(() => undefined),
    ...(pageFetch ? { page: pageFetch } : {}),
    ...(resourceFetch ? { resource: resourceFetch } : {}),
    ...(systemFonts ? { systemFonts } : {}),
  });
  registerAgentUndoRoutes(app, { docs, store, docLocks, sessions, steps: agentSteps, icons, rooms });
  registerSelectionRoutes(app, { docs, store, sessions, selections, focus, activity, render, assertIcons, rooms });
  registerRenderDepsRoutes(app, { fonts, icons });
  registerExportRoutes(app, { docs, store, render, icons, rooms, exportDeadlineMs: config.exportDeadlineMs });
  // Cloud sign-in (spec-cloud-auth story C): `/viewer/auth/*` — session.json is used by share cloud calls.
  registerAuthRoutes(app, { store: cloudSession, onboarding, activity, port: boundPort });
  // Share-link snapshot v1 (spec-collab-cloud story 1): upload doc + a PNG per board to @lakar/api.
  registerShareRoutes(app, shareOpts);
  // Live collaboration share (Share button): local file → @lakar/sync room, edit/view invite links.
  // Share moves the file into the room: the local copy is archived (can be restored from Archive) so the list has no duplicate.
  registerRoomShareRoutes(app, { docs, store, rooms, session: cloudSession, activity, dataDir: config.dataDir, onShared: files.moveToRoom });
  // Teams (spec-teams): proxy of the sync server's team API, open team files, move local files to a team.
  registerTeamRoutes(app, { docs, store, rooms, session: cloudSession, activity, onShared: files.moveToRoom });
  registerVisualDiffRoutes(app, { docs, store, render, activeDoc, assertIcons, rooms });
  registerCodeExportRoutes(app, { docs, sessions, icons, rooms, bundle: { dataDir: config.dataDir, fonts } });
  registerConnectionRoutes(app, {
    host: connectHost(config.host),
    port: config.port,
    ...(config.mcpEntry ? { mcpEntry: config.mcpEntry } : {}),
    ...(config.mcpNode ? { mcpNode: config.mcpNode } : {}),
  });
  // Settings → Changelog (spec-changelog-screen): GitHub release history per channel, last copy in dataDir.
  registerChangelogRoutes(app, { service: changelog ?? new ChangelogService({ dataDir: config.dataDir }) });
  // Connections → "Install in an agent" (story 8.11): detect + install the `lakar` MCP entry in harness configs.
  registerHarnessRoutes(app, {
    host: connectHost(config.host),
    port: config.port,
    ...(config.mcpEntry ? { mcpEntry: config.mcpEntry } : {}),
    ...(config.mcpNode ? { mcpNode: config.mcpNode } : {}),
    ...(harnessDeps ? { deps: harnessDeps } : {}),
  });

  // Icon previews for the Icon… picker in the viewer (app 4): catalog glyphs as static SVG. Search still goes through
  // `/icons/search`; this route only draws the results. Tags outside the allowlist are skipped.
  app.get<{ Params: { lib: string; icon: string } }>('/viewer/icons/:lib/:icon', async (req, reply) => {
    const { lib, icon } = req.params;
    const glyph = (ICON_LIBS as readonly string[]).includes(lib) ? (icons.glyph(lib as (typeof ICON_LIBS)[number], icon) as IconGlyph | undefined) : undefined;
    if (!glyph) throw fileNotFound(`icon ${lib}/${icon}`);
    return reply
      .type('image/svg+xml; charset=utf-8')
      .header('cache-control', 'public, max-age=86400')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .send(glyphSvg(glyph));
  });

  // Image assets (story 8): `<dataDir>/assets/<sha256>`, only rasters by magic bytes; others → 404.
  // Remote assets (Unsplash): meta without bytes in `assets/`, served from the daemon render cache (official hotlink on
  // miss); cold cache + network failure → placeholder in the photo's color (`no-store`, noted in screenshot/export responses).
  app.get<{ Params: { hash: string } }>('/assets/:hash', async (req, reply) => {
    const asset = await assetOf(req.params.hash);
    if (!asset) throw fileNotFound(`asset ${req.params.hash}`);
    return reply.type(asset.type).header('cache-control', asset.cache).header('x-content-type-options', 'nosniff').send(asset.body);
  });

  // Rejoin remembered rooms (in the background; an unreachable server does not hold up start).
  void rooms.restore();
  return { app, store, sessions, fonts, icons, photos, activity, rooms, cloudSession, onboarding, selections, focus, startedAt: startedAt.toISOString() };
}
