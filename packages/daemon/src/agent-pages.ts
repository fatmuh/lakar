// Page routes for agents (story 9.2): list pages, the session's active page, switch page, create page,
// and the page tree outline. Unlike pages.ts (the app's `/viewer/*` routes): `switch_page` only
// changes SESSION state (no rev, no history, no viewer focus change), and `create_page` records
// history under the agent session (`authorOf`), not `lakar-viewer`. Activity events flow through TOOL_ROUTES.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { IdAllocator, type DocumentLocks } from '@lakar/core';
import { ID_PATTERN, LakarError, SESSION_HEADER, masterForInstance, resolveDocument, type AnyNode, type HistoryEntry, type LakarDocument, type Page } from '@lakar/schema';
import { z } from 'zod';
import { INSPECT_DEPTH_DEFAULT, INSPECT_DEPTH_MAX, openCommentCounts } from './inspect.js';
import { collectInstances, isVirtualAddress, lastSegment } from './perception.js';
import type { RoomRegistry } from './rooms.js';
import { NO_ACTIVE_DOC_HINT, activePageIndex, authorOf, noteWrite, type Session } from './sessions.js';
import type { DocStore } from './store.js';
import { PAGE_NAME_MAX, defaultPageName } from './pages.js';

/** Session+active document resolver (defined in server.ts; same as registerVisualDiffRoutes). */
export type ActiveDoc = (header: string | string[] | undefined) => { session: Session; slug: string };

export type AgentPageRoutesOptions = {
  /** Daemon memory copies (AD-1). */
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  activeDoc: ActiveDoc;
  /** Joined `@lakar/sync` rooms: the active document can be a room replica. */
  rooms?: RoomRegistry;
};

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });

const PageName = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1, 'page name must not be empty').max(PAGE_NAME_MAX, `page name must be at most ${PAGE_NAME_MAX} characters`));
export const SwitchBody = z.object({ page: z.string().min(1, 'page must not be empty') }).strict();
export const CreateBody = z.object({ name: PageName.optional() }).strict();
/** Tree maxNodes limits (spec-perceptual-parity): the default keeps responses small without changing the shape for old input. */
export const TREE_MAXNODES_DEFAULT = 1000;
export const TREE_MAXNODES_MAX = 5000;
export const TreeBody = z
  .object({
    page: z.string().min(1).optional(),
    depth: z.number().int().min(0).max(INSPECT_DEPTH_MAX).optional(),
    format: z.enum(['json', 'outline']).optional(),
    maxNodes: z.number().int().min(1).max(TREE_MAXNODES_MAX).optional(),
  })
  .strict();
export const TREE_BODY_HINT = `send {page?, depth?, format?, maxNodes?} (page = page name/id; depth 0–${INSPECT_DEPTH_MAX}, default ${INSPECT_DEPTH_DEFAULT}; format json (default) or outline (token-saving indented text); maxNodes 1–${TREE_MAXNODES_MAX}, default ${TREE_MAXNODES_DEFAULT})`;

/** One page summary for list/switch/tree responses. */
export const pageSummary = <P extends { id: string; name: string; children: readonly { type?: unknown }[] }>(p: P, index: number) => {
  // `boards` = board count only; free nodes (v20) are counted separately and appear only when present (additive).
  const boards = p.children.filter((c) => c.type === 'board').length;
  const free = p.children.length - boards;
  return { id: p.id, name: p.name, index, boards, ...(free ? { freeNodes: free } : {}) };
};

/**
 * Page by name OR id (open-pencil `switch_page` accepts both). Id checked first; a non-unique
 * name → SCHEMA_INVALID (use the id). Not found → NOT_FOUND with a list_pages hint.
 */
export function resolvePageRef<P extends { id: string; name: string }>(doc: { pages: readonly P[] }, ref: string, slug: string): { page: P; index: number } {
  if (ID_PATTERN.test(ref)) {
    const index = doc.pages.findIndex((p) => p.id === ref);
    if (index !== -1) return { page: doc.pages[index]!, index };
  }
  const byName = doc.pages.map((p, i) => ({ p, i })).filter(({ p }) => p.name === ref);
  if (byName.length > 1) {
    throw new LakarError('SCHEMA_INVALID', `page name ${JSON.stringify(ref)} is used by ${byName.length} pages in ${slug}`, {
      hint: 'use the page id from list_pages, not the name',
    });
  }
  if (byName.length === 1) return { page: byName[0]!.p, index: byName[0]!.i };
  const names = doc.pages.map((p) => p.name).join(', ');
  throw new LakarError('NOT_FOUND', `page ${JSON.stringify(ref)} does not exist in document ${slug}`, {
    hint: `see the list with list_pages; pages in this document: ${names}`,
  });
}

/** Maximum text `content` length in the JSON outline (token saving). */
const CONTENT_MAX = 120;
/** Maximum name/content length per text outline line. */
const OUTLINE_TEXT_MAX = 48;

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

/**
 * Compact outline of a node: id/type/name + stored geometry + truncated text `content`; children down to
 * `depth`, deeper → `childCount`. Returns `{node, truncated}` (`truncated` = depth cut happened).
 * `comments` = {@link openCommentCounts}: nodes with open threads carry `commentCount` (additive).
 */
export function outlineNode(n: AnyNode, depth: number, comments: ReadonlyMap<string, number> = new Map()): { node: Record<string, unknown>; truncated: boolean } {
  const out: Record<string, unknown> = { id: n.id, type: n.type, name: n.name };
  const rec = n as unknown as Record<string, unknown>;
  for (const k of ['x', 'y', 'width', 'height', 'layout', 'component'] as const) {
    if (rec[k] !== undefined) out[k] = rec[k];
  }
  if (typeof rec.content === 'string') {
    out.content = rec.content.length > CONTENT_MAX ? `${rec.content.slice(0, CONTENT_MAX)}…` : rec.content;
  }
  const c = comments.get(n.id);
  if (c) out.commentCount = c;
  let truncated = false;
  const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
  if (kids?.length) {
    if (depth > 0) {
      out.children = kids.map((c) => {
        const r = outlineNode(c, depth - 1, comments);
        truncated ||= r.truncated;
        return r.node;
      });
    } else {
      out.childCount = kids.length;
      truncated = true;
    }
  }
  return { node: out, truncated };
}

// ---------------------------------------------------------------------------
// Page tree with statistics, node budget, instance/virtual markers, and outline format (spec-perceptual-parity)
// ---------------------------------------------------------------------------

export type PageTreeStats = { boardCount: number; nodeCount: number; returnedNodeCount: number; depth: number; maxNodes: number };
export type PageTreeResult = {
  children: Record<string, unknown>[];
  stats: PageTreeStats;
  outline?: string;
  truncated: boolean;
  truncatedReasons: ('depth' | 'maxNodes')[];
};

/** Number of nodes in the subtree including the node itself (recursive, for statistics and descendant counts). */
export function countTreeNodes(n: AnyNode): number {
  const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
  return 1 + (kids ?? []).reduce((a, c) => a + countTreeNodes(c), 0);
}

/**
 * Build the resolved page tree with a depth-first node budget (spec-perceptual-parity D):
 * - `virtual:true` on nodes from instance expansion (composite address), instance roots get
 *   `instance:{componentId, componentName?, variant?, propCount?}`;
 * - depth-first traversal stops when `maxNodes` is reached (`truncatedReasons` names the cause);
 * - `format:'outline'` uses two-space indented text lines as the main view (`outline`), while
 *   `children` remains as a summary of the board roots (no nested children — childCount only).
 * Pure: used by route `/pages/tree` and the file transport.
 */
export function buildPageTree(opts: {
  stored: LakarDocument;
  page: { id: string; name: string; children: readonly AnyNode[] };
  depth: number;
  format: 'json' | 'outline';
  maxNodes: number;
  comments?: ReadonlyMap<string, number>;
}): PageTreeResult {
  const { stored, page, depth, format, maxNodes } = opts;
  const comments = opts.comments ?? new Map<string, number>();
  const instances = collectInstances(stored);
  const budget = { left: maxNodes };
  const reasons = new Set<'depth' | 'maxNodes'>();
  const lines: string[] = [];
  let returned = 0;

  /** Additive instance/virtual marker for one resolved node. */
  const markers = (n: AnyNode): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (isVirtualAddress(n.id)) out.virtual = true;
    const inst = instances.get(lastSegment(n.id));
    if (inst) {
      const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
      out.instance = {
        componentId: inst.componentId,
        ...(master && typeof master.name === 'string' ? { componentName: master.name } : {}),
        ...(inst.variant ? { variant: inst.variant } : {}),
        ...(master ? { propCount: master.component.props.length } : {}),
      };
    }
    return out;
  };

  /** One node outline line: `Name [type] extras · N nodes · virtual · id` (two-space indent per level). */
  const lineFor = (n: AnyNode, level: number, descendants: number): string => {
    const rec = n as unknown as Record<string, unknown>;
    const inst = instances.get(lastSegment(n.id));
    let typePart: string = n.type;
    if (inst) {
      const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
      const label = master && typeof master.name === 'string' ? master.name : inst.componentId;
      const variant = inst.variant ? `/${Object.keys(inst.variant).sort().map((k) => inst.variant![k]).join('/')}` : '';
      typePart = `instance → ${label}${variant}`;
    }
    const extras: string[] = [];
    if (n.type === 'board' && typeof rec.width === 'number') extras.push(`${rec.width}×${typeof rec.height === 'number' ? rec.height : String(rec.height ?? '?')}`);
    if (typeof rec.layout === 'string') extras.push(rec.layout);
    if (typeof rec.content === 'string' && rec.content) extras.push(`“${cut(rec.content, OUTLINE_TEXT_MAX)}”`);
    const meta: string[] = [];
    if (descendants > 0) meta.push(`${descendants} nodes`);
    if (isVirtualAddress(n.id)) meta.push('virtual');
    meta.push(n.id);
    return `${'  '.repeat(level)}${cut(n.name, OUTLINE_TEXT_MAX)} [${typePart}]${extras.length ? ` ${extras.join(' ')}` : ''} · ${meta.join(' · ')}`;
  };

  /** Depth-first emission: one node per budget; children stop when the budget runs out (truncatedReasons maxNodes). */
  const emit = (n: AnyNode, depthLeft: number, level: number): Record<string, unknown> | undefined => {
    if (budget.left <= 0) {
      reasons.add('maxNodes');
      return undefined;
    }
    budget.left -= 1;
    returned += 1;
    const descendants = countTreeNodes(n) - 1;
    if (format === 'outline') lines.push(lineFor(n, level, descendants));
    const out: Record<string, unknown> = { id: n.id, type: n.type, name: n.name };
    const rec = n as unknown as Record<string, unknown>;
    for (const k of ['x', 'y', 'width', 'height', 'layout', 'component'] as const) {
      if (rec[k] !== undefined) out[k] = rec[k];
    }
    if (typeof rec.content === 'string') out.content = cut(rec.content, CONTENT_MAX);
    const c = comments.get(n.id);
    if (c) out.commentCount = c;
    Object.assign(out, markers(n));
    const kids = 'children' in n ? (n.children as readonly AnyNode[]) : undefined;
    if (kids?.length) {
      if (depthLeft > 0) {
        const list: Record<string, unknown>[] = [];
        for (const child of kids) {
          const e = emit(child, depthLeft - 1, level + 1);
          if (!e) break;
          list.push(e);
        }
        out.children = list;
      } else {
        out.childCount = kids.length;
        reasons.add('depth');
      }
    }
    return out;
  };

  const children: Record<string, unknown>[] = [];
  for (const b of page.children) {
    const e = emit(b, depth, 0);
    if (!e) break;
    children.push(e);
  }
  const nodeCount = page.children.reduce((a, b) => a + countTreeNodes(b), 0);
  const result: PageTreeResult = {
    children,
    stats: { boardCount: page.children.filter((b) => b.type === 'board').length, nodeCount, returnedNodeCount: returned, depth, maxNodes },
    truncated: reasons.size > 0,
    truncatedReasons: (['depth', 'maxNodes'] as const).filter((r) => reasons.has(r)),
  };
  if (format === 'outline') {
    result.outline = lines.join('\n');
    // Minimal root summary: boards stay visible as a list, their detail lives in the outline lines.
    result.children = page.children.map((b) => {
      const rec = b as unknown as Record<string, unknown>;
      const out: Record<string, unknown> = { id: b.id, type: b.type, name: b.name };
      for (const k of ['x', 'y', 'width', 'height'] as const) if (rec[k] !== undefined) out[k] = rec[k];
      const kids = (b as unknown as { children?: readonly unknown[] }).children;
      if (kids?.length) out.childCount = kids.length;
      Object.assign(out, markers(b));
      return out;
    });
  }
  return result;
}

export function registerAgentPageRoutes(app: FastifyInstance, { docs, store, docLocks, activeDoc, rooms }: AgentPageRoutesOptions): void {
  /** Active document: local memory copy or room replica (`room-*` slugs are not in `docs`). */
  const docAt = (slug: string): LakarDocument | undefined => docs.get(slug) ?? rooms?.doc(slug);
  // Page list + the session's active page. No arguments.
  app.post('/pages', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    parse(z.object({}).strict(), req.body, 'send {} (no arguments)');
    const doc = docAt(slug)!;
    const i = activePageIndex(session, doc);
    return ok(reply, { docId: doc.id, rev: doc.rev, pages: doc.pages.map(pageSummary), active: pageSummary(doc.pages[i]!, i) });
  });

  // Switch the session's active page: {page} = name or id. Session state — no rev/history.
  app.post('/pages/switch', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(SwitchBody, req.body, 'send {page} (page name or id from list_pages)');
    const doc = docAt(slug)!;
    const { page, index } = resolvePageRef(doc, body.page.trim(), slug);
    const previousId = doc.pages[activePageIndex(session, doc)]!.id;
    session.activePage = page.id;
    return ok(reply, { docId: doc.id, rev: doc.rev, page: pageSummary(page, index), previous: { id: previousId } });
  });

  // Create a page at the end and make it the session's active one. History under the agent session (not lakar-viewer).
  app.post('/pages/create', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(CreateBody, req.body, 'send {name?} (1–100 characters; omit for "Page N")');
    // Room slug: the new page becomes an insertPage op through the room client (history on the sequencer side).
    // ID and "Page N" are minted inside `commit(build)` on the latest replica — a retry after resync
    // mints again so it does not collide with a page a peer created meanwhile.
    const room = rooms?.get(slug);
    if (room) {
      let pageId = '';
      let usedName = '';
      const r = await room.client.commit((base) => {
        const name = body.name ?? defaultPageName(base.pages);
        pageId = IdAllocator.forDocument(base).next();
        usedName = name;
        return { ops: [{ op: 'insertPage', page: { id: pageId, name, children: [] } }], description: `Added page ${JSON.stringify(name)}` };
      });
      session.activePage = pageId;
      return ok(reply, { slug, rev: r.doc.rev, page: { id: pageId, name: usedName, index: r.doc.pages.length - 1, boards: 0 } });
    }
    const data = await docLocks.run(slug, async () => {
      const doc = docAt(slug);
      if (!doc) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
      const name = body.name ?? defaultPageName(doc.pages);
      const next = structuredClone(doc);
      const pageId = IdAllocator.forDocument(next).next();
      next.pages.push({ id: pageId, name, children: [] });
      const committed: LakarDocument = { ...next, id: doc.id, rev: doc.rev + 1 };
      const entry: HistoryEntry = { rev: committed.rev, sessionId: session.id, ...authorOf(session), description: `Added page ${JSON.stringify(name)}`, opsSummary: 'pages', at: new Date().toISOString() };
      await store.commit(slug, committed, entry);
      docs.set(slug, committed);
      noteWrite(session, committed.id, doc.rev);
      return { slug, rev: committed.rev, page: { id: pageId, name, index: committed.pages.length - 1, boards: 0 } };
    });
    session.activePage = data.page.id;
    return ok(reply, data);
  });

  // Page tree outline: {page?} (name/id, default the session's active page), {depth?} 0..6 (default 2),
  // {format?} json/outline, {maxNodes?} 1–5000 (default 1000). Old input stays valid; new fields are additive.
  app.post('/pages/tree', async (req, reply) => {
    const { session, slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(TreeBody, req.body, TREE_BODY_HINT);
    const doc = docAt(slug)!;
    const resolved = resolveDocument(doc);
    const { page, index } = body.page !== undefined ? resolvePageRef(resolved, body.page.trim(), slug) : (() => { const i = activePageIndex(session, resolved); return { page: resolved.pages[i]!, index: i }; })();
    const depth = body.depth ?? INSPECT_DEPTH_DEFAULT;
    const maxNodes = body.maxNodes ?? TREE_MAXNODES_DEFAULT;
    const format = body.format ?? 'json';
    const tree = buildPageTree({ stored: doc, page: page as unknown as { id: string; name: string; children: readonly AnyNode[] }, depth, format, maxNodes, comments: openCommentCounts(doc) });
    return ok(reply, {
      docId: doc.id,
      rev: doc.rev,
      page: pageSummary(page as Page, index),
      children: tree.children,
      stats: tree.stats,
      ...(tree.outline !== undefined ? { outline: tree.outline } : {}),
      // Old `truncated` stays boolean + root `depth`; the new `truncatedReasons` explains the cause (depth/maxNodes).
      ...(tree.truncated ? { truncated: true, depth, truncatedReasons: tree.truncatedReasons } : {}),
    });
  });
}
