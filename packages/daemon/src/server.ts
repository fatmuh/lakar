// HTTP API lakard (fastify, default 127.0.0.1; cloud mode AD-C3 di cloud.ts). Bentuk respons AD-11: {ok:true,data} | {ok:false,error}.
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

/** Parser impor CSS variables (@lakar/render) untuk `importCssVariables` di execute (exec tidak bergantung pada render, AD-17). */
const CSS_VARIABLES = { parse: parseCssVariables };
const DTCG = { parse: parseDtcgTokens };

const SVG_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
const xmlAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Glyph katalog → SVG mandiri (warna netral, terbaca di tema gelap dan terang). */
function glyphSvg(g: IconGlyph): string {
  const paint = g.kind === 'stroke' ? 'fill="none" stroke="#8A8A8A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' : 'fill="#8A8A8A"';
  const body = g.nodes
    .filter(([tag]) => SVG_TAGS.has(tag))
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => /^[a-z-]+$/i.test(k)).map(([k, v]) => `${k}="${xmlAttr(String(v))}"`).join(' ')}/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${g.viewBox.join(' ')}" ${paint}>${body}</svg>`;
}

/** Route statis (modul render, font, aset): `<what> tidak ada`. */
const fileNotFound = (what: string) => notFound(`${what} tidak ada`, 'periksa path');

/** assetId fill gambar di subtree `n` (untuk catatan placeholder aset jarak jauh). */
function imageAssetIds(n: unknown, out: Set<string> = new Set()): Set<string> {
  const node = n as { fills?: { type?: string; assetId?: string }[]; children?: unknown[] };
  for (const f of node.fills ?? []) if (f.type === 'image' && typeof f.assetId === 'string') out.add(f.assetId);
  for (const c of node.children ?? []) imageAssetIds(c, out);
  return out;
}

/** Board pertama di halaman pertama: default screenshot/export tanpa id. */
const firstBoardId = (doc: { pages: readonly { children: readonly { id: string; type: string }[] }[] }): string | undefined => doc.pages[0]?.children.find((c) => c.type === 'board')?.id;

// Tanpa `.strict()` seperti dulu (kunci lain diabaikan). Tanpa slug = dokumen fokus viewer, atau dokumen baru.
// `name` hanya divalidasi bila slug tidak ada: dengan slug, kunci lain diabaikan seperti dulu (AD-4).
export const OpenBody = z.union([
  z.object({ slug: z.string() }),
  z.object({ slug: z.undefined().optional(), name: z.string().max(200, 'name maks 200 karakter').optional() }),
]);
export const OPEN_HINT = 'kirim {} (dokumen yang terbuka di aplikasi Lakar, atau dokumen baru), {name} (nama dokumen baru bila tidak ada yang terbuka), atau {slug} (file tertentu)';
/** Nama dokumen baru dari `open_doc` tanpa slug dan tanpa name (sama dengan default New file di viewer). */
export const DEFAULT_DOC_NAME = 'Untitled';
export const ListDocumentsBody = z.object({}).strict().optional();
export const ExecuteBody = z
  .object({
    code: z.string().min(1).optional(),
    description: z.string().optional(),
    editId: z.string().optional(),
    edits: z.array(z.object({ find: z.string().min(1), replace: z.string() }).strict()).optional(),
    // Story 9.5: pratinjau — transaksi + check dihitung pada salinan, hasil (diff + temuan) dikembalikan tanpa commit.
    dryRun: z.boolean().optional(),
  })
  .strict();
export const EXECUTE_BODY_HINT =
  "kirim {code, description} (description 3–8 kata, mis. 'tambah hero landing kopi'), perbaikan {editId, edits:[{find, replace}], description?}, atau pratinjau tanpa commit {code, description, dryRun:true}";
export const DESCRIPTION_EXAMPLE = "mis. description: 'tambah hero landing kopi'";

type NodeRef = { id: string; type: string; name?: string; pageId: string; boardId: string };
export type NodeChanges = {
  added: NodeRef[];
  updated: (NodeRef & { props: string[] })[];
  deleted: NodeRef[];
  moved: NodeRef[];
  other: string[];
  counts: { added: number; updated: number; deleted: number; moved: number };
};

/** Stringify stabil terhadap urutan kunci (replace/buildNode bisa menyusun ulang key dengan nilai sama → phantom updated). */
const stableJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x as Record<string, unknown>).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));

/** Diff struktural dokumen tersimpan (story 9.5, dry-run execute): added/updated/deleted/moved per node dengan halaman+board. */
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
  // Di luar pohon node: kunci top-level selain pages/rev (tokens, comments, name) + susunan/nama halaman.
  const other: string[] = [];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => k !== 'pages' && k !== 'rev').sort();
  for (const k of keys) if (stableJson((before as unknown as Record<string, unknown>)[k]) !== stableJson((after as unknown as Record<string, unknown>)[k])) other.push(k);
  if (stableJson(before.pages.map((p) => [p.id, p.name])) !== stableJson(after.pages.map((p) => [p.id, p.name]))) other.push('pages');
  return { added, updated, deleted, moved, other, counts: { added: added.length, updated: updated.length, deleted: deleted.length, moved: moved.length } };
}

export const EMPTY_CHANGES: NodeChanges = { added: [], updated: [], deleted: [], moved: [], other: [], counts: { added: 0, updated: 0, deleted: 0, moved: 0 } };

/** Label riwayat wajib 3–8 kata (AD-7). */
export function descriptionProblem(description: string | undefined): string | undefined {
  if (description === undefined || !description.trim()) return 'description wajib diisi (label riwayat 3–8 kata)';
  const words = description.trim().split(/\s+/).length;
  if (words < 3 || words > 8) return `description harus 3–8 kata, bukan ${words} kata: ${JSON.stringify(description)}`;
  return undefined;
}

/** Terapkan edit find/replace berurutan; setiap `find` harus muncul tepat sekali di teks saat itu. */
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
        count === 0 ? `edits[${i}].find tidak ditemukan di snippet: ${JSON.stringify(find)}` : `edits[${i}].find muncul ${count} kali di snippet (harus tepat sekali): ${JSON.stringify(find)}`,
        {
          hint:
            count === 0
              ? 'find harus potongan teks persis dari snippet (termasuk spasi dan tanda kutip), setelah edit sebelumnya diterapkan; editId tetap berlaku'
              : 'perpanjang find dengan teks di sekitarnya agar unik; editId tetap berlaku',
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
const SCREENSHOT_HINT = 'kirim {boardId?} (board; kosong = board pertama) ATAU {nodeId} (potret satu node), bukan keduanya; scale 1 atau 2 (default 1), time ms opsional untuk poster animasi';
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
/** Maks sesi yang ditampilkan di `/status`. */
export const STATUS_SESSIONS_MAX = 10;
const LayoutCheckBody = z.object({ boardId: z.string().optional() }).strict().optional();
/** Batas entri `bounds` di respons execute. */
const BOUNDS_MAX = 60;
export const NOT_COMMITTED = 'dokumen tidak di-commit (board tersentuh gagal dirender untuk check)';
export const IconSearchBody = z
  .object({
    query: z.string().trim().min(1, 'query wajib (string tidak kosong)'),
    lib: z.enum(NODE_ICON_LIBS).optional(),
    limit: z.number().int().min(1).max(ICON_SEARCH_MAX_LIMIT).optional(),
  })
  .strict();
const PhotoSearchBody = z
  .object({
    query: z.string().trim().min(1, 'query wajib (string tidak kosong)').max(100, 'query maks 100 karakter'),
    orientation: z.enum(['landscape', 'portrait', 'square']).optional(),
    limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional(),
    preview: z.boolean().optional(),
  })
  .strict();
const PHOTO_SEARCH_HINT = `kirim {query, orientation?, limit?, preview?}, mis. {query:'kamar hotel', orientation:'landscape'}; limit 1–${SEARCH_LIMIT_MAX} (default 6)`;
const PhotoImportBody = z
  .object({
    path: z.string().min(1, 'path wajib tidak kosong'),
    dataBase64: z.string().min(1, 'dataBase64 wajib tidak kosong'),
  })
  .partial()
  .strict()
  .refine((b) => (b.path === undefined) !== (b.dataBase64 === undefined), { message: 'kirim tepat satu: path atau dataBase64' });
const PHOTO_IMPORT_HINT = `kirim {path} (file lokal di mesin daemon) ATAU {dataBase64} (byte gambar base64) — tepat satu; raster PNG/JPEG/WebP/GIF ≤ ${IMAGE_MAX_BYTES / 1024 / 1024} MB`;
export const ICON_SEARCH_HINT = "kirim {query, lib?, limit?}, mis. {query:'dumbbell'} atau {query:'github', lib:'simple-icons'}; limit 1–50 (default 10)";

export type BuildOptions = {
  config: DaemonConfig;
  render: RenderPort<ResolvedDocument>;
  /** Registry font yang disajikan di `/fonts/...` (default: dimuat dari paket Fontsource). */
  fonts?: FontRegistry;
  /** Katalog ikon (default: lucide-static + simple-icons terpasang). */
  icons?: IconCatalogPort<string, IconGlyph>;
  /** Direktori file skill (default `SKILLS_DIR` @lakar/skills). */
  skillsDir?: string;
  /** Layanan foto stok (default: Unsplash → Wikimedia → Openverse dengan key dari `config.unsplashKeyFile`). */
  photos?: PhotoService;
  /** Interval heartbeat SSE `/viewer/events` (default 15 dtk; untuk test). */
  activityHeartbeatMs?: number;
  /** Dependency deteksi/IO route harness (`/viewer/connections/harnesses*`); parsial, untuk tes (home/env palsu). */
  harnessDeps?: Partial<HarnessDeps>;
  /** Fetch halaman impor URL (default `fetchPageHtml`; untuk tes, tanpa menyentuh validasi route). */
  pageFetch?: PageFetch;
  /** Fetch CSS/gambar/font halaman impor; tes menyuntik palsu. */
  resourceFetch?: ResourceFetch;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
  /** Layanan changelog (`GET /viewer/changelog`); default mengambil GitHub Releases dengan cache di `dataDir`. Untuk tes: fetch palsu. */
  changelog?: ChangelogService;
  /** Mode `--headless` resmi (spec-collab-cloud story 6): viewer statis `/app/` tidak disajikan; API tetap penuh. */
  headless?: boolean;
};

export type Daemon = {
  app: FastifyInstance;
  store: DocStore;
  sessions: Sessions;
  fonts: FontRegistry;
  icons: IconCatalogPort<string, IconGlyph>;
  photos: PhotoService;
  /** Bus event aktivitas viewer (`GET /viewer/events`). */
  activity: ActivityBus;
  /** Room `@lakar/sync` yang digabung (slug `room-<token6>`; spec-collab-cloud story 5). */
  rooms: RoomRegistry;
  /** Session cloud pengguna `dataDir/session.json` (spec-cloud-auth story C). */
  cloudSession: SessionStore;
  /** Penanda onboarding `dataDir/onboarding.json` (spec-first-run-signin task A). */
  onboarding: OnboardingStore;
  /** Seleksi canvas efemeral per dokumen (AD-9). */
  selections: SelectionStore;
  /** Dokumen yang difokuskan tiap jendela viewer (spec-agent-open-doc). */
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
  // Cloud mode AD-C3: token workspace = hook onRequest PALING AWAL (+ `GET /healthz` yang selalu ada), lalu gerbang
  // route khusus desktop bila workspace cloud. Tanpa env cloud keduanya tidak memasang hook.
  registerWorkspaceAuth(app, config.workspaceToken);
  if (config.cloudWorkspace) registerCloudGate(app);
  const startedAt = new Date();
  const store = new DocStore(config.dataDir);
  /** Session sign-in cloud (spec-cloud-auth story C): `dataDir/session.json`, Bearer di panggilan share. */
  const cloudSession = new SessionStore(config.dataDir);
  /** Penanda onboarding gate sign-in (spec-first-run-signin task A): `dataDir/onboarding.json`. */
  const onboarding = new OnboardingStore(config.dataDir);
  const sessions = new Sessions();
  const activity = new ActivityBus();
  const checks = new CheckLedger();
  /** Tinggi terukur board `height:'hug'` per dokumen (spec-board-hug-height). */
  const hugs = new HugHeights();
  const docLocks = new DocumentLocks();
  /** Daemon pemilik tunggal (AD-1): salinan terkini per slug. */
  const docs = new Map<string, LakarDocument>();
  /** Seleksi canvas per slug, hanya di memori (AD-9). */
  const selections = new SelectionStore();
  /** Dokumen yang tampil di tiap jendela viewer, hanya di memori. */
  const focus = new FocusStore();
  /** Tumpukan undo/redo agen per sesi per dokumen, hanya di memori (spec-agent-undo). */
  const agentSteps = new AgentSteps();

  // Room cloud (spec-collab-cloud story 5): dokumen `@lakar/sync` yang digabung dipetakan sebagai slug
  // `room-<token6>` — replika lokal di memori (tanpa DocStore), tulis sebagai ops ke sequencer room.
  /** Nama tampilan akun cloud yang sedang sign-in (nama, atau bagian lokal email); undefined bila belum sign-in. */
  const accountName = async (): Promise<string | undefined> => {
    const user = (await cloudSession.load().catch(() => undefined))?.user;
    return user ? (user.name ?? user.email.split('@')[0]) : undefined;
  };
  // Gambar file bersama (spec-room-assets): store lokal disamakan dengan sync server tiap room.
  const roomAssets: RoomAssets = new RoomAssets({
    dataDir: config.dataDir,
    rooms: () => rooms.entries(),
    authorization: (server) => teamAuthorization(server, cloudSession, process.env),
    photos,
    activity,
  });
  /** Gambar dokumen: store lokal → foto jarak jauh → sync server room yang merujuknya. */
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
    // Nama peer default = akun cloud yang sedang sign-in (bukan 'Lakar'), supaya Join tidak perlu kolom nama.
    peerName: accountName,
    // Room yang digabung diingat lintas restart (file yang dipindah ke room tidak boleh hilang dari daftar).
    stateFile: join(config.dataDir, 'rooms.json'),
    // File tim (spec-teams): session akun hanya ke sync server yang dikonfigurasi.
    teamAuthorization: (server) => teamAuthorization(server, cloudSession, process.env),
    accountId: async () => (await cloudSession.load())?.user.id,
    // Cek dua arah anti-tabrakan slug: join tidak menempel di atas file lokal (memori/disk/arsip),
    // dan helper slug files.ts sebaliknya menghindari slug room yang sedang ter-mount.
    claimed: (slug) => slugClaimed(docs, store, slug),
    touched: (prev, next) => touchedRoots(resolveDocument(prev), resolveDocument(next)),
    // Leave melepas sesi yang terpaku ke room itu (seperti delete lokal) dan membuang fokus/seleksinya.
    onLeave: (slug) => {
      sessions.retarget(slug, undefined);
      selections.onFileChange({ kind: 'delete', slug });
      focus.onFileChange({ kind: 'delete', slug });
    },
  });
  // Sign-out, session kedaluwarsa, atau ganti akun: file tim milik akun sebelumnya ditutup di perangkat ini.
  activity.subscribeAll((e) => {
    if (e.type !== 'auth') return;
    const userId = e.auth.signedIn ? e.auth.user?.id : undefined;
    if (e.auth.signedIn && userId === undefined) return;
    rooms.leaveTeams((t) => t.userId !== userId);
  });
  /** Dokumen lokal ATAU replika room untuk route baca/render (replika boleh dipakai render pool, catatan desain). */
  const docOf = (slug: string): LakarDocument | undefined => rooms.doc(slug) ?? docs.get(slug);

  const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });
  /** Catatan aditif: foto jarak jauh yang tampil sebagai placeholder (cache dingin + jaringan gagal). */
  const placeholderNote = (node: unknown): { photos?: { placeholders: string[]; note: string } } => {
    const ids = photos.placeholders(imageAssetIds(node));
    return ids.length
      ? { photos: { placeholders: ids, note: 'foto jarak jauh belum bisa diambil (jaringan); tampil sebagai bidang warna foto, ulangi screenshot/export nanti' } }
      : {};
  };
  const fail = (reply: FastifyReply, err: ApiErrorBody, status: number) => reply.code(status).send({ ok: false, error: err });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof LakarError) {
      // Sesi tidak dikenal → 401 supaya klien tahu harus membuat sesi baru.
      const status = err instanceof UnknownSessionError ? 401 : STATUS[err.code];
      return fail(reply, err.toBody(), status);
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      return fail(reply, { code: 'SCHEMA_INVALID', message: e.message ?? 'permintaan tidak valid', hint: 'kirim body JSON sesuai API', retryable: false }, 400);
    }
    req.log.error(err);
    return fail(
      reply,
      { code: 'EXEC_ERROR', message: `kesalahan internal daemon: ${errorMessage(err)}`, hint: 'coba lagi; periksa log lakard', retryable: true },
      500,
    );
  });

  // Stream aktivitas viewer (Viewer B slice 2): hook di luar handler + `GET /viewer/events`. Didaftarkan
  // sebelum route supaya hook berlaku untuk semua route tool.
  registerActivityHooks(app, { sessions, bus: activity, focusedSlug: () => focus.current(), onViewerGone: (o) => focus.drop(o), ...(activityHeartbeatMs !== undefined ? { heartbeatMs: activityHeartbeatMs } : {}) });

  /** Port loopback yang benar-benar terikat (0 di config = port acak saat listen); dipakai guard Origin dan callback auth. */
  const boundPort = () => {
    const addr = app.server.address();
    return addr && typeof addr === 'object' ? addr.port : config.port;
  };

  // Route tulis `/viewer/*` tanpa sesi: tolak permintaan lintas situs. Browser selalu mengirim `Origin` pada POST/DELETE
  // (juga `mode:'no-cors'` tanpa preflight); origin selain daemon sendiri → 403. Tanpa Origin (CLI, tes, MCP) tetap boleh.
  // `LAKAR_PUBLIC_ORIGIN` (AD-C3) diterima persis (skema+host+port) di samping origin loopback.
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
    return fail(reply, { code: 'SCHEMA_INVALID', message: `origin ${origin} tidak diizinkan`, hint: `buka viewer dari http://127.0.0.1:${port}/app/`, retryable: false }, 403);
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
      throw new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
    }
    const slug = session.activeSlug;
    return { session, slug };
  };

  const nodeNotFound = (id: string, slug: string) => notFound(`node ${id} tidak ada di dokumen ${slug}`, 'pakai ID dari created[] execute atau list_boards');

  /** Ikon dokumen lama yang tidak dikenal katalog → ICON_UNKNOWN + 3 saran sebelum render (AD-9). */
  // Board atau node bebas (v20; dibungkus board semu untuk penelusur ikon).
  const assertIcons = (doc: ResolvedDocument, board: ResolvedDocument['pages'][number]['children'][number]) => {
    assertIconRefs(icons, doc, iconRefs(boardLike(board)));
  };

  // Status daemon tanpa sesi (AD-11 `status`): versi, pool render, font, ikon, sesi.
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
      // Cloud mode AD-C3 (aditif): hanya ada bila env-nya diset.
      ...(config.cloudWorkspace ? { cloud: true } : {}),
      ...(config.mcpPublicUrl !== undefined ? { mcpUrl: config.mcpPublicUrl } : {}),
      // AD-C6 (aditif): origin publik workspace cloud, dasar link viewer "Open in Lakar" di hasil tool MCP.
      ...(config.publicOrigin !== undefined ? { publicOrigin: config.publicOrigin } : {}),
      // Identitas build (aditif): hanya ada bila LAKAR_BUILD_VERSION/LAKAR_BUILD_COMMIT diset (image cloud).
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

  // Sesi baru (AD-17). Klien yang mengirim version/schemaVersion yang berbeda → VERSION_MISMATCH.
  app.post('/sessions', async (req, reply) => {
    const body = parse(SessionBody, req.body ?? undefined, 'kirim {client?, version?, schemaVersion?}');
    const versionDiff = body?.version !== undefined && body.version !== LAKAR_VERSION;
    const schemaDiff = body?.schemaVersion !== undefined && body.schemaVersion !== SCHEMA_VERSION;
    if (versionDiff || schemaDiff) {
      const who = body?.client ?? 'klien';
      throw new LakarError(
        'VERSION_MISMATCH',
        `versi tidak cocok: lakard ${LAKAR_VERSION} (schema ${SCHEMA_VERSION}), ${who} ${body?.version ?? '?'} (schema ${body?.schemaVersion ?? '?'})`,
        { hint: VERSION_HINT },
      );
    }
    return ok(reply, {
      sessionId: sessions.create(body?.client, agentOf(req.headers), modelOf(req.headers)).id,
      version: LAKAR_VERSION,
      schemaVersion: SCHEMA_VERSION,
      // AD-C6 (aditif): sama dengan `/status`; MCP membacanya di sini supaya link viewer tidak butuh request tambahan.
      ...(config.publicOrigin !== undefined ? { publicOrigin: config.publicOrigin } : {}),
    });
  });

  /** Target respons tulis: dokumen yang benar-benar diubah (pin sesi), supaya agen tahu di mana ia bekerja. */
  const targetOf = (slug: string, doc: LakarDocument) => ({ slug, name: slug, boardIds: doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) });
  /** Aplikasi Lakar tersambung (minimal satu stream `/viewer/events`). */
  const viewerOpen = () => activity.viewerCount > 0;
  const VIEWER_CLOSED_HINT = 'aplikasi Lakar tidak terbuka: minta pengguna membuka aplikasi Lakar untuk melihat desain secara live';

  /** Buka `slug` (muat dari disk, atau buat kosong bila belum ada) di bawah kunci dokumen. */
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

  /** Dokumen baru dari `open_doc` tanpa slug: slug bebas (termasuk arsip) dari `name`, di bawah kunci kelola file. */
  const createFresh = (name: string) => {
    const base = slugify(name);
    if (!base || !SLUG_PATTERN.test(base)) {
      throw new LakarError('SCHEMA_INVALID', `nama ${JSON.stringify(name)} tidak menghasilkan nama file yang valid`, { hint: 'pakai huruf atau angka, mis. "My Landing" → my-landing' });
    }
    return docLocks.run(FILES_LOCK, async () => {
      const slug = await freeSlugFor(docs, store, base, rooms);
      return docLocks.run(slug, async () => {
        if (await slugClaimed(docs, store, slug, rooms)) throw new LakarError('CONFLICT', `dokumen ${slug} baru saja dibuat`, { hint: 'coba lagi', retryable: true });
        const doc = createDocument();
        await store.dropOrphanHistory(slug);
        await store.write(slug, doc);
        docs.set(slug, doc);
        return { slug, doc };
      });
    });
  };

  // open_doc: {slug} = perilaku lama (buka atau buat); tanpa slug = dokumen fokus viewer, atau dokumen baru yang
  // dibuka viewer sebagai tab. Sesi dipaku ke dokumen itu (`activeSlug`) sampai open_doc berikutnya; pindah tab di
  // viewer tidak memindahkan pin.
  app.post('/docs/open', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body: { slug?: string; name?: string } = parse(OpenBody, req.body ?? {}, OPEN_HINT);
    let result: { doc: LakarDocument; slug: string; created: boolean; source: 'slug' | 'viewer' | 'created' };
    if (body.slug !== undefined) {
      const slug = body.slug;
      if (!SLUG_PATTERN.test(slug)) {
        throw new LakarError('SCHEMA_INVALID', `slug tidak valid: ${JSON.stringify(slug)}`, {
          hint: `slug harus cocok pola ${SLUG_PATTERN.source} (huruf kecil, angka, tanda hubung; maks 64)`,
        });
      }
      const roomDoc = rooms.doc(slug);
      result = roomDoc ? { doc: roomDoc, slug, created: false, source: 'slug' } : { ...(await openOrCreate(slug)), slug, source: 'slug' };
    } else {
      const focused = focus.current();
      // Dokumen fokus bisa hilang dari disk di antara laporan dan open (dihapus dari luar aplikasi): buat baru.
      const hit = focused !== undefined && (docs.has(focused) || rooms.has(focused) || (await store.exists(focused))) ? focused : undefined;
      const hitRoom = hit !== undefined ? rooms.doc(hit) : undefined;
      if (hitRoom && hit !== undefined) result = { doc: hitRoom, slug: hit, created: false, source: 'viewer' };
      else if (hit !== undefined) result = { ...(await openOrCreate(hit)), slug: hit, source: 'viewer' };
      else result = { ...(await createFresh(body.name?.trim() || DEFAULT_DOC_NAME)), created: true, source: 'created' };
    }
    const { doc, slug, created, source } = result;
    setActiveDoc(session, slug);
    const open = viewerOpen();
    // Dokumen baru dari open_doc tanpa slug: muncul di Dashboard jendela mana pun dan dibuka sebagai tab.
    // open_doc {slug} tetap tanpa event seperti dulu.
    if (source === 'created') activity.change({ kind: 'create', slug, rev: doc.rev });
    if (source === 'created' && open) {
      // Hanya jendela yang stream-nya masih terbuka; selain itu jendela mana pun.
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

  // Tool MCP list_documents: dokumen aktif (bukan arsip) + status terbuka/difokuskan di viewer + pin sesi (`active`).
  app.post('/viewer/documents', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    parse(ListDocumentsBody, req.body ?? undefined, 'kirim {} (tanpa argumen)');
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
        // file rusak dilewati (sama dengan daftar viewer)
      }
    }
    // Dokumen yang hanya ada di memori (file dihapus dari luar, salinan masih dipakai sesi).
    for (const [slug, doc] of docs) if (!seen.has(slug)) push(slug, doc, Date.now());
    // Dokumen room yang sedang digabung (spec-collab-cloud story 5; field remote/server/peers additive).
    for (const r of rooms.list()) {
      documents.push({ slug: r.slug, name: r.name, rev: r.rev, updatedAt: r.updatedAt, open: focus.isOpen(r.slug), focused: r.slug === focused, remote: true, server: r.server, peers: r.peers, ...(r.slug === session.activeSlug ? { active: true as const } : {}) });
    }
    // `name` tetap slug (kompatibel mundur); nama yang dilihat pengguna ada di `title`. Folder ditulis sebagai nama.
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
    // Dokumen room: snippet → ops lewat DocTransport replika (paritas penuh termasuk editId/dryRun).
    const room = rooms.get(slug);
    if (room) return roomCall(room, '/execute', req.body ?? {}, reply, agentOf(req.headers));
    const body = parse(ExecuteBody, req.body, EXECUTE_BODY_HINT);
    if (body.code !== undefined && body.editId !== undefined) {
      throw new LakarError('SCHEMA_INVALID', 'kirim code ATAU editId, bukan keduanya', {
        hint: 'snippet baru → {code, description}; perbaikan snippet gagal → {editId, edits:[{find, replace}]}',
      });
    }
    if (body.code === undefined && body.editId === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'code atau editId wajib', { hint: EXECUTE_BODY_HINT });
    }
    if (body.edits !== undefined && body.editId === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'edits hanya berlaku bersama editId', { hint: 'kirim {editId, edits:[{find, replace}]} dengan editId dari error execute sebelumnya' });
    }

    // 1. Resolusi kode.
    let code: string;
    let description: string | undefined;
    if (body.editId !== undefined) {
      const prev = recallFailed(session, body.editId);
      if (!prev) {
        throw notFound(
          `editId ${body.editId} tidak dikenal di sesi ini`,
          'editId hanya berlaku di sesi yang sama dan hilang saat daemon restart; kirim ulang snippet lengkap: execute({code, description})',
        );
      }
      code = applyEdits(prev.code, body.edits ?? []);
      description = body.description ?? prev.description;
    } else {
      code = body.code!;
      description = body.description;
    }

    // Gagal setelah kode diketahui: simpan snippet, beri editId agar bisa diperbaiki tanpa mengirim ulang.
    const failWith = (err: LakarError, rev: number, extraHint?: string): LakarError => {
      const editId = rememberFailed(session, { code, description });
      logExecute(session, { at: new Date().toISOString(), description: description ?? '', ok: false, code: err.code, rev });
      const repair = `perbaiki tanpa mengirim ulang kode: execute({editId:'${editId}', edits:[{find:'<potongan lama persis>', replace:'<pengganti>'}]})`;
      const hint = [err.hint, extraHint ?? repair].filter(Boolean).join('; ');
      return new LakarError(err.code, err.message, { hint, retryable: err.retryable, editId });
    };

    // 2. Validasi description.
    const problem = descriptionProblem(description);
    if (problem) {
      throw failWith(new LakarError('SCHEMA_INVALID', problem, { hint: DESCRIPTION_EXAMPLE }), docs.get(slug)!.rev, 'kirim ulang tanpa kode: execute({editId, description})');
    }
    const label = description!.trim();

    // 3. Pre-impor foto literal `photo('<ref>')` (AD-7/AD-10): jaringan hanya di sini, di luar kunci dokumen.
    const refs = photoRefsInCode(code);
    if (refs.length) {
      try {
        await photos.importRefs(refs, { docId: docs.get(slug)!.id });
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, docs.get(slug)!.rev);
        throw e;
      }
    }

    // 4. Transaksi + snippet → commit → simpan → keep.
    const data = await docLocks.run(slug, async () => {
      // Rename/archive/delete yang antre lebih dulu di kunci ini bisa melepas slug dari sesi: sama dengan cek awal.
      const doc = docs.get(slug);
      if (!doc) throw new LakarError('NO_ACTIVE_DOC', 'sesi ini belum punya dokumen aktif', { hint: NO_ACTIVE_DOC_HINT });
      // Halaman aktif sesi (story 9.2): target add(null)/children(null)/place; halaman terhapus → NOT_FOUND + dibersihkan.
      const activePageId = doc.pages[activePageIndex(session, doc)]!.id;
      // Board `height:'hug'`: tinggi terukur rev ini untuk `place`/`measuredHeight` (render hanya bila belum tercatat).
      const boardHeights = await hugs.ensure(render, resolveDocument(doc));
      let committed;
      try {
        // AD-4: error tak tertangkap di snippet → lempar di dalam body → rollback penuh oleh `transact`.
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
      // Tanpa op sukses (snippet baca-saja): tidak ada revisi baru, file dan riwayat tidak disentuh, tanpa check.
      if (committed.entry !== null) {
        // AD-8: render board tersentuh pada salinan kerja + check sekali, LALU commit. Temuan tidak
        // menolak commit; error render (dokumen tidak bisa dirender) → rollback (belum ditulis).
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
        // AD-8: execute memuat error dan warning; temuan info (nama layer, jumlah konvensi) hanya di layout_check.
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
          // Klien dan harness sesi ikut dicatat (opsional) supaya History dan "Last agent" Dashboard tetap terbaca
          // setelah restart.
          await store.commit(slug, committed.doc, { ...committed.entry, ...authorOf(session) });
          docs.set(slug, committed.doc);
          // Hook tulis agen tunggal: langkah undo (spec-agent-undo) + dasar visual_diff (spec-agent-visual-diff).
          agentSteps.onAgentWrite(session, committed.doc.id, doc.rev, committed.doc.rev, committed.inverse, label);
          checks.record(committed.doc.id, doc.rev, committed.doc.rev, ran.boards);
          hugs.record(after, ran.measures, doc.rev);
          result = { docId: committed.doc.id, rev: committed.doc.rev, created: committed.created };
        }
      }
      // dryRun (story 9.5): transaksi dan check sudah dihitung pada salinan; diff dikembalikan tanpa commit,
      // tanpa riwayat/snapshot, tanpa langkah undo, dan tanpa menulis session.keep.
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
    parse(AnimationPresetsBody, req.body ?? {}, 'kirim {} (tanpa argumen)');
    return ok(reply, { presets: Object.values(ANIMATION_PRESETS) });
  });

  /** Commit ops animasi murni pada dokumen aktif (lokal atau room), lalu pancarkan event edit seperti route ops. */
  const commitViewerOps = async (session: { id: string }, slug: string, ops: import('@lakar/schema').DocOp[], description: string) => {
    const room = rooms.get(slug);
    if (room) {
      const r = await room.client.commitOps(ops as never, description);
      return { doc: r.doc, inverse: r.inverse, created: r.created, refs: r.refs };
    }
    const data = await docLocks.run(slug, async () => {
      const current = docOf(slug) ?? (await store.read(slug));
      if (!current) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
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
      throw new LakarError('SCHEMA_INVALID', 'kirim boardId ATAU nodeId, bukan keduanya', { hint: SCREENSHOT_HINT });
    }
    // AD-6/AD-16: render hanya menerima dokumen ter-resolve; token diselesaikan di daemon.
    const doc = resolveDocument(docOf(slug)!);
    // scale 2 = zoom review (piksel 2× bounds); default 1 = perilaku lama.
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
        ? notFound(`board ${boardId} tidak ada di dokumen ${slug}`, 'pakai ID board dari created[] execute')
        : notFound(`dokumen ${slug} belum punya board`, 'buat board dulu lewat execute: add(null,{type:"board",...})');
    }
    // AD-9: ikon yang tidak dikenal katalog (mis. dokumen lama di disk) → ICON_UNKNOWN + 3 saran sebelum render.
    assertIcons(doc, board);
    const png = await render.screenshot(doc, board.id, scaleOpt);
    // Board hug: tinggi = hasil render (PNG skala 1 = px CSS).
    const dims = body?.scale === 2 || typeof board.height !== 'number' ? readPngSize(png) : { width: board.width, height: board.height };
    return ok(reply, { boardId: board.id, ...dims, mimeType: 'image/png', png: Buffer.from(png).toString('base64'), ...placeholderNote(board) });
  });

  // Daftar board dokumen aktif (AD-11 `list_boards`).
  app.post('/boards', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    parse(BoardsBody, req.body ?? undefined, 'kirim {} (tanpa argumen)');
    const stored = docOf(slug)!;
    const resolved = resolveDocument(stored);
    // Board hug: `height` = tinggi terukur (angka, seperti board fixed) + `heightMode:'hug'`; gagal render → 0.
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
        // v19 aditif: provenance breakpoint untuk agen/viewer (map override ikut apa adanya).
        ...(b.breakpoint ? { breakpoint: b.breakpoint } : {}),
        wip: b.name.startsWith(WIP_PREFIX),
        childCount: b.children.length,
      })),
    );
    return ok(reply, { docId: stored.id, slug, rev: stored.rev, boards, ...freeNodesField(resolved) });
  });

  // Inspect node/board (AD-11): properti tersimpan (token apa adanya) + bounds terukur + anak sampai depth.
  app.post('/inspect', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(InspectBody, req.body, `kirim {id, depth?} (depth 0–${INSPECT_DEPTH_MAX}, default ${INSPECT_DEPTH_DEFAULT})`);
    const stored = docOf(slug)!;
    const resolved = resolveDocument(stored);
    const hit = locateNode(stored, body.id);
    // Akar halaman: board, atau node bebas (v20; dirender sendiri, dibungkus board semu untuk penelusur glyph).
    const rRoot = hit ? resolved.pages.flatMap((p) => p.children).find((r) => r.id === hit.board.id) : undefined;
    const rBoard = rRoot ? boardLike(rRoot) : undefined;
    if (!hit || !rBoard) throw nodeNotFound(body.id, slug);
    assertIcons(resolved, rBoard);
    // allowGlyphs (AD-8): teks dengan emoji/glyph ikon tetap terukur; temuannya milik layout_check.
    const measure = await render.measure(resolved, rBoard.id, { allowGlyphs: glyphScan(rBoard).allowGlyphs });
    hugs.record(resolved, new Map([[rBoard.id, measure]]));
    const fit = inspectFit(hit.node, boundsMap(rBoard.id, measure), body.depth ?? INSPECT_DEPTH_DEFAULT, undefined, openCommentCounts(stored));
    return ok(reply, { docId: stored.id, rev: stored.rev, boardId: rBoard.id, node: fit.node, ...(fit.truncated ? { truncated: true, depth: fit.depth } : {}) });
  });

  // Export PNG ke disk (AD-11 `export`): `<dataDir>/exports/<slug>/<id>-r<rev>@<scale>x.png`, tulis atomik.
  app.post('/export', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ExportBody, req.body ?? undefined, 'kirim {id?, scale?}: id board/node (default board pertama), scale 1 atau 2 (default 1), time ms opsional untuk poster animasi');
    const stored = docOf(slug)!;
    const doc = resolveDocument(stored);
    const id = body?.id ?? firstBoardId(doc);
    if (!id) throw notFound(`dokumen ${slug} belum punya board`, 'buat board dulu lewat execute');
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
      throw new LakarError('SCHEMA_INVALID', 'kombinasi type/format video tidak valid', { hint: 'gambar: format png tanpa durationSeconds/fps; video: type video atau format mp4/webm' });
    }
    const nodeOpts = hit.node.id !== hit.board.id ? { nodeId: hit.node.id } : {};
    let data: Uint8Array;
    let width: number;
    let height: number;
    let ext = 'png';
    let videoMeta: Record<string, number | string> = {};
    if (wantsVideo) {
      if (!render.video) throw new LakarError('EXPORT_FAILED', 'renderer tidak mendukung export video', { hint: 'gunakan daemon dengan renderer Chromium WebCodecs', retryable: false });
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
      throw new LakarError('EXPORT_FAILED', `gagal menulis ${path}: ${errorMessage(e)}`, {
        hint: `periksa izin dan ruang disk ${join(config.dataDir, 'exports')}; coba lagi`,
        retryable: true,
      });
    }
    return ok(reply, { path, id, name: hit.node.name, rev: stored.rev, scale, width, height, bytes: data.byteLength, ...videoMeta, ...placeholderNote(hit.node) });
  });

  // Skill (AD-11 `read_skill`): tanpa name → daftar; nama di luar daftar / file belum ada → NOT_FOUND.
  app.post('/skills/read', async (req, reply) => {
    sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(SkillBody, req.body ?? undefined, `kirim {name?}; name salah satu: ${SKILL_NAMES.join(', ')}`);
    const skills = listSkills(skillsDir);
    if (body?.name === undefined) return ok(reply, { skills });
    const content = await readSkill(body.name, skillsDir);
    if (content === undefined) {
      const available = skills.filter((x) => x.available).map((x) => x.name);
      const retired = Object.hasOwn(RETIRED_SKILLS, body.name) ? `: ${RETIRED_SKILLS[body.name]}` : '';
      throw notFound(
        `skill ${JSON.stringify(body.name)} tidak ada${retired}`,
        `skill dikenal: ${SKILL_NAMES.join(', ')}; tersedia: ${available.length ? available.join(', ') : '-'}`,
      );
    }
    return ok(reply, { name: body.name, content });
  });

  // Check penuh (AD-8) pada board dokumen aktif, termasuk temuan info. Dokumen immutable: dibaca tanpa kunci.
  app.post('/layout-check', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(LayoutCheckBody, req.body ?? undefined, 'kirim {boardId?} (tanpa boardId = semua board dokumen aktif)');
    const stored = docOf(slug)!;
    const doc = resolveDocument(stored);
    let boardIds: string[];
    if (body?.boardId !== undefined) {
      if (!findBoard(doc, body.boardId)) {
        throw notFound(
          `board ${body.boardId} tidak ada di dokumen ${slug}`,
          'pakai ID board dari created[] execute, atau panggil layout_check tanpa boardId untuk semua board',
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

  // Pencarian ikon (AD-9): tanpa dokumen aktif, sesi wajib seperti endpoint lain.
  app.post('/icons/search', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const body = parse(IconSearchBody, req.body, ICON_SEARCH_HINT);
    // Ikon milik dokumen aktif (bila ada) didahulukan dari katalog.
    const results = searchIcons(icons, session.activeSlug ? docOf(session.activeSlug) : undefined, body);
    return ok(reply, { query: body.query, results });
  });

  // Pencarian foto stok: kandidat beratribusi + thumbnail pratinjau (base64). Pakai lewat photo('<ref>') di execute.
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

  // Impor gambar agen (spec-mcp-import-image): {path|dataBase64} raster → store aset → assetId untuk fill {type:'image'}.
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
      throw new LakarError('SCHEMA_INVALID', `gambar ${bytes.byteLength} byte melebihi batas ${IMAGE_MAX_BYTES}`, { hint: PHOTO_IMPORT_HINT });
    }
    const { sha, mime } = await writeAsset(config.dataDir, bytes).catch(() => {
      throw new LakarError('SCHEMA_INVALID', 'bukan gambar raster PNG/JPEG/WebP/GIF', { hint: 'hanya byte raster yang bisa jadi fill image; periksa isi file/data' });
    });
    const size = imageSize(bytes);
    return ok(reply, { assetId: sha, mime, bytes: bytes.byteLength, ...(size ? { width: size.width, height: size.height } : {}) });
  });

  // Halaman render untuk Chromium (dimuat oleh adaptor ChromiumRenderer).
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
    if (js === undefined) throw fileNotFound(`modul render ${req.params.file}`);
    return reply.type('text/javascript; charset=utf-8').send(js);
  });
  // Font lokal (AD-10): hanya file woff2 milik registry; path lain → 404.
  app.get<{ Params: { pkg: string; file: string } }>('/fonts/:pkg/:file', async (req, reply) => {
    const path = fonts.filePath(req.params.pkg, req.params.file);
    if (!path) throw fileNotFound(`font ${req.params.pkg}/${req.params.file}`);
    return reply.type('font/woff2').header('cache-control', 'public, max-age=31536000, immutable').send(await readFile(path));
  });

  // Viewer baca-saja (Viewer B slice 1): `/viewer/*` dan `/app/*`. Route lama tidak berubah.
  registerViewerRoutes(app, { docs, store, sessions, checks, distDir: config.viewerDir ?? VIEWER_DIST_DIR, serveStatic: !headless, ...(config.cloudWorkspace ? {} : { appFramePort: () => boundPort() }), rooms });
  // Opsi share bersama: route share dan revoke-on-delete file memakai kredensial/session cloud yang sama.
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
  // Komentar dari aplikasi (story 9.4): penulis pengguna + event `change` untuk jendela lain.
  registerViewerCommentRoutes(app, { docs, store, docLocks, activity, rooms, userName: accountName });
  registerAnalyzeRoutes(app, { docs, activeDoc, rooms });
  // Persepsi baca-saja (spec-perceptual-parity): computed-styles, find-nodes, tokens.
  registerPerceptionRoutes(app, { docs, activeDoc, rooms, render, assertIcons, hugs });
  registerOpsRoutes(app, { docs, store, docLocks, activity, icons, rooms });
  registerRoomRoutes(app, { rooms });
  registerFixCheckRoutes(app, { docs, store, docLocks, sessions, render, hugs, checks, agentSteps, icons, rooms });
  // Paste HTML (story 4): render terisolasi lewat renderer Chromium bila ada (renderer palsu tes → RENDER_FAILED).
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
  // write_html agen: parser inline-style murni (tanpa Chromium) → op core.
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
  // Prototype kode di canvas (spec-code-prototype): tulis lewat op core, potret di browser terisolasi.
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
  // Aplikasi berjalan di canvas (spec-app-preview): halaman wadah iframe + pemeriksaan alamat.
  registerAppPreviewRoutes(app, { port: boundPort });
  // Impor halaman dari URL (epic adopsi open-pencil story 8): fetch anti-SSRF + snapshotter yang sama dengan paste.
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
    // Dibangun bersama viewer (`packages/viewer/scripts/build-extension.mjs`).
    reader: () => readFile(join(config.viewerDir ?? VIEWER_DIST_DIR, 'page-capture.js'), 'utf8').catch(() => undefined),
    ...(pageFetch ? { page: pageFetch } : {}),
    ...(resourceFetch ? { resource: resourceFetch } : {}),
    ...(systemFonts ? { systemFonts } : {}),
  });
  registerAgentUndoRoutes(app, { docs, store, docLocks, sessions, steps: agentSteps, icons, rooms });
  registerSelectionRoutes(app, { docs, store, sessions, selections, focus, activity, render, assertIcons, rooms });
  registerRenderDepsRoutes(app, { fonts, icons });
  registerExportRoutes(app, { docs, store, render, icons, rooms, exportDeadlineMs: config.exportDeadlineMs });
  // Sign-in cloud (spec-cloud-auth story C): `/viewer/auth/*` — session.json dipakai panggilan cloud share.
  registerAuthRoutes(app, { store: cloudSession, onboarding, activity, port: boundPort });
  // Share-link snapshot v1 (spec-collab-cloud story 1): upload doc + PNG per board ke @lakar/api.
  registerShareRoutes(app, shareOpts);
  // Share kolaborasi live (tombol Share): file lokal → room @lakar/sync, link undangan edit/view.
  // Share memindahkan file ke room: salinan lokal diarsipkan (bisa dipulihkan dari Archive) supaya daftar tidak dobel.
  registerRoomShareRoutes(app, { docs, store, rooms, session: cloudSession, activity, dataDir: config.dataDir, onShared: files.moveToRoom });
  // Tim (spec-teams): proxy API tim sync server, buka file tim, pindahkan file lokal ke tim.
  registerTeamRoutes(app, { docs, store, rooms, session: cloudSession, activity, onShared: files.moveToRoom });
  registerVisualDiffRoutes(app, { docs, store, render, activeDoc, assertIcons, rooms });
  registerCodeExportRoutes(app, { docs, sessions, icons, rooms, bundle: { dataDir: config.dataDir, fonts } });
  registerConnectionRoutes(app, {
    host: connectHost(config.host),
    port: config.port,
    ...(config.mcpEntry ? { mcpEntry: config.mcpEntry } : {}),
    ...(config.mcpNode ? { mcpNode: config.mcpNode } : {}),
  });
  // Settings → Changelog (spec-changelog-screen): riwayat rilis GitHub per kanal, salinan terakhir di dataDir.
  registerChangelogRoutes(app, { service: changelog ?? new ChangelogService({ dataDir: config.dataDir }) });
  // Connections → "Install in an agent" (story 8.11): deteksi + pasang entri MCP `lakar` ke config harness.
  registerHarnessRoutes(app, {
    host: connectHost(config.host),
    port: config.port,
    ...(config.mcpEntry ? { mcpEntry: config.mcpEntry } : {}),
    ...(config.mcpNode ? { mcpNode: config.mcpNode } : {}),
    ...(harnessDeps ? { deps: harnessDeps } : {}),
  });

  // Pratinjau ikon untuk pemilih Icon… di viewer (aplikasi 4): glyph katalog sebagai SVG statis. Pencarian tetap lewat
  // `/icons/search`; route ini hanya menggambar hasilnya. Tag di luar daftar putih dilewati.
  app.get<{ Params: { lib: string; icon: string } }>('/viewer/icons/:lib/:icon', async (req, reply) => {
    const { lib, icon } = req.params;
    const glyph = (ICON_LIBS as readonly string[]).includes(lib) ? (icons.glyph(lib as (typeof ICON_LIBS)[number], icon) as IconGlyph | undefined) : undefined;
    if (!glyph) throw fileNotFound(`ikon ${lib}/${icon}`);
    return reply
      .type('image/svg+xml; charset=utf-8')
      .header('cache-control', 'public, max-age=86400')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .send(glyphSvg(glyph));
  });

  // Aset gambar (story 8): `<dataDir>/assets/<sha256>`, hanya raster dari magic bytes; lainnya → 404.
  // Aset jarak jauh (Unsplash): meta tanpa byte di `assets/`, disajikan dari cache render daemon (hotlink resmi saat
  // miss); cache dingin + jaringan gagal → placeholder berwarna foto (`no-store`, dicatat untuk respons screenshot/export).
  app.get<{ Params: { hash: string } }>('/assets/:hash', async (req, reply) => {
    const asset = await assetOf(req.params.hash);
    if (!asset) throw fileNotFound(`aset ${req.params.hash}`);
    return reply.type(asset.type).header('cache-control', asset.cache).send(asset.body);
  });

  // Gabung ulang room yang diingat (latar belakang; server tak terjangkau tidak menahan start).
  void rooms.restore();
  return { app, store, sessions, fonts, icons, photos, activity, rooms, cloudSession, onboarding, selections, focus, startedAt: startedAt.toISOString() };
}
