// API surface of the `execute` snippet (AD-7) — defined ONCE here: the public types with JSDoc
// (`LakarApi`) and the runtime table `API` (signature, doc, tested example, host implementation).
// No IO. All read ops work on the transaction working copy and return copies.
import { isPlainObject, type Transaction } from '@lakar/core';
import type { CssVariableSkip, CssVariablesPort, DtcgPort, DtcgSkip, IconCatalogMatch, IconCatalogPort, PhotoInfo, PhotoLibraryPort } from '@lakar/ports';
import {
  CUSTOM_ICON_LIB,
  ICON_SEARCH_DEFAULT_LIMIT,
  ICON_SEARCH_MAX_LIMIT,
  ID_PATTERN,
  LakarError,
  NODE_ADDRESS_PATTERN,
  NODE_TYPES,
  analyzePrototypeFlows,
  expandedDocumentNodeAt,
  requireCustomIcon,
  searchCustomIcons,
  type AnyNode,
  type ErrorCode,
  type LakarDocument as Doc,
  type NodeInput,
  type NodeType,
} from '@lakar/schema';

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

/** Maximum successful mutation ops per snippet; more than this → EXEC_ERROR + rollback. */
export const MAX_OPS = 5000;
/** Default time limit of one snippet (ms). */
export const DEFAULT_TIMEOUT_MS = 2000;
/** Maximum size of `keep` (JSON, UTF-8). */
export const KEEP_MAX_BYTES = 64 * 1024;
/** Maximum size of `value` (JSON, UTF-8) before truncation. */
export const VALUE_MAX_BYTES = 32 * 1024;
/** `console.log` limit per snippet. */
export const LOG_MAX_LINES = 100;
export const LOG_MAX_BYTES = 16 * 1024;
/** Default distance between boards for `place`. */
export const DEFAULT_PLACE_GAP = 80;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Flat view of a node (copy): all stored properties as they are (token refs `{$token}` are not
 * resolved) + read-only derived fields `parentId`, `path`, and `childIds` (board/frame only).
 * Does not include `children`. Do not send a whole view back to `update`/`replace`/`add`.
 */
export type NodeView = {
  id: string;
  type: NodeType;
  name: string;
  /** Parent ID; `null` for page children (a board or a v20 free node). */
  parentId: string | null;
  /** Names from the board down to this node, e.g. `['Home', 'Hero', 'Title']`. */
  path: string[];
  /** Direct child IDs (document order); only on board/frame. */
  childIds?: string[];
  /** `height:'hug'` board: measured height of the last render before the snippet (not measured yet → absent). */
  measuredHeight?: number;
  [prop: string]: unknown;
};

/** `find` query. All keys optional; without keys = all nodes. */
export type FindQuery = {
  type?: NodeType;
  /** String = exact name; RegExp = matching name (run in the sandbox). */
  name?: string | RegExp;
  /** Board/frame ID: only descendants of this node. */
  within?: string;
};

/** `place` options. */
export type PlaceOptions = {
  /** Reference board ID: a position is searched to the right of that board, then below it. */
  near?: string;
  /** Minimum distance between boards (default 80). */
  gap?: number;
};

export type Point = { x: number; y: number };

/** `arrange` options: one mode per call. */
export type ArrangeOptions =
  | { mode: 'align'; align: 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom' }
  | { mode: 'spread'; axis: 'x' | 'y'; gap?: number }
  | { mode: 'grid'; cols: number; gap?: number };

/** `analyze` options. */
export type AnalyzeOptions = {
  /** Node ID: audit only its subtree (itself included). Without scope = the whole document. */
  scope?: string;
  /** Max entries per category (default 10). */
  limit?: number;
  /** Minimum members of a reported repeated structure group (default 3). */
  minCluster?: number;
};

/** Frequency of one value: a number for px, a hex string for colors, `"$token <name>"` for token references. */
export type AnalyzeFreq = { value: number | string; count: number };
/** `analyze` result. */
export type AnalyzeReport = {
  /** Number of audited nodes (scope included). */
  nodes: number;
  /** Colors in fills/strokes/shadows/text/icon color, by frequency. `tokenColors`+`literalColors` = total uses. */
  colors: AnalyzeFreq[];
  literalColors: number;
  tokenColors: number;
  /** family/weight/size combinations on text nodes. */
  typography: { family: number | string; weight: number | string; size: number | string; count: number }[];
  /** `gap`/`columnGap`/`rowGap` values and `padding` components on containers. */
  spacing: { gaps: AnalyzeFreq[]; paddings: AnalyzeFreq[] };
  /** Same shaped subtrees appearing ≥ `minCluster` times (component candidates). `shape` = node type + child types, recursive. */
  clusters: { shape: string; count: number; ids: string[] }[];
};

/** `diff` options. */
export type DiffOptions = {
  /** Node ID: diff only its subtree (itself included). Without scope = the whole document. */
  scope?: string;
  /** Max entries per category (default 50). `summary` still holds the real totals. */
  limit?: number;
};

/** Node reference in the `diff` report. */
export type DiffRef = { id: string; type: NodeType; name: string; path: string };
/** Node with changed properties (same id). No `from` = new property; no `to` = property removed. */
export type DiffChange = DiffRef & { props: Record<string, { from?: unknown; to?: unknown }> };
/** Node that moved parent and/or sibling order. */
export type DiffMove = DiffRef & { from: { parentId: string | null; index: number }; to: { parentId: string | null; index: number } };
/** `diff` result — structural changes of this snippet against the initial document. */
export type DiffReport = {
  added: DiffRef[];
  removed: DiffRef[];
  changed: DiffChange[];
  moved: DiffMove[];
  /** Changed document root keys (tokens, tokenModes, flows, …; pages are reported through nodes). */
  docChanged: string[];
  /** Totals per category (not cut by `limit`). */
  summary: { added: number; removed: number; changed: number; moved: number };
};

/** `iconSearch` options. */
export type IconSearchOptions = {
  /** Limit to one library: `lucide` (UI icons), `simple-icons` (brand logos), or `custom` (icons owned by this document). */
  lib?: 'lucide' | 'simple-icons' | 'custom';
  /** Number of results (default 10, max 50). */
  limit?: number;
};

/** One `iconSearch` result. `aliasOf` is present when `icon` is an alias (value = canonical name). */
export type IconSearchMatch = IconCatalogMatch<'lucide' | 'simple-icons' | 'custom'>;

/** Node properties for `add`/`replace` (closed v1 catalog), without `id`/`children`. */
export type NodeProps = NodeInput;
/** Shallow patch for `update`/`duplicate`; `null` removes an optional property. */
export type NodePatch = Record<string, unknown>;

/** Token type (AD-11). */
export type TokenTypeName = 'color' | 'radius' | 'spacing' | 'container' | 'breakpoint' | 'fontFamily' | 'fontWeight' | 'fontSize' | 'lineHeight' | 'letterSpacing';
/** Typed token; `modes` = values per theme mode (keys from `setTokenModes`). */
export type TokenDefinition = { type: TokenTypeName; value: string | number; modes?: Record<string, string | number> };
/** `getTokens` result: a copy of the document tokens + `tokenModes` (`[]` when absent). */
export type TokensView = { tokens: Record<string, TokenDefinition>; modes: string[] };
/** `importCssVariables` result. */
export type CssImportResult = {
  tokens: { variable: string; token: string; type: TokenTypeName; status: 'new' | 'update' }[];
  /** Document `tokenModes` after the import. */
  modes: string[];
  skipped: CssVariableSkip[];
};
/** `importDtcgTokens` result. `path` = DTCG path (= `token`); `alias` = raw target `{a.b}` when `$value` is a reference. */
export type DtcgImportResult = {
  tokens: { path: string; token: string; type: TokenTypeName; status: 'new' | 'update'; alias?: string }[];
  /** Document `tokenModes` after the import. */
  modes: string[];
  skipped: DtcgSkip[];
};

/** Global functions available in the `execute` snippet. */
export interface LakarApi {
  /**
   * Add a node to board/frame `parentId` (null = page, boards only). Returns the new 8 character ID.
   *
   * `icon` node ({type:'icon', lib:'lucide'|'simple-icons', icon, size, color?, strokeWidth?, filled?}): `icon` = the
   * canonical icon name of the library (aliases are converted automatically, e.g. lucide `home` → `house`); `name` = layer name (default
   * `Icon / <lib> / <icon>`); `version` is filled automatically with the installed library version (do not send it). An unknown
   * name → ICON_UNKNOWN + 3 suggestions (search with `iconSearch`).
   * Lucide drawing: stroke = `color` (default #000000), `strokeWidth` in units of the 24 grid (default 2), round
   * caps/joins, `filled: true` fills the shape with `color`. Simple-icons (brand logos only): fill = `color` (default
   * brand color), `strokeWidth`/`filled` ignored. Node box = `size`×`size`.
   */
  add(parentId: string | null, node: NodeProps): string;
  /** Shallow merge of properties; `null` removes an optional property. `type`/`id`/`children` cannot be changed. */
  update(id: string, patch: NodePatch): void;
  /** Replace all properties (the type may change); ID, position, and children (when the new type is frame/board) stay. */
  replace(id: string, node: NodeProps): void;
  /** Move a node to board/frame `parentId` at `index` (default end); `null` = board order on the page. */
  move(id: string, parentId: string | null, index?: number): void;
  /** Copy a node + subtree with new IDs right after the source; `patch` is merged into the copy root. Returns the new root ID. */
  duplicate(id: string, patch?: NodePatch): string;
  /** Remove a node with its subtree. A removed master detaches all its instances in the same commit. */
  remove(id: string): void;
  /**
   * Line up node positions (absolute document coordinates): `align` an edge/center of the group box, `spread` even
   * spacing on one axis (fixed gap or evenly divided), `grid` rearrange into rows×columns. Nodes must be
   * absolutely positioned (`position:'absolute'` with x/y) or boards — auto layout children have no x/y.
   */
  arrange(ids: string[], opts: ArrangeOptions): { moved: number };
  /**
   * Make a node a component master (`{props, slots}`; without an argument = `{props:[], slots:[]}` when not yet a master) or
   * drop master status (`null`, its instances are detached). Instance: `add(parent, {type:'instance', name, componentId})`.
   */
  setComponent(id: string, component?: Record<string, unknown> | null): void;
  /** Remove the override at `address` (instance ID = root, or `<instanceId>/<masterNodeId>`); `props` = only those properties. */
  resetOverride(address: string, props?: string[]): void;
  /** Replace an instance with ordinary nodes with new IDs (props/overrides/slots applied). `null` when the instance is hidden (removed). */
  detach(id: string): string | null;
  /**
   * Merge tokens into the document; `null` removes a token. Flat value: existing token → replace `value` (type/modes stay),
   * new token → type inferred from the slots that reference it. An object `{type, value, modes?}` replaces the token.
   */
  setTokens(map: Record<string, string | number | TokenDefinition | null>): void;
  /** List of document theme modes (first element = default); `null` removes it. A board picks a mode through `themeMode`. */
  setTokenModes(modes: string[] | null): void;
  /** Replace the whole list of prototype flows (`{id, name, startBoardId}`; full list, not a patch); `null` removes `flows`. */
  setFlows(flows: { id: string; name: string; startBoardId: string }[] | null): void;
  /** Replace the interactions list of one node/board; `null` removes the key. Composite instance addresses are supported. */
  setInteractions(id: string, interactions: Record<string, unknown>[] | null): void;
  /** Read the interactions of one node/board, or all interaction owners when `id` is not given. */
  getInteractions(id?: string): unknown;
  /** Prototype graph analysis: starting points, reachable, dead ends, SCC cycles, dangling targets. */
  listFlows(): unknown;
  /** Rename a token along with every `{$token}` ref in the document (one commit). */
  renameToken(from: string, to: string): void;
  /** Document keyframes table (v17), as it is. */
  getKeyframes(): Record<string, unknown>;
  /** Merge/replace keyframes definitions; null removes (when not referenced). */
  setKeyframes(map: Record<string, unknown>): void;
  /** Rename keyframes + all references atomically. */
  renameKeyframe(from: string, to: string): void;
  /** The file's own fonts (v26): name → license, source and font files. Empty object when there are none. */
  getFonts(): Record<string, unknown>;
  /** Adds or replaces fonts of the file; `null` removes one, and its texts use an installed font again. */
  setFonts(map: Record<string, unknown>): void;
  /**
   * Create typed tokens from a CSS variables stylesheet (`:root` = default values, `[data-theme="dark"]` = mode `dark`);
   * new modes are registered, tokens with the same name are updated (modes not named by the CSS stay). Unmapped variables are reported in `skipped`.
   */
  importCssVariables(css: string): CssImportResult;
  /**
   * Create typed tokens from W3C DTCG JSON (nested groups → names joined with `.`; `$extensions.mode` = theme mode;
   * `$extensions["com.lakar"].type` = original Lakar type; alias `{a.b}` is resolved to the target value). New modes are
   * registered, tokens with the same name are updated; unsupported entries are reported in `skipped`.
   */
  importDtcgTokens(json: string): DtcgImportResult;
  /** Read one node (flat copy). */
  get(id: string): NodeView;
  /** Find nodes in document order. */
  find(query?: FindQuery): NodeView[];
  /** Direct children of a node (`null` = boards on the page). */
  children(id: string | null): NodeView[];
  /** Document tokens (stored shape) and the list of theme modes (`[]` without modes). */
  getTokens(): TokensView;
  /**
   * Audit design consistency within `scope` (board/page/frame id; without an argument = the whole document): frequency of
   * colors (literal vs `$token`), typography (family/weight/size), spacing (gap/padding), and repeated structures
   * worth making into components. Run before reporting done — tidy output usually has few distinct values.
   */
  analyze(opts?: AnalyzeOptions): AnalyzeReport;
  /**
   * Structural changes of the document since this snippet started (baseline = the initial document of this execute, not the last commit):
   * `added`/`removed` nodes, `changed` (property differences of the same id; `children`/`slots` are reported through moved/added/removed),
   * `moved` (parent or sibling order changed), and `docChanged` (changed root keys: tokens, tokenModes, flows, …).
   * Run at the end of a snippet to verify before commit.
   */
  diff(opts?: DiffOptions): DiffReport;
  /** Non overlapping position for a new board of size `w`×`h`. */
  place(w: number, h: number | 'hug', opts?: PlaceOptions): Point;
  /**
   * Search icons in the installed catalog (lucide = UI icons, simple-icons = brand logos). Ordered by relevance: exact name >
   * name/alias prefix > name token > exact tag > partial tag. Use the resulting `lib` + `icon` in an icon node.
   */
  iconSearch(query: string, opts?: IconSearchOptions): IconSearchMatch[];
  /**
   * Imported stock photo for a `photo_search` ref (e.g. `'unsplash:Kq3wLm8xT0a'` or `'wikimedia:12345678'`). The ref must be written literally in the code
   * (`photo('unsplash:Kq3wLm8xT0a')`): the daemon imports it before the snippet runs. Use `assetId` in a fill
   * `{type:'image', assetId, fit:'cover'}`; `credit` = ready to use credit line.
   */
  photo(ref: string): PhotoInfo;
}

/** Host context for one snippet. */
export type ApiContext = {
  tx: Transaction;
  /** Live working copy of the transaction (read-only). */
  view(): Readonly<Doc>;
  /** Document when the snippet started (`diff` baseline; frozen copy, read-only). */
  baseDoc(): Readonly<Doc>;
  /** Called after every successful mutation op; throws when `MAX_OPS` is exceeded. */
  countOp(): void;
  /** Icon catalog (icon node canonicalization, `iconSearch`). */
  icons: IconCatalogPort;
  /** Imported photos (`photo`); absent → every `photo()` is NOT_FOUND. */
  photos?: PhotoLibraryPort;
  /** CSS variables parser (`importCssVariables`), injected by the daemon from @lakar/render; absent → EXEC_ERROR. */
  cssVariables?: CssVariablesPort;
  /** W3C DTCG JSON parser (`importDtcgTokens`), injected by the daemon from @lakar/codegen; absent → EXEC_ERROR. */
  dtcg?: DtcgPort;
  /**
   * Measured height of `height:'hug'` boards (last render before the snippet; spec-board-hug-height). Used by `place` and
   * `measuredHeight` in the board view. No entry (e.g. a board new in this snippet) = not measured yet.
   */
  boardHeights?: ReadonlyMap<string, number>;
  /**
   * Active page ID of the session (story 9.2): target of `add(null,…)`, `children(null)`, and `place()`. Absent (the session never
   * called switch_page, non session callers) → first page, the old behaviour.
   */
  activePageId?: string;
};

/** Maximum size of an `importCssVariables` stylesheet (characters). */
export const CSS_IMPORT_MAX_CHARS = 256 * 1024;
/** Maximum size of `importDtcgTokens` JSON (characters). */
export const DTCG_IMPORT_MAX_CHARS = 256 * 1024;

/** Photo ref format (`photo_search`): `unsplash:<id>`, `wikimedia:<pageid>`, `openverse:<uuid>`, or `pexels:<id>` (old). */
export const PHOTO_REF_PATTERN = /^(?:unsplash:[A-Za-z0-9_-]{6,32}|(?:pexels|openverse):[A-Za-z0-9-]{1,64}|wikimedia:\d{1,12})$/;
const PHOTO_REF_LITERAL = /photo\(\s*(['"])((?:unsplash|pexels|wikimedia|openverse):[A-Za-z0-9_-]{1,64})\1/g;

/**
 * Literal photo refs in snippet code (`photo('unsplash:<id>')` / `photo('wikimedia:123')` / `photo("openverse:<uuid>")`), unique, in order of appearance.
 * The daemon imports them before the snippet runs (the snippet is synchronous, without network).
 */
export function photoRefsInCode(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(PHOTO_REF_LITERAL)) out.add(m[2]!);
  return [...out];
}

export type ApiFunction = {
  kind: 'op' | 'read';
  /** Signature for documentation (`api.md` is generated from here by `scripts/gen-skill-api.mjs`). */
  signature: string;
  doc: string;
  returns: string;
  errors: readonly ErrorCode[];
  /** Standalone snippet that succeeds on an empty document (tested). */
  example: string;
  /** Host implementation; arguments are already JSON values dumped from QuickJS. */
  call(ctx: ApiContext, args: unknown[]): unknown;
};

export type ApiGlobal = { signature: string; doc: string };

/** Non function API globals available in the snippet. */
export const API_GLOBALS: Readonly<Record<'keep' | 'console', ApiGlobal>> = {
  keep: {
    signature: 'keep: Record<string, any>',
    doc:
      'Per session JSON object that persists between executes (e.g. keep.hero = add(...); then get(keep.hero) in the next call). ' +
      `Saved only when execute succeeds; max ${KEEP_MAX_BYTES / 1024} KB.`,
  },
  console: {
    signature: 'console.log(...args): void',
    doc: `Write to data.logs (strings as they are, other values as JSON); max ${LOG_MAX_LINES} lines / ${LOG_MAX_BYTES / 1024} KB.`,
  },
};

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------

const show = (v: unknown): string => (Array.isArray(v) ? 'array' : (JSON.stringify(v) ?? String(v)));

const ADDRESS_HINT = 'use the 8 character ID from add()/duplicate(), get()/find()/children(), created[].id, or keep';

function requireId(fn: string, what: string, v: unknown): string {
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) {
    throw new LakarError('SCHEMA_INVALID', `${fn}: ${what} must be an 8 character ID [A-Za-z0-9], not ${show(v)}`, { hint: ADDRESS_HINT });
  }
  return v;
}

const VIEW_KEYS = ['parentId', 'path', 'childIds', 'measuredHeight'] as const;

/** Reject NodeView derived fields (and nested `children`) in node/patch arguments. */
function rejectDerivedKeys(fn: string, obj: unknown): void {
  if (!isPlainObject(obj)) return;
  const hit = VIEW_KEYS.filter((k) => Object.hasOwn(obj, k));
  if (hit.length) {
    throw new LakarError('SCHEMA_INVALID', `${fn}: ${hit.join('/')} is read-only (derived field of get/find/children) and cannot be sent back`, {
      hint: `parentId/path/childIds/measuredHeight are read-only; take only the properties you need, e.g. update(id, {gap: get(x).gap, fills: get(x).fills}); to change parent → move(id, parentId)`,
    });
  }
  if (fn === 'add' && Object.hasOwn(obj, 'children')) {
    throw new LakarError('SCHEMA_INVALID', 'add: nested children are not supported', {
      hint: "add children one by one: const f = add(b, {type:'frame', name:'Card'}); add(f, {type:'text', name:'Title', content:'Hello', size:16})",
    });
  }
}

// ---------------------------------------------------------------------------
// Icons (AD-9): canonicalization before the core op
// ---------------------------------------------------------------------------

const ICON_KEYS = ['icon', 'lib', 'version'] as const;

/** `lib` known to the catalog, or undefined (left for core validation → SCHEMA_INVALID). */
const knownLib = (ctx: ApiContext, lib: unknown): string | undefined =>
  typeof lib === 'string' && Object.hasOwn(ctx.icons.versions, lib) ? lib : undefined;

/**
 * Canonicalize `icon` + stamp `version` for a merged lib/icon. Foreign version → SCHEMA_INVALID; unknown
 * name → ICON_UNKNOWN (from the catalog). Returns undefined when the input is left for core validation.
 */
function canonicalIcon(ctx: ApiContext, fn: string, lib: unknown, icon: unknown, version: unknown): { icon: string; version?: string } | undefined {
  // Document owned icons (v25) have no version: being in the document is enough.
  if (lib === CUSTOM_ICON_LIB && typeof icon === 'string') {
    requireCustomIcon(ctx.view(), icon);
    return { icon };
  }
  const l = knownLib(ctx, lib);
  if (l === undefined || typeof icon !== 'string') return undefined;
  const installed = ctx.icons.versions[l]!;
  if (version !== undefined && version !== null && version !== installed) {
    throw new LakarError('SCHEMA_INVALID', `${fn}: icon version ${show(version)} is not the installed ${l} version (${installed})`, {
      hint: 'remove version from the icon node; it is filled automatically with the installed library version',
    });
  }
  return ctx.icons.canonical(l, icon);
}

/** add/replace: icon node → canonical `icon`, installed `version`, default `name` `Icon / <lib> / <icon>`. */
function iconNode(ctx: ApiContext, fn: string, node: unknown): unknown {
  if (!isPlainObject(node) || node.type !== 'icon') return node;
  const c = canonicalIcon(ctx, fn, node.lib, node.icon, node.version);
  if (!c) return node;
  return { ...node, icon: c.icon, ...(c.version ? { version: c.version } : {}), ...(node.name === undefined ? { name: `Icon / ${node.lib as string} / ${c.icon}` } : {}) };
}

/** update/duplicate: a patch touching icon/lib/version on an icon node → lib/icon merged from the old node. */
function iconPatch(ctx: ApiContext, fn: string, id: unknown, patch: unknown): unknown {
  if (!isPlainObject(patch) || !ICON_KEYS.some((k) => Object.hasOwn(patch, k))) return patch;
  if (typeof id !== 'string' || !NODE_ADDRESS_PATTERN.test(id)) return patch;
  // Composite address: the effective node inside an instance (the patch becomes an override, AD-12).
  const node = id.includes('/') ? expandedDocumentNodeAt(ctx.view() as Doc, id)?.node : walk(ctx.view()).find((e) => e.node.id === id)?.node;
  if (!node || node.type !== 'icon') return patch;
  const old = node as { lib: string; icon: string };
  const lib = Object.hasOwn(patch, 'lib') ? patch.lib : old.lib;
  const icon = Object.hasOwn(patch, 'icon') ? patch.icon : old.icon;
  const c = canonicalIcon(ctx, fn, lib, icon, patch.version);
  // Switching to a document icon: the old library version is dropped.
  return c ? { ...patch, icon: c.icon, version: c.version ?? null } : patch;
}

const ICON_SEARCH_KEYS = ['lib', 'limit'];
const ICON_SEARCH_HINT = "example: iconSearch('dumbbell') or iconSearch('arrow right', {lib:'lucide', limit:5})";

type Entry = { node: AnyNode; parentId: string | null; path: string[]; index: number };

/** Active page of the session for `add(null)`/`children(null)`/`place`; falls back to the first page. */
const activePageOf = (ctx: ApiContext, doc: Readonly<Doc>) => doc.pages.find((p) => p.id === ctx.activePageId) ?? doc.pages[0]!;

/** All stored nodes in document order (pre-order: page → board → children; instance slot content has the instance as parent). `index` = position in the sibling list. */
function walk(doc: Readonly<Doc>): Entry[] {
  const out: Entry[] = [];
  const visit = (n: AnyNode, parentId: string | null, prefix: string[], index: number) => {
    const path = [...prefix, n.name];
    out.push({ node: n, parentId, path, index });
    if ('children' in n) n.children.forEach((c, i) => visit(c, n.id, path, i));
    if (n.type === 'instance') for (const list of Object.values(n.slots ?? {})) list.forEach((c, i) => visit(c, n.id, path, i));
  };
  for (const p of doc.pages) p.children.forEach((b, i) => visit(b, null, [], i));
  return out;
}

/** NodeView copy (JSON) from an entry; a measured `height:'hug'` board gets `measuredHeight`. */
function toView(e: Entry, heights?: ReadonlyMap<string, number>): NodeView {
  const { children, ...props } = e.node as AnyNode & { children?: AnyNode[] };
  const view: Record<string, unknown> = { ...props, parentId: e.parentId, path: e.path };
  if (children) view.childIds = children.map((c) => c.id);
  const measured = e.node.type === 'board' && e.node.height === 'hug' ? heights?.get(e.node.id) : undefined;
  if (measured !== undefined) view.measuredHeight = measured;
  return JSON.parse(JSON.stringify(view)) as NodeView;
}

function mustFind(fn: string, doc: Readonly<Doc>, id: string, what = 'node'): Entry {
  const hit = walk(doc).find((e) => e.node.id === id);
  if (!hit) {
    throw new LakarError('NOT_FOUND', `${fn}: ${what} ${id} does not exist`, {
      hint: 'the ID may have been removed or come from another document; search again with find({name}) or children(null)',
    });
  }
  return hit;
}

/** Wrap a mutation op: wrapper validation → core op → count the successful op. */
function mutation<T>(ctx: ApiContext, fn: () => T): T {
  const r = fn();
  ctx.countOp();
  return r;
}

const FIND_KEYS = ['type', 'name', 'within'];
const PLACE_KEYS = ['near', 'gap'];
const ARRANGE_ALIGNS = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const;
const ARRANGE_HINT = "example: arrange([id1,id2], {mode:'align', align:'left'}); {mode:'spread', axis:'x', gap?:24}; {mode:'grid', cols:3, gap?:24}";
/** Default gap of `arrange` grid mode (px). */
const DEFAULT_ARRANGE_GAP = 24;
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Numeric value of a node property (x/y/width/height); non numeric (hug/fill/token ref) → 0. */
const num = (v: unknown): number => (isFiniteNum(v) ? v : 0);
const ANALYZE_KEYS = ['scope', 'limit', 'minCluster'];
const DIFF_KEYS = ['scope', 'limit'];
/** Token reference `{$token:"name"}` — an object with exactly one string key. */
const isTokenRef = (v: unknown): v is { $token: string } =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { $token?: unknown }).$token === 'string';
/** Deep JSON equality (objects ignore key order; arrays are order sensitive). */
const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

type Rect = { x: number; y: number; w: number; h: number };
/** Board box; `height:'hug'` = measured height (`heights`), not measured = 0. */
const boardRect = (n: AnyNode, heights?: ReadonlyMap<string, number>): Rect => {
  const b = n as { id: string; x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return { x: num(b.x), y: num(b.y), w: num(b.width), h: b.height === 'hug' ? (heights?.get(b.id) ?? 0) : num(b.height) };
};
/** Two boxes too close (distance < gap on both axes) = overlap. */
const clash = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const CSS_IMPORT_HINT = "example: importCssVariables(':root { --colors-bg: #ffffff; } [data-theme=\"dark\"] { --colors-bg: #0f0f0f; }'); only custom properties (--name) in :root/html and [data-theme=\"…\"]";
const DTCG_IMPORT_HINT = 'example: importDtcgTokens(\'{"colors":{"bg":{"$type":"color","$value":"#FFFFFF","$extensions":{"mode":{"dark":"#0B0C0F"}}}}}\'); token name = group path joined with ".", modes in $extensions.mode, alias "{a.b}" points to another token in the same file';


type InteractionOwner = { id: string; name?: string; type?: string; interactions?: unknown[]; children?: unknown[]; slots?: Record<string, unknown[]> };

/** Read stored interactions without expanding instances; this is the shape the agent and viewer write. */
function getInteractionsValue(doc: Doc, id?: string): unknown {
  const owners: { id: string; name: string; type: string; interactions: unknown[] }[] = [];
  let found: InteractionOwner | undefined;
  const walk = (n: InteractionOwner) => {
    if (id !== undefined && n.id === id) found = n;
    if (id === undefined && Array.isArray(n.interactions) && n.interactions.length) owners.push({ id: n.id, name: String(n.name ?? n.id), type: String(n.type ?? 'node'), interactions: JSON.parse(JSON.stringify(n.interactions)) as unknown[] });
    for (const c of n.children ?? []) walk(c as InteractionOwner);
    for (const list of Object.values(n.slots ?? {})) for (const c of list) walk(c as InteractionOwner);
  };
  for (const p of doc.pages) for (const b of p.children) walk(b as unknown as InteractionOwner);
  if (id === undefined) return { owners };
  if (!found) throw new LakarError('NOT_FOUND', `getInteractions: node ${id} does not exist`, { hint: 'use a node/board ID from get_page_tree or created[] of execute' });
  const f = found as InteractionOwner;
  return { id, interactions: JSON.parse(JSON.stringify(f.interactions ?? [])) as unknown[] };
}

const BOARD = "const b = add(null, {type:'board', name:'Home', x:0, y:0, width:390, height:844, screen:'mobile'});";

// ---------------------------------------------------------------------------
// API table
// ---------------------------------------------------------------------------

export const API: { readonly [K in keyof LakarApi]: ApiFunction } = {
  add: {
    kind: 'op',
    signature: "add(parentId: string | null, node: {type: 'board'|'frame'|'text'|'rect'|'ellipse'|'path'|'icon'|'instance', name, ...}): string",
    doc:
      'Add a node to board/frame parentId (null = active page of the session — default first page: a board, or a free node on the canvas outside boards with x/y page coordinates, without fill sizes/constraints). Closed catalog: board, frame, text, rect, ellipse, path, icon, instance (Components section). ' +
      "parentId '<instanceId>/<frameSlotId>' fills an instance slot. " +
      'Children are added one by one (no nested children). Returns the 8 character ID synchronously. ' +
      "Icon: {type:'icon', lib:'lucide'|'simple-icons'|'custom' (document icons from add_icons), icon:<canonical name>, size, color?, strokeWidth?, filled?}; aliases are converted to canonical names " +
      "(lucide 'home' → 'house'), name defaults to 'Icon / <lib> / <icon>', version is filled automatically (do not send it); unknown name → ICON_UNKNOWN + 3 suggestions (search with iconSearch).",
    returns: 'new node ID (8 character string)',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND', 'ICON_UNKNOWN'],
    example: `${BOARD}\nadd(b, {type:'text', name:'Title', content:'Hello', size:32});\nadd(b, {type:'icon', lib:'lucide', icon:'home', size:24, color:'#1A1A1A'});`,
    call(ctx, [parentId, node]) {
      rejectDerivedKeys('add', node);
      const n = iconNode(ctx, 'add', node);
      // parentId null for a board → active page of the session (transaction.ts accepts a pageId as a board parent).
      const pid = parentId === null ? (ctx.activePageId ?? null) : parentId;
      return mutation(ctx, () => ctx.tx.add(pid as string | null, n));
    },
  },
  update: {
    kind: 'op',
    signature: 'update(id: string, patch: {...}): void',
    doc:
      'Shallow merge of properties into a node; null removes an optional property. type/id/children cannot be changed (changing type → replace). ' +
      "id '<instanceId>/<masterNodeId>' (instance content) or node properties on an instance (e.g. fills) become overrides of that instance; the master stays. id '<breakpointBoardId>/<baseLayerId>' becomes a breakpoint override of that board; base and wider breakpoints stay. " +
      "Extra properties per type: a child with position:'absolute' may carry constraints:{h,v} (start|end|center|stretch|scale — behaviour when the parent is resized through update); " +
      'text may carry decoration:\'underline\'|\'strikethrough\'|\'none\' and runs:[{start,length,style}] — per character range styles (style subset: family/weight/style/size/lineHeight/letterSpacing/color/decoration, ranges ordered within content). Patching content without runs resets old ranges. ' +
      "A master may carry variantOf:{set, props:{axis→value}} (axis = master enum prop) and an instance variant:{axis→value} to pick another variant in the set of its componentId.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND', 'ICON_UNKNOWN'],
    example: `${BOARD}\nconst t = add(b, {type:'text', name:'Title', content:'Hello', size:32});\nupdate(t, {size: 40, color: '#1A1A1A'});`,
    call(ctx, [id, patch]) {
      rejectDerivedKeys('update', patch);
      const p = iconPatch(ctx, 'update', id, patch);
      mutation(ctx, () => ctx.tx.update(id as string, p));
      return undefined;
    },
  },
  replace: {
    kind: 'op',
    signature: "replace(id: string, node: {type, name, ...}): void",
    doc: 'Replace all node properties (the type may change, except board ↔ non board). ID and position stay; children are kept when the new type is frame/board.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND', 'ICON_UNKNOWN'],
    example: `${BOARD}\nconst r = add(b, {type:'rect', name:'Box', width:100, height:40});\nreplace(r, {type:'ellipse', name:'Circle', width:40, height:40});`,
    call(ctx, [id, node]) {
      rejectDerivedKeys('replace', node);
      const n = iconNode(ctx, 'replace', node);
      mutation(ctx, () => ctx.tx.replace(id as string, n));
      return undefined;
    },
  },
  move: {
    kind: 'op',
    signature: 'move(id: string, parentId: string | null, index?: number): void',
    doc: "Move a node to board/frame parentId at index (default end). parentId null only for boards: changes board order on the page. parentId '<instanceId>/<frameSlotId>' = into an instance slot.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: `${BOARD}\nconst f = add(b, {type:'frame', name:'Card', layout:'column'});\nconst t = add(b, {type:'text', name:'Title', content:'Hello', size:16});\nmove(t, f, 0);`,
    call(ctx, [id, parentId, index]) {
      mutation(ctx, () => ctx.tx.move(id as string, parentId as string | null, index as number | undefined));
      return undefined;
    },
  },
  duplicate: {
    kind: 'op',
    signature: 'duplicate(id: string, patch?: {...}): string',
    doc: 'Copy a node with its subtree with new IDs, inserted right after the source; patch (update rules) is merged into the copy root.',
    returns: 'ID of the copy root (8-character string)',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND', 'ICON_UNKNOWN'],
    example: `${BOARD}\nconst f = add(b, {type:'frame', name:'Card', layout:'column', gap:8});\nadd(f, {type:'text', name:'Title', content:'Hello', size:16});\nduplicate(f, {name:'Card 2'});`,
    call(ctx, [id, patch]) {
      rejectDerivedKeys('duplicate', patch);
      const p = iconPatch(ctx, 'duplicate', id, patch);
      return mutation(ctx, () => ctx.tx.duplicate(id as string, p));
    },
  },
  remove: {
    kind: 'op',
    signature: 'remove(id: string): void',
    doc: 'Remove a node with its subtree; the ID cannot be reused. A removed component master detaches all its instances (ordinary nodes with new IDs) in the same commit.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: `${BOARD}\nconst t = add(b, {type:'text', name:'Temporary', content:'x', size:12});\nremove(t);`,
    call(ctx, [id]) {
      mutation(ctx, () => ctx.tx.remove(id as string));
      return undefined;
    },
  },
  setComponent: {
    kind: 'op',
    signature: "setComponent(id: string, component?: {props: [{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}], slots: [{name, nodeId}]} | null): void",
    doc:
      'Make a child node (frame/text/rect/ellipse/path/icon) a component master; without component = {props:[], slots:[]} (an existing master does not change). ' +
      "props: name [a-z][A-Za-z0-9]*, binds writes the prop value into node properties inside the master (boolean prop + prop:'visible' hides the node). " +
      'slots: a descendant frame of the master whose content is replaced per instance. null drops master status: all its instances are detached in the same commit. ' +
      "Insert an instance with add(parentId, {type:'instance', name, componentId: id, props?}). " +
      "Variant set: update(master, {variantOf:{set, props:{axis→value}}}) marks the master as a variant (axis = its enum prop; one set needs the same axes + unique combinations); an instance picks through the variant field in add or update(inst, {variant:{axis→value}}); overrides follow by name-path when switching within one set.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nconst k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16});\nconst t = add(k, {type:'text', name:'Title', content:'Title', size:16});\n` +
      "setComponent(k, {props:[{name:'title', type:'text', default:'Title', binds:[{nodeId:t, prop:'content'}]}], slots:[]});\n" +
      "add(b, {type:'instance', name:'Promo card', componentId:k, props:{title:'Promo'}});",
    call(ctx, [id, component]) {
      if (component === undefined) {
        const hit = walk(ctx.view()).find((e) => e.node.id === id);
        if (hit && hit.node.type !== 'board' && hit.node.type !== 'instance' && hit.node.component !== undefined) return undefined;
      }
      mutation(ctx, () => ctx.tx.setComponent(id as string, component === undefined ? { props: [], slots: [] } : component));
      return undefined;
    },
  },
  resetOverride: {
    kind: 'op',
    signature: "resetOverride(address: string, props?: string[], scope?: 'self'|'subtree'|'owner'): void",
    doc:
      "Remove instance content/breakpoint overrides: address = '<instanceId>/<masterNodeId>' (or the instance ID for root overrides) or '<breakpointBoardId>/<baseLayerId>'; props = only those properties, without props = all. " +
      "scope 'self' (default) only the addressed entry; 'subtree' that entry + its descendants in the master (not a string prefix); 'owner' all overrides of that instance, orphan keys included. " +
      'The properties follow the master/base+wider cascade again. Orphan overrides (LC-32) can also be cleaned with scope owner or their exact address.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nconst k = add(b, {type:'frame', name:'Card', layout:'column'});\nconst t = add(k, {type:'text', name:'Title', content:'Title', size:16});\nsetComponent(k);\n` +
      "const i = add(b, {type:'instance', name:'Card A', componentId:k});\nupdate(i + '/' + t, {content:'Promo', color:'#B42318'});\nresetOverride(i + '/' + t, ['color']);",
    call(ctx, [address, props, scope]) {
      mutation(ctx, () => ctx.tx.resetOverride(address as string, props, scope));
      return undefined;
    },
  },
  detach: {
    kind: 'op',
    signature: 'detach(id: string): string | null',
    doc:
      'Replace an instance with ordinary nodes with new IDs in the same place: props, overrides, and slot content applied (same look, nested instances become ordinary nodes too; slot content keeps its IDs). ' +
      'Token refs stay refs. null when the instance root is hidden by its own boolean prop (the instance is removed).',
    returns: 'new root node ID (8 character string) or null',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nconst k = add(b, {type:'frame', name:'Card', layout:'column'});\nadd(k, {type:'text', name:'Title', content:'Title', size:16});\nsetComponent(k);\n` +
      "const i = add(b, {type:'instance', name:'Card A', componentId:k});\nconst f = detach(i);\nget(f).type;",
    call(ctx, [id]) {
      return mutation(ctx, () => ctx.tx.detach(id as string));
    },
  },
  arrange: {
    kind: 'op',
    signature: "arrange(ids: string[], opts: {mode:'align', align:'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'} | {mode:'spread', axis:'x'|'y', gap?: number} | {mode:'grid', cols: number, gap?: number}): {moved: number}",
    doc:
      'Line up node positions in absolute document coordinates (x/y of each node is computed from the parent chain; nodes in different parents still line up). ' +
      "mode 'align' + align 'left'|'hcenter'|'right' (or 'top'|'vcenter'|'bottom') matches the edge/center of the group box. " +
      "mode 'spread' + axis 'x'|'y' spaces evenly: numeric gap = fixed distance from the left/top edge of the group, without gap = the remaining space divided evenly (node order follows current positions). " +
      "mode 'grid' + cols rearranges into rows×columns from the top left corner of the group (reading order y then x; default gap 24; column width = widest node in that column, row height = tallest node in that row). " +
      "Requirement: every node has numeric x/y — a board or a child with position:'absolute'. Auto layout children have no x/y → SCHEMA_INVALID (set it through update first, or tidy up through the parent's gap/order). " +
      'Non numeric width/height (hug/fill) counts as 0. Result: {moved} = number of nodes whose position changed.',
    returns: '{moved: number}',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      "const a = add(null, {type:'board', name:'Card', x:0, y:0, width:390, height:844, screen:'mobile'});\n" +
      "const c = add(null, {type:'board', name:'Detail', x:600, y:300, width:390, height:844, screen:'mobile'});\n" +
      "const d = add(null, {type:'board', name:'Profile', x:1200, y:900, width:390, height:844, screen:'mobile'});\n" +
      "arrange([a, c, d], {mode:'spread', axis:'x', gap:80});",
    call(ctx, [ids, opts]) {
      if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) {
        throw new LakarError('SCHEMA_INVALID', `arrange: ids must be an array of ID strings, not ${show(ids)}`, { hint: ARRANGE_HINT });
      }
      if (ids.length < 2) throw new LakarError('SCHEMA_INVALID', `arrange: needs at least 2 nodes, got ${ids.length}`, { hint: ARRANGE_HINT });
      if (!isPlainObject(opts)) throw new LakarError('SCHEMA_INVALID', `arrange: options must be an object {mode, ...}, not ${show(opts)}`, { hint: ARRANGE_HINT });
      const o = opts as Record<string, unknown>;
      const mode = o.mode;
      if (mode !== 'align' && mode !== 'spread' && mode !== 'grid') {
        throw new LakarError('SCHEMA_INVALID', `arrange: mode must be 'align'|'spread'|'grid', not ${show(mode)}`, { hint: ARRANGE_HINT });
      }
      // Validate mode options first so a wrong argument → SCHEMA_INVALID before a NOT_FOUND id.
      if (mode === 'align' && !ARRANGE_ALIGNS.includes(o.align as never)) {
        throw new LakarError('SCHEMA_INVALID', `arrange: align must be ${ARRANGE_ALIGNS.map((a) => `'${a}'`).join('|')}, not ${show(o.align)}`, { hint: ARRANGE_HINT });
      }
      if (mode === 'spread') {
        if (o.axis !== 'x' && o.axis !== 'y') throw new LakarError('SCHEMA_INVALID', `arrange: axis must be 'x'|'y', not ${show(o.axis)}`, { hint: ARRANGE_HINT });
        if (o.gap !== undefined && (!isFiniteNum(o.gap) || o.gap < 0)) throw new LakarError('SCHEMA_INVALID', `arrange: gap must be a number ≥ 0, not ${show(o.gap)}`, { hint: 'drop gap to divide the space evenly' });
      }
      if (mode === 'grid') {
        if (!isFiniteNum(o.cols) || !Number.isInteger(o.cols) || o.cols < 1) throw new LakarError('SCHEMA_INVALID', `arrange: cols must be an integer ≥ 1, not ${show(o.cols)}`, { hint: ARRANGE_HINT });
        if (o.gap !== undefined && (!isFiniteNum(o.gap) || o.gap < 0)) throw new LakarError('SCHEMA_INVALID', `arrange: gap must be a number ≥ 0, not ${show(o.gap)}`, { hint: ARRANGE_HINT });
      }
      const doc = ctx.view();
      const index = new Map(walk(doc).map((e) => [e.node.id, e]));
      /** Absolute position: node x/y + parent chain offsets (a board on the page = page coordinates). */
      const box = (n: AnyNode) => n as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
      const absOf = (e: Entry): Point => {
        let x = num(box(e.node).x);
        let y = num(box(e.node).y);
        let p = e.parentId;
        while (p) {
          const pe = index.get(p)!;
          x += num(box(pe.node).x);
          y += num(box(pe.node).y);
          p = pe.parentId;
        }
        return { x, y };
      };
      const items = ids.map((id) => {
        const e = mustFind('arrange', doc, id);
        const b = box(e.node);
        if (!isFiniteNum(b.x) || !isFiniteNum(b.y)) {
          throw new LakarError('SCHEMA_INVALID', `arrange: ${e.node.name} (${id}) has no x/y — the node is in a parent layout`, {
            hint: "set position:'absolute' + x/y through update() first, or tidy up through gap/child order on the parent layout",
          });
        }
        const abs = absOf(e);
        const parent = e.parentId ? absOf(index.get(e.parentId)!) : { x: 0, y: 0 };
        return { e, abs, pOff: parent, w: num(b.width), h: num(b.height) };
      });
      const round = (v: number) => Math.round(v * 1000) / 1000;
      /** Set a node's absolute position → local x/y = absolute target − parent offset. */
      const placeAt = (it: (typeof items)[number], ax: number, ay: number): void => {
        const b = box(it.e.node);
        const nx = round(ax - it.pOff.x);
        const ny = round(ay - it.pOff.y);
        if (nx === num(b.x) && ny === num(b.y)) return;
        mutation(ctx, () => ctx.tx.update(it.e.node.id, { x: nx, y: ny }));
        moved++;
      };
      let moved = 0;
      const minX = Math.min(...items.map((i) => i.abs.x));
      const minY = Math.min(...items.map((i) => i.abs.y));
      const maxX2 = Math.max(...items.map((i) => i.abs.x + i.w));
      const maxY2 = Math.max(...items.map((i) => i.abs.y + i.h));
      if (mode === 'align') {
        const a = o.align as (typeof ARRANGE_ALIGNS)[number];
        for (const it of items) {
          const ax = a === 'left' ? minX : a === 'right' ? maxX2 - it.w : a === 'hcenter' ? minX + (maxX2 - minX - it.w) / 2 : it.abs.x;
          const ay = a === 'top' ? minY : a === 'bottom' ? maxY2 - it.h : a === 'vcenter' ? minY + (maxY2 - minY - it.h) / 2 : it.abs.y;
          placeAt(it, ax, ay);
        }
      } else if (mode === 'spread') {
        const axis = o.axis as 'x' | 'y';
        const gap = o.gap as number | undefined;
        const sorted = [...items].sort((p, q) => (axis === 'x' ? p.abs.x - q.abs.x : p.abs.y - q.abs.y));
        const span = axis === 'x' ? maxX2 - minX : maxY2 - minY;
        const sizes = sorted.reduce((s, i) => s + (axis === 'x' ? i.w : i.h), 0);
        const step = gap ?? (sorted.length > 1 ? Math.max(0, (span - sizes) / (sorted.length - 1)) : 0);
        // explicit gap = distance between edges; without gap = the remaining space divided evenly (also between edges).
        let cursor = axis === 'x' ? minX : minY;
        for (const it of sorted) {
          if (axis === 'x') placeAt(it, cursor, it.abs.y);
          else placeAt(it, it.abs.x, cursor);
          cursor += (axis === 'x' ? it.w : it.h) + step;
        }
      } else {
        const cols = o.cols as number;
        const gap = (o.gap ?? DEFAULT_ARRANGE_GAP) as number;
        const sorted = [...items].sort((p, q) => p.abs.y - q.abs.y || p.abs.x - q.abs.x);
        const colW: number[] = [];
        const rowH: number[] = [];
        sorted.forEach((it, i) => {
          const c = i % cols;
          const r = Math.floor(i / cols);
          colW[c] = Math.max(colW[c] ?? 0, it.w);
          rowH[r] = Math.max(rowH[r] ?? 0, it.h);
        });
        const offX = [0];
        const offY = [0];
        for (let i = 1; i < cols; i++) offX[i] = offX[i - 1]! + (colW[i - 1] ?? 0) + gap;
        for (let i = 1; i < rowH.length; i++) offY[i] = offY[i - 1]! + (rowH[i - 1] ?? 0) + gap;
        sorted.forEach((it, i) => placeAt(it, minX + offX[i % cols]!, minY + offY[Math.floor(i / cols)]!));
      }
      return { moved };
    },
  },
  setTokens: {
    kind: 'op',
    signature: 'setTokens(map: {[name: string]: string | number | {type, value, modes?} | null}): void',
    doc:
      "Merge tokens into the document (name segments [a-z0-9-] separated by dots, e.g. 'colors.primary'); null removes. Reference with {$token:'colors.primary'}. " +
      'Flat value: existing token → replace value (type/modes stay); new token → type inferred from the slots that reference it. ' +
      "Typed: {type:'color'|'radius'|'spacing'|'container'|'breakpoint'|'fontFamily'|'fontWeight'|'fontSize'|'lineHeight'|'letterSpacing', value, modes?:{dark:...}}.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'TOKEN_UNKNOWN'],
    example:
      "setTokens({'colors.primary': '#0F62FE', 'spacing.4': 16});\n" +
      `${BOARD}\nadd(b, {type:'rect', name:'Accent', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});`,
    call(ctx, [map]) {
      mutation(ctx, () => ctx.tx.setTokens(map));
      return undefined;
    },
  },
  setTokenModes: {
    kind: 'op',
    signature: 'setTokenModes(modes: string[] | null): void',
    doc: "Replace the list of document theme modes: at least one, no duplicates, first element = default; names start with a lowercase letter/digit then [a-z0-9-], at most 32 characters. null removes. token.modes keys and board themeMode must be in this list (checked at commit).",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID'],
    example:
      "setTokenModes(['light', 'dark']);\n" +
      "setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}});\n" +
      `${BOARD}\nupdate(b, {themeMode:'dark', fills:[{type:'solid', color:{$token:'colors.bg'}}]});`,
    call(ctx, [modes]) {
      mutation(ctx, () => ctx.tx.setTokenModes(modes));
      return undefined;
    },
  },
  setFlows: {
    kind: 'op',
    signature: 'setFlows(flows: {id, name, startBoardId}[] | null): void',
    doc:
      'Replace the whole list of prototype flows (entry points of Present mode; full list, not a per flow patch): {id: unique 8 character ID, name, startBoardId: ID of an existing board — a board created by an earlier op in the same snippet works}. ' +
      'null removes flows. Interactions between boards are set through the `interactions` property on nodes/boards (see update).',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID'],
    example:
      `${BOARD}\nconst c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});\n` +
      "const card = add(b, {type:'frame', name:'Card', width:342, height:64});\n" +
      "add(card, {type:'rect', name:'Button', width:120, height:40, interactions:[{id:'Intr0001', trigger:'tap', action:{kind:'navigate', boardId:c}, transition:{kind:'slide', direction:'left'}}]});\n" +
      "setFlows([{id:'Flow0001', name:'Main flow', startBoardId:b}]);",
    call(ctx, [flows]) {
      mutation(ctx, () => ctx.tx.setFlows(flows));
      return undefined;
    },
  },
  setInteractions: {
    kind: 'op',
    signature: 'setInteractions(id, interactions: Interaction[] | null): void',
    doc: 'Replace the prototype interactions list on one node/board. Canonical triggers click/hover/press/afterDelay/key; tap/drag are compatibility aliases. smartAnimate matches layers across boards by name-path, so give layers that must morph consistent names. ' +
      "action: {kind:'navigate', boardId} | {kind:'back'} | {kind:'openLink', url}, or on the board itself {kind:'setSwitch', switchId, to: state name} | {kind:'setSwitch', switchId, step:'next'|'previous'} | {kind:'scrollTo', nodeId}. " +
      "Switches are set with update(board, {switches:[{id, name, states, initial?, loop?, autoMs?}]}) and a layer's look per state with update(id, {stateStyles:[{switch, states, props?, hidden?:true, durationMs?, delayMs?, easing?}]}): skill states.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nconst c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});\n` +
      "const card = add(b, {type:'frame', name:'Card', width:342, height:64});\n" +
      "add(card, {type:'text', name:'Label', content:'Detail', size:16, lineHeight:24});\n" +
      "setInteractions(card, [{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}, transition:{kind:'smartAnimate', durationMs:300, easing:'easeInOut'}}]);",
    call(ctx, [id, interactions]) {
      mutation(ctx, () => ctx.tx.setInteractions(String(id), interactions));
      return undefined;
    },
  },
  getInteractions: {
    kind: 'read',
    signature: 'getInteractions(id?): {owners} | {id, interactions}',
    doc: 'Read prototype interactions. Without id: all interaction owners in the document. With id: the interactions of that node/board (empty array when none).',
    returns: '{owners: [{id,name,type,interactions}]} | {id, interactions}',
    errors: ['NOT_FOUND', 'EXEC_ERROR'],
    example:
      `${BOARD}\nconst c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});\n` +
      "update(b, {interactions:[{id:'Intr0001', trigger:'afterDelay', delayMs:800, action:{kind:'navigate', boardId:c}, transition:{kind:'dissolve'}}]});\n" +
      'getInteractions(b);',
    call(ctx, [id]) {
      return getInteractionsValue(ctx.view(), id === undefined ? undefined : String(id));
    },
  },
  listFlows: {
    kind: 'read',
    signature: 'listFlows(): PrototypeFlowAnalysis',
    doc: 'Analyze the prototype graph between boards: starting points, reachable/unreachable, dead ends, SCC cycles, navigate edges whose target is missing (dangling), and in-board actions whose switch, state or layer is not on the board (missingTargets).',
    returns: '{boards, edges, startingPoints, reachable, unreachable, deadEnds, cycles, flows, dangling, missingTargets}',
    errors: ['EXEC_ERROR'],
    example:
      `${BOARD}\nconst c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});\n` +
      "update(b, {interactions:[{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}}]});\n" +
      'listFlows();',
    call(ctx) {
      return analyzePrototypeFlows(ctx.view()) as unknown;
    },
  },

  renameToken: {
    kind: 'op',
    signature: 'renameToken(from: string, to: string): void',
    doc: 'Rename a token: the definition moves (order kept) and every {$token: from} ref in the document changes in the same commit. Missing from → TOKEN_UNKNOWN; to already used → CONFLICT.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'TOKEN_UNKNOWN', 'CONFLICT'],
    example:
      "setTokens({'colors.primary': '#0F62FE'});\n" +
      `${BOARD}\nadd(b, {type:'rect', name:'Accent', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});\n` +
      "renameToken('colors.primary', 'colors.brand');",
    call(ctx, [from, to]) {
      mutation(ctx, () => ctx.tx.renameToken(from, to));
      return undefined;
    },
  },

  getKeyframes: {
    kind: 'read',
    signature: 'getKeyframes(): {[name: string]: KeyframesDef}',
    doc: 'Read the v17 custom animation keyframes table as it is. Built-in presets are not listed; use presetId on a node animations property.',
    returns: '{[name: string]: KeyframesDef}',
    errors: ['EXEC_ERROR'],
    example: "setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});\ngetKeyframes();",
    call(ctx) {
      return JSON.parse(JSON.stringify(ctx.view().keyframes ?? {})) as unknown;
    },
  },
  setKeyframes: {
    kind: 'op',
    signature: 'setKeyframes(map: {[name: string]: KeyframesDef | null}): void',
    doc:
      'Add, replace, or delete (null) named keyframes: {steps:[{offset:0–1, props, easing?}]}, offsets rising; the whole map is checked first, and a name still in use cannot be deleted (CONFLICT). ' +
      "A step's easing runs from that step to the next; without it the animation's own easing applies. " +
      'props: opacity, translate [x,y] px, rotate (degrees or {x,y,z,angle}), scale (number or [x,y]), skew [x,y] degrees, matrix (6 or 16 numbers, after the layer\'s own transform); ' +
      'blur px, brightness, contrast, saturate (1 = unchanged), grayscale (0 = unchanged), hueRotate degrees, all on top of the layer\'s static filters; ' +
      'fill, color (text and icons), strokeColor as #RRGGBB or #RRGGBBAA; shadows (the full list, [] = none), radius (number or 4 corners), width, height px, clip [top,right,bottom,left]; ' +
      'letterSpacing (fraction of the font size), trim [start,end] 0–1 (a line that draws itself; needs a stroke), fillPosition [x,y] (top fill layer). ' +
      'Lengths in clip and fillPosition are px or {pct: fraction}. fill needs a solid bottom fill (or none). ' +
      'Put keyframes on a layer with update(id, {animations:[{keyframesRef:name, durationMs?, easing?, trigger?, …}]}), at most 16 per layer. Triggers: load, inView, prototype, ' +
      'hover (revert:true returns smoothly and ends on the last step; hoverUp:n starts from the n-th ancestor), ' +
      "scroll (scroll:{source:'view'|'page', range, smoothMs?}; view range is a fraction of the layer's way across the screen, page range is px) and " +
      "pointer (pointer:{axis:'x'|'y', area?:'self'|'board', smoothMs?}; 0.5 = cursor in the middle or away). Scroll and pointer ignore duration, delay, and iterations. " +
      "composition:'add' sums with the other animations of the same property (cursor x + y); origin [x,y] is the pivot. Still images show scroll motion at its end and pointer motion at 0.5.",
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'CONFLICT'],
    example: "setKeyframes({rise:{steps:[{offset:0,props:{opacity:0,translate:[0,24]}},{offset:1,props:{opacity:1,translate:[0,0]}}]}});\nsetKeyframes({lift:{steps:[{offset:0,props:{translate:[0,0]}},{offset:1,props:{translate:[0,-8],shadows:[{x:0,y:12,blur:24,color:'#00000026'}]}}]}});",
    call(ctx, [map]) {
      mutation(ctx, () => ctx.tx.setKeyframes(map));
      return undefined;
    },
  },
  renameKeyframe: {
    kind: 'op',
    signature: 'renameKeyframe(from: string, to: string): void',
    doc: 'Rename a keyframes definition and update all references on nodes, slots, and instance overrides in one transaction.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID', 'KEYFRAME_UNKNOWN', 'CONFLICT'],
    example: "setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});\nrenameKeyframe('rise', 'enter');",
    call(ctx, [from, to]) {
      mutation(ctx, () => ctx.tx.renameKeyframe(from, to));
      return undefined;
    },
  },
  getFonts: {
    kind: 'read',
    signature: "getFonts(): {[family: string]: {license: 'open'|'check', source?, faces: [{assetId, format, weight, style, unicodeRange?}]}}",
    doc:
      "Fonts that belong to this file, e.g. the ones import_url brought along. Use the name as `family` on a text; it wins over an installed font with the same name. `weight` [min, max] = variable font: any whole number in that range works (e.g. 510). `license:'check'` = the font came from a website, so tell the user to make sure they may use it.",
    returns: '{[family]: {license, source?, faces}} ({} when the file has no fonts of its own)',
    errors: ['EXEC_ERROR'],
    example: `${BOARD}\nconst [family] = Object.keys(getFonts());\nadd(b, {type:'text', name:'Title', content:'Hello', size:24, lineHeight:32, ...(family && {family})});`,
    call(ctx) {
      return JSON.parse(JSON.stringify(ctx.view().fonts ?? {})) as unknown;
    },
  },
  setFonts: {
    kind: 'op',
    signature: 'setFonts(map: {[family: string]: {license, source?, faces} | null}): void',
    doc:
      'Adds or replaces fonts of this file; null removes one (its texts use an installed font with that name, if there is one). `faces[]`: `{assetId, format:\'woff2\'|\'woff\'|\'truetype\'|\'opentype\', weight: number|[min,max], style:\'normal\'|\'italic\', unicodeRange?}`; assetId = a font file that is already in Lakar (from getFonts). One wrong entry rejects the whole call.',
    returns: 'undefined',
    errors: ['SCHEMA_INVALID'],
    example: "setFonts({'Site Sans': {license:'check', source:'example.com', faces:[{assetId:'" + 'a'.repeat(64) + "', format:'woff2', weight:[200, 800], style:'normal'}]}});\nsetFonts({'Site Sans': null});",
    call(ctx, [map]) {
      mutation(ctx, () => ctx.tx.setFonts(map));
      return undefined;
    },
  },

  importCssVariables: {
    kind: 'op',
    signature: 'importCssVariables(css: string): {tokens: {variable, token, type, status}[], modes: string[], skipped: {source, reason, detail}[]}',
    doc:
      'Create typed tokens from the content of a CSS variables file. :root/html blocks = default values, [data-theme="x"] = mode x (registered in tokenModes; a document without modes: :root becomes the light mode). ' +
      "Names: a document token with the same cssVar is reused (status update, refs stay; mode values not named by the CSS are kept), otherwise '-' → '.' (--colors-bg → colors.bg). " +
      'Type from value and name (color → color; radius, space/gap, text/font-size, font-weight, leading, tracking, font family); rem = 16px. ' +
      'Unmapped variables (shadows, other units, other selectors) are skipped and reported in skipped; no token at all → SCHEMA_INVALID.',
    returns: '{tokens: [{variable, token, type, status}], modes, skipped: [{source, reason, detail}]}',
    errors: ['SCHEMA_INVALID', 'EXEC_ERROR'],
    example:
      "importCssVariables(':root { --colors-bg: #ffffff; --radius-md: 12px; } [data-theme=\"dark\"] { --colors-bg: #0f0f0f; }');\n" +
      `${BOARD}\nupdate(b, {themeMode:'dark'});\nadd(b, {type:'rect', name:'Card', width:120, height:80, radius:{$token:'radius.md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});`,
    call(ctx, [css]) {
      if (typeof css !== 'string' || !css.trim()) {
        throw new LakarError('SCHEMA_INVALID', `importCssVariables: css must be a string with stylesheet content, not ${show(css)}`, { hint: CSS_IMPORT_HINT });
      }
      if (css.length > CSS_IMPORT_MAX_CHARS) {
        throw new LakarError('SCHEMA_INVALID', `importCssVariables: css is at most ${CSS_IMPORT_MAX_CHARS / 1024} K characters, got ${css.length}`, { hint: 'import per file or per part' });
      }
      if (!ctx.cssVariables) {
        throw new LakarError('EXEC_ERROR', 'importCssVariables: the CSS variables parser is not available on this host', { hint: 'run it through lakard (MCP execute tool)' });
      }
      const doc = ctx.view();
      const parsed = ctx.cssVariables.parse(css, { tokens: doc.tokens ?? {}, ...(doc.tokenModes ? { modes: doc.tokenModes } : {}) });
      if (!parsed.entries.length) {
        const why = parsed.skipped.slice(0, 5).map((s) => `${s.source}: ${s.reason}`);
        throw new LakarError('SCHEMA_INVALID', `importCssVariables: no CSS variable can be imported${why.length ? ` (${why.join('; ')})` : ''}`, { hint: CSS_IMPORT_HINT });
      }
      if (parsed.tokenModes) mutation(ctx, () => ctx.tx.setTokenModes(parsed.tokenModes));
      const map = Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }]));
      mutation(ctx, () => ctx.tx.setTokens(map));
      const out: CssImportResult = {
        tokens: parsed.entries.map((e) => ({ variable: e.variable, token: e.token, type: e.type as TokenTypeName, status: e.status })),
        modes: [...(ctx.view().tokenModes ?? [])],
        skipped: parsed.skipped,
      };
      return JSON.parse(JSON.stringify(out)) as unknown;
    },
  },
  importDtcgTokens: {
    kind: 'op',
    signature: 'importDtcgTokens(json: string): {tokens: {path, token, type, status, alias?}[], modes: string[], skipped: {source, reason, detail}[]}',
    doc:
      'Create typed tokens from the content of a W3C DTCG JSON file (one commit: setTokenModes then setTokens). Nested groups become token names joined with "."; $extensions.mode = values per theme mode (registered in tokenModes). ' +
      'Type: $extensions["com.lakar"].type (written by Lakar export) > $type (color/fontFamily/fontWeight 1:1; dimension px → by name when it matches otherwise spacing, em → letterSpacing; number → fontWeight only when the name contains "weight") > name segments (radius, breakpoint, container, size, leading). ' +
      'Alias "{a.b}" is resolved to the target token value in the same file (alias column of the result); fontFamily arrays joined with ", "; weight keywords (thin…black, normal, bold) become numbers; rem = 16px. ' +
      'Unsupported entries (typography, shadow, border, gradient, transition, invalid mode/token name, unknown alias, invalid value) are skipped and reported in skipped; no token at all → SCHEMA_INVALID.',
    returns: '{tokens: [{path, token, type, status, alias?}], modes, skipped: [{source, reason, detail}]}',
    errors: ['SCHEMA_INVALID', 'EXEC_ERROR'],
    example:
      'importDtcgTokens(JSON.stringify({colors:{bg:{$type:"color",$value:"#FFFFFF",$extensions:{mode:{dark:"#0B0C0F"}}}},"radius-md":{$type:"dimension",$value:{value:12,unit:"px"},$extensions:{"com.lakar":{type:"radius"}}}}));\n' +
      `${BOARD}\nupdate(b, {themeMode:'dark'});\nadd(b, {type:'rect', name:'Card', width:120, height:80, radius:{$token:'radius-md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});`,
    call(ctx, [json]) {
      if (typeof json !== 'string' || !json.trim()) {
        throw new LakarError('SCHEMA_INVALID', `importDtcgTokens: json must be a string with DTCG file content, not ${show(json)}`, { hint: DTCG_IMPORT_HINT });
      }
      if (json.length > DTCG_IMPORT_MAX_CHARS) {
        throw new LakarError('SCHEMA_INVALID', `importDtcgTokens: json is at most ${DTCG_IMPORT_MAX_CHARS / 1024} K characters, got ${json.length}`, { hint: 'import per file or per part' });
      }
      if (!ctx.dtcg) {
        throw new LakarError('EXEC_ERROR', 'importDtcgTokens: the DTCG parser is not available on this host', { hint: 'run it through lakard (MCP execute tool)' });
      }
      const doc = ctx.view();
      const parsed = ctx.dtcg.parse(json, { tokens: doc.tokens ?? {}, ...(doc.tokenModes ? { modes: doc.tokenModes } : {}) });
      if (!parsed.entries.length) {
        const why = parsed.skipped.slice(0, 5).map((s) => `${s.source}: ${s.reason}`);
        throw new LakarError('SCHEMA_INVALID', `importDtcgTokens: no DTCG token can be imported${why.length ? ` (${why.join('; ')})` : ''}`, { hint: DTCG_IMPORT_HINT });
      }
      if (parsed.tokenModes) mutation(ctx, () => ctx.tx.setTokenModes(parsed.tokenModes));
      const map = Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }]));
      mutation(ctx, () => ctx.tx.setTokens(map));
      const out: DtcgImportResult = {
        tokens: parsed.entries.map((e) => ({ path: e.path, token: e.token, type: e.type as TokenTypeName, status: e.status, ...(e.alias ? { alias: e.alias } : {}) })),
        modes: [...(ctx.view().tokenModes ?? [])],
        skipped: parsed.skipped,
      };
      return JSON.parse(JSON.stringify(out)) as unknown;
    },
  },
  get: {
    kind: 'read',
    signature: 'get(id: string): NodeView',
    doc:
      'Read one node as a flat copy: stored properties (tokens as they are) + parentId, path (names board→node), childIds (board/frame), measuredHeight (height:"hug" board, last render before the snippet). Sees the changes of this snippet. ' +
      "An instance is read as stored (componentId, props, overrides, slots; no childIds, slot content through children(instanceId)); its content through the address '<instanceId>/<masterNodeId>' = effective node. Breakpoint layers are read through '<breakpointBoardId>/<baseLayerId>' (cascade overrides applied; id/parentId/childIds have composite addresses).",
    returns: 'NodeView',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: `${BOARD}\nconst t = add(b, {type:'text', name:'Title', content:'Hello', size:32});\nget(t).path;`,
    call(ctx, [id]) {
      if (typeof id === 'string' && NODE_ADDRESS_PATTERN.test(id) && id.includes('/')) {
        // Composite address (AD-12): effective node inside an instance (props, overrides, slots applied; tokens as they are).
        const doc = ctx.view();
        const hit = expandedDocumentNodeAt(doc as Doc, id);
        if (!hit) {
          throw new LakarError('NOT_FOUND', `get: effective node ${id} does not exist`, {
            hint: 'address = <instanceId>/<masterNodeId>[/…] or <breakpointBoardId>/<baseLayerId>; childIds of an effective node are already addresses; hidden/removed nodes do not exist',
          });
        }
        const owner = mustFind('get', doc, id.split('/')[0]!);
        return toView({ node: hit.node as unknown as AnyNode, parentId: hit.parentId, path: [...owner.path.slice(0, -1), ...hit.names], index: 0 }, ctx.boardHeights);
      }
      const nid = requireId('get', 'id', id);
      return toView(mustFind('get', ctx.view(), nid), ctx.boardHeights);
    },
  },
  find: {
    kind: 'read',
    signature: 'find(query?: {type?, name?: string | RegExp, within?: string}): NodeView[]',
    doc: 'Find stored nodes in document order (instance slot content included, parentId = instance; master content inside an instance is not). String name = exact, RegExp = match; within = only descendants of that board/frame/instance.',
    returns: 'NodeView[] (document order)',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: `${BOARD}\nadd(b, {type:'text', name:'Title', content:'Hello', size:32});\nfind({type:'text', name:/^Tit/, within: b}).map((n) => n.id);`,
    call(ctx, [query]) {
      const q = query ?? {};
      if (!isPlainObject(q)) {
        throw new LakarError('SCHEMA_INVALID', `find: query must be an object, not ${show(q)}`, { hint: "example: find({type:'text', name:/^Title/, within: boardId})" });
      }
      const unknown = Object.keys(q).filter((k) => !FIND_KEYS.includes(k));
      if (unknown.length) {
        throw new LakarError('SCHEMA_INVALID', `find: unknown key: ${unknown.join(', ')}`, { hint: `supported keys: ${FIND_KEYS.join(', ')}` });
      }
      if (q.type !== undefined && !(NODE_TYPES as readonly unknown[]).includes(q.type)) {
        throw new LakarError('SCHEMA_INVALID', `find: unknown type: ${show(q.type)}`, { hint: `type is one of: ${NODE_TYPES.join(', ')}` });
      }
      if (q.name !== undefined && typeof q.name !== 'string') {
        throw new LakarError('SCHEMA_INVALID', `find: name must be a string or RegExp, not ${show(q.name)}`, { hint: "example: find({name:'Title'}) or find({name:/^Card/})" });
      }
      const doc = ctx.view();
      let pool = walk(doc);
      if (q.within !== undefined) {
        const wid = requireId('find', 'within', q.within);
        mustFind('find', doc, wid, 'within');
        const parents = new Map(pool.map((x) => [x.node.id, x.parentId] as const));
        pool = pool.filter((e) => e.node.id !== wid && isUnder(parents, e, wid));
      }
      return pool.filter((e) => (q.type === undefined || e.node.type === q.type) && (q.name === undefined || e.node.name === q.name)).map((e) => toView(e, ctx.boardHeights));
    },
  },
  children: {
    kind: 'read',
    signature: 'children(id: string | null): NodeView[]',
    doc: 'Direct children of a node in document order; null = boards on the active page of the session. Instance → its stored slot content (not the master content; that is through get with a composite address). Leaf node → [].',
    returns: 'NodeView[]',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: `${BOARD}\nadd(b, {type:'text', name:'Title', content:'Hello', size:32});\nchildren(b).map((n) => n.name);`,
    call(ctx, [id]) {
      const doc = ctx.view();
      if (id === null || id === undefined) {
        const boards = new Set(activePageOf(ctx, doc).children.map((b) => b.id));
        return walk(doc).filter((e) => e.parentId === null && boards.has(e.node.id)).map((e) => toView(e, ctx.boardHeights));
      }
      const nid = requireId('children', 'id', id);
      mustFind('children', doc, nid);
      return walk(doc).filter((e) => e.parentId === nid).map((e) => toView(e, ctx.boardHeights));
    },
  },
  getTokens: {
    kind: 'read',
    signature: 'getTokens(): {tokens: {[name: string]: {type, value, modes?}}, modes: string[]}',
    doc:
      'Read document tokens in their stored shape (type, value, modes per theme mode) and the list of theme modes (tokenModes; first element = default, [] without modes). ' +
      'Sees the changes of this snippet. Effective mode value of a board = modes[board.themeMode ?? modes[0]] ?? value.',
    returns: '{tokens: {[name]: {type, value, modes?}}, modes: string[]}',
    errors: ['SCHEMA_INVALID'],
    example:
      "setTokenModes(['light', 'dark']);\n" +
      "setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}, 'spacing.4': 16});\n" +
      'const { tokens, modes } = getTokens();\n' +
      "[modes, tokens['colors.bg'].modes.dark];",
    call(ctx, args) {
      if (args.some((a) => a !== undefined)) {
        throw new LakarError('SCHEMA_INVALID', `getTokens: takes no argument, got ${show(args.find((a) => a !== undefined))}`, { hint: 'const { tokens, modes } = getTokens();' });
      }
      const doc = ctx.view();
      return JSON.parse(JSON.stringify({ tokens: doc.tokens ?? {}, modes: doc.tokenModes ?? [] })) as unknown;
    },
  },
  analyze: {
    kind: 'read',
    signature:
      "analyze(opts?: {scope?: string, limit?: number, minCluster?: number}): {nodes, colors: {value,count}[], literalColors, tokenColors, typography: {family,weight,size,count}[], spacing: {gaps:{value,count}[], paddings:{value,count}[]}, clusters: {shape,count,ids}[]}",
    doc:
      'Audit design consistency before reporting done — tidy output uses few distinct values and tokenized colors. ' +
      "scope = node ID: only its subtree (itself included); without an argument = the whole document. limit = max entries per category (default 10). minCluster = minimum repetitions of a reported structure (default 3). " +
      'Colors are collected from fills (solid + gradient stops), strokes, shadows, and text/icon color; hex literals are reported as they are, {$token} refs as "$token <name>" (compare literalColors vs tokenColors). ' +
      'Typography from text nodes (family/weight/size; default = "(default)"/400). Spacing from gap/columnGap/rowGap and container padding components (token refs reported as "$token <name>"). ' +
      'clusters = same typed subtrees (node type + child types, recursive, properties ignored) appearing ≥ minCluster times — setComponent candidates.',
    returns: '{nodes, colors, literalColors, tokenColors, typography, spacing:{gaps,paddings}, clusters}',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nadd(b, {type:'text', name:'Title', content:'Hello', size:32, color:'#1A1A1A'});\n` +
      "add(b, {type:'text', name:'Body', content:'Text', size:16, lineHeight:24, color:'#1A1A1A'});\n" +
      "analyze({scope: b}).colors;",
    call(ctx, [opts]) {
      if (opts !== undefined && !isPlainObject(opts)) {
        throw new LakarError('SCHEMA_INVALID', `analyze: options must be an object {scope?, limit?, minCluster?}, not ${show(opts)}`, { hint: 'example: analyze() or analyze({scope: boardId, limit: 5})' });
      }
      const o = (opts ?? {}) as Record<string, unknown>;
      const unknown = Object.keys(o).filter((k) => !ANALYZE_KEYS.includes(k));
      if (unknown.length) throw new LakarError('SCHEMA_INVALID', `analyze: unknown option key: ${unknown.join(', ')}`, { hint: `supported keys: ${ANALYZE_KEYS.join(', ')}` });
      for (const [what, v, min] of [['limit', o.limit ?? 10, 1], ['minCluster', o.minCluster ?? 3, 2]] as const) {
        if (!isFiniteNum(v) || !Number.isInteger(v) || v < min) {
          throw new LakarError('SCHEMA_INVALID', `analyze: ${what} must be an integer ≥ ${min}, not ${show(v)}`, { hint: `drop ${what} for the default` });
        }
      }
      const limit = (o.limit ?? 10) as number;
      const minCluster = (o.minCluster ?? 3) as number;
      const doc = ctx.view();
      let entries = walk(doc);
      if (o.scope !== undefined) {
        const sid = requireId('analyze', 'scope', o.scope);
        const root = mustFind('analyze', doc, sid, 'node scope');
        const keep = new Set<string>([sid]);
        for (const e of entries) if (keep.has(e.parentId ?? '')) keep.add(e.node.id);
        entries = entries.filter((e) => keep.has(e.node.id) || e.node.id === root.node.id);
      }
      /** Value for the frequency: {$token} ref → "$token <name>", numbers as they are, hex colors uppercase. */
      const val = (v: unknown): number | string | undefined => {
        if (isFiniteNum(v)) return v;
        if (isTokenRef(v)) return `$token ${v.$token}`;
        if (typeof v === 'string' && /^#[0-9A-Fa-f]{6,8}$/.test(v)) return v.toUpperCase();
        return undefined;
      };
      const bump = (m: Map<number | string, number>, v: unknown) => {
        const k = val(v);
        if (k !== undefined) m.set(k, (m.get(k) ?? 0) + 1);
      };
      const freq = (m: Map<number | string, number>): AnalyzeFreq[] => [...m.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, limit);
      const colors = new Map<number | string, number>();
      const typo = new Map<string, { family: number | string; weight: number | string; size: number | string; count: number }>();
      const gaps = new Map<number | string, number>();
      const pads = new Map<number | string, number>();
      const clusterMap = new Map<string, string[]>();
      /** Structure signature: node type + child types, recursive (properties ignored), depth at most 6. */
      const sig = (n: AnyNode, depth: number): string => {
        if (depth <= 0) return '…';
        const kids = ('children' in n ? (n.children as AnyNode[] | undefined) : undefined) ?? [];
        if (!kids.length) return n.type;
        return `${n.type}(${kids.map((c) => sig(c, depth - 1)).sort().join(',')})`;
      };
      let literalColors = 0;
      let tokenColors = 0;
      for (const e of entries) {
        const n = e.node as AnyNode & Record<string, unknown>;
        const colorList = (list: unknown) => {
          if (!Array.isArray(list)) return;
          for (const item of list) {
            if (!isPlainObject(item)) continue;
            const it = item as Record<string, unknown>;
            if (val(it.color) !== undefined) {
              bump(colors, it.color);
              if (isTokenRef(it.color)) tokenColors++;
              else literalColors++;
            }
            if (Array.isArray(it.stops)) for (const s of it.stops as Record<string, unknown>[]) bump(colors, s.color);
          }
        };
        colorList(n.fills);
        colorList(n.strokes);
        colorList(n.shadows);
        if (val(n.color) !== undefined) {
          bump(colors, n.color);
          if (isTokenRef(n.color)) tokenColors++;
          else literalColors++;
        }
        if (n.type === 'text') {
          const fam = isTokenRef(n.family) ? `$token ${n.family.$token}` : typeof n.family === 'string' ? n.family : '(default)';
          const wt = val(n.weight) ?? 400;
          const sz = val(n.size);
          if (sz !== undefined) {
            const key = `${fam}|${wt}|${sz}`;
            const row = typo.get(key) ?? { family: fam, weight: wt, size: sz, count: 0 };
            row.count++;
            typo.set(key, row);
          }
        }
        for (const k of ['gap', 'columnGap', 'rowGap'] as const) bump(gaps, n[k]);
        const pad = n.padding;
        for (const v of Array.isArray(pad) ? pad : [pad]) bump(pads, v);
        const s = sig(n, 6);
        clusterMap.set(s, [...(clusterMap.get(s) ?? []), n.id]);
      }
      const clusters = [...clusterMap.entries()]
        .filter(([, ids]) => ids.length >= minCluster)
        .map(([shape, ids]) => ({ shape: shape.length > 120 ? `${shape.slice(0, 117)}…` : shape, count: ids.length, ids: ids.slice(0, limit) }))
        .sort((a, b) => b.count - a.count)
        .slice(0, limit);
      const report: AnalyzeReport = {
        nodes: entries.length,
        colors: freq(colors),
        literalColors,
        tokenColors,
        typography: [...typo.values()].sort((a, b) => b.count - a.count).slice(0, limit),
        spacing: { gaps: freq(gaps), paddings: freq(pads) },
        clusters,
      };
      return JSON.parse(JSON.stringify(report)) as unknown;
    },
  },
  diff: {
    kind: 'read',
    signature:
      "diff(opts?: {scope?: string, limit?: number}): {added: {id,type,name,path}[], removed: {id,type,name,path}[], changed: {id,type,name,path,props:{[key]:{from?,to?}}}[], moved: {id,type,name,path,from:{parentId,index},to:{parentId,index}}[], docChanged: string[], summary: {added,removed,changed,moved}}",
    doc:
      'Structural changes of the document since this snippet started — baseline = the initial document of this execute (not the last commit), so diff() at the end of a snippet answers "what changed because of this code". ' +
      'added/removed = nodes that appeared/disappeared (id + path); changed = same id with different properties (per key: {from,to}; missing on one side = new/removed key); ' +
      'moved = same id with a different parent or sibling order (from/to {parentId,index}); docChanged = changed root keys (tokens, tokenModes, flows, …). ' +
      'Structure properties (children, slots) are not diffed as properties — their membership shows in added/removed/moved. scope = node ID: only its subtree in both versions; limit (default 50) cuts each list, summary holds the real totals.',
    returns: '{added, removed, changed, moved, docChanged, summary}',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example:
      `${BOARD}\nadd(b, {type:'rect', name:'Card', width:100, height:80, fills:[{type:'solid', color:'#1A1A1A'}]});\n` +
      "update(b, {name:'Home 2'});\ndiff();",
    call(ctx, [opts]) {
      if (opts !== undefined && !isPlainObject(opts)) {
        throw new LakarError('SCHEMA_INVALID', `diff: options must be an object {scope?, limit?}, not ${show(opts)}`, { hint: 'example: diff() or diff({scope: boardId, limit: 20})' });
      }
      const o = (opts ?? {}) as Record<string, unknown>;
      const unknown = Object.keys(o).filter((k) => !DIFF_KEYS.includes(k));
      if (unknown.length) throw new LakarError('SCHEMA_INVALID', `diff: unknown option key: ${unknown.join(', ')}`, { hint: `supported keys: ${DIFF_KEYS.join(', ')}` });
      const limit = o.limit ?? 50;
      if (!isFiniteNum(limit) || !Number.isInteger(limit) || limit < 1) {
        throw new LakarError('SCHEMA_INVALID', `diff: limit must be an integer ≥ 1, not ${show(o.limit)}`, { hint: 'drop limit for the default 50' });
      }
      const before = ctx.baseDoc();
      const after = ctx.view();
      let oldEntries = walk(before);
      let newEntries = walk(after);
      if (o.scope !== undefined) {
        const sid = requireId('diff', 'scope', o.scope);
        const subtree = (entries: Entry[]) => {
          const keep = new Set<string>([sid]);
          for (const e of entries) if (keep.has(e.parentId ?? '')) keep.add(e.node.id);
          return entries.filter((e) => keep.has(e.node.id));
        };
        const ol = subtree(oldEntries);
        const nw = subtree(newEntries);
        if (!ol.length && !nw.length) throw new LakarError('NOT_FOUND', `diff: scope node ${sid} does not exist`, { hint: 'scope = node ID from get()/find()/children() or add()' });
        oldEntries = ol;
        newEntries = nw;
      }
      const oldMap = new Map(oldEntries.map((e) => [e.node.id, e]));
      const newMap = new Map(newEntries.map((e) => [e.node.id, e]));
      const ref = (e: Entry): DiffRef => ({ id: e.node.id, type: e.node.type, name: e.node.name, path: e.path.join(' / ') });
      const added: DiffRef[] = [];
      const removed: DiffRef[] = [];
      const changed: DiffChange[] = [];
      const moved: DiffMove[] = [];
      for (const [id, e] of newMap) {
        const old = oldMap.get(id);
        if (!old) {
          added.push(ref(e));
          continue;
        }
        if (old.parentId !== e.parentId || old.index !== e.index) {
          moved.push({ ...ref(e), from: { parentId: old.parentId, index: old.index }, to: { parentId: e.parentId, index: e.index } });
        }
        const on = old.node as Record<string, unknown>;
        const nn = e.node as Record<string, unknown>;
        const props: Record<string, { from?: unknown; to?: unknown }> = {};
        for (const k of new Set([...Object.keys(on), ...Object.keys(nn)])) {
          if (k === 'id' || k === 'children' || k === 'slots') continue;
          const fv = on[k];
          const tv = nn[k];
          if (sameJson(fv, tv)) continue;
          props[k] = { ...(fv !== undefined ? { from: JSON.parse(JSON.stringify(fv)) } : {}), ...(tv !== undefined ? { to: JSON.parse(JSON.stringify(tv)) } : {}) };
        }
        if (Object.keys(props).length) changed.push({ ...ref(e), props });
      }
      for (const [id, e] of oldMap) if (!newMap.has(id)) removed.push(ref(e));
      // Root keys other than `pages` (page/board changes show through nodes).
      const docChanged: string[] = [];
      for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (k === 'pages') continue;
        if (!sameJson((before as unknown as Record<string, unknown>)[k], (after as unknown as Record<string, unknown>)[k])) docChanged.push(k);
      }
      const report: DiffReport = {
        added: added.slice(0, limit),
        removed: removed.slice(0, limit),
        changed: changed.slice(0, limit),
        moved: moved.slice(0, limit),
        docChanged,
        summary: { added: added.length, removed: removed.length, changed: changed.length, moved: moved.length },
      };
      return JSON.parse(JSON.stringify(report)) as unknown;
    },
  },
  place: {
    kind: 'read',
    signature: "place(w: number, h: number | 'hug', opts?: {near?: string, gap?: number}): {x, y}",
    doc:
      'A position {x, y} for a new w×h board that does not overlap boards on the active page of the session (including ones created in this snippet), with gap distance (default 80). ' +
      "h 'hug' = a height:'hug' board (only its top edge counts); existing hug boards use the measured height of the last render. " +
      'Empty page → {x:0, y:0}; without near → top row, left to right; near → right of that board, then below it.',
    returns: '{x: number, y: number}',
    errors: ['SCHEMA_INVALID', 'NOT_FOUND'],
    example: "const p = place(1440, 'hug');\nadd(null, {type:'board', name:'Home', x:p.x, y:p.y, width:1440, height:'hug', screen:'landing'});",
    call(ctx, [w, h, opts]) {
      for (const [what, v] of [['w', w], ['h', h]] as const) {
        if (what === 'h' && v === 'hug') continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
          throw new LakarError('SCHEMA_INVALID', `place: ${what} must be a number > 0${what === 'h' ? " or 'hug'" : ''}, not ${show(v)}`, {
            hint: 'example: const p = place(390, 844); add(null, {type:"board", x:p.x, y:p.y, ...}); landing: place(1440, \'hug\')',
          });
        }
      }
      const o = opts ?? {};
      if (!isPlainObject(o)) throw new LakarError('SCHEMA_INVALID', `place: options must be an object {near?, gap?}, not ${show(o)}`, { hint: 'example: place(390, 844, {near: boardId, gap: 80})' });
      const unknown = Object.keys(o).filter((k) => !PLACE_KEYS.includes(k));
      if (unknown.length) throw new LakarError('SCHEMA_INVALID', `place: unknown option key: ${unknown.join(', ')}`, { hint: `supported keys: ${PLACE_KEYS.join(', ')}` });
      const gap = o.gap ?? DEFAULT_PLACE_GAP;
      if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
        throw new LakarError('SCHEMA_INVALID', `place: gap must be a number ≥ 0, not ${show(gap)}`, { hint: 'drop gap for the default 80' });
      }
      const doc = ctx.view();
      const boards = activePageOf(ctx, doc).children.map((b) => boardRect(b, ctx.boardHeights));
      // A new hug board: its height is not known yet, so only its top edge (1 px) is protected from collision.
      const size = { w: w as number, h: h === 'hug' ? 1 : (h as number) };
      if (o.near !== undefined) {
        const nid = requireId('place', 'near', o.near);
        const near = mustFind('place', doc, nid, 'board near');
        if (near.node.type !== 'board') {
          throw new LakarError('SCHEMA_INVALID', `place: near must be a board ID, not ${near.node.type}`, { hint: 'use a board ID (children(null) lists the boards on the page)' });
        }
        const r = boardRect(near.node, ctx.boardHeights);
        const right = { x: r.x + r.w + gap, y: r.y, ...size };
        if (!boards.some((b) => clash(right, b, gap))) return { x: right.x, y: right.y };
        // Below the reference board; move down past boards that are in the way.
        const below = { x: r.x, y: r.y + r.h + gap, ...size };
        for (;;) {
          const hits = boards.filter((b) => clash(below, b, gap));
          if (!hits.length) return { x: below.x, y: below.y };
          below.y = Math.max(...hits.map((b) => b.y + b.h)) + gap;
        }
      }
      if (!boards.length) return { x: 0, y: 0 };
      // Top row: right of the rightmost board, aligned with the topmost board.
      return { x: Math.max(...boards.map((b) => b.x + b.w)) + gap, y: Math.min(...boards.map((b) => b.y)) };
    },
  },
  iconSearch: {
    kind: 'read',
    signature: "iconSearch(query: string, opts?: {lib?: 'lucide'|'simple-icons'|'custom', limit?: number}): {lib, icon, tags?, title?, aliasOf?}[]",
    doc:
      'Search this document\'s own icons (custom, always first) and the installed catalog: lucide (UI icons) and simple-icons (brand logos only). Ordered by relevance: exact name > name/alias prefix > ' +
      `name token > exact tag > partial tag; default ${ICON_SEARCH_DEFAULT_LIMIT} results, max ${ICON_SEARCH_MAX_LIMIT}. Use the resulting lib + icon in an icon node (aliases are accepted too and stored as the canonical name).`,
    returns: '{lib, icon, tags?, title?, aliasOf?}[] (may be empty)',
    errors: ['SCHEMA_INVALID'],
    example: `${BOARD}\nconst [m] = iconSearch('dumbbell', {lib:'lucide', limit:3});\nadd(b, {type:'icon', lib:m.lib, icon:m.icon, size:24});`,
    call(ctx, [query, opts]) {
      if (typeof query !== 'string' || !query.trim()) {
        throw new LakarError('SCHEMA_INVALID', `iconSearch: query must be a non empty string, not ${show(query)}`, { hint: ICON_SEARCH_HINT });
      }
      const o = opts ?? {};
      if (!isPlainObject(o)) throw new LakarError('SCHEMA_INVALID', `iconSearch: options must be an object {lib?, limit?}, not ${show(o)}`, { hint: ICON_SEARCH_HINT });
      const unknown = Object.keys(o).filter((k) => !ICON_SEARCH_KEYS.includes(k));
      if (unknown.length) throw new LakarError('SCHEMA_INVALID', `iconSearch: unknown option key: ${unknown.join(', ')}`, { hint: `supported keys: ${ICON_SEARCH_KEYS.join(', ')}` });
      if (o.lib !== undefined && o.lib !== CUSTOM_ICON_LIB && knownLib(ctx, o.lib) === undefined) {
        throw new LakarError('SCHEMA_INVALID', `iconSearch: unknown lib: ${show(o.lib)}`, { hint: `lib is one of: ${[...Object.keys(ctx.icons.versions), CUSTOM_ICON_LIB].join(', ')} (or omit it for all)` });
      }
      const limit = o.limit ?? ICON_SEARCH_DEFAULT_LIMIT;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > ICON_SEARCH_MAX_LIMIT) {
        throw new LakarError('SCHEMA_INVALID', `iconSearch: limit must be an integer 1–${ICON_SEARCH_MAX_LIMIT}, not ${show(limit)}`, { hint: `drop limit for the default ${ICON_SEARCH_DEFAULT_LIMIT}` });
      }
      const own = o.lib === undefined || o.lib === CUSTOM_ICON_LIB ? searchCustomIcons(ctx.view(), query, limit) : [];
      const rest = o.lib === CUSTOM_ICON_LIB ? 0 : limit - own.length;
      const res = [...own, ...(rest > 0 ? ctx.icons.search(query, { ...(o.lib !== undefined ? { lib: o.lib as string } : {}), limit: rest }) : [])];
      return JSON.parse(JSON.stringify(res)) as unknown;
    },
  },
  photo: {
    kind: 'read',
    signature: 'photo(ref: string): {assetId, width, height, credit, license, creator, sourcePageUrl}',
    doc:
      "Stock photo for a ref from the photo_search tool (e.g. 'unsplash:Kq3wLm8xT0a', 'wikimedia:<id>' or 'openverse:<uuid>'). Write the ref as a string literal in the code " +
      "(photo('unsplash:Kq3wLm8xT0a')), not a variable: the daemon imports it once before the snippet runs (Unsplash: a remote asset served by the daemon; others: a local file). " +
      "Use assetId in a fill {type:'image', assetId, fit:'cover'} on a frame/rect named 'Image / …'; width/height = original pixel size; " +
      'credit = ready to use credit line. Attribution is already recorded in the asset metadata: do not show credits in the UI unless the user asks; mention it in the final summary.',
    returns: '{assetId, width, height, credit, license, creator, sourcePageUrl}',
    errors: ['NOT_FOUND', 'SCHEMA_INVALID'],
    example:
      `${BOARD}\nconst p = photo('unsplash:Kq3wLm8xT0a');\n` +
      "const k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, width:'fill'});\n" +
      "add(k, {type:'rect', name:'Image / Room', width:'fill', height:200, radius:12, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});\n" +
      "add(k, {type:'text', name:'Title', content:'Deluxe room, 2 guests', size:16, lineHeight:24, weight:600, color:'#101828'});",
    call(ctx, [ref]) {
      if (typeof ref !== 'string' || !PHOTO_REF_PATTERN.test(ref)) {
        throw new LakarError('SCHEMA_INVALID', `photo: ref must be 'unsplash:<id>', 'wikimedia:<id>', 'openverse:<uuid>' or 'pexels:<id>', not ${show(ref)}`, {
          hint: "use a ref from the photo_search result as is, e.g. photo('unsplash:Kq3wLm8xT0a')",
        });
      }
      const info = ctx.photos?.resolve(ref);
      if (!info) {
        throw new LakarError('NOT_FOUND', `photo: photo ${ref} has not been imported`, {
          hint: "use a literal ref from photo_search directly in the code, e.g. photo('unsplash:Kq3wLm8xT0a') (not a variable or built string), so the daemon imports it before the snippet runs",
        });
      }
      return JSON.parse(JSON.stringify(info)) as unknown;
    },
  },
};

function isUnder(parents: ReadonlyMap<string, string | null>, e: Entry, ancestorId: string): boolean {
  let p = e.parentId;
  while (p !== null) {
    if (p === ancestorId) return true;
    p = parents.get(p) ?? null;
  }
  return false;
}

/** Names of all snippet globals (API functions + keep + console). */
export const SNIPPET_GLOBALS: readonly string[] = [...Object.keys(API), 'keep', 'console.log'];

// ---------------------------------------------------------------------------
// Node/property/response reference (source of `api.md`, AD-12)
// ---------------------------------------------------------------------------

/** One reference section: short items + an optional example (a standalone snippet that succeeds on an empty document). */
export type ApiReferenceSection = { title: string; items: readonly string[]; example?: string };

/** Reference of nodes, properties, execute response, and error codes. Used by `renderApiMarkdown()`. */
export const API_REFERENCE: readonly ApiReferenceSection[] = [
  {
    title: 'Node catalog v1',
    items: [
      "Closed: board, frame, text, rect, ellipse, path, icon, instance (Components section). Keys outside the schema → SCHEMA_INVALID. Every child node needs a `name`.",
      "board (parent null): `{type:'board', name, x, y, width, height, screen:'landing'|'app'|'mobile', expectedSize?:{width,height}, fills?, themeMode?:string}` (themeMode must be in tokenModes). Always clips; children are stacked in a column from the top left (like a frame `layout:'column'`, align start).",
      "frame: `layout?:'none'|'row'|'column'|'grid'` (default `'none'` = all children absolute at x/y, default 0,0; grid: Grid section), `gap?` (may be negative), `padding?`, `align?:'start'|'center'|'end'|'stretch'` (cross axis), `justify?:'start'|'center'|'end'|'space-between'` (main axis), `wrap?:boolean` (v9, row/column only: `true` = children wrap to the next row/column; distance between lines = `rowGap` in row, `columnGap` in column), `clip?`, `scrollY?` (shift content up), `tag?` (HTML element for code export: header|nav|main|section|article|aside|footer|figure|figcaption|blockquote|ul|ol|li|h1–h6|p|button|a), sizing, paint, radius, effects.",
      "text: `content, size, family?` (default Inter), `weight?` (100–900, default 400), `style?:'normal'|'italic'`, `lineHeight?` (px), `letterSpacing?` (em), `align?:'left'|'center'|'right'|'justify'`, `wrap?`, `numeric?:'proportional'|'tabular'`, `color?` (default #000000), `tag?` (like frame), sizing, effects.",
      'rect: sizing, paint, radius, effects. ellipse: sizing, paint, effects + `startDeg?` (0 = 12 o\'clock, clockwise), `sweepDeg?` (-360..360), `inner?` (hole ratio [0,1)) for arcs/rings.',
      "path: `d` (SVG path), `viewBox:[x,y,w,h]`, sizing, paint, effects; optional vector `fillRule?:'nonzero'|'evenodd'`, `strokeLinecap?:'butt'|'round'|'square'`, `strokeLinejoin?:'miter'|'round'|'bevel'`, `strokeDasharray?` (render box px like stroke.width, not viewBox units: multiply by the scale when copying from SVG), `strokeMiterlimit?` (1..100), `svg?` (string values, e.g. {'stroke-opacity':'0.5'}; allowlist: fill-opacity, paint-order, shape-rendering, stroke-dashoffset (px), stroke-opacity). " +
        'icon: `lib, icon, size, color?, strokeWidth?, filled?`, effects (see add).',
    ],
    example:
      `${BOARD}\nconst f = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, width:'fill', radius:12, fills:[{type:'solid', color:'#F6F7F9'}]});\n` +
      "add(f, {type:'text', name:'Title', content:'Summary', size:20, lineHeight:28, weight:600, color:'#101828'});\n" +
      "add(f, {type:'ellipse', name:'Ring', width:64, height:64, inner:0.8, startDeg:0, sweepDeg:216, fills:[{type:'solid', color:'#4F46E5'}]});\n" +
      "add(f, {type:'path', name:'Shape / Wave', d:'M0 8 Q 12 0 24 8 T 48 8', viewBox:[0,0,48,16], stroke:{color:'#0F766E', width:2, align:'center'}});",
  },
  {
    title: 'Sizing',
    items: [
      "`width`/`height`: number (fixed) | `'hug'` (follows content) | `'fill'` (fills the rest of the parent main axis, stretches on the cross axis) + `minWidth`/`maxWidth`/`minHeight`/`maxHeight`.",
      "Without width/height: follows content on the main axis; on the cross axis follows the parent `align` (board: start = follows content). `'fill'` needs a parent with a known size.",
      "Text: `wrap` defaults to `'auto'` (one line, no wrapping) when width is empty/'hug', `'wrap'` when width is a number/'fill' (height follows content). `'fixed'` = a width×height box as is. Paragraphs: give a numeric width or 'fill'.",
      'icon: a `size`×`size` box. A path without width/height (or hug) uses the viewBox size.',
    ],
    example:
      `${BOARD}\nconst row = add(b, {type:'frame', name:'Row', layout:'row', gap:12, width:'fill', padding:[0,20], align:'center'});\n` +
      "add(row, {type:'text', name:'Paragraph', content:'Long text that wraps to the width left in this row.', size:16, lineHeight:24, width:'fill'});\n" +
      "add(row, {type:'rect', name:'Marker', width:24, height:24, radius:6, fills:[{type:'solid', color:'#2563EB'}]});",
  },
  {
    title: 'Padding and position',
    items: [
      '`padding`: number | `[vertical, horizontal]` | `[top, right, bottom, left]` (CSS order).',
      "`position:'absolute'` + `x`/`y`: relative to the parent box, out of flow (x/y without position in a flow parent → SCHEMA_INVALID). Children of a `layout:'none'` frame are always absolute: x/y accepted, `position:'absolute'` added automatically (stays absolute if the frame layout changes). Use it for `Overlay /` nodes; flex otherwise.",
    ],
    example:
      `${BOARD}\nconst bar = add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:20, y:746, width:350, height:64, layout:'row', padding:[0,8], align:'center', radius:24, fills:[{type:'solid', color:'#FFFFFF'}], stroke:{color:'#E4E7EC', width:1, align:'inside'}});\n` +
      "add(bar, {type:'icon', lib:'lucide', icon:'house', size:24, color:'#2563EB'});",
  },
  {
    title: 'Grid',
    items: [
      "Frame `layout:'grid'` + `gridTemplateColumns?`/`gridTemplateRows?`: array of 1-24 tracks; track = number (px) | `{fr:1}` | `'auto'` | `{minmax:[min, max]}` (min px|'auto', max px|fr|'auto'). No CSS strings and no repeat(): write every track. Without a template = one column.",
      "`columnGap?`/`rowGap?` (≥ 0, tokens allowed) override `gap` per axis; negative `gap` is ignored in grid. `align` = item position in the cell (vertical axis), `justify` = track distribution.",
      "Children: `gridColumn?`/`gridRow?` `{start?, end?, span?}` (lines start at 1, negative from the end; end and span not together), e.g. `{span:2}`. A child without width stretches to the cell width; without height it stretches to the cell height only when `align` is empty/'stretch' (otherwise it follows content: give a height). `'fill'` = stretch, `'hug'` = follows content.",
    ],
    example:
      `${BOARD}\nconst g = add(b, {type:'frame', name:'Card grid', layout:'grid', gridTemplateColumns:[{fr:1}, {fr:1}], columnGap:12, rowGap:12, padding:16, width:'fill'});\n` +
      "for (const n of ['One', 'Two']) add(g, {type:'rect', name:'Card ' + n, height:80, radius:12, fills:[{type:'solid', color:'#F2F4F7'}]});\n" +
      "add(g, {type:'rect', name:'Wide card', height:80, radius:12, gridColumn:{span:2}, fills:[{type:'solid', color:'#E0E7FF'}]});",
  },
  {
    title: 'Paint, stroke, radius',
    items: [
      "`fills[]` (frame/rect/ellipse/path/board): `fills[0]` is the bottom layer. `{type:'solid', color}` | `{type:'linear', angle, stops:[{offset, color}]}` (CSS style angle: 0 = up, 90 = right, clockwise) | `{type:'radial', center?:[cx,cy] (0..1, default middle), radius? (relative to the box, default 0.5), stops}` | `{type:'image', assetId, fit:'cover'|'contain'|'fill'|'tile'}` | effect fills `conic`/`noise`/`mesh` (Effect fills section).",
      "Colors: `'#RRGGBB'` or `'#RRGGBBAA'` (alpha in the last 2 digits, e.g. tint `#2563EB14`). rgba()/color names are rejected.",
      "`stroke: {color, width, align:'inside'|'center'|'outside', sides?:['top'|'right'|'bottom'|'left']}`; a one side divider = `sides:['bottom']`.",
      '`radius` (frame/rect): number or `[topLeft, topRight, bottomRight, bottomLeft]`.',
    ],
    example:
      `${BOARD}\nadd(b, {type:'rect', name:'Background', width:390, height:200, fills:[{type:'solid', color:'#0B0C0F'}, {type:'radial', center:[0.8,0.2], radius:0.6, stops:[{offset:0, color:'#2563EB66'}, {offset:1, color:'#2563EB00'}]}]});\n` +
      "add(b, {type:'frame', name:'Bottom line', width:'fill', height:48, stroke:{color:'#E4E7EC', width:1, align:'inside', sides:['bottom']}});",
  },
  {
    title: 'Effect fills',
    items: [
      "`{type:'conic', angle?, center?, stops}`: angle gradient; `angle` = start degrees (0 = top, clockwise, default 0), `center?:[cx,cy]` 0..1 (default middle), at least 2 stops. For gradient progress rings/donuts (ellipse `inner`) and rotating highlights.",
      "`{type:'noise', opacity, size?, seed?, blend?, mono?}`: seeded grain (same seed → same pixels). `opacity` 0..1 (fine grain 0.04–0.10), `size` grain size px 0.5–8 (default 1.5), `seed` integer 0..9999 (default 1), `blend` 'overlay' (default) | 'soft-light' | 'multiply' | 'screen' | 'normal', `mono` default true. Blends only with the fills below it on the same node: put it after gradient/mesh.",
      "`{type:'mesh', columns, rows, colors, points?}`: a color field from control points (even and smooth, no edges). `columns`/`rows` integers 2..5; `colors` exactly columns×rows colors, row by row from the top left; `points?` exactly columns×rows `[x,y]` 0..1 (default even grid). Count mismatch → SCHEMA_INVALID. Rendered as a bitmap (side ≤ 512 px) scaled to the box; on ellipse/path it follows the shape.",
      'Effect fill colors may be `{$token}` tokens like stops. Text on effects: put it on a calm part of the field or on a solid surface/scrim.',
    ],
    example:
      `${BOARD}\nconst hero = add(b, {type:'frame', name:'Hero / Medan', width:390, height:320, layout:'column', justify:'end', padding:24, fills:[{type:'solid', color:'#0B1020'}, {type:'mesh', columns:3, rows:2, colors:['#0B1020', '#1D4ED8', '#0B1020', '#0E7490', '#0B1020', '#0B1020'], points:[[0,0], [0.7,0.1], [1,0], [0.2,0.8], [0.6,1], [1,1]]}, {type:'noise', opacity:0.06, seed:7}]});\n` +
      "add(hero, {type:'text', name:'Title', content:'A quiet night', size:28, lineHeight:36, weight:600, color:'#F8FAFC'});\n" +
      "add(b, {type:'ellipse', name:'Progress ring', width:80, height:80, inner:0.8, startDeg:0, sweepDeg:300, fills:[{type:'conic', angle:0, stops:[{offset:0, color:'#22D3EE'}, {offset:0.83, color:'#2563EB'}, {offset:1, color:'#2563EB'}]}]});",
  },
  {
    title: 'Effects',
    items: [
      "All child nodes: `shadows[]` `{x, y, blur, spread?, color, type?:'drop'|'inner'}` (same meaning as CSS box-shadow), `opacity` 0..1, `blend`, `blur`, `backdropBlur`, `rotation` (degrees, clockwise, center pivot, does not affect layout).",
      'Limits: on arc/ring ellipses, paths, and icons shadows follow the shape but `spread` and `inner` are not supported; `stroke.sides` is ignored on arc ellipses and paths. Text: drop shadows only.',
    ],
    example:
      `${BOARD}\nadd(b, {type:'frame', name:'Raised card', width:200, height:120, radius:12, fills:[{type:'solid', color:'#FFFFFF'}], shadows:[{x:0, y:4, blur:16, color:'#10182814'}]});`,
  },
  {
    title: 'Web page styles',
    items: [
      'These look exactly like the CSS property of the same name, in screenshots and in exported code. Lengths marked `L` are a number (px) or `{pct:0.5}` (50% of the box).',
      "`filters[]` / `backdropFilters[]` (all child nodes, max 8, after `blur`/`backdropBlur`): `{type:'brightness'|'contrast'|'saturate'|'grayscale'|'sepia'|'invert'|'opacity', value}` (1 = 100%) | `{type:'hueRotate', value: degrees}` | `{type:'blur', value: px}` (the CSS value) | `{type:'dropShadow', x, y, blur, color}`.",
      "`mask {layers:[linear|radial|conic|image fill], composite?:'add'|'intersect'|'subtract'|'exclude'}`: see-through parts of the layers hide the node; only alpha counts. The first layer is on top, as in CSS.",
      "`clipPath`: `{type:'inset', top, right, bottom, left: L, radius?}` | `{type:'ellipse', radius:[L,L], center?:[L,L]}` | `{type:'polygon', points:[[L,L],…]}` | `{type:'path', d}` (px from the top left).",
      '`transform {matrix, origin?:[L,L]}`: 6 numbers (CSS `matrix()`) or 16 (`matrix3d()`), applied after `rotation` and flip. It only changes how the node looks: layout, bounds and neighbours stay the same. For a plain turn use `rotation`.',
      "Gradient and image fills: `placement {size?:[L|'auto', L|'auto'], position?:[L,L], repeat?:'both'|'x'|'y'|'none'}`, e.g. a dot grid = a radial fill with `size:[24,24], repeat:'both'`. Gradients also take `repeating:true` and `space:'oklab'|'oklch'|'srgb-linear'`; stop offsets may be outside 0..1.",
      "`stroke.style`: 'dashed' | 'dotted' (a path uses `strokeDasharray`).",
      "Text: `fills[]` paints the letters instead of `color` (gradient text); `textStroke {color, width}`; `maxLines` (cuts with …); `wrapStyle:'balance'|'pretty'`; `indent` px of the first line (negative hangs it out); `fallback:'system'` lets letters the font lacks (other scripts, emoji) be drawn with a font of the viewing computer; `features {ss01:1}` and `variations {opsz:32}`; `weight` is any whole number 1..1000 (variable fonts). In `runs[].style`: `fills`, `background` with `backgroundPadding:[vertical, horizontal]` and `backgroundRadius` (follows every line), `baselineShift` px.",
      'Fonts that belong to the file: `getFonts()` lists them, `setFonts()` changes them.',
    ],
    example:
      `${BOARD}\nadd(b, {type:'text', name:'Headline', content:'Ship faster', size:40, lineHeight:48, weight:700, maxLines:2, wrapStyle:'balance', fills:[{type:'linear', angle:90, stops:[{offset:0, color:'#2563EB'}, {offset:1, color:'#22D3EE'}]}]});\n` +
      "add(b, {type:'rect', name:'Dot grid', width:360, height:160, fills:[{type:'radial', radius:0.1, stops:[{offset:0, color:'#94A3B8'}, {offset:1, color:'#94A3B800'}], placement:{size:[24,24], repeat:'both'}}], mask:{layers:[{type:'linear', angle:180, stops:[{offset:0, color:'#000000'}, {offset:1, color:'#00000000'}]}]}});\n" +
      "add(b, {type:'rect', name:'Photo tile', width:120, height:120, fills:[{type:'solid', color:'#2563EB'}], stroke:{color:'#0B1020', width:1, align:'inside', style:'dashed'}, filters:[{type:'saturate', value:1.4}], clipPath:{type:'ellipse', radius:[{pct:0.5},{pct:0.5}]}, transform:{matrix:[1, 0.1, 0, 1, 0, 0]}});",
  },
  {
    title: 'Tokens',
    items: [
      "`setTokens({'colors.primary':'#0F62FE', 'spacing.4':16})`; property values may be `{$token:'colors.primary'}` (the token must exist → otherwise TOKEN_UNKNOWN). get/find return references as they are.",
      "Typed tokens `{type, value, modes?}`: color → color; radius/gap/columnGap/rowGap/padding/size/stroke.width/icon size → radius|spacing|container|breakpoint; text size → fontSize; family/weight/lineHeight/letterSpacing → same named type. Wrong slot → SCHEMA_INVALID.",
      'Values per type (value and modes): color hex #RRGGBB/#RRGGBBAA; fontFamily non empty string; fontWeight 100–900 in steps of 100; lineHeight > 0; letterSpacing any number; other types number ≥ 0.',
      "Theme modes: `setTokenModes(['light','dark'])`, token `modes:{dark:'#000000'}`, board `themeMode:'dark'` (default is the first mode).",
      "Read: `getTokens()` → `{tokens, modes}`. Rename: `renameToken(from, to)` (all refs follow). From a codebase: `importCssVariables(css)` (`:root` + `[data-theme]`; CSS variable = `--` + name with `.` → `-`).",
    ],
  },
  {
    title: 'Components',
    items: [
      'Master = an ordinary child node with `component` (`setComponent(id, def?)`). Instance = `{type:\'instance\', name, componentId, props?, position?, x?, y?}`: its content is not stored and always follows the master (change the master → every instance changes, overrides stay).',
      "Instance content is addressed `'<instanceId>/<masterNodeId>'` (nested: `I/J/x`). `get(address)` = effective node; `update(address, patch)` = override on the outermost instance; `resetOverride(address, props?, scope?)` returns to the master (`'self'` default, `'subtree'` includes descendant layers, `'owner'` all instance overrides). move/remove/replace on instance content → SCHEMA_INVALID.",
      "Props `{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}`; per instance values in `props`. Slot `{name, nodeId:<frame>}`: `add('<instanceId>/<frameSlotId>', node)` fills a slot (slot content = ordinary stored nodes with their own IDs). When `variant`/`componentId` switches within one variant set, overrides move by name-path; layers without a counterpart (e.g. renamed) are dropped from the active map, while props and slot content do not change. Send explicit `overrides` in the same patch to replace the carried ones.",
      '`detach(instanceId)` → ordinary nodes with new IDs. Removing a master detaches all its instances in the same commit. Overrides/props that no longer match the master are ignored and reported by check LC-32.',
    ],
    example:
      `${BOARD}\nconst k = add(b, {type:'frame', name:'Card', layout:'column', gap:8, padding:16, fills:[{type:'solid', color:'#F2F4F7'}]});\n` +
      "const t = add(k, {type:'text', name:'Title', content:'Title', size:16, lineHeight:24, weight:600});\nconst body = add(k, {type:'frame', name:'Body', layout:'column'});\n" +
      "add(body, {type:'text', name:'Text', content:'Card content', size:14, lineHeight:20});\n" +
      "setComponent(k, {props:[{name:'title', type:'text', default:'Title', binds:[{nodeId:t, prop:'content'}]}], slots:[{name:'body', nodeId:body}]});\n" +
      "const a = add(b, {type:'instance', name:'Card A', componentId:k, props:{title:'Promo'}});\n" +
      "update(a + '/' + t, {color:'#B42318'});\nadd(a + '/' + body, {type:'text', name:'Note', content:'20% off', size:14, lineHeight:20});\n" +
      "update(k, {fills:[{type:'solid', color:'#FFFFFF'}]});\nget(a + '/' + t).content;",
  },
  {
    title: 'Breakpoint',
    items: [
      "A breakpoint board = an ordinary board with `breakpoint:{baseId,overrides?}` metadata; its stored children stay empty and the base content is drawn live at the breakpoint width. Create it with the MCP tool create_breakpoint or add(null,{type:'board',...,breakpoint:{baseId}}) (unique width per base, same page, the base is not a breakpoint).",
      "Its effective layers are addressed `'<breakpointBoardId>/<baseLayerId>'` (instance continuation: `'<bp>/<instanceId>/<masterLayer>'`). `get` reads the cascade value; `update` writes an override to that breakpoint only; `resetOverride` restores base+wider inheritance. Structure changes (add/move/remove/replace/duplicate on virtual addresses or breakpoint boards) are rejected — change structure in the base.",
      "Desktop first cascade following max-width: a narrower breakpoint inherits the override properties of wider breakpoints of the same base, then overrides them per property. `null` in an override removes the base property.",
    ],
  },
  {
    title: 'Execute response',
    items: [
      'Success: `{docId, rev, created:[{id, name, path}], value?, valueTruncated?, logs?, check?, bounds?, boundsTruncated?}`. `value` = the last expression value (JSON). A snippet without mutation ops does not bump rev (no check/bounds).',
      '`check {boards, summary:{error, warning, gate}, findings:[{level, rule, nodeId, nodeName, detail, expected}]}`: touched boards are rendered and checked before commit. Findings do not cancel the commit; fix and execute again.',
      '`bounds {id:[x,y,w,h]}`: rounded, board relative, for touched boards, new nodes, and changed nodes (max 60). Use it for the final height of landing boards.',
      'Preview `dryRun:true`: ops run on a copy and are then discarded — rev/history/undo/keep do not change. The response holds `changes {added, updated:[{…node, props}], deleted, moved, other, counts}` per node (ref `{id, type, name?, pageId, boardId}`); `other` marks non node changes (`tokens`, `comments`, `pages`). `check` findings are the same as a real commit. IDs in `added`/`created` are only valid for that preview — a real commit mints new IDs.',
      'Failure: full rollback; the error names line:column and carries an `editId`. Fix without resending the code: `execute({editId, edits:[{find, replace}]})` (find appears exactly once; description is inherited; empty edits = rerun; editId is lost when the daemon restarts).',
    ],
  },
  {
    title: 'Error codes',
    items: [
      'SCHEMA_INVALID: wrong property/key/value (the message names the path). NOT_FOUND: ID/document/asset/skill/photo does not exist. CONFLICT: concurrent change (reserved).',
      `NO_ACTIVE_DOC: call open_doc first. EXEC_TIMEOUT: snippet > ${DEFAULT_TIMEOUT_MS / 1000} seconds. EXEC_ERROR: JavaScript error or > ${MAX_OPS} ops.`,
      'ICON_UNKNOWN: the icon name does not exist (+3 suggestions). TOKEN_UNKNOWN: the token was not set with setTokens yet. FONT_MISSING: family/weight not registered or characters outside latin/latin-ext (use an icon node instead).',
      'RENDER_FAILED (retryable): render failed, try again. EXPORT_FAILED: writing the PNG failed. VERSION_MISMATCH: mcp version ≠ lakard (restart the service).',
    ],
  },
];
