// Ops document transport for MCP `lakar --server` (spec-collab-cloud story 4): a "live FileTransport".
// The same tool routes as file mode are mapped onto a replica document kept by the sync client; the difference is that
// EVERY write is expressed as `DocOp[]` and handed to `backend.commit(build)` — `build` is a
// thunk that builds the ops payload on the LATEST replica (resends after rejected+resync included),
// not a replay of a stale payload. The backend (SyncClient) sends the ops to the room sync server and applies them to
// the replica after the `ack`.
// Comments and pages are not nodes: their mutations run on a copy of the replica and the result is sent as the
// document-level op `setComments`/`insertPage` (new ops in the ops.ts schema — full payload, deterministic replay).
// Tools that need render/network/viewer → NOT_SUPPORTED, same as file mode.
import { randomUUID } from 'node:crypto';
import { touchedRoots } from '@lakar/check';
import { DocumentLocks, IdAllocator, applyOps, recordOps, transact } from '@lakar/core';
import { DEFAULT_MEMORY_BYTES, DEFAULT_TIMEOUT_MS, photoRefsInCode, runSnippet } from '@lakar/exec';
import { dtcgTokensJson, generateCode, parseDtcgTokens } from '@lakar/codegen';
import { IconCatalog } from '@lakar/icons';
import type { IconCatalogPort } from '@lakar/ports';
import { parseCssVariables } from '@lakar/render';
import {
  ANIMATION_PRESETS,
  LAKAR_VERSION,
  LakarError,
  SCHEMA_VERSION,
  SLUG_PATTERN,
  errorMessage,
  findRoot,
  resolveDocument,
  seededRandom,
  type ApiResult,
  type CreatedEntry,
  type DocOp,
  type IconGlyph,
  type LakarDocument,
  pageBoards,
} from '@lakar/schema';
import { assertIconRefs, parseAddIcons, prepareAddIcons, searchIcons } from './custom-icons.js';
import { freeNodesField, rootIconRefs } from './free-nodes.js';
import { RETIRED_SKILLS, SKILL_NAMES, SKILLS_DIR, listSkills, readSkill } from '@lakar/skills';
import { z } from 'zod';
import { CLUSTERS_HINT, ClustersBody, SCOPE_HINT, ScopeBody, analyzeClusters, analyzeColors, analyzeTypography, requireBoard } from './analyze.js';
import { CreateBody as PageCreateBody, SwitchBody, TreeBody, outlineNode, pageSummary, resolvePageRef } from './agent-pages.js';
import { AgentSteps, BODY_HINT as STEPS_HINT, FIX_FORWARD, StepsBody } from './agent-undo.js';
import { EXPORT_CODE_HINT, EXPORT_SVG_HINT, ExportCodeBody, ExportSvgBody, exportGlyphs, exportPrototypeCode, exportSvgNode, type CodeExportOptions } from './code-export.js';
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
import { fontFileMissing } from './font-files.js';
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
import { activePageIndex, logExecute, noteWrite, recallFailed, rememberFailed, setActiveDoc, type Session } from './sessions.js';
import { ignoredStylesAfter } from './ignored-styles.js';

/** CSS variables / DTCG import parser for `importCssVariables`/`importDtcgTokens` in execute (same as the daemon). */
const CSS_VARIABLES = { parse: parseCssVariables };
const DTCG = { parse: parseDtcgTokens };

/** Target of a write response: same as `targetOf` in server.ts (slug = name). */
const targetOf = (slug: string, doc: LakarDocument) => ({ slug, name: slug, boardIds: doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) });

/** Uniform hint for features that only exist in lakard (render, network, viewer selection). */
const NEED_DAEMON_HINT = 'this tool needs lakard (render/network/viewer); run `lakard` and use MCP without --server';

const notSupported = (what: string) => new LakarError('NOT_SUPPORTED', `${what} cannot run in server mode (lakar --server)`, { hint: NEED_DAEMON_HINT });

/** Result of one ops commit applied by the backend (replica after the ack). */
export type DocCommitOutcome = {
  /** Stored document after the commit (new rev). */
  doc: LakarDocument;
  /** Inverse ops of the commit (final IDs — used by agent undo). */
  inverse: DocOp[];
  /** `created` entry of the commit (final IDs from the seeded commit). */
  created: CreatedEntry[];
  /** Local op ref → final ID (`refs` from applyOps). */
  refs: Record<string, string>;
};

/** Payload of one ops commit: raw ops + history description. */
export type CommitPayload = { ops: DocOp[]; description: string };

/**
 * Commit payload builder: called by the backend on the LATEST replica every time ops are about to be sent —
 * resends after `rejected`+resync included — so content-derived ops (`setComments`, execute
 * results, `insertPage` with minted IDs) are always built from a fresh document and do not overwrite peer edits
 * that landed during the resync. Returning `null` = nothing to write on this document
 * (the commit finishes without a new rev, outcome = the replica as is). May be async (e.g. execute preview).
 */
export type CommitBuild = (doc: LakarDocument) => CommitPayload | null | Promise<CommitPayload | null>;

/**
 * Backend for `DocTransport`: the source of the stored document + how to commit ops. Filled by `SyncClient`
 * (replica + send `{type:'ops'}` to the room sync server); deliberately minimal so another backend can
 * use the same route engine later.
 */
export type DocTransportBackend = {
  /** Latest stored document (replica). May throw when not ready yet — passed on to the caller. */
  doc(): LakarDocument;
  /** Slug reported in responses (document identity, e.g. `doc.id`). */
  slug(): string;
  /** Commit one `DocOp` batch as one revision; the payload is built by `build` per send base. */
  commit(build: CommitBuild): Promise<DocCommitOutcome>;
};

export type DocTransportOptions = {
  /** Client name for history entries and comment author (default `lakar-mcp`). */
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
 * Ops transport route engine: `call(path, body)` with the same `ApiResult` shape as `DaemonClient`.
 * Parity with `FileTransport` for all non-render routes; persistence goes entirely through `DocTransportBackend`.
 */
export class DocTransport {
  readonly #backend: DocTransportBackend;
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

  constructor(backend: DocTransportBackend, options: DocTransportOptions = {}) {
    this.#backend = backend;
    this.#skillsDir = options.skillsDir ?? SKILLS_DIR;
    this.#execTimeoutMs = options.execTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#execMemoryBytes = options.execMemoryBytes ?? DEFAULT_MEMORY_BYTES;
    this.#iconsOpt = options.icons;
    this.#session = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      executes: 0,
      keep: {},
      failed: new Map(),
      log: [],
      client: options.client ?? 'lakar-mcp',
    };
  }

  /** Connect the agent harness name (already sanitized by the caller) — used by comment author + history `agent` field. */
  setAgent(provider: () => string | undefined): void {
    this.#agentFn = provider;
  }

  get slug(): string {
    return this.#backend.slug();
  }

  /** Latest stored document from the backend (replica). */
  #doc(): LakarDocument {
    return this.#backend.doc();
  }

  /** Server mode: exactly one document (the room) — active automatically on first use (automatic open_doc). */
  #active(): string {
    if (this.#session.activeSlug !== this.slug) setActiveDoc(this.#session, this.slug);
    return this.slug;
  }

  /** Lazy icon catalog (first use). */
  #iconCatalog(): IconCatalogPort<string, IconGlyph> {
    return (this.#icons ??= this.#iconsOpt ?? IconCatalog.load());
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
        error: { code: 'EXEC_ERROR', message: `internal server transport error: ${errorMessage(e)}`, hint: 'try again; check the lakar log', retryable: true },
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
      default:
        throw notSupported(`route ${path}`);
    }
  }

  // -------------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------------

  /** open_doc: marks the room as the session's active document (other slug → NOT_FOUND). */
  async #openDoc(rawBody: unknown): Promise<unknown> {
    const body = this.#parse(OpenBody, rawBody, OPEN_HINT);
    const slug = this.slug;
    // Daemon/FileTransport parity: invalid slug → SCHEMA_INVALID (not NOT_FOUND for another document).
    if (body.slug !== undefined && !SLUG_PATTERN.test(body.slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(body.slug)}`, {
        hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
      });
    }
    if (body.slug !== undefined && body.slug !== slug) {
      throw notFound(
        `document ${body.slug} does not exist in server mode`,
        `server mode is locked to this room (slug ${JSON.stringify(slug)}) — run MCP without --server through lakard for other documents`,
      );
    }
    const s = this.#active();
    const doc = this.#doc();
    return {
      docId: doc.id,
      slug: s,
      rev: doc.rev,
      created: false,
      source: body.slug !== undefined ? 'slug' : 'server',
      target: targetOf(s, doc),
      viewerOpen: false,
      hint: "server mode: slices show up on all room peers right away. Without a renderer, height:'hug' boards are not measured (height 0) and place(w,'hug')/place({near}) can stack boards — set x/y explicitly",
    };
  }

  /** list_documents: a single-entry list — this room. */
  async #documents(rawBody: unknown): Promise<unknown> {
    this.#parse(ListDocumentsBody, rawBody ?? undefined, 'send {} (no arguments)');
    const slug = this.#active();
    const doc = this.#doc();
    const documents = [{ slug, name: slug, rev: doc.rev, updatedAt: new Date().toISOString(), open: false, focused: false, active: true as const }];
    return { documents, focused: null, active: slug };
  }

  /** list_boards: like the daemon but without render — `height:'hug'` boards are not measured → height 0. */
  async #boards(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    this.#parse(BoardsBody, rawBody ?? undefined, 'send {} (no arguments)');
    const stored = this.#doc();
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
        // Hug board: measuring the height needs render — in server mode it is always unmeasured (0 + heightMode).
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
    const stored = this.#doc();
    const hit = locateNode(stored, body.id);
    // Daemon parity: the owning page root must exist (board or v20 free node); otherwise → the same NOT_FOUND.
    if (!hit || !findRoot(resolveDocument(stored), hit.board.id)) {
      throw notFound(`node ${body.id} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');
    }
    // Bounds need render — server mode sends the tree as is (without `bounds`).
    const fit = inspectFit(hit.node, new Map(), body.depth ?? INSPECT_DEPTH_DEFAULT, undefined, openCommentCounts(stored));
    return { docId: stored.id, rev: stored.rev, boardId: hit.board.id, node: fit.node, ...(fit.truncated ? { truncated: true, depth: fit.depth } : {}) };
  }

  // -------------------------------------------------------------------------
  // Pages (parity with agent-pages.ts; writes through the document-level op insertPage)
  // -------------------------------------------------------------------------

  async #pages(rawBody: unknown): Promise<unknown> {
    this.#active();
    this.#parse(z.object({}).strict(), rawBody, 'send {} (no arguments)');
    const doc = this.#doc();
    const i = activePageIndex(this.#session, doc);
    return { docId: doc.id, rev: doc.rev, pages: doc.pages.map(pageSummary), active: pageSummary(doc.pages[i]!, i) };
  }

  async #switchPage(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(SwitchBody, rawBody, 'send {page} (page name or id from list_pages)');
    const doc = this.#doc();
    const { page, index } = resolvePageRef(doc, body.page.trim(), slug);
    const previousId = doc.pages[activePageIndex(this.#session, doc)]!.id;
    this.#session.activePage = page.id;
    return { docId: doc.id, rev: doc.rev, page: pageSummary(page, index), previous: { id: previousId } };
  }

  async #createPage(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(PageCreateBody, rawBody, 'send {name?} (1–100 characters; omit for "Page N")');
    const data = await this.#locks.run(slug, async () => {
      const doc = this.#doc();
      const name = body.name ?? defaultPageName(doc.pages);
      // Page ID + index are minted by the client on the latest replica and carried whole in the insertPage payload —
      // deterministic replay without a seed. A retry after resync mints again so the ID does not collide with
      // a page a peer created in the meantime.
      let pageId = '';
      let index = doc.pages.length;
      const outcome = await this.#backend.commit((base) => {
        pageId = IdAllocator.forDocument(base).next();
        index = base.pages.length;
        return { ops: [{ op: 'insertPage', page: { id: pageId, name, children: [] }, index }], description: `Added page ${JSON.stringify(name)}` };
      });
      noteWrite(this.#session, outcome.doc.id, doc.rev);
      return { slug, rev: outcome.doc.rev, page: { id: pageId, name, index, boards: 0 } };
    });
    this.#session.activePage = data.page.id;
    return data;
  }

  async #pageTree(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(TreeBody, rawBody, `send {page?, depth?} (page = page name/id; depth 0–6, default ${INSPECT_DEPTH_DEFAULT})`);
    const doc = this.#doc();
    const resolved = resolveDocument(doc);
    const { page, index } =
      body.page !== undefined
        ? resolvePageRef(resolved, body.page.trim(), slug)
        : (() => {
            const i = activePageIndex(this.#session, resolved);
            return { page: resolved.pages[i]!, index: i };
          })();
    const depth = body.depth ?? INSPECT_DEPTH_DEFAULT;
    let truncated = false;
    const comments = openCommentCounts(doc);
    const children = page.children.map((b) => {
      const r = outlineNode(b, depth, comments);
      truncated ||= r.truncated;
      return r.node;
    });
    return { docId: doc.id, rev: doc.rev, page: pageSummary(page, index), children, ...(truncated ? { truncated: true, depth } : {}) };
  }

  // -------------------------------------------------------------------------
  // Animation v17 (ops rebuilt on the latest replica by backend.commit)
  // -------------------------------------------------------------------------

  #animationPresets(rawBody: unknown): unknown {
    this.#parse(AnimationPresetsBody, rawBody ?? {}, 'send {} (no arguments)');
    return { presets: Object.values(ANIMATION_PRESETS) };
  }

  async #commitAnimation(slug: string, make: () => { ops: import('@lakar/schema').DocOp[]; description: string }, beforeRev: number): Promise<ReturnType<DocTransportBackend['doc']>> {
    return this.#locks.run(slug, async () => {
      const outcome = await this.#backend.commit(() => make());
      noteWrite(this.#session, outcome.doc.id, beforeRev);
      return outcome.doc;
    });
  }

  async #addIcons(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = parseAddIcons(rawBody);
    const before = this.#doc().rev;
    let last!: ReturnType<typeof prepareAddIcons>;
    // Rebuilt on the latest replica every time the op is sent (a peer may just have used the icon name).
    const doc = await this.#locks.run(slug, async () => {
      const outcome = await this.#backend.commit((d) => (last = prepareAddIcons(d, body)));
      noteWrite(this.#session, outcome.doc.id, before);
      return outcome.doc;
    });
    return { docId: doc.id, slug, rev: doc.rev, icons: last.added };
  }

  async #keyframes(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(KeyframesBody, rawBody, KEYFRAMES_HINT);
    const { ops, changed } = keyframesOps(body);
    const before = this.#doc().rev;
    const doc = await this.#commitAnimation(slug, () => ({ ops, description: body.description ?? KEYFRAMES_DESCRIPTION }), before);
    return { docId: doc.id, slug, rev: doc.rev, keyframes: Object.keys(doc.keyframes ?? {}), changed, target: targetOf(slug, doc) };
  }

  async #animation(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(AnimationBody, rawBody, ANIMATION_HINT);
    const { ops, updated } = animationOps(body);
    const before = this.#doc().rev;
    const doc = await this.#commitAnimation(slug, () => ({ ops, description: body.description ?? ANIMATION_DESCRIPTION }), before);
    return { docId: doc.id, slug, rev: doc.rev, updated, target: targetOf(slug, doc) };
  }

  // -------------------------------------------------------------------------
  // Comments (parity with comments.ts; mutation on a copy → setComments op)
  // -------------------------------------------------------------------------

  /**
   * Commit with the comment route's `run` pattern: lock → mutate thunk → whole `setComments` op → `backend.commit`
   * → noteWrite. The backend reruns the mutator on the LATEST replica every time ops are sent
   * (setComments replaces the full array — a stale payload would overwrite peer comments that landed
   * during the resync). The response `extra` comes from the last build (the one actually sent).
   * `changed:false` → null thunk → the commit finishes without a new rev.
   */
  async #commit<T>(mutate: Mutate<T>): Promise<{ slug: string; rev: number } & T> {
    const slug = this.slug;
    return this.#locks.run(slug, async () => {
      const doc = this.#doc();
      let latest: { changed: boolean; description: string; extra: T } | undefined;
      const outcome = await this.#backend.commit((base) => {
        const next = structuredClone(base);
        const m = mutate(next);
        latest = m;
        if (!m.changed) return null;
        return { ops: [{ op: 'setComments', comments: (next.comments ?? null) as Record<string, unknown>[] | null }], description: m.description };
      });
      const m = latest!;
      if (!m.changed) return { slug, rev: outcome.doc.rev, ...m.extra };
      noteWrite(this.#session, outcome.doc.id, doc.rev);
      return { slug, rev: outcome.doc.rev, ...m.extra };
    });
  }

  async #comments(rawBody: unknown): Promise<unknown> {
    const slug = this.#active();
    const body = this.#parse(CommentListBody, rawBody, 'send {status?, pageId?, kind?} (all optional)');
    const doc = this.#doc();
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
    const doc = this.#doc();
    requireBoard(doc, body.boardId, slug);
    return { docId: doc.id, slug, rev: doc.rev, ...run(doc, body) };
  }

  // -------------------------------------------------------------------------
  // Execute (parity with the /execute route; snippet → DocOp[] via recordOps → backend.commit)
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
    const docNow = this.#doc();
    const problem = descriptionProblem(description);
    if (problem) {
      throw failWith(new LakarError('SCHEMA_INVALID', problem, { hint: DESCRIPTION_EXAMPLE }), docNow.rev, 'resend without the code: execute({editId, description})');
    }
    const label = description!.trim();

    // 3. `photo('<ref>')` needs the daemon's stock photo service (network + cache) — not available in server mode.
    const refs = photoRefsInCode(code);
    if (refs.length) {
      throw failWith(
        new LakarError('NOT_SUPPORTED', `photo() needs the stock photo import, which only runs in lakard (ref: ${refs.join(', ')})`, {
          hint: 'run this execute through lakard (MCP without --server), or replace photo() with a color block/local assetId',
        }),
        docNow.rev,
      );
    }

    // 4. Snippet → ops on the replica (recordOps), then commit the ops to the backend (the server applies them).
    return this.#locks.run(slug, async () => {
      const doc = this.#doc();
      // Builds preview+ops on one replica object. The local preview uses the default IdAllocator:
      // the resulting doc is ONLY for validation/dryRun — final IDs come from the seeded commit in the backend.
      const buildOne = async (fresh: LakarDocument) => {
        const activePageId = fresh.pages[activePageIndex(session, fresh)]!.id;
        const preview = await transact(fresh, { sessionId: session.id, description: label }, async (tx) => {
          const { tx: rtx, ops, localRefs } = recordOps(tx);
          const run = await runSnippet(code, rtx, {
            timeoutMs: this.#execTimeoutMs,
            memoryBytes: this.#execMemoryBytes,
            keep: session.keep,
            icons: this.#iconCatalog(),
            cssVariables: CSS_VARIABLES,
            dtcg: DTCG,
            activePageId,
          });
          if (!run.ok) throw run.error;
          return { run, ops, localRefs };
        });
        const { run, ops, localRefs } = preview.value;
        // Pre-commit gate without render: icons on touched boards must be known to the catalog (same as the daemon).
        if (ops.length) {
          const before = resolveDocument(fresh);
          const after = resolveDocument(preview.doc);
          try {
            for (const id of touchedRoots(before, after)) assertIconRefs(this.#iconCatalog(), after, rootIconRefs(after, id));
          } catch (e) {
            if (e instanceof LakarError) {
              throw new LakarError(e.code, e.message, { hint: [e.hint, NOT_COMMITTED].filter(Boolean).join('; '), retryable: e.retryable });
            }
            throw e;
          }
        }
        return { run, ops, localRefs, preview, ignoredStyles: ignoredStylesAfter(preview.doc, preview.updates) };
      };
      // Cached per replica object (WeakMap: the replica is swapped whole on apply/welcome). A broadcast that
      // lands during preview/commit moves the replica to a new object → rebuild there
      // (rerun snippet + icon gate), do NOT replay stale ops on a new base.
      const cache = new WeakMap<LakarDocument, ReturnType<typeof buildOne>>();
      const build = (fresh: LakarDocument) => {
        let p = cache.get(fresh);
        if (!p) {
          p = buildOne(fresh);
          cache.set(fresh, p);
        }
        return p;
      };
      let first;
      try {
        first = await build(doc);
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, doc.rev);
        throw e;
      }
      const { run, ops, preview } = first;
      // No ops (read-only snippet): no new revision — same as `committed.entry === null` in file mode.
      if (ops.length === 0) {
        if (body.dryRun === true) {
          return {
            docId: doc.id,
            slug,
            rev: doc.rev,
            dryRun: true,
            changes: EMPTY_CHANGES,
            created: preview.created,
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
          created: preview.created,
          target: targetOf(slug, doc),
          ...(run.value !== undefined ? { value: run.value } : {}),
          ...(run.valueTruncated ? { valueTruncated: true } : {}),
          ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
        };
      }
      if (body.dryRun === true) {
        // Changes computed on the preview (local IDs — a speculative dryRun, committed nowhere).
        return {
          docId: doc.id,
          slug,
          rev: doc.rev,
          dryRun: true,
          changes: nodeChanges(doc, preview.doc),
          created: preview.created,
          target: targetOf(slug, preview.doc),
          ...(first.ignoredStyles.length ? { ignoredStyles: first.ignoredStyles } : {}),
          ...(run.value !== undefined ? { value: run.value } : {}),
          ...(run.valueTruncated ? { valueTruncated: true } : {}),
          ...(run.logs.length ? { logs: run.logs.join('\n') } : {}),
        };
      }
      // The last build actually sent by the backend (may be rebuilt on a fresher replica on retry).
      let sent = first;
      let outcome;
      try {
        outcome = await this.#backend.commit(async (fresh) => {
          const b = await build(fresh);
          sent = b;
          return b.ops.length ? { ops: b.ops, description: label } : null;
        });
      } catch (e) {
        if (e instanceof LakarError) throw failWith(e, doc.rev);
        throw e;
      }
      const sentRun = sent.run;
      const ignoredStyles = ignoredStylesAfter(outcome.doc, sent.preview.updates, sent.localRefs, outcome.refs);
      // Single agent write hook: undo step (inverse with final IDs) + visual_diff baseline (same as the daemon routes).
      this.#steps.onAgentWrite(session, outcome.doc.id, doc.rev, outcome.doc.rev, outcome.inverse, label);
      session.keep = sentRun.keep;
      logExecute(session, { at: new Date().toISOString(), description: label, ok: true, rev: outcome.doc.rev });
      return {
        docId: outcome.doc.id,
        rev: outcome.doc.rev,
        created: outcome.created,
        target: targetOf(slug, outcome.doc),
        ...(ignoredStyles.length ? { ignoredStyles } : {}),
        ...(sentRun.value !== undefined ? { value: sentRun.value } : {}),
        ...(sentRun.valueTruncated ? { valueTruncated: true } : {}),
        ...(sentRun.logs.length ? { logs: sentRun.logs.join('\n') } : {}),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Icons + skills + code export
  // -------------------------------------------------------------------------

  async #iconSearch(rawBody: unknown): Promise<unknown> {
    const body = this.#parse(IconSearchBody, rawBody, ICON_SEARCH_HINT);
    const results = searchIcons(this.#iconCatalog(), this.#session.activeSlug ? this.#doc() : undefined, body);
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
    const stored = this.#doc();
    const prototype = exportPrototypeCode(stored, slug, body);
    if (prototype) return prototype;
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
    return { docId: stored.id, slug, rev: stored.rev, id, name: hit?.node.name ?? id, target, files, warnings: [...result.warnings, ...(result.fontFiles ?? []).map(fontFileMissing)] };
  }

  /** export_svg (pure vectorToSvg — no render; parity with the `/viewer/export-svg` route). */
  #exportSvg(rawBody: unknown): unknown {
    const slug = this.#active();
    const body = this.#parse(ExportSvgBody, rawBody ?? {}, EXPORT_SVG_HINT);
    return exportSvgNode(this.#doc(), slug, body.id);
  }

  // -------------------------------------------------------------------------
  // Agent undo/redo (parity with agent-undo.ts; each step = one ops commit)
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
      const current = this.#doc();
      const ds = this.#steps.of(session, current.id);
      const stack = ds?.[dir] ?? [];
      if (!ds || stack.length === 0) {
        throw new LakarError('NOT_FOUND', `no step of this session to ${dir} in document ${slug}`, {
          hint:
            dir === 'undo'
              ? `undo only covers this session's execute/paste on the active document since the process started (not steps by peers or other agents); ${FIX_FORWARD}`
              : 'redo only repeats steps this session just undid; a new execute/paste empties redo',
        });
      }
      if (current.rev !== ds.head) {
        // No room history access here: the author of the next rev cannot be named.
        this.#steps.drop(session, current.id);
        throw new LakarError('CONFLICT', `${dir} rejected: another peer edited document ${slug} after this session's last step; the document is now at rev ${current.rev}`, {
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
          const outcome = await this.#backend.commit(async (base) => {
            // Daemon parity (agent-undo.ts): preview-apply the step ops on the replica, then icons on
            // touched boards are verified against the catalog BEFORE ops are sent. Rechecked on a rebuild
            // after resync (a new base can change the apply/icon check result).
            const preview = await transact(base, { sessionId: session.id, description: `${Verb}: ${step.description}` }, (tx) => applyOps(tx, step.ops));
            const before = resolveDocument(base);
            const after = resolveDocument(preview.doc);
            for (const id of touchedRoots(before, after)) assertIconRefs(this.#iconCatalog(), after, rootIconRefs(after, id));
            return { ops: step.ops, description: `${Verb}: ${step.description}` };
          });
          // Touched boards for the response (parity): computed from the document before/after the commit.
          const before = resolveDocument(doc);
          const after = resolveDocument(outcome.doc);
          for (const b of touchedRoots(before, after)) boards.add(b);
          stack.pop();
          ds[other].push({ ops: outcome.inverse, description: step.description });
          ds.head = outcome.doc.rev;
          done.push({ description: step.description, rev: outcome.doc.rev });
          doc = outcome.doc;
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

/**
 * Apply one ops batch to `doc` under the sync protocol's deterministic contract (seed + commit stamp):
 * used by `SyncClient` to apply broadcast ops AND its own ops (seed/`at` from `ack`/`ops`).
 */
export async function applySeeded(doc: LakarDocument, ops: DocOp[], seed: string, at: string, sessionId: string, description: string): Promise<DocCommitOutcome> {
  const committed = await transact(
    doc,
    { sessionId, description, random: seededRandom(seed), now: () => new Date(at) },
    (tx) => applyOps(tx, ops),
  );
  return { doc: committed.doc, inverse: committed.inverse, created: committed.created, refs: committed.value.refs };
}
