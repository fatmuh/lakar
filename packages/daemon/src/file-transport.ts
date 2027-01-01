// File transport for MCP `lakar --file <path>` (spec-collab-cloud story 2): a "one document daemon" —
// the same tool routes as lakard mapped straight to `DocStore` + `@lakar/core` transactions on one
// `.lakar.json`, with no HTTP session, render, network, or viewer. `open_doc` is a no-op that
// marks the file active (slug = file basename); the first tool call also opens the document automatically.
// Tools that need render (screenshot/export/layout_check/fix_check/paste/import_url/visual_diff),
// network (photo_search, `photo()` in execute), or the viewer (get_selection) → NOT_SUPPORTED error with a
// hint to run lakard. Writes always go through `DocStore.commit` (history + atomic write + sidecar snapshot).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { touchedRoots } from '@lakar/check';
import { assertIconRefs, parseAddIcons, prepareAddIcons, searchIcons } from './custom-icons.js';
import { rootIconRefs } from './free-nodes.js';
import { DocumentLocks, IdAllocator, applyOps, migrateDocument, parseDocument, transact } from '@lakar/core';
import { DEFAULT_MEMORY_BYTES, DEFAULT_TIMEOUT_MS, photoRefsInCode, runSnippet } from '@lakar/exec';
import { dtcgTokensJson, generateCode, parseDtcgTokens } from '@lakar/codegen';
import { IconCatalog } from '@lakar/icons';
import { FontRegistry } from './fonts.js';
import { writeFlutterBundle } from './flutter-bundle.js';
import { writeCodeFonts } from './font-files.js';
import { writeAsset } from './assets.js';
import type { IconCatalogPort } from '@lakar/ports';
import { parseCssVariables } from '@lakar/render';
import {
  ANIMATION_PRESETS,
  LAKAR_VERSION,
  type AnyNode,
  LakarError,
  SCHEMA_VERSION,
  SLUG_PATTERN,
  errorMessage,
  findRoot,
  resolveDocument,
  type ApiResult,
  type HistoryEntry,
  type IconGlyph,
  type LakarDocument,
  pageBoards,
} from '@lakar/schema';
import { freeNodesField } from './free-nodes.js';
import { RETIRED_SKILLS, SKILL_NAMES, SKILLS_DIR, listSkills, readSkill } from '@lakar/skills';
import { z } from 'zod';
import { CLUSTERS_HINT, ClustersBody, SCOPE_HINT, ScopeBody, analyzeClusters, analyzeColors, analyzeTypography, requireBoard } from './analyze.js';
import { CreateBody as PageCreateBody, SwitchBody, TREE_MAXNODES_DEFAULT, TreeBody, buildPageTree, pageSummary, resolvePageRef } from './agent-pages.js';
import { AgentSteps, BODY_HINT as STEPS_HINT, FIX_FORWARD, StepsBody, laterAuthor } from './agent-undo.js';
import { EXPORT_CODE_HINT, EXPORT_SVG_HINT, ExportCodeBody, ExportSvgBody, exportGlyphs, exportSvgNode, type CodeExportOptions } from './code-export.js';
import { slugify } from './files.js';
import {
  CreateBody as CommentCreateBody,
  DeleteBody,
  ListBody as CommentListBody,
  ReplyBody,
  ResolveBody,
  authorFor,
  filterThreads,
  mutateCreate,
  mutateDelete,
  mutateReply,
  mutateResolve,
  type Mutate,
} from './comments.js';
import { notFound } from './errors.js';
import { INSPECT_DEPTH_DEFAULT, WIP_PREFIX, inspectFit, locateNode, openCommentCounts } from './inspect.js';
import { defaultPageName } from './pages.js';
import { ANIMATION_DESCRIPTION, ANIMATION_HINT, AnimationBody, AnimationPresetsBody, KEYFRAMES_DESCRIPTION, KEYFRAMES_HINT, KeyframesBody, animationOps, keyframesOps } from './animation-ops.js';
import {
  BoardsBody,
  DESCRIPTION_EXAMPLE,
  EXECUTE_BODY_HINT,
  EMPTY_CHANGES,
  ExecuteBody,
  ICON_SEARCH_HINT,
  IconSearchBody,
  InspectBody,
  ListDocumentsBody,
  NOT_COMMITTED,
  OPEN_HINT,
  OpenBody,
  SkillBody,
  applyEdits,
  descriptionProblem,
  nodeChanges,
} from './server.js';
import { activePageIndex, authorOf, logExecute, noteWrite, recallFailed, rememberFailed, setActiveDoc, type Session } from './sessions.js';
import { DocStore } from './store.js';
import { parseWriteHtmlBody, prepareWriteHtml, writeHtmlResponseParts } from './write-html.js';

const DOC_SUFFIX = '.lakar.json';

/** CSS variables / DTCG import parser for `importCssVariables`/`importDtcgTokens` in execute (same as the daemon). */
const CSS_VARIABLES = { parse: parseCssVariables };
const DTCG = { parse: parseDtcgTokens };

/** Target of a write response: same as `targetOf` in server.ts (slug = name). */
const targetOf = (slug: string, doc: LakarDocument) => ({ slug, name: slug, boardIds: doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) });

/** Uniform hint for features that only exist in lakard (render, network, viewer selection). */
const NEED_DAEMON_HINT = 'this tool needs lakard (render/network/viewer); run `lakard` and use MCP without --file';

const notSupported = (what: string) => new LakarError('NOT_SUPPORTED', `${what} cannot run in file mode (lakar --file)`, { hint: NEED_DAEMON_HINT });

/** Routes supported in file mode. The rest → NOT_SUPPORTED (all other routes do need lakard). */
export type FileTransportOptions = {
  /** Client name for history entries and comment author (default `lakar-mcp`, same as `CLIENT_NAME`). */
  client?: string;
  /** Icon catalog (default `IconCatalog.load()` on first use). */
  icons?: IconCatalogPort<string, IconGlyph>;
  /** Skill file directory for `/skills/read` (default `SKILLS_DIR`). */
  skillsDir?: string;
  /** Execute snippet time limit (default exec `DEFAULT_TIMEOUT_MS`). */
  execTimeoutMs?: number;
  /** Execute snippet memory limit (default exec `DEFAULT_MEMORY_BYTES`). */
  execMemoryBytes?: number;
};

/**
 * File transport backend: `call(path, body)` + `status()` with the same `ApiResult` shape as
 * `DaemonClient`. The constructor validates the file synchronously — missing file / broken JSON / unknown schema
 * → `Error` with a clear message (start failure).
 */
export class FileTransport {
  /** Absolute path of the edited `.lakar.json` file. */
  readonly file: string;
  /** Document slug = basename without `.lakar.json`, sanitized (`slugify`) so it is always valid. */
  readonly slug: string;
  readonly #store: DocStore;
  #cached: LakarDocument | undefined;
  /** File mtime at the last read/write — basis for detecting writes by another process before a commit. */
  #mtimeMs: number | undefined;
  readonly #locks = new DocumentLocks();
  readonly #session: Session;
  readonly #steps = new AgentSteps();
  readonly #skillsDir: string;
  readonly #execTimeoutMs: number;
  readonly #execMemoryBytes: number;
  readonly #iconsOpt: IconCatalogPort<string, IconGlyph> | undefined;
  #icons: IconCatalogPort<string, IconGlyph> | undefined;
  /** Agent harness name provider (set by `setAgent` after MCP initialize). */
  #agentFn: (() => string | undefined) | undefined;
  readonly #startedAt = new Date();
  /** Font registry (loaded on the first flutter export_code). */
  #fonts: FontRegistry | undefined;

  constructor(file: string, options: FileTransportOptions = {}) {
    this.file = resolve(file);
    const base = basename(this.file);
    if (!base.endsWith(DOC_SUFFIX)) {
      throw new Error(`file transport: --file must point to a ${DOC_SUFFIX} file, not ${JSON.stringify(base)}`);
    }
    // Slug = sanitized basename (`My Design.lakar.json` → `my-design`); the file on disk keeps its name.
    this.slug = slugify(base.slice(0, -DOC_SUFFIX.length));
    if (!SLUG_PATTERN.test(this.slug)) {
      throw new Error(`file transport: file name ${JSON.stringify(base)} does not produce a valid slug (letters/digits/hyphens) — rename the file`);
    }
    const dir = dirname(this.file);
    this.#store = new DocStore(dir, { docsDir: dir, docFile: base });
    this.#skillsDir = options.skillsDir ?? SKILLS_DIR;
    this.#execTimeoutMs = options.execTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#execMemoryBytes = options.execMemoryBytes ?? DEFAULT_MEMORY_BYTES;
    this.#iconsOpt = options.icons;
    this.#session = {
      id: randomUUID(),
      createdAt: this.#startedAt.toISOString(),
      executes: 0,
      keep: {},
      failed: new Map(),
      log: [],
      client: options.client ?? 'lakar-mcp',
    };
    // Early synchronous validation (same messages as DocStore.read): missing file/broken JSON/broken schema → start failure.
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (e) {
      throw new Error(`file transport: cannot read ${this.file}: ${errorMessage(e)}`);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error(`file transport: file ${base} is not valid JSON: ${errorMessage(e)}`);
    }
    try {
      parseDocument(migrateDocument(json));
    } catch (e) {
      if (e instanceof LakarError && e.code === 'VERSION_MISMATCH') {
        throw new Error(`file transport: ${base}: ${e.message}${e.hint ? ` (${e.hint})` : ''}`);
      }
      throw new Error(`file transport: file ${base} is broken: ${errorMessage(e)}`);
    }
  }

  /** Connect the agent harness name (already sanitized by the caller) — used by comment author + history `agent` field. */
  setAgent(provider: () => string | undefined): void {
    this.#agentFn = provider;
  }

  /** Document from the in-memory copy; loaded from disk once (history reconciliation + migration write-back via DocStore.read). */
  async #doc(): Promise<LakarDocument> {
    if (this.#cached === undefined) {
      const doc = await this.#store.read(this.slug);
      if (!doc) throw this.#fileGone();
      this.#cached = doc;
      this.#mtimeMs = await this.#fileMtime();
    }
    return this.#cached;
  }

  /** Missing file error (one form for every read/stat point). */
  #fileGone(): LakarError {
    return notFound(`file ${basename(this.file)} no longer exists`, `recreate ${this.file}, or restart lakar --file`);
  }

  /** Document file mtime (ms); ENOENT → `undefined` (file deleted after loading). */
  async #fileMtime(): Promise<number | undefined> {
    try {
      return (await stat(this.file)).mtimeMs;
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
      throw e;
    }
  }

  /**
   * Cross-process write gate — called INSIDE the `#locks` lock before every commit:
   * mtime changed since the last read/write → re-read from disk; disk rev differs from the cache →
   * CONFLICT (an external edit is not overwritten); same rev → cache refreshed (a file can be rewritten
   * at the same rev) and continue. Not full locking — it only narrows the race window.
   */
  async #guardExternal(): Promise<LakarDocument> {
    const cached = await this.#doc();
    const before = await this.#fileMtime();
    if (before === undefined) throw this.#fileGone();
    if (before === this.#mtimeMs) return cached;
    const onDisk = await this.#store.read(this.slug);
    if (!onDisk) throw this.#fileGone();
    // The new mtime is recorded ONLY after passing — CONFLICT must repeat on the next call,
    // not be marked "seen" and then overwrite the external edit.
    if (onDisk.rev !== cached.rev) {
      throw new LakarError('CONFLICT', `file ${basename(this.file)} changed outside this process (disk rev ${onDisk.rev}, this session rev ${cached.rev})`, {
        hint: 'restart lakar --file to load the external changes, then repeat this session\'s changes; external edits are not overwritten',
        retryable: false,
      });
    }
    this.#mtimeMs = await this.#fileMtime();
    this.#cached = onDisk;
    return onDisk;
  }

  /** Commit through DocStore then record the new mtime — our own write must not read as a conflict. */
  async #write(slug: string, doc: LakarDocument, entry: HistoryEntry): Promise<void> {
    await this.#store.commit(slug, doc, entry);
    this.#mtimeMs = await this.#fileMtime();
  }

  /** File mode: exactly one document — active automatically on first use (automatic open_doc). */
  #active(): string {
    if (this.#session.activeSlug !== this.slug) setActiveDoc(this.#session, this.slug);
    return this.slug;
  }

  /** Lazy icon catalog (first use). */
  #iconCatalog(): IconCatalogPort<string, IconGlyph> {
    return (this.#icons ??= this.#iconsOpt ?? IconCatalog.load());
  }

  /** History author fields on behalf of the session (agent updated in `call`). */
  #author(): { client?: string; agent?: string } {
    return authorOf(this.#session);
  }

  /** Transport status (daemon `/status` shape + file field). */
  async status<T>(): Promise<ApiResult<T>> {
    const doc = this.#cached;
    const s = this.#session;
    return {
      ok: true,
      data: {
        version: LAKAR_VERSION,
        schemaVersion: SCHEMA_VERSION,
        node: process.version,
        pid: process.pid,
        startedAt: this.#startedAt.toISOString(),
        uptimeSec: Math.floor((Date.now() - this.#startedAt.getTime()) / 1000),
        transport: 'file',
        file: this.file,
        slug: this.slug,
        ...(doc ? { rev: doc.rev } : {}),
        hint: "file mode without a renderer: height:'hug' boards are not measured (height 0) and place(w,'hug')/place({near}) can stack boards — set x/y explicitly or run lakard",
        sessions: {
          count: 1,
          active: [
            {
              id: s.id.slice(0, 8),
              ...(s.activeSlug ? { activeSlug: s.activeSlug } : {}),
              createdAt: s.createdAt,
              executes: s.executes,
            },
          ],
        },
      } as T,
    };
  }

  /**
   * Call a tool route in `ApiResult` form (same as `DaemonClient.call`): LakarError →
   * `{ok:false,error}` with the same code; unexpected errors → EXEC_ERROR.
   */
  async call<T>(path: string, body: unknown): Promise<ApiResult<T>> {
    // The agent name is only available after MCP initialize — refreshed on every call.
    const agent = this.#agentFn?.();
    if (agent) this.#session.agent = agent;
    try {
      const data = await this.#dispatch(path, body ?? {});
      return { ok: true, data: data as T };
    } catch (e) {
      if (e instanceof LakarError) return { ok: false, error: e.toBody() };
      return {
        ok: false,
        error: { code: 'EXEC_ERROR', message: `internal file transport error: ${errorMessage(e)}`, hint: 'try again; check the lakar log', retryable: true },
      };
    }
  }

  async #dispatch(path: string, body: unknown): Promise<unknown> {
    switch (path) {
      case '/sessions':
        return { sessionId: this.#session.id, version: LAKAR_VERSION, schemaVersion: SCHEMA_VERSION };
      case '/docs/open':
        return this.#openDoc(body);
      case '/viewer/documents':
        return this.#documents(body);
      case '/boards':
        return this.#boards(body);
      case '/inspect':
        return this.#inspect(body);
      case '/pages':
        return this.#pages(body);
      case '/pages/switch':
        return this.#switchPage(body);
      case '/pages/create':
        return this.#createPage(body);
      case '/pages/tree':
        return this.#pageTree(body);
      case '/comments':
        return this.#comments(body);
      case '/comments/create':
        return this.#commentCreate(body);
      case '/comments/reply':
        return this.#commentReply(body);
      case '/comments/resolve':
        return this.#commentResolve(body);
      case '/comments/delete':
        return this.#commentDelete(body);
      case '/analyze/colors':
        return this.#analyze(body, ScopeBody, SCOPE_HINT, (doc, b) => analyzeColors(doc, b.boardId));
      case '/analyze/typography':
        return this.#analyze(body, ScopeBody, SCOPE_HINT, (doc, b) => analyzeTypography(doc, b.boardId));
      case '/analyze/clusters':
        return this.#analyze(body, ClustersBody, CLUSTERS_HINT, (doc, b) => analyzeClusters(doc, b.boardId, b.min ?? 3));
      case '/execute':
        return this.#execute(body);
      case '/icons/search':
        return this.#iconSearch(body);
      case '/skills/read':
        return this.#skillRead(body);
      case '/viewer/animation-presets':
        return this.#animationPresets(body);
      case '/viewer/icons/add':
        return this.#addIcons(body);
      case '/viewer/keyframes':
        return this.#keyframes(body);
      case '/viewer/animation':
        return this.#animation(body);
      case '/viewer/export-code':
        return this.#exportCode(body);
      case '/viewer/export-svg':
        return this.#exportSvg(body);
      case '/viewer/undo':
        return this.#undoRedo('undo', body);
      case '/viewer/redo':
        return this.#undoRedo('redo', body);
      case '/viewer/write-html':
        return this.#writeHtml(body);
      default:
        throw notSupported(`route ${path}`);
    }
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  /** open_doc: marks the file as the session's active document (other slug → NOT_FOUND; a file is never created here). */
  async #openDoc(rawBody: unknown): Promise<unknown> {
    const body = this.#parse(OpenBody, rawBody, OPEN_HINT);
    if (body.slug !== undefined) {
      if (!SLUG_PATTERN.test(body.slug)) {
        throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(body.slug)}`, {
          hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
        });
      }
      if (body.slug !== this.slug) {
        throw notFound(
          `document ${body.slug} does not exist in file mode`,
          `file mode is locked to ${this.file} — use slug ${JSON.stringify(this.slug)}, or run MCP without --file through lakard for other documents`,
        );
      }
    }
    const slug = this.#active();
    const doc = await this.#doc();
    return {
      docId: doc.id,
      slug,
      rev: doc.rev,
      created: false,
      source: body.slug !== undefined ? 'slug' : 'file',
      target: targetOf(slug, doc),
      viewerOpen: false,
      hint: "file mode: no Lakar app is connected — for a live preview open this file in the Lakar app (or run lakard). Without a renderer, height:'hug' boards are not measured (height 0) and place(w,'hug')/place({near}) can stack boards — set x/y explicitly",
    };
  }

  /** list_documents: a single-entry list — this file. */
  async #documents(rawBody: unknown): Promise<unknown> {
    this.#parse(ListDocumentsBody, rawBody ?? undefined, 'send {} (no arguments)');
    const slug = this.#active();
    const doc = await this.#doc();
    const mtime = await this.#fileMtime();
    if (mtime === undefined) throw this.#fileGone();
    const documents = [
      { slug, name: slug, rev: doc.rev, updatedAt: new Date(mtime).toISOString(), open: false, focused: false, active: true as const },
    ];
    return { documents, focused: null, active: slug };
  }

  /** list_boards: like the daemon but without render — `height:'hug'` boards are not measured → height 0. */
  async #boards(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    this.#parse(BoardsBody, rawBody ?? undefined, 'send {} (no arguments)');
    const stored = await this.#doc();
    const resolved = resolveDocument(stored);
    const boards = resolved.pages.flatMap((p) =>
      pageBoards(p).map((b) => ({
        id: b.id,
        name: b.name,
        page: p.name,
        screen: b.screen,
        x: b.x,
        y: b.y,
        width: b.width,
        // Hug board: measuring the height needs render — in file mode it is always unmeasured (0 + heightMode).
        height: typeof b.height === 'number' ? b.height : 0,
        ...(b.height === 'hug' ? { heightMode: 'hug' as const } : {}),
        ...(b.expectedSize ? { expectedSize: b.expectedSize } : {}),
        wip: b.name.startsWith(WIP_PREFIX),
        childCount: b.children.length,
      })),
    );
    return { docId: stored.id, slug, rev: stored.rev, boards, ...freeNodesField(resolved) };
  }

  /** inspect: stored properties + children down to depth — without `bounds` (needs render). */
  async #inspect(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(InspectBody, rawBody, `send {id, depth?} (depth 0–6, default ${INSPECT_DEPTH_DEFAULT})`);
    const stored = await this.#doc();
    const hit = locateNode(stored, body.id);
    // Daemon parity: the owning page root must exist (board or v20 free node); otherwise → the same NOT_FOUND.
    if (!hit || !findRoot(resolveDocument(stored), hit.board.id)) {
      throw notFound(`node ${body.id} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');
    }
    // Bounds need render — file mode sends the tree as is (without `bounds`).
    const fit = inspectFit(hit.node, new Map(), body.depth ?? INSPECT_DEPTH_DEFAULT, undefined, openCommentCounts(stored));
    return { docId: stored.id, rev: stored.rev, boardId: hit.board.id, node: fit.node, ...(fit.truncated ? { truncated: true, depth: fit.depth } : {}) };
  }

  // -------------------------------------------------------------------------
  // Pages (parity with agent-pages.ts; no activity events — there is no viewer)
  // -------------------------------------------------------------------------

  async #pages(rawBody: unknown): Promise<unknown> {
    this.#active();
    this.#parse(z.object({}).strict(), rawBody, 'send {} (no arguments)');
    const doc = await this.#doc();
    const i = activePageIndex(this.#session, doc);
    return { docId: doc.id, rev: doc.rev, pages: doc.pages.map(pageSummary), active: pageSummary(doc.pages[i]!, i) };
  }

  async #switchPage(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(SwitchBody, rawBody, 'send {page} (page name or id from list_pages)');
    const doc = await this.#doc();
    const { page, index } = resolvePageRef(doc, body.page.trim(), slug);
    const previousId = doc.pages[activePageIndex(this.#session, doc)]!.id;
    this.#session.activePage = page.id;
    return { docId: doc.id, rev: doc.rev, page: pageSummary(page, index), previous: { id: previousId } };
  }

  async #createPage(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(PageCreateBody, rawBody, 'send {name?} (1–100 characters; omit for "Page N")');
    const data = await this.#locks.run(slug, async () => {
      const doc = await this.#guardExternal();
      const name = body.name ?? defaultPageName(doc.pages);
      const next = structuredClone(doc);
      const pageId = IdAllocator.forDocument(next).next();
      next.pages.push({ id: pageId, name, children: [] });
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = {
        rev: committed.rev,
        sessionId: this.#session.id,
        ...this.#author(),
        description: `Added page ${JSON.stringify(name)}`,
        opsSummary: 'pages',
        at: new Date().toISOString(),
      };
      await this.#write(slug, committed, entry);
      this.#cached = committed;
      noteWrite(this.#session, committed.id, doc.rev);
      return { slug, rev: committed.rev, page: { id: pageId, name, index: committed.pages.length - 1, boards: 0 } };
    });
    this.#session.activePage = data.page.id;
    return data;
  }

  async #pageTree(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(TreeBody, rawBody, `send {page?, depth?} (page = page name/id; depth 0–6, default ${INSPECT_DEPTH_DEFAULT})`);
    const doc = await this.#doc();
    const resolved = resolveDocument(doc);
    const { page, index } =
      body.page !== undefined
        ? resolvePageRef(resolved, body.page.trim(), slug)
        : (() => {
            const i = activePageIndex(this.#session, resolved);
            return { page: resolved.pages[i]!, index: i };
          })();
    const depth = body.depth ?? INSPECT_DEPTH_DEFAULT;
    const maxNodes = body.maxNodes ?? TREE_MAXNODES_DEFAULT;
    const format = body.format ?? 'json';
    const tree = buildPageTree({ stored: doc, page: page as unknown as { id: string; name: string; children: readonly AnyNode[] }, depth, format, maxNodes, comments: openCommentCounts(doc) });
    return {
      docId: doc.id,
      rev: doc.rev,
      page: pageSummary(page, index),
      children: tree.children,
      stats: tree.stats,
      ...(tree.outline !== undefined ? { outline: tree.outline } : {}),
      ...(tree.truncated ? { truncated: true, depth, truncatedReasons: tree.truncatedReasons } : {}),
    };
  }

  // -------------------------------------------------------------------------
  // Comments (parity with comments.ts)
  // -------------------------------------------------------------------------

  /** Commit with the comment route's `run` pattern: lock → external gate → clone → mutate → rev+1 + history → memory → noteWrite. */
  async #commit<T>(mutate: Mutate<T>): Promise<{ slug: string; rev: number } & T> {
    const slug = this.slug;
    return this.#locks.run(slug, async () => {
      const doc = await this.#guardExternal();
      const next = structuredClone(doc);
      const { changed, description, extra } = mutate(next);
      if (!changed) return { slug, rev: doc.rev, ...extra };
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = {
        rev: committed.rev,
        sessionId: this.#session.id,
        ...this.#author(),
        description,
        opsSummary: 'comments',
        at: new Date().toISOString(),
      };
      await this.#write(slug, committed, entry);
      this.#cached = committed;
      noteWrite(this.#session, committed.id, doc.rev);
      return { slug, rev: committed.rev, ...extra };
    });
  }

  async #comments(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(CommentListBody, rawBody, 'send {status?, pageId?, kind?} (all optional)');
    const doc = await this.#doc();
    const open = (doc.comments ?? []).filter((t) => t.status === 'open').length;
    return { docId: doc.id, slug, rev: doc.rev, total: (doc.comments ?? []).length, open, threads: filterThreads(doc, body) };
  }

  async #commentCreate(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(CommentCreateBody, rawBody, 'send {text, nodeId} (pin on a layer) or {text, x, y, pageId?} (free point)');
    return this.#commit(mutateCreate(slug, body, authorFor(this.#session), (doc) => activePageIndex(this.#session, doc)));
  }

  async #commentReply(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(ReplyBody, rawBody, 'send {threadId, text}');
    return this.#commit(mutateReply(slug, body, authorFor(this.#session)));
  }

  async #commentResolve(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(ResolveBody, rawBody, 'send {threadId, resolved?} (default true)');
    return this.#commit(mutateResolve(slug, body.threadId, body.resolved ?? true));
  }

  async #commentDelete(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(DeleteBody, rawBody, 'send {threadId}');
    return this.#commit(mutateDelete(slug, body.threadId));
  }

  // -------------------------------------------------------------------------
  // Design audit (parity with analyze.ts; read-only on the stored document)
  // -------------------------------------------------------------------------

  async #analyze<B extends { boardId?: string }>(rawBody: unknown, schema: z.ZodType<B>, hint: string, run: (doc: LakarDocument, body: B) => Record<string, unknown>): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(schema, rawBody, hint);
    const doc = await this.#doc();
    requireBoard(doc, body.boardId, slug);
    return { docId: doc.id, slug, rev: doc.rev, ...run(doc, body) };
  }

  // -------------------------------------------------------------------------
  // Execute (parity with the /execute route; no render check — touched boards only get icon validation)
  // -------------------------------------------------------------------------

  async #execute(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const session = this.#session;
    const body = this.#parse(ExecuteBody, rawBody, EXECUTE_BODY_HINT);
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

    // 1. Resolve the code (editId → failed snippet + edits in order).
    let code: string;
    let description: string | undefined;
    if (body.editId !== undefined) {
      const prev = recallFailed(session, body.editId);
      if (!prev) {
        throw notFound(
          `editId ${body.editId} is unknown in this session`,
          'editId only works in the same session and is lost when the process stops; resend the full snippet: execute({code, description})',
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
    const docNow = await this.#doc();
    const problem = descriptionProblem(description);
    if (problem) {
      throw failWith(new LakarError('SCHEMA_INVALID', problem, { hint: DESCRIPTION_EXAMPLE }), docNow.rev, 'resend without the code: execute({editId, description})');
    }
    const label = description!.trim();

    // 3. `photo('<ref>')` needs the daemon's stock photo service (network + cache) — not available in file mode.
    const refs = photoRefsInCode(code);
    if (refs.length) {
      throw failWith(
        new LakarError('NOT_SUPPORTED', `photo() needs the stock photo import, which only runs in lakard (ref: ${refs.join(', ')})`, {
          hint: 'run this execute through lakard (MCP without --file), or replace photo() with a color block/local assetId',
        }),
        docNow.rev,
      );
    }

    // 4. Transaction + snippet → commit → save → keep (no render check — file mode has no renderer).
    return this.#locks.run(slug, async () => {
      const doc = await this.#guardExternal();
      const activePageId = doc.pages[activePageIndex(session, doc)]!.id;
      let committed;
      try {
        committed = await transact(doc, { sessionId: session.id, description: label }, async (tx) => {
          const run = await runSnippet(code, tx, {
            timeoutMs: this.#execTimeoutMs,
            memoryBytes: this.#execMemoryBytes,
            keep: session.keep,
            icons: this.#iconCatalog(),
            cssVariables: CSS_VARIABLES,
            dtcg: DTCG,
            activePageId,
          });
          if (!run.ok) throw run.error;
          return run;
        });
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, doc.rev);
        throw e;
      }
      const run = committed.value;
      // No successful op (read-only snippet): no new revision, file and history untouched.
      if (committed.entry === null) {
        if (body.dryRun === true) {
          return {
            docId: doc.id,
            slug,
            rev: doc.rev,
            dryRun: true,
            changes: EMPTY_CHANGES,
            created: committed.created,
            target: targetOf(slug, doc),
            ...(run.value !== undefined ? { value: run.value } : {}),
            ...(run.valueTruncated ? { valueTruncated: true } : {}),
            ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
          };
        }
        session.keep = run.keep;
        return {
          docId: doc.id,
          rev: doc.rev,
          created: committed.created,
          target: targetOf(slug, doc),
          ...(run.value !== undefined ? { value: run.value } : {}),
          ...(run.valueTruncated ? { valueTruncated: true } : {}),
          ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
        };
      }
      // Pre-commit gate without render: icons on touched boards must be known to the catalog (same as the daemon).
      const before = resolveDocument(doc);
      const after = resolveDocument(committed.doc);
      const touched = touchedRoots(before, after);
      try {
        for (const id of touched) assertIconRefs(this.#iconCatalog(), after, rootIconRefs(after, id));
      } catch (e) {
        if (e instanceof LakarError) {
          throw failWith(new LakarError(e.code, e.message, { hint: [e.hint, NOT_COMMITTED].filter(Boolean).join('; '), retryable: e.retryable }), doc.rev);
        }
        throw e;
      }
      if (body.dryRun === true) {
        return {
          docId: doc.id,
          slug,
          rev: doc.rev,
          dryRun: true,
          changes: nodeChanges(doc, committed.doc),
          created: committed.created,
          target: targetOf(slug, doc),
          ...(run.value !== undefined ? { value: run.value } : {}),
          ...(run.valueTruncated ? { valueTruncated: true } : {}),
          ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
        };
      }
      await this.#write(slug, committed.doc, { ...committed.entry, ...this.#author() });
      this.#cached = committed.doc;
      // Single agent write hook: undo step + visual_diff baseline (same as the daemon routes).
      this.#steps.onAgentWrite(session, committed.doc.id, doc.rev, committed.doc.rev, committed.inverse, label);
      session.keep = run.keep;
      logExecute(session, { at: new Date().toISOString(), description: label, ok: true, rev: committed.doc.rev });
      return {
        docId: committed.doc.id,
        rev: committed.doc.rev,
        created: committed.created,
        target: targetOf(slug, committed.doc),
        ...(run.value !== undefined ? { value: run.value } : {}),
        ...(run.valueTruncated ? { valueTruncated: true } : {}),
        ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
      };
    });
  }


  /** write_html: pure parser without a renderer; data URI assets are saved in `<file dir>/assets/` so they stay content-addressed. */
  async #writeHtml(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = parseWriteHtmlBody(rawBody);
    const description = body.description ?? 'Write HTML';
    return this.#locks.run(slug, async () => {
      const doc = await this.#guardExternal();
      this.#fonts ??= FontRegistry.load();
      const activePageId = doc.pages[activePageIndex(this.#session, doc)]!.id;
      const prepared = prepareWriteHtml(doc, body, (family) => this.#fonts!.entry(family), activePageId);
      for (const asset of prepared.imported.assets) await writeAsset(dirname(this.file), asset.bytes);
      const committed = await transact(doc, { sessionId: this.#session.id, description }, (tx) => applyOps(tx, prepared.ops));
      if (committed.entry === null) throw new LakarError('SCHEMA_INVALID', 'write_html produced no change', { hint: 'check html and targetId' });
      await this.#write(slug, committed.doc, { ...committed.entry, ...this.#author() });
      this.#cached = committed.doc;
      this.#steps.onAgentWrite(this.#session, committed.doc.id, doc.rev, committed.doc.rev, committed.inverse, description);
      const parts = writeHtmlResponseParts(prepared, committed.doc, committed.value.refs);
      return {
        docId: committed.doc.id,
        slug,
        rev: committed.doc.rev,
        created: committed.created,
        ...parts,
        boards: touchedRoots(resolveDocument(doc), resolveDocument(committed.doc)),
        report: prepared.imported.report,
        target: targetOf(slug, committed.doc),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Animation v17 (pure; parity with the `/viewer/*` routes)
  // -------------------------------------------------------------------------

  #animationPresets(rawBody: unknown): unknown {
    this.#parse(AnimationPresetsBody, rawBody ?? {}, 'send {} (no arguments)');
    return { presets: Object.values(ANIMATION_PRESETS) };
  }

  async #commitOps(slug: string, ops: import('@lakar/schema').DocOp[], description: string): Promise<LakarDocument> {
    return this.#locks.run(slug, async () => {
      const doc = await this.#guardExternal();
      const committed = await transact(doc, { sessionId: this.#session.id, description }, (tx) => applyOps(tx, ops));
      await this.#write(slug, committed.doc, { ...committed.entry!, ...this.#author() });
      this.#cached = committed.doc;
      this.#mtimeMs = await this.#fileMtime();
      noteWrite(this.#session, committed.doc.id, doc.rev);
      return committed.doc;
    });
  }

  async #addIcons(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = parseAddIcons(rawBody);
    const { ops, added, description } = prepareAddIcons(await this.#doc(), body);
    const doc = await this.#commitOps(slug, ops, description);
    return { docId: doc.id, slug, rev: doc.rev, icons: added };
  }

  async #keyframes(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(KeyframesBody, rawBody, KEYFRAMES_HINT);
    const { ops, changed } = keyframesOps(body);
    const doc = await this.#commitOps(slug, ops, body.description ?? KEYFRAMES_DESCRIPTION);
    return { docId: doc.id, slug, rev: doc.rev, keyframes: Object.keys(doc.keyframes ?? {}), changed, target: targetOf(slug, doc) };
  }

  async #animation(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(AnimationBody, rawBody, ANIMATION_HINT);
    const { ops, updated } = animationOps(body);
    const doc = await this.#commitOps(slug, ops, body.description ?? ANIMATION_DESCRIPTION);
    return { docId: doc.id, slug, rev: doc.rev, updated, target: targetOf(slug, doc) };
  }

  // -------------------------------------------------------------------------
  // Icons + skills + code export
  // -------------------------------------------------------------------------

  async #iconSearch(rawBody: unknown): Promise<unknown> {
    const body = this.#parse(IconSearchBody, rawBody, ICON_SEARCH_HINT);
    const results = searchIcons(this.#iconCatalog(), this.#session.activeSlug ? await this.#doc() : undefined, body);
    return { query: body.query, results };
  }

  async #skillRead(rawBody: unknown): Promise<unknown> {
    const body = this.#parse(SkillBody, rawBody ?? undefined, `send {name?}; name is one of: ${SKILL_NAMES.join(', ')}`);
    const skills = listSkills(this.#skillsDir);
    if (body?.name === undefined) return { skills };
    const content = await readSkill(body.name, this.#skillsDir);
    if (content === undefined) {
      const available = skills.filter((x) => x.available).map((x) => x.name);
      const retired = Object.hasOwn(RETIRED_SKILLS, body.name) ? `: ${RETIRED_SKILLS[body.name as keyof typeof RETIRED_SKILLS]}` : '';
      throw notFound(
        `skill ${JSON.stringify(body.name)} does not exist${retired}`,
        `known skills: ${SKILL_NAMES.join(', ')}; available: ${available.length ? available.join(', ') : '-'}`,
      );
    }
    return { name: body.name, content };
  }

  /** export_code (pure codegen — no render; parity with the `/viewer/export-code` route). */
  async #exportCode(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(ExportCodeBody, rawBody ?? {}, EXPORT_CODE_HINT);
    const stored = await this.#doc();
    const target = body.target ?? 'react-tailwind';
    if (target === 'dtcg') {
      const contents = dtcgTokensJson(stored);
      const files = [{ path: 'tokens.json', contents, bytes: Buffer.byteLength(contents, 'utf8') }];
      return { docId: stored.id, slug, rev: stored.rev, id: null, name: null, target, files, warnings: [] };
    }
    const id = body.id ?? stored.pages[0]?.children[0]?.id;
    if (!id) throw notFound(`document ${slug} has no board yet`, 'create a board first with execute');
    const hit = id.includes('/') ? undefined : locateNode(stored, id);
    if (!id.includes('/') && !hit) throw notFound(`node ${id} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');
    const opts: CodeExportOptions = {
      nodeId: id,
      target,
      ...(body.components !== undefined ? { components: body.components } : {}),
      ...(body.tokens !== undefined ? { tokens: body.tokens } : {}),
      ...(body.typescript !== undefined ? { typescript: body.typescript } : {}),
    };
    const result = generateCode(stored, { ...opts, icons: exportGlyphs(stored, opts, this.#iconCatalog()) });
    const files = result.files.map((f) => ({ path: f.path, contents: f.contents, bytes: Buffer.byteLength(f.contents, 'utf8') }));
    const data = { docId: stored.id, slug, rev: stored.rev, id, name: hit?.node.name ?? id, target, files, warnings: result.warnings };
    if (target !== 'flutter') {
      if (!result.fontFiles?.length) return data;
      const b = await writeCodeFonts({ dataDir: dirname(this.file), slug, id, rev: stored.rev, files: result.fontFiles });
      return { ...data, warnings: [...result.warnings, ...b.warnings], bundle: b.bundle };
    }
    // Bundle fonts + images next to the document file (document folder = file mode dataDir), parity with lakard routes.
    this.#fonts ??= FontRegistry.load();
    const b = await writeFlutterBundle({ dataDir: dirname(this.file), registry: this.#fonts, slug, id, rev: stored.rev, fonts: result.fonts ?? [], documentFonts: stored.fonts, assets: result.assets ?? [] });
    return { ...data, warnings: [...result.warnings, ...b.warnings], bundle: b.bundle };
  }

  /** export_svg (pure vectorToSvg — no render; parity with the `/viewer/export-svg` route). */
  async #exportSvg(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(ExportSvgBody, rawBody ?? {}, EXPORT_SVG_HINT);
    return exportSvgNode(await this.#doc(), slug, body.id);
  }

  // -------------------------------------------------------------------------
  // Agent undo/redo (parity with agent-undo.ts; one commit per step)
  // -------------------------------------------------------------------------

  async #undoRedo(dir: 'undo' | 'redo', rawBody: unknown): Promise<unknown> {
    const session = this.#session;
    const parsed = StepsBody.safeParse(rawBody ?? undefined);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: STEPS_HINT });
    }
    const n = parsed.data?.steps ?? 1;
    const slug = this.#active();
    const other = dir === 'undo' ? 'redo' : 'undo';
    const Verb = dir === 'undo' ? 'Undo' : 'Redo';
    return this.#locks.run(slug, async () => {
      const current = await this.#guardExternal();
      const ds = this.#steps.of(session, current.id);
      const stack = ds?.[dir] ?? [];
      if (!ds || stack.length === 0) {
        throw new LakarError('NOT_FOUND', `no step of this session to ${dir} in document ${slug}`, {
          hint:
            dir === 'undo'
              ? `undo only covers this session's execute/paste on the active document since the process started (not steps by the user or other agents); ${FIX_FORWARD}`
              : 'redo only repeats steps this session just undid; a new execute/paste empties redo',
        });
      }
      if (current.rev !== ds.head) {
        const { who, entry } = await laterAuthor(this.#store, slug, ds.head);
        const what = entry ? ` (rev ${entry.rev}, "${entry.description}")` : '';
        this.#steps.drop(session, current.id);
        throw new LakarError('CONFLICT', `${dir} rejected: ${who} edited document ${slug} after this session's last step${what}; the document is now at rev ${current.rev}`, {
          hint: `an agent never undoes edits by the user or another session; ${FIX_FORWARD}`,
        });
      }
      if (n > stack.length) {
        throw new LakarError('NOT_FOUND', `only ${stack.length} ${dir} steps available, ${n} requested`, { hint: `${dir} {steps:${stack.length}} or fewer` });
      }
      const done: { description: string; rev: number }[] = [];
      const boards = new Set<string>();
      let doc = current;
      try {
        for (let i = 0; i < n; i++) {
          const step = stack[stack.length - 1]!;
          const committed = await transact(doc, { sessionId: session.id, description: `${Verb}: ${step.description}` }, (tx) => applyOps(tx, step.ops));
          if (committed.entry === null) throw new Error(`${dir}: the step op had no effect`);
          const before = resolveDocument(doc);
          const after = resolveDocument(committed.doc);
          const touched = touchedRoots(before, after);
          for (const id of touched) assertIconRefs(this.#iconCatalog(), after, rootIconRefs(after, id));
          await this.#write(slug, committed.doc, { ...committed.entry, ...this.#author() });
          this.#cached = committed.doc;
          stack.pop();
          ds[other].push({ ops: committed.inverse, description: step.description });
          ds.head = committed.doc.rev;
          for (const b of touched) boards.add(b);
          done.push({ description: step.description, rev: committed.doc.rev });
          doc = committed.doc;
        }
      } finally {
        if (doc.rev !== current.rev) this.#steps.onAgentWrite(session, current.id, current.rev, doc.rev, [], Verb, dir);
      }
      return {
        docId: doc.id,
        slug,
        rev: doc.rev,
        [dir === 'undo' ? 'undone' : 'redone']: done,
        boards: [...boards],
        available: { undo: ds.undo.length, redo: ds.redo.length },
        target: targetOf(slug, doc),
      };
    });
  }

  #parse<T>(schema: z.ZodType<T>, body: unknown, hint: string): T {
    const r = schema.safeParse(body);
    if (!r.success) {
      throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
    }
    return r.data;
  }
}
