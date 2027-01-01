// Read-only perception for agents (spec-perceptual-parity): three `/viewer/*` routes answering
// "what is this node's effective value?" (`/viewer/computed-styles`), "which node uses this text/style/token?"
// (`/viewer/find-nodes`), and "which tokens exist + where are they used?" (`/viewer/tokens`). All read-only:
// no commit, no history, no state. Effective values come from the `resolveDocumentStages` pipeline (AD-10) —
// instance expansion + token resolution — not a reimplementation; token provenance is read from the between-stages document
// (`{$token}` refs still intact) matched against the resolved document by identical node address.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { isDeepStrictEqual } from 'node:util';
import { glyphScan } from '@lakar/check';
import type { RenderPort } from '@lakar/ports';
import {
  LakarError,
  NODE_TYPES,
  SESSION_HEADER,
  TOKEN_TYPES,
  TokenName,
  findTokenRefs,
  masterForInstance,
  resolveDocumentStages,
  tokenModeOf,
  tokenValueAt,
  visitStored,
  type LakarDocument,
  type ResolvedDocument,
} from '@lakar/schema';
import { z } from 'zod';
import type { ActiveDoc } from './agent-pages.js';
import { boardLike } from './free-nodes.js';
import type { HugHeights } from './hug-heights.js';
import { boundsMap, type BoundsTuple } from './inspect.js';

// ---------------------------------------------------------------------------
// Shared perception context
// ---------------------------------------------------------------------------

/** Generic (structural) tree node: applies to both expanded and resolved documents. */
type TreeNode = {
  id: string;
  type: string;
  name: string;
  children?: readonly TreeNode[];
} & Record<string, unknown>;

/** Stored instance info needed by introspection. */
export type StoredInstanceInfo = {
  componentId: string;
  variant?: Record<string, string>;
  props?: Record<string, string | boolean>;
};

/** Map of stored instance id → its introspection info (whole document, inside masters and slot contents too). */
export function collectInstances(stored: LakarDocument): Map<string, StoredInstanceInfo> {
  const out = new Map<string, StoredInstanceInfo>();
  visitStored(stored, ({ node }) => {
    if (node.type === 'instance' && typeof node.id === 'string' && typeof node.componentId === 'string') {
      out.set(node.id, {
        componentId: node.componentId,
        ...(node.variant ? { variant: node.variant as Record<string, string> } : {}),
        ...(node.props ? { props: node.props as Record<string, string | boolean> } : {}),
      });
    }
  });
  return out;
}

/** First address segment = id of the outermost instance owning the node; `undefined` when the node is not part of an instance expansion. */
export function ownerInstanceId(instances: ReadonlyMap<string, StoredInstanceInfo>, address: string): string | undefined {
  const first = address.split('/')[0]!;
  return instances.has(first) ? first : undefined;
}

/** A composite address (contains `/`) = a copy from instance expansion, not a stored node. */
export const isVirtualAddress = (address: string): boolean => address.includes('/');

/** Last address segment — the node's stored ID in the master/document (for readability, not a write address). */
export const lastSegment = (address: string): string => address.split('/').at(-1)!;

/** Component context for one node address; `undefined` when the node is not inside an instance expansion. */
export function componentContext(
  stored: LakarDocument,
  instances: ReadonlyMap<string, StoredInstanceInfo>,
  address: string,
): Record<string, unknown> | undefined {
  const ownerId = ownerInstanceId(instances, address);
  if (!ownerId) return undefined;
  const inst = instances.get(ownerId)!;
  const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
  return {
    instanceId: ownerId,
    componentId: inst.componentId,
    masterId: master ? (master.id as string) : inst.componentId,
    ...(master && typeof master.name === 'string' ? { componentName: master.name } : {}),
    ...(inst.variant ? { variant: inst.variant } : {}),
    ...(inst.props && Object.keys(inst.props).length ? { props: inst.props } : {}),
    // Write path marker: a composite address under this instance means an override on the instance,
    // instance root props write master properties, otherwise edit the master directly.
    source: 'instance' as const,
  };
}

/** Perception context of the active document: stored + between stages (refs intact) + resolved + node index. */
export type PerceptionContext = {
  stored: LakarDocument;
  /** Resolved document (effective values; board/default mode or forced mode). */
  resolved: ResolvedDocument;
  /** Address → between-stages node (token refs intact); structure identical to `resolved`. */
  expandedById: ReadonlyMap<string, TreeNode>;
  instances: ReadonlyMap<string, StoredInstanceInfo>;
  /** Forced mode from input (undefined = follow board themeMode/default). */
  forcedMode: string | undefined;
};

/** Build the perception context of a stored document. Errors same as `resolveDocument` (unknown mode → SCHEMA_INVALID). */
export function perceptionContext(stored: LakarDocument, opts: { mode?: string } = {}): PerceptionContext {
  const { expanded, resolved } = resolveDocumentStages(stored, opts.mode !== undefined ? { mode: opts.mode } : {});
  const expandedById = new Map<string, TreeNode>();
  const index = (n: TreeNode) => {
    expandedById.set(n.id, n);
    if (Array.isArray(n.children)) n.children.forEach(index);
  };
  for (const p of expanded.pages) for (const b of p.children) index(b as unknown as TreeNode);
  return {
    stored,
    resolved: resolved as ResolvedDocument,
    expandedById,
    instances: collectInstances(stored),
    forcedMode: opts.mode,
  };
}

/** One node found while walking the resolved document, with its location context. */
export type WalkedNode = {
  /** Canonical address in the resolved document (= node.id; composite for virtual nodes). */
  address: string;
  node: TreeNode;
  pageId: string;
  boardId: string;
  board: TreeNode;
  /** Names from the board down to this node (inclusive), e.g. ["Home", "Hero", "CTA", "Label"]. */
  path: string[];
  /** Effective token mode of the owning board (undefined when the document has no tokenModes). */
  mode: string | undefined;
  virtual: boolean;
};

/**
 * Walk every node of the resolved document (pre-order, document order; the board is the first node of each board).
 * Pure and deterministic — used by computed-styles, find-nodes, and tree outlines.
 */
export function walkResolved(ctx: PerceptionContext): WalkedNode[] {
  const out: WalkedNode[] = [];
  const modes = ctx.stored.tokenModes;
  const walk = (n: TreeNode, pageId: string, board: TreeNode, names: string[], mode: string | undefined) => {
    out.push({
      address: n.id,
      node: n,
      pageId,
      boardId: board.id,
      board,
      path: [...names, n.name],
      mode,
      virtual: isVirtualAddress(n.id),
    });
    if (Array.isArray(n.children)) for (const c of n.children) walk(c, pageId, board, [...names, n.name], mode);
  };
  for (const p of ctx.resolved.pages) {
    for (const b of p.children) {
      const board = b as unknown as TreeNode;
      walk(board, p.id, board, [], tokenModeOf(b.type === 'board' ? b : undefined, modes, ctx.forcedMode));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Token provenance (tokenSources)
// ---------------------------------------------------------------------------

export type TokenSource = { token: string; mode: string | null; value: unknown; baseValue: unknown };

/**
 * Map of dot-path → token provenance for one between-stages node (refs intact). Only properties that really
 * come from a `{$token}` reference; literal properties are left out. Paths are deterministic (`fills.0.color`,
 * `stroke.width`, …). `mode`/`value` follow the owning board's effective mode (or the forced mode).
 */
export function tokenSourcesOf(expandedNode: TreeNode | undefined, stored: LakarDocument, mode: string | undefined): Record<string, TokenSource> | undefined {
  if (!expandedNode) return undefined;
  const tokens = stored.tokens ?? {};
  const out: Record<string, TokenSource> = {};
  for (const [key, value] of Object.entries(expandedNode)) {
    if (key === 'children') continue;
    for (const ref of findTokenRefs(value)) {
      const def = tokens[ref.token];
      if (!def) continue;
      const path = [key, ...ref.path].map(String).join('.');
      out[path] = { token: ref.token, mode: mode ?? null, value: tokenValueAt(def, mode), baseValue: def.value };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

// ---------------------------------------------------------------------------
// getPath dot-path + deep equality (find_nodes matcher)
// ---------------------------------------------------------------------------

/** Value at a dot-path (`fills.0.color`); numeric segments = array index. `undefined` when the path does not exist. */
export function getPath(value: unknown, dotPath: string): unknown {
  let cur = value;
  for (const seg of dotPath.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const i = Number(seg);
      if (!Number.isInteger(i) || String(i) !== seg) return undefined;
      cur = cur[i];
    } else {
      if (!Object.hasOwn(cur, seg)) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    }
  }
  return cur;
}

export const deepEqual = isDeepStrictEqual;

// ---------------------------------------------------------------------------
// computed-styles
// ---------------------------------------------------------------------------

/** Limit of ids per call (spec). */
export const COMPUTED_IDS_MAX = 20;
/** Target bytes of a normal computed-styles response; huge string fields are truncated explicitly (not silently). */
export const COMPUTED_MAX_BYTES = 128 * 1024;
/** Minimum string field size that may be truncated when the response exceeds the target. */
const TRUNC_FIELD_BYTES = 512;

export const ComputedStylesBody = z
  .object({
    ids: z.array(z.string().min(1)).min(1, 'ids needs at least 1').max(COMPUTED_IDS_MAX, `ids allows at most ${COMPUTED_IDS_MAX}`),
    mode: z.string().min(1).optional(),
    includeBounds: z.boolean().optional(),
  })
  .strict();
export const COMPUTED_STYLES_HINT = `send {ids:[id, …]} (1–${COMPUTED_IDS_MAX} node/board ids or composite addresses <instanceId>/<masterNodeId>), mode? (force one token mode), includeBounds? (default true; false = no render)`;

/** Resolved node without `children` (the computed-styles `node` payload). */
const nodePayload = (n: TreeNode): Record<string, unknown> => {
  const { children: _c, ...rest } = n;
  return rest;
};

export type ComputedEntry = {
  walked: WalkedNode;
  expandedNode: TreeNode | undefined;
  tokenSources: Record<string, TokenSource> | undefined;
  component: Record<string, unknown> | undefined;
};

/** Shape of one computed-styles node entry before bounds and truncation. */
export function computedEntry(ctx: PerceptionContext, walked: WalkedNode): ComputedEntry {
  const expandedNode = ctx.expandedById.get(walked.address);
  return {
    walked,
    expandedNode,
    tokenSources: tokenSourcesOf(expandedNode, ctx.stored, walked.mode),
    component: componentContext(ctx.stored, ctx.instances, walked.address),
  };
}

function entryJson(entry: ComputedEntry, requestedId: string, bounds: BoundsTuple | undefined): Record<string, unknown> {
  const { walked } = entry;
  return {
    requestedId,
    address: walked.address,
    id: lastSegment(walked.address),
    type: walked.node.type,
    name: walked.node.name,
    pageId: walked.pageId,
    boardId: walked.boardId,
    mode: walked.mode ?? null,
    path: walked.path,
    ...(walked.virtual ? { virtual: true } : {}),
    ...(bounds ? { bounds } : {}),
    node: nodePayload(walked.node),
    ...(entry.tokenSources ? { tokenSources: entry.tokenSources } : {}),
    ...(entry.component ? { component: entry.component } : {}),
  };
}

/**
 * Truncate huge string fields in the node payload explicitly until the response fits `maxBytes`: the largest candidate
 * first, values cut to 512 bytes + '…', and every cut recorded in `truncatedFields`
 * ({address, path, bytes} — bytes = original size). No cut → no entry and `truncated` absent.
 */
export function truncateComputedPayloads(
  entries: { address: string; json: Record<string, unknown> }[],
  byteSize: () => number,
  maxBytes = COMPUTED_MAX_BYTES,
): { address: string; path: string; bytes: number }[] {
  const cut: { address: string; path: string; bytes: number }[] = [];
  /** String field candidates inside `node` (recursive), largest first. */
  const candidates = () => {
    const out: { address: string; path: string; value: string; bytes: number; set: (v: string) => void }[] = [];
    for (const { address, json } of entries) {
      const walk = (v: unknown, path: (string | number)[], parent: Record<string, unknown> | unknown[] | undefined, key: string | number | undefined) => {
        if (typeof v === 'string') {
          const bytes = Buffer.byteLength(v);
          if (bytes > TRUNC_FIELD_BYTES && parent !== undefined && key !== undefined) {
            out.push({
              address,
              path: path.map(String).join('.'),
              value: v,
              bytes,
              set: (nv) => {
                (parent as Record<string, unknown>)[key as string] = nv;
              },
            });
          }
        } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i], v, i));
        else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...path, k], v as Record<string, unknown>, k);
      };
      walk(json.node, ['node'], undefined, undefined);
    }
    return out.sort((a, b) => b.bytes - a.bytes || a.address.localeCompare(b.address) || a.path.localeCompare(b.path));
  };
  for (;;) {
    if (byteSize() <= maxBytes) break;
    const big = candidates()[0];
    if (!big) break;
    // UTF-8 safe byte cut: take a byte prefix then fix it to a character boundary.
    const prefix = Buffer.from(big.value).subarray(0, TRUNC_FIELD_BYTES).toString();
    big.set(`${prefix}…`);
    cut.push({ address: big.address, path: big.path, bytes: big.bytes });
  }
  return cut;
}

// ---------------------------------------------------------------------------
// find-nodes
// ---------------------------------------------------------------------------

export const FIND_LIMIT_MAX = 200;
export const FIND_LIMIT_DEFAULT = 50;
/** Character limit of text previews in find_nodes results. */
export const FIND_PREVIEW_MAX = 80;

const DotPathRecord = z.record(z.string().min(1), z.unknown());
export const FindNodesBody = z
  .object({
    type: z.union([z.enum(NODE_TYPES), z.array(z.enum(NODE_TYPES)).min(1)]).optional(),
    name: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    token: TokenName.optional(),
    props: DotPathRecord.optional(),
    styles: DotPathRecord.optional(),
    within: z.string().min(1).optional(),
    includeBounds: z.boolean().optional(),
    limit: z.number().int().min(1).max(FIND_LIMIT_MAX).optional(),
  })
  .strict();
export const FIND_NODES_HINT =
  `send filters (AND): {type?, name?, text?, token?, props?, styles?, within?, includeBounds?, limit?} — ` +
  `type = ${NODE_TYPES.join('|')}  (or an array); name/text case-insensitive substring; token = token name (e.g. colors.brand); ` +
  `props/styles = dot-path → exact value (props before tokens are resolved, styles after); within = page/board/node id or instance address; limit 1–${FIND_LIMIT_MAX} (default ${FIND_LIMIT_DEFAULT})`;

export type FindQuery = z.output<typeof FindNodesBody>;

type FindScope = { kind: 'all' } | { kind: 'page'; id: string } | { kind: 'board'; id: string } | { kind: 'node'; address: string };

/** Resolve `within` into a scan scope; NOT_FOUND when it matches no page/board/node. */
export function findScope(ctx: PerceptionContext, within: string | undefined, slug: string): FindScope {
  if (within === undefined) return { kind: 'all' };
  const page = ctx.resolved.pages.find((p) => p.id === within);
  if (page) return { kind: 'page', id: page.id };
  for (const p of ctx.resolved.pages) for (const b of p.children) if (b.id === within) return { kind: 'board', id: within };
  if (walkResolved(ctx).some((w) => w.address === within)) return { kind: 'node', address: within };
  throw new LakarError('NOT_FOUND', `within ${within} does not exist in document ${slug} (not a page, board, node id, or instance address)`, {
    hint: 'use an id from list_pages / list_boards / get_page_tree, or a composite address <instanceId>/<masterNodeId>',
  });
}

/** True when node `w` is in scope (target subtree = through the ancestor chain, including the target itself). */
function inScope(w: WalkedNode, scope: FindScope, ancestorsOf: ReadonlyMap<string, readonly string[]>): boolean {
  switch (scope.kind) {
    case 'all':
      return true;
    case 'page':
      return w.pageId === scope.id;
    case 'board':
      return w.boardId === scope.id;
    case 'node':
      return w.address === scope.address || (ancestorsOf.get(w.address)?.includes(scope.address) ?? false);
  }
}

/** Effective node type for the `type` filter: the resolved type, plus 'instance' for an instance expansion root. */
function matchesType(w: WalkedNode, ctx: PerceptionContext, wanted: readonly string[]): boolean {
  if (wanted.includes(w.node.type)) return true;
  if (wanted.includes('instance') && ownerInstanceId(ctx.instances, w.address) !== undefined && !w.virtual) return true;
  return false;
}

export type FindMatch = { walked: WalkedNode; matched: string[] };

/** Evaluate all filters (AND) against one node; `undefined` when any one fails. */
export function matchNode(w: WalkedNode, ctx: PerceptionContext, query: FindQuery): FindMatch | undefined {
  const matched: string[] = [];
  if (query.type !== undefined) {
    const wanted = Array.isArray(query.type) ? query.type : [query.type];
    if (!matchesType(w, ctx, wanted)) return undefined;
    matched.push('type');
  }
  if (query.name !== undefined) {
    if (!w.node.name.toLowerCase().includes(query.name.toLowerCase())) return undefined;
    matched.push('name');
  }
  if (query.text !== undefined) {
    const content = w.node.content;
    if (typeof content !== 'string' || !content.toLowerCase().includes(query.text.toLowerCase())) return undefined;
    matched.push('text');
  }
  const expandedNode = ctx.expandedById.get(w.address);
  if (query.token !== undefined) {
    // Token references are looked up on the expanded node BEFORE resolution ({$token} refs intact).
    const paths: string[] = [];
    if (expandedNode) {
      for (const [key, value] of Object.entries(expandedNode)) {
        if (key === 'children') continue;
        for (const ref of findTokenRefs(value)) if (ref.token === query.token) paths.push([key, ...ref.path].map(String).join('.'));
      }
    }
    if (!paths.length) return undefined;
    matched.push(...paths.map((p) => `token:${p}`));
  }
  if (query.props !== undefined) {
    // props: raw values on the expanded node before tokens are replaced — literals and {$token} stay distinct.
    for (const [path, expected] of Object.entries(query.props)) {
      if (!deepEqual(expandedNode ? getPath(expandedNode, path) : undefined, expected)) return undefined;
      matched.push(`props.${path}`);
    }
  }
  if (query.styles !== undefined) {
    // styles: effective values after token resolution in board/default mode.
    for (const [path, expected] of Object.entries(query.styles)) {
      if (!deepEqual(getPath(w.node, path), expected)) return undefined;
      matched.push(`styles.${path}`);
    }
  }
  return { walked: w, matched };
}

/** Run a find_nodes query on the context; deterministic (document order). */
export function runFindNodes(ctx: PerceptionContext, query: FindQuery, slug: string): { scope: FindScope; matches: FindMatch[] } {
  const scope = findScope(ctx, query.within, slug);
  // Ancestor chain per address for node scopes (composite address subtrees included).
  const ancestorsOf = new Map<string, readonly string[]>();
  if (scope.kind === 'node') {
    const walkAnc = (n: TreeNode, anc: readonly string[]) => {
      ancestorsOf.set(n.id, anc);
      if (Array.isArray(n.children)) for (const c of n.children) walkAnc(c, [...anc, n.id]);
    };
    for (const p of ctx.resolved.pages) for (const b of p.children) walkAnc(b as unknown as TreeNode, []);
  }
  const matches: FindMatch[] = [];
  for (const w of walkResolved(ctx)) {
    if (!inScope(w, scope, ancestorsOf)) continue;
    const m = matchNode(w, ctx, query);
    if (m) matches.push(m);
  }
  return { scope, matches };
}

// ---------------------------------------------------------------------------
// list-tokens (list_tokens)
// ---------------------------------------------------------------------------

export const TOKENS_USES_MAX_DEFAULT = 20;
export const TOKENS_USES_MAX = 100;

export const TokensBody = z
  .object({
    type: z.enum(TOKEN_TYPES).optional(),
    includeUses: z.boolean().optional(),
    maxUses: z.number().int().min(1).max(TOKENS_USES_MAX).optional(),
  })
  .strict();
export const TOKENS_HINT = `send {} (all tokens), {type} (one of ${TOKEN_TYPES.join('|')}), {includeUses:true, maxUses?} (usage scan; maxUses 1–${TOKENS_USES_MAX}, default ${TOKENS_USES_MAX_DEFAULT})`;

export type TokenUseEntry = { nodeId: string; address: string; boardId: string; pageId: string; prop: string };

/**
 * Scan token usage on the STORED document: node properties (except children), instance props/overrides, and slot
 * contents — slot contents are reported on the slot node itself, not the owning instance. Result: token name → usage
 * entries in document order (deterministic).
 */
export function scanTokenUses(stored: LakarDocument): Map<string, TokenUseEntry[]> {
  const out = new Map<string, TokenUseEntry[]>();
  const put = (token: string, use: TokenUseEntry) => {
    const list = out.get(token) ?? [];
    list.push(use);
    if (!out.has(token)) out.set(token, list);
  };
  const scanNode = (node: Record<string, unknown>, pageId: string, boardId: string) => {
    const nodeId = typeof node.id === 'string' ? node.id : '';
    for (const [key, value] of Object.entries(node)) {
      // children/slots hold other nodes: scanned as their own nodes, so a prop is reported on its owner.
      if (key === 'children' || key === 'slots') continue;
      for (const ref of findTokenRefs(value)) {
        put(ref.token, { nodeId, address: nodeId, boardId, pageId, prop: [key, ...ref.path].map(String).join('.') });
      }
    }
  };
  const walk = (node: Record<string, unknown>, pageId: string, boardId: string) => {
    scanNode(node, pageId, boardId);
    if (Array.isArray(node.children)) for (const c of node.children) walk(c as Record<string, unknown>, pageId, boardId);
    if (node.type === 'instance' && node.slots !== null && typeof node.slots === 'object') {
      for (const list of Object.values(node.slots as Record<string, unknown>)) {
        if (Array.isArray(list)) for (const c of list) walk(c as Record<string, unknown>, pageId, boardId);
      }
    }
  };
  for (const p of stored.pages) {
    for (const b of p.children) {
      // Free nodes (v20): non-board page roots are visited like board children.
      if (b.type !== 'board') {
        walk(b as unknown as Record<string, unknown>, p.id, b.id);
        continue;
      }
      scanNode(b as unknown as Record<string, unknown>, p.id, b.id);
      for (const c of b.children) walk(c as unknown as Record<string, unknown>, p.id, b.id);
    }
  }
  return out;
}

/** Pure list_tokens payload (no route): token definitions + effective per mode + optional usage. */
export function listTokensPayload(stored: LakarDocument, query: z.output<typeof TokensBody>): Record<string, unknown> {
  const defs = Object.entries(stored.tokens ?? {});
  const modes = stored.tokenModes ?? [];
  const uses = query.includeUses === true ? scanTokenUses(stored) : undefined;
  const maxUses = query.maxUses ?? TOKENS_USES_MAX_DEFAULT;
  const tokens = defs
    .filter(([, def]) => query.type === undefined || def.type === query.type)
    .map(([name, def]) => {
      // Documents without modes: one default entry so consumers need no special branch.
      const effective = modes.length
        ? Object.fromEntries(modes.map((m) => [m, tokenValueAt(def, m)]))
        : { default: def.value };
      const base: Record<string, unknown> = { name, type: def.type, value: def.value, effective };
      if (uses) {
        const list = uses.get(name) ?? [];
        base.uses = { count: list.length, truncated: list.length > maxUses, nodes: list.slice(0, maxUses) };
      }
      return base;
    });
  return { modes, count: tokens.length, tokens };
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });

export type PerceptionRoutesOptions = {
  docs: Map<string, LakarDocument>;
  activeDoc: ActiveDoc;
  rooms?: { doc(slug: string): LakarDocument | undefined };
  render: RenderPort<ResolvedDocument>;
  /** Board icons unknown to the catalog → ICON_UNKNOWN before render (same as inspect). */
  assertIcons: (doc: ResolvedDocument, board: ResolvedDocument['pages'][number]['children'][number]) => void;
  /** Hug board height cache: measure records like inspect (optional for tests). */
  hugs?: HugHeights;
};

export function registerPerceptionRoutes(app: FastifyInstance, { docs, activeDoc, rooms, render, assertIcons, hugs }: PerceptionRoutesOptions): void {
  const docAt = (slug: string): LakarDocument | undefined => docs.get(slug) ?? rooms?.doc(slug);

  /** Measure each board once per batch; results merged into one address → bounds map. Errors passed on (like inspect). */
  const measureBoards = async (ctx: PerceptionContext, boardIds: ReadonlySet<string>): Promise<Map<string, BoundsTuple>> => {
    const out = new Map<string, BoundsTuple>();
    for (const boardId of boardIds) {
      const root = ctx.resolved.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
      if (!root) continue;
      const board = boardLike(root);
      assertIcons(ctx.resolved, board);
      const m = await render.measure(ctx.resolved, boardId, { allowGlyphs: glyphScan(board).allowGlyphs });
      hugs?.record(ctx.resolved, new Map([[boardId, m]]));
      for (const [id, b] of boundsMap(boardId, m)) out.set(id, b);
    }
    return out;
  };

  // get_computed_styles (P0): effective node values after instance expansion + token resolution, with provenance.
  app.post('/viewer/computed-styles', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ComputedStylesBody, req.body, COMPUTED_STYLES_HINT);
    const stored = docAt(slug)!;
    const ctx = perceptionContext(stored, body.mode !== undefined ? { mode: body.mode } : {});
    const walked = walkResolved(ctx);
    const byAddress = new Map(walked.map((w) => [w.address, w]));
    const found: { requestedId: string; entry: ComputedEntry }[] = [];
    const missing: { requestedId: string; reason: string }[] = [];
    for (const id of body.ids) {
      const w = byAddress.get(id);
      if (!w) missing.push({ requestedId: id, reason: 'NOT_FOUND' });
      else found.push({ requestedId: id, entry: computedEntry(ctx, w) });
    }
    if (!found.length) {
      throw new LakarError('NOT_FOUND', `none of the ids exist in document ${slug}: ${body.ids.join(', ')}`, {
        hint: 'use ids from get_page_tree / list_boards / find_nodes; reach instance content through composite addresses <instanceId>/<masterNodeId>',
      });
    }
    // Bounds: one measure per board referenced by the batch (not per node); includeBounds:false = no render.
    const bounds = body.includeBounds === false ? new Map<string, BoundsTuple>() : await measureBoards(ctx, new Set(found.map((f) => f.entry.walked.boardId)));
    const entries = found.map(({ requestedId, entry }) => ({ address: entry.walked.address, json: entryJson(entry, requestedId, bounds.get(entry.walked.address)) }));
    const baseBody = (): Record<string, unknown> => ({
      docId: stored.id,
      slug,
      rev: stored.rev,
      ...(body.mode !== undefined ? { requestedMode: body.mode } : {}),
      nodes: entries.map((e) => e.json),
      ...(missing.length ? { missing } : {}),
    });
    const truncatedFields = truncateComputedPayloads(entries, () => Buffer.byteLength(JSON.stringify(baseBody())));
    const data = baseBody();
    if (truncatedFields.length) {
      data.truncated = true;
      data.truncatedFields = truncatedFields;
    }
    return ok(reply, data);
  });

  // find_nodes (P0): read-only query across the active document by type/name/text/token/props/styles.
  app.post('/viewer/find-nodes', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(FindNodesBody, req.body, FIND_NODES_HINT);
    // At least one criterion — an empty query means "match everything", almost surely a caller mistake.
    if (body.type === undefined && body.name === undefined && body.text === undefined && body.token === undefined && body.props === undefined && body.styles === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'find_nodes needs at least one criterion (type/name/text/token/props/styles)', { hint: FIND_NODES_HINT });
    }
    const stored = docAt(slug)!;
    const ctx = perceptionContext(stored);
    const { matches } = runFindNodes(ctx, body, slug);
    const limit = body.limit ?? FIND_LIMIT_DEFAULT;
    const shown = matches.slice(0, limit);
    const bounds = body.includeBounds === true ? await measureBoards(ctx, new Set(shown.map((m) => m.walked.boardId))) : new Map<string, BoundsTuple>();
    const nodes = shown.map((m) => {
      const w = m.walked;
      const content = w.node.content;
      return {
        address: w.address,
        id: lastSegment(w.address),
        type: w.node.type,
        name: w.node.name,
        pageId: w.pageId,
        boardId: w.boardId,
        mode: w.mode ?? null,
        path: w.path,
        ...(w.virtual ? { virtual: true } : {}),
        matched: m.matched,
        ...(typeof content === 'string' ? { preview: content.length > FIND_PREVIEW_MAX ? `${content.slice(0, FIND_PREVIEW_MAX)}…` : content } : {}),
        ...(body.includeBounds === true && bounds.get(w.address) ? { bounds: bounds.get(w.address) } : {}),
      };
    });
    const query = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    return ok(reply, {
      docId: stored.id,
      slug,
      rev: stored.rev,
      query,
      total: matches.length,
      truncated: matches.length > shown.length,
      nodes,
    });
  });

  // list_tokens (P1): token + mode introspection + optional usage. includeUses:false = no scan (very cheap).
  app.post('/viewer/tokens', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(TokensBody, req.body, TOKENS_HINT);
    const stored = docAt(slug)!;
    return ok(reply, { docId: stored.id, slug, rev: stored.rev, ...listTokensPayload(stored, body) });
  });
}
