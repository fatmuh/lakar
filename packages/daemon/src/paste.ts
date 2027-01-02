// Paste routes (epic paste-vektor story 3–4, AD-15): one importer per kind (`paste/svg.ts`, `paste/html.ts`) and one
// commit path for both entry points.
// - `POST /viewer/docs/:slug/paste`: viewer (Origin guard); the response carries `inverse` for the undo stack (AD-8).
// - `POST /viewer/paste`: MCP session (`paste` tool), the session's active document, recorded in Activity (`TOOL_ROUTES`).
// The importer result is a NodeInput committed as chained `add` ops through `applyOps` (AD-2), except Lakar's internal
// clipboard: its stored nodes get new IDs (`remapIdsDeep`) and go in as one `insert` op. One paste = one rev
// + one history entry. Raw SVG/HTML is never stored. HTML is rendered in an isolated Chromium page
// (`paste/html-page.ts`, through the `HtmlSnapshotter` port) before the document lock is taken. No board render/check.
import type { FastifyInstance } from 'fastify';
import { touchedRoots } from '@lakar/check';
import { IdAllocator, applyOps, remapIdsDeep, transact, type DocumentLocks } from '@lakar/core';
import { CUSTOM_ICON_LIB, DOCUMENT_FONTS_MAX, DocumentFonts, KEYFRAMES_MAX, LakarError, OPS_MAX, SESSION_HEADER, SLUG_PATTERN, resolveDocument, type AnyNode, type DocOp, type DocumentFont, type LakarDocument } from '@lakar/schema';
import type { SystemFontLookup } from './system-fonts.js';
import { z } from 'zod';
import { readAsset, writeAsset, writeFontAsset } from './assets.js';
import { VIEWER_CLIENT, originOf, type ActivityBus } from './events.js';
import { locateNode } from './inspect.js';
import { HtmlImportError, importHtml, type FontLookup, type HtmlReport, type ImportedNode } from './paste/html.js';
import type { HtmlSnapshot } from './paste/html-page.js';
import { PAIR_GAP, renameLive, type LiveReport, type MotionReport } from './paste/motion.js';
import { fontOps, withFonts, type FontAsset } from './paste/page-fonts.js';
import { PASTE_NAME_MAX, SvgImportError, importSvg, type KeptAttr, type PasteDropped } from './paste/svg.js';
import { NO_ACTIVE_DOC_HINT, authorOf, type Session, type Sessions } from './sessions.js';
import type { AgentSteps } from './agent-undo.js';
import type { DocStore } from './store.js';
import { FigmaImportError, figmaBufferBase64, importFigma, type FigmaReport } from './paste/figma.js';
import { CAPTURE_CONTENT_MAX } from '@lakar/codegen/capture';
import { withComponents } from './paste/components.js';
import { CaptureImportError, importCapture, type CaptureRender } from './paste/capture.js';
import { LakarImportError, importLakar, type LakarReport } from './paste/lakar.js';
import { PenImportError, importPen, type PenReport } from './paste/pen.js';
import { IMAGE_PASTE_OFFSET, ImageImportError, importImages, type ImageReport } from './paste/image.js';

export const PASTE_KINDS = ['svg', 'html', 'figma', 'pen', 'lakar', 'image', 'capture'] as const;
export type PasteKind = (typeof PASTE_KINDS)[number];
/** Maximum `content` length (characters; a base64 figma envelope can be large). */
export const PASTE_CONTENT_MAX = 8_000_000;
/** Maximum `content` length for kind image (base64 rasters, bound by a total of about 20 MB of bytes). */
export const PASTE_IMAGE_CONTENT_MAX = 28_100_000;
/** Body limit of the paste routes (escaped JSON can be larger than its content). */
export const PASTE_BODY_LIMIT = 32 * 1024 * 1024;
export const PASTE_DEFAULT_DESCRIPTION = 'Paste SVG';
export const PASTE_HTML_DESCRIPTION = 'Paste HTML';
export const PASTE_FIGMA_DESCRIPTION = 'Paste Figma layers';
export const PASTE_PEN_DESCRIPTION = 'Paste layers';
export const PASTE_LAKAR_DESCRIPTION = 'Paste layers';
export const PASTE_IMAGE_DESCRIPTION = 'Paste image';
export const PASTE_CAPTURE_DESCRIPTION = 'Paste captured page';
export const PASTE_DESCRIPTION_MAX = 200;
/** Maximum and default HTML viewport width (default: when the target has no numeric width). */
export const PASTE_WIDTH_MAX = 4096;
export const PASTE_DEFAULT_WIDTH = 1280;
/** Local ref of the root node in the paste op list. */
const ROOT_REF = 'paste';

const PasteBody = z
  .object({
    kind: z.enum(PASTE_KINDS).optional(),
    content: z.string().min(1, 'content must not be empty').max(PASTE_IMAGE_CONTENT_MAX, `content max ${PASTE_IMAGE_CONTENT_MAX} characters`),
    parentId: z.string().min(1),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    /** x/y are the center of the pasted content (not its top left corner), e.g. pasting in the middle of the viewport. */
    center: z.boolean().optional(),
    name: z.string().trim().min(1).max(PASTE_NAME_MAX).optional(),
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().min(1, 'description must not be empty').max(PASTE_DESCRIPTION_MAX, `description max ${PASTE_DESCRIPTION_MAX} characters`))
      .optional(),
    /** HTML viewport width (px); default: the target's width. Ignored for SVG. */
    width: z.number().finite().min(1).max(PASTE_WIDTH_MAX).optional(),
    /** Captured page: turn repeated parts into components (default true). */
    components: z.boolean().optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const max = body.kind === 'image' ? PASTE_IMAGE_CONTENT_MAX : body.kind === 'capture' ? CAPTURE_CONTENT_MAX : PASTE_CONTENT_MAX;
    if (body.content.length > max) ctx.addIssue({ code: 'custom', path: ['content'], message: `content max ${max} characters` });
  });
export type PasteBody = z.infer<typeof PasteBody>;
const PASTE_HINT = `send {content: '<svg …>' or HTML, parentId: board/frame/page ID, x?, y?, center?, name?, description?, kind?: 'svg'|'html'|'figma'|'pen'|'lakar'|'image'|'capture', width?} (content max ${PASTE_CONTENT_MAX} characters; kind image max ${PASTE_IMAGE_CONTENT_MAX} characters)`;
const SVG_HINT = 'content must be a complete SVG document with an <svg> root that has path/rect/circle/ellipse/line/polyline/polygon';
const HTML_HINT = 'content must be an HTML fragment with visible elements or text (scripts are not run, the network is blocked)';
const FIGMA_HINT = 'content must be Figma clipboard HTML (span data-buffer base64 fig-kiwi) or a base64 x-figma-design buffer';
const PEN_HINT = 'content must be a JSON .pen node tree (object/array with a type property)';
const LAKAR_HINT = 'content must be a Lakar clipboard envelope {"$lakar":1,"nodes":[…]} or {"$lakar":2,"nodes":[…],"keyframes":{…},"icons":{…}}';
const CAPTURE_HINT = 'capture the page again with the Lakar Capture extension, then paste again';
const IMAGE_HINT = 'content must be an envelope {"images":[{"name?,type?,dataBase64}]}; the bytes must be PNG/JPEG/WebP/GIF rasters (total max 20 MB)';

export type SvgPasteReport = { kind: 'svg'; paths: number; kept: KeptAttr[]; dropped: PasteDropped[] };
export type PasteReport = SvgPasteReport | HtmlReport | FigmaReport | PenReport | LakarReport | ImageReport;

/** Isolated HTML render port (ChromiumRenderer.snapshotHtml); absent → HTML paste fails with `RENDER_FAILED`. */
export type HtmlSnapshotter = { snapshotHtml(html: string, opts: { width: number }): Promise<HtmlSnapshot> };

/** Body validation (the same for both routes). */
export function parsePasteBody(body: unknown): PasteBody {
  const parsed = PasteBody.safeParse(body);
  if (!parsed.success) {
    throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: PASTE_HINT });
  }
  return parsed.data;
}

type ParentLike = { id: string; type: string; layout?: unknown; width?: unknown; height?: unknown; padding?: unknown };

/**
 * Position of the paste root (mutates `root`): in a board or a `layout:'none'` frame the root is absolute at `x`/`y`
 * (default: centered in a parent with numeric size, otherwise 0,0); in a flow parent there is no x/y.
 */
function placeRoot(root: Record<string, unknown>, parent: ParentLike, at: { x?: number; y?: number; center?: boolean }, size?: { width: number; height: number }): void {
  if (parent.type === 'page') {
    // Page (v20): the root becomes a free node in page coordinates, at the paste point (center = content center), at
    // the copy's original position (paste in place, as in Figma), or at 0,0.
    const own = (v: unknown, s?: number) => (typeof v === 'number' ? v : s);
    const placeAt = (a: number | undefined, keep: unknown, w: number | undefined) => (a !== undefined ? Math.round(at.center && w !== undefined ? a - w / 2 : a) : typeof keep === 'number' && Number.isFinite(keep) ? keep : 0);
    root.position = 'absolute';
    root.x = placeAt(at.x, root.x, own(root.width, size?.width));
    root.y = placeAt(at.y, root.y, own(root.height, size?.height));
    delete root.constraints;
    // A free node cannot be sized fill (it has no parent). The measured import size is used when there is one;
    // otherwise fill becomes hug so an internal paste stays valid (no schema failure).
    if (root.width === 'fill') root.width = size?.width ?? 'hug';
    if (root.height === 'fill') root.height = size?.height ?? 'hug';
    return;
  }
  const absolute = parent.type === 'board' || (parent.type === 'frame' && (parent.layout ?? 'none') === 'none');
  if (absolute) {
    const center = (size: unknown, own: unknown) => (typeof size === 'number' && typeof own === 'number' ? Math.round((size - own) / 2) : 0);
    // x/y with center = content center (paste in the middle of the viewport); without center = top left corner.
    const placeAt = (a: number | undefined, ps: unknown, own: unknown) =>
      a !== undefined ? (at.center && typeof own === 'number' ? Math.round(a - own / 2) : a) : center(ps, own);
    // A single path with a meet offset does not happen (the importer wraps it in a frame), so the root x/y is always the paste's.
    root.position = 'absolute';
    // Hug root (HTML without a numeric size): centered using the size of the imported box.
    root.x = placeAt(at.x, parent.width, typeof root.width === 'number' ? root.width : size?.width);
    root.y = placeAt(at.y, parent.height, typeof root.height === 'number' ? root.height : size?.height);
  } else {
    delete root.position;
    delete root.x;
    delete root.y;
    // constraints are only valid on absolute nodes (a node copied from an absolute parent into a flow parent).
    delete root.constraints;
  }
}

/**
 * Paste op for Lakar's internal clipboard (spec-paste-id-uniqueness): the stored node tree from the envelope gets new
 * IDs across the WHOLE subtree (children, instance slot content, master bind/slot) through `remapIdsDeep` against the
 * target document `doc`, then is committed as ONE `insert` op (IDs are final, so room replicas are deterministic). An
 * instance whose master is in neither `doc` nor the clipboard (paste across documents) is rejected clearly before the
 * commit. A board root never goes into the target board/frame: it becomes a sibling on the page (`boardPasteOps`,
 * spec-board-drop-sibling).
 */
export function lakarPasteOps(node: ImportedNode, parent: ParentLike, doc: LakarDocument, at: { x?: number; y?: number; center?: boolean } = {}, size?: { width: number; height: number }): { ops: DocOp[]; rootId: string } {
  // Board onto a page: `boardSlot` uses the page as the anchor (the paste point is in page coordinates).
  if (hasBoardRoots(node)) return boardPasteOps(node, parent.id, doc, at);
  const placed: Record<string, unknown> = { ...node };
  const keep = { x: placed.x, y: placed.y };
  placeRoot(placed, parent, at, size);
  // Paste in place (as in Figma): without a paste point, an absolute copy that fits in the parent keeps its position.
  const fits = (k: unknown, size: unknown, ps: unknown) => fin(k) && k >= 0 && (!fin(ps) || !fin(size) || k + size <= ps);
  if (parent.type !== 'page' && at.x === undefined && at.y === undefined && placed.position === 'absolute' && fits(keep.x, node.width, parent.width) && fits(keep.y, node.height, parent.height)) {
    placed.x = keep.x;
    placed.y = keep.y;
  }
  const root = remapPasted(placed, doc);
  return { ops: [{ op: 'insert', parentId: parent.id, node: root }], rootId: root.id };
}

/** The pasted subtree with new IDs (`remapIdsDeep`); an instance whose master is not in `doc` is rejected clearly. */
function remapPasted(placed: Record<string, unknown>, doc: LakarDocument): AnyNode {
  // A multi-root wrapper has no id yet: a placeholder, replaced by remapIdsDeep like other ids.
  if (typeof placed.id !== 'string') placed.id = '';
  const { node: root, missing } = remapIdsDeep(placed as unknown as AnyNode, IdAllocator.forDocument(doc), { doc });
  if (missing.length) {
    const m = missing[0]!;
    const more = missing.length > 1 ? ` (+${missing.length - 1} more instances)` : '';
    throw new LakarError('SCHEMA_INVALID', `paste: instance ${JSON.stringify(m.name)} points to master ${m.componentId}, which does not exist in this document${more}`, {
      hint: 'copy the component master together with the instance, paste in the source document, or detach the instance before copying',
    });
  }
  return root;
}

/** Gap between boards when a pasted board is placed automatically (same as the viewer's BOARD_GAP). */
const BOARD_PASTE_GAP = 80;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Board roots in the clipboard (spec-board-drop-sibling): a single root of type board, or a multi-root wrapper
 * (`importLakar`, no id) whose children are all boards. Otherwise false (the normal paste path).
 */
function hasBoardRoots(node: ImportedNode): boolean {
  if (node.type === 'board') return true;
  const kids = node.children ?? [];
  return node.id === undefined && kids.length > 0 && kids.every((k) => k.type === 'board');
}

/**
 * Page and index of the ancestor board of `parentId`, plus the parent's origin in page coordinates: the board's x/y
 * plus the x/y of each absolute ancestor below it (flow children store no x/y → flow offset unknown, counted as 0).
 */
function boardSlot(doc: LakarDocument, parentId: string): { pageId: string; index: number; board?: AnyNode & { type: 'board' }; origin: { x: number; y: number } } | undefined {
  // A page as parent means the paste point is already in page coordinates (origin 0,0).
  const direct = doc.pages.find((p) => p.id === parentId);
  // Anchor = the page's last board; free nodes (v20) are not boards, so they are skipped.
  if (direct) return { pageId: direct.id, index: direct.children.length - 1, board: [...direct.children].reverse().find((c): c is AnyNode & { type: 'board' } => c.type === 'board'), origin: { x: 0, y: 0 } };
  type Tree = { id: string; x?: unknown; y?: unknown; children?: Tree[] };
  const chain = (n: Tree): Tree[] | undefined => {
    if (n.id === parentId) return [n];
    for (const c of n.children ?? []) {
      const hit = chain(c);
      if (hit) return [n, ...hit];
    }
    return undefined;
  };
  for (const p of doc.pages) {
    for (let i = 0; i < p.children.length; i++) {
      const b = p.children[i]!;
      const path = chain(b as unknown as Tree);
      if (!path) continue;
      // A free node (v20) is treated like an ancestor board: its own page coordinates.
      let x = fin(b.x) ? b.x : 0;
      let y = fin(b.y) ? b.y : 0;
      for (const n of path.slice(1)) {
        if (fin(n.x)) x += n.x;
        if (fin(n.y)) y += n.y;
      }
      return { pageId: p.id, index: i, board: b as AnyNode & { type: 'board' }, origin: { x, y } };
    }
  }
  return undefined;
}

/**
 * Board paste (spec-board-drop-sibling): a board can only be a child of a page, so the target board/frame parent is
 * replaced by the page of its ancestor board. The pasted board becomes a sibling right after that board; its type is
 * never changed. Position: paste x/y (relative to the parent) → drop point in page coordinates (`center`: content
 * center at that point); without x/y → right of the target board, shifted right until it overlaps no other board.
 */
function boardPasteOps(node: ImportedNode, parentId: string, doc: LakarDocument, at: { x?: number; y?: number; center?: boolean }): { ops: DocOp[]; rootId: string } {
  const slot = boardSlot(doc, parentId);
  if (!slot) throw new LakarError('NOT_FOUND', `paste: node ${parentId} does not exist in the document`, { hint: 'use a board/frame/page ID from list_boards/list_pages or the selection' });
  const single = node.type === 'board';
  // Group size: a single board = its size (hug height unknown → 0); several = the bbox of the importLakar wrapper.
  const w = fin(node.width) ? node.width : 0;
  const h = fin(node.height) ? node.height : 0;
  let x: number;
  let y: number;
  if (at.x !== undefined || at.y !== undefined) {
    x = slot.origin.x + (at.x ?? 0) - (at.center ? w / 2 : 0);
    y = slot.origin.y + (at.y ?? 0) - (at.center ? h / 2 : 0);
  } else {
    const page = doc.pages.find((p) => p.id === slot.pageId)!;
    x = slot.board ? slot.board.x + (fin(slot.board.width) ? slot.board.width : 0) + BOARD_PASTE_GAP : 0;
    y = slot.board?.y ?? 0;
    // Hug height unknown: treated as overlapping vertically (safer than covering a board).
    const overlaps = (b: { x: number; y: number; width: number; height: unknown }) =>
      x < b.x + b.width && b.x < x + Math.max(w, 1) && (!fin(b.height) || h === 0 || (y < b.y + b.height && b.y < y + h));
    const boards = page.children.filter((c): c is AnyNode & { type: 'board' } => c.type === 'board');
    for (let k = 0; k <= boards.length; k++) {
      const hit = boards.find(overlaps);
      if (!hit) break;
      x = hit.x + hit.width + BOARD_PASTE_GAP;
    }
  }
  const placed: Record<string, unknown> = { ...node };
  const root = remapPasted(placed, doc);
  const roots = single ? [root] : (root as { children: AnyNode[] }).children;
  const ops: DocOp[] = roots.map((b, i) => {
    // Boards have no position/constraints (importLakar gives the multi-root wrapper's children a position).
    const rest: Record<string, unknown> = { ...(b as unknown as Record<string, unknown>) };
    delete rest.position;
    delete rest.constraints;
    const bx = single ? 0 : fin(rest.x) ? rest.x : 0;
    const by = single ? 0 : fin(rest.y) ? rest.y : 0;
    return { op: 'insert', parentId: slot.pageId, node: { ...rest, x: Math.round(x + bx), y: Math.round(y + by) }, index: slot.index + 1 + i };
  });
  return { ops, rootId: roots[0]!.id };
}

/**
 * Paste ops: `add` the root (ref `paste`), then `add` each child to its parent. Containers in the tree get refs
 * `paste-1`, `paste-2`, … (pre-order); leaves get no ref, so a one-level SVG is just `add`s to `@paste`.
 * In a board or a `layout:'none'` frame the root is absolute at `x`/`y` (default: centered in a parent with numeric
 * size, otherwise 0,0); in a flow parent there is no x/y.
 */
export function pasteOps(node: ImportedNode, parent: ParentLike, at: { x?: number; y?: number; center?: boolean } = {}, size?: { width: number; height: number }): DocOp[] {
  const { children = [], ...root } = node;
  placeRoot(root, parent, at, size);
  const ops: DocOp[] = [{ op: 'add', parentId: parent.id, node: root, ref: ROOT_REF }];
  let seq = 0;
  const walk = (kids: readonly ImportedNode[], parentRef: string) => {
    for (const c of kids) {
      const { children: sub, ...rest } = c;
      if (sub?.length) {
        const ref = `${ROOT_REF}-${++seq}`;
        ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...rest }, ref });
        walk(sub, ref);
      } else ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...rest } });
    }
  };
  walk(children, ROOT_REF);
  return ops;
}

/** Maximum layers per import or paste. Above `OPS_MAX` the tree goes in as one `insert` op. */
export const IMPORT_LAYERS_MAX = 10_000;
/** Additive `detailCode`: the viewer shows its own message. */
export const TOO_MANY_LAYERS_DETAIL = 'TOO_MANY_LAYERS';

/** Agent session responses: the `created` list of a large paste is cut so it does not fill the agent's context. */
export const CREATED_LIST_MAX = 200;
export function agentCreated<T>(created: T[]): { created: T[]; createdTotal?: number } {
  // Up to `OPS_MAX` the list stays complete, as before.
  return created.length <= OPS_MAX ? { created } : { created: created.slice(0, CREATED_LIST_MAX), createdTotal: created.length };
}

export function assertLayerCount(what: string, n: number): void {
  if (n <= IMPORT_LAYERS_MAX) return;
  throw new LakarError('SCHEMA_INVALID', `${what} produces ${n} layers; max ${IMPORT_LAYERS_MAX}`, { hint: 'use a smaller part', detailCode: TOO_MANY_LAYERS_DETAIL });
}

/** A new board holding the imported tree, as one `insert` op with final IDs; the root is at 0,0 unless `placed`. */
export function boardInsertOp(board: Record<string, unknown>, content: ImportedNode, pageId: string, doc: LakarDocument, placed = false): { op: DocOp; boardId: string; contentId: string } {
  const root: Record<string, unknown> = { ...content };
  if (!placed) placeShellRoot(root);
  const node = remapPasted({ ...board, children: [root] }, doc) as AnyNode & { children: AnyNode[] };
  return { op: { op: 'insert', parentId: pageId, node: node as unknown as Record<string, unknown> }, boardId: node.id, contentId: node.children[0]!.id };
}

/** Number of nodes in the imported tree. */
export const countNodes = (n: ImportedNode): number => 1 + (n.children ?? []).reduce((a, c) => a + countNodes(c), 0);

/** Default HTML viewport width: the board width, a numeric frame width minus horizontal padding, or 1280. */
export function htmlViewportWidth(parent: ParentLike | undefined): number {
  if (!parent || typeof parent.width !== 'number' || parent.width < 1) return PASTE_DEFAULT_WIDTH;
  if (parent.type !== 'frame') return Math.min(PASTE_WIDTH_MAX, parent.width);
  const p = parent.padding;
  const num = (v: unknown) => (typeof v === 'number' ? v : 0);
  const horiz = Array.isArray(p) ? (p.length === 2 ? 2 * num(p[1]) : num(p[1]) + num(p[3])) : 2 * num(p);
  return Math.min(PASTE_WIDTH_MAX, Math.max(1, parent.width - horiz));
}

/** `session` = agent session (MCP paste): its commit becomes an agent undo step (spec-agent-undo). */
type Actor = { sessionId: string; client?: string; agent?: string; session?: Session };

export type PasteRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  activity?: ActivityBus;
  /** Isolated HTML render (daemon Chromium); absent → HTML paste is rejected with `RENDER_FAILED`. */
  html?: HtmlSnapshotter;
  /** Measures a temporary board so the capture result matches the original page; absent → no matching. */
  measure?: CaptureRender;
  /** Registered families (font registry) for HTML font mapping. */
  fonts?: FontLookup;
  /** Installed replacements for common system fonts (default: this computer's fonts). */
  systemFonts?: SystemFontLookup;
  /** Daemon data directory (asset store for HTML data URI images). */
  dataDir?: string;
  /** Agent write hook (spec-agent-undo, spec-agent-visual-diff): an agent session paste = one undo step + visual_diff base. */
  agentSteps?: AgentSteps;
  /** Joined `@lakar/sync` rooms: a paste into a room slug becomes ops through the room client (no local snapshot/undo). */
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commitOps(ops: DocOp[], description: string): Promise<{ doc: LakarDocument; created: unknown[]; inverse: DocOp[]; refs: Record<string, string> }> } } | undefined };
};

export type Imported = { node: ImportedNode; nodes?: ImportedNode[]; report: PasteReport; assets: { sha: string; bytes: Buffer }[]; size?: { width: number; height: number }; keyframes?: Record<string, unknown>; icons?: Record<string, unknown>; multiRoot?: boolean; /** The captured page. */ page?: { url: string; title?: string }; /** Document fonts the layers use, with their files. */ fonts?: Record<string, DocumentFont>; fontFiles?: FontAsset[]; /** Pasted capture with a still and a playable version: the still one. */ still?: ImportedNode; /** Import from URL with both: the playable page; the rest is the still one. */ playable?: Imported };

/** The paste parent in `doc`: a regular board or frame; the pre-check and the check under the lock raise the same error. */
function pasteParent(doc: LakarDocument | undefined, slug: string, parentId: string, onMissing: () => LakarError): ParentLike {
  if (!doc) throw onMissing();
  // A page is a valid target (additive): non-board content is wrapped in a new board; clipboard boards land directly.
  if (doc.pages.some((p) => p.id === parentId)) return { id: parentId, type: 'page' };
  if (parentId.includes('/')) {
    throw new LakarError('SCHEMA_INVALID', `paste: parent ${parentId} is instance content`, { hint: 'paste into a regular board or frame (not an instance or instance content)' });
  }
  // Page ID (v20): the paste becomes a free node on that page's canvas, outside any board (as in Figma).
  if (doc.pages.some((p) => p.id === parentId)) return { id: parentId, type: 'page' };
  const hit = locateNode(doc, parentId);
  if (!hit) throw new LakarError('NOT_FOUND', `paste: node ${parentId} does not exist in document ${slug}`, { hint: 'use a board/frame/page ID from list_boards/list_pages or the selection' });
  const parent = hit.node as unknown as ParentLike;
  if (parent.type !== 'board' && parent.type !== 'frame') {
    throw new LakarError('SCHEMA_INVALID', `paste: parent ${parentId} is of type ${parent.type}; must be a board or frame`, { hint: 'choose a board or frame as the paste target' });
  }
  return parent;
}

/** Import by `kind` (HTML: isolated render outside the document lock; figma/pen: pure decoding, no render). */
async function importContent(opts: PasteRoutesOptions, slug: string, body: PasteBody, onMissing: () => LakarError): Promise<Imported> {
  if (body.kind === 'image') {
    try {
      const imported = importImages(body.content, body.name !== undefined ? { name: body.name } : {});
      return { node: imported.nodes[0]!, nodes: imported.nodes, report: imported.report, assets: imported.assets, size: imported.size };
    } catch (e) {
      if (e instanceof ImageImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: IMAGE_HINT });
      throw e;
    }
  }
  if (body.kind === 'capture') {
    try {
      const imported = await importCapture(body.content, { ...(body.name !== undefined ? { name: body.name } : {}), fonts: opts.fonts ?? (() => undefined), ...(opts.measure ? { measure: opts.measure } : {}), ...(opts.systemFonts ? { systemFonts: opts.systemFonts } : {}) });
      const made = body.components === false ? imported : withComponents(imported);
      const still = imported.still && (body.components === false ? imported.still : withComponents({ node: imported.still, report: {} }).node);
      return { node: made.node, report: made.report, assets: imported.assets, size: { width: imported.width, height: imported.height }, page: imported.page, ...(imported.keyframes ? { keyframes: imported.keyframes } : {}), ...(still ? { still } : {}), ...(imported.fonts ? { fonts: imported.fonts, fontFiles: imported.fontFiles ?? [] } : {}) };
    } catch (e) {
      if (e instanceof CaptureImportError || e instanceof HtmlImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: CAPTURE_HINT });
      throw e;
    }
  }
  if (body.kind === 'figma' || body.kind === 'pen' || body.kind === 'lakar') {
    try {
      const imported =
        body.kind === 'figma'
          ? importFigma(figmaBufferBase64(body.content) ?? body.content, body.name !== undefined ? { name: body.name } : {})
          : body.kind === 'pen'
            ? importPen(body.content, body.name !== undefined ? { name: body.name } : {})
            : importLakar(body.content, body.name !== undefined ? { name: body.name } : {});
      assertLayerCount(`clipboard ${body.kind}`, countNodes(imported.node));
      return { node: imported.node, report: imported.report, assets: [], ...('keyframes' in imported && imported.keyframes ? { keyframes: imported.keyframes } : {}), ...('icons' in imported && imported.icons ? { icons: imported.icons } : {}), ...('fonts' in imported && imported.fonts ? { fonts: await knownFonts(imported.fonts, opts.dataDir) } : {}), ...('multiRoot' in imported && imported.multiRoot ? { multiRoot: true } : {}) };
    } catch (e) {
      if (e instanceof LakarError) throw e;
      if (e instanceof FigmaImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: FIGMA_HINT });
      if (e instanceof PenImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: PEN_HINT });
      if (e instanceof LakarImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: LAKAR_HINT });
      if (e instanceof Error) throw new LakarError('SCHEMA_INVALID', `decoding the ${body.kind} clipboard failed: ${e.message}`, { hint: body.kind === 'figma' ? FIGMA_HINT : body.kind === 'lakar' ? LAKAR_HINT : PEN_HINT });
      throw e;
    }
  }
  if ((body.kind ?? 'svg') === 'svg') {
    let imported;
    try {
      imported = importSvg(body.content, body.name !== undefined ? { name: body.name } : {});
    } catch (e) {
      if (e instanceof SvgImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: SVG_HINT });
      throw e;
    }
    assertLayerCount('SVG', imported.paths);
    return { node: imported.node, report: { kind: 'svg', paths: imported.paths, kept: imported.kept, dropped: imported.dropped }, assets: [] };
  }
  if (!opts.html) {
    throw new LakarError('RENDER_FAILED', 'paste HTML needs the daemon Chromium, which is not available on this daemon', {
      hint: 'run lakard with a render browser (scripts/install-browser.sh or LAKAR_BROWSER_CHANNEL); SVG paste still works',
      retryable: false,
    });
  }
  // Pre-check without the lock before the (expensive) Chromium render: a wrong document or parent fails fast with the
  // same error. The viewport width comes from the resolved parent (padding/width tokens become numbers). The parent is
  // validated again under the lock.
  const current = opts.docs.get(slug) ?? opts.rooms?.doc(slug) ?? (await opts.store.read(slug));
  pasteParent(current, slug, body.parentId, onMissing);
  const resolvedParent = locateNode(resolveDocument(current!), body.parentId)?.node as unknown as ParentLike | undefined;
  const width = Math.round(body.width ?? htmlViewportWidth(resolvedParent));
  const snap = await opts.html.snapshotHtml(body.content, { width });
  let imported;
  try {
    imported = importHtml(snap, { ...(body.name !== undefined ? { name: body.name } : {}), fonts: opts.fonts ?? (() => undefined) });
  } catch (e) {
    if (e instanceof HtmlImportError) throw new LakarError('SCHEMA_INVALID', e.message, { hint: HTML_HINT });
    throw e;
  }
  assertLayerCount('HTML', countNodes(imported.node));
  return { node: imported.node, report: imported.report, assets: imported.assets, size: { width: imported.width, height: imported.height } };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The motion part of an import's report, which still changes when the document has no room. */
export const motionOf = (imported: Imported): MotionReport | undefined => (imported.report.kind === 'html' ? imported.report.motion : undefined);

/** Rewrites every keyframesRef in the pasted nodes using the conflict rename map. */
function rewriteKeyframeRefs(v: unknown, map: ReadonlyMap<string, string>): void {
  if (Array.isArray(v)) return v.forEach((x) => rewriteKeyframeRefs(x, map));
  if (!v || typeof v !== 'object') return;
  const o = v as Record<string, unknown>;
  if (typeof o.keyframesRef === 'string' && map.has(o.keyframesRef)) o.keyframesRef = map.get(o.keyframesRef);
  for (const x of Object.values(o)) rewriteKeyframeRefs(x, map);
}

/** Removes every animation that uses one of `names`; returns how many. */
function dropAnimations(v: unknown, names: ReadonlySet<string>): number {
  if (!v || typeof v !== 'object') return 0;
  let n = 0;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(v) && Array.isArray(o.animations)) {
    const kept = o.animations.filter((a: { keyframesRef?: string }) => !a.keyframesRef || !names.has(a.keyframesRef));
    n += o.animations.length - kept.length;
    if (kept.length) o.animations = kept;
    else delete o.animations;
  }
  for (const x of Object.values(o)) n += dropAnimations(x, names);
  return n;
}

/**
 * Upserts v2 keyframe dependencies in the same paste commit. Same name and identical definition are shared; same name
 * with a different definition moves deterministically to `<name>-2`, `-3`, … and the pasted nodes' refs are rewritten.
 * With `report` (imported motion), what no longer fits in the document is left out and reported; the most visible motion comes first.
 */
export function keyframePasteOps(node: ImportedNode, pasted: Record<string, unknown> | undefined, doc: LakarDocument, report?: MotionReport): DocOp[] {
  if (!pasted || !Object.keys(pasted).length) return [];
  const existing = doc.keyframes ?? {};
  const patch: Record<string, unknown> = {};
  const renamed = new Map<string, string>();
  for (const [name, def] of Object.entries(pasted)) {
    if (existing[name] === undefined) {
      patch[name] = def;
      continue;
    }
    if (sameJson(existing[name], def)) continue;
    let n = 2;
    while (existing[`${name}-${n}`] !== undefined || patch[`${name}-${n}`] !== undefined || pasted[`${name}-${n}`] !== undefined) n++;
    const target = `${name}-${n}`;
    patch[target] = def;
    renamed.set(name, target);
  }
  if (renamed.size) rewriteKeyframeRefs(node, renamed);
  if (report) {
    const over = Object.keys(patch).slice(Math.max(0, KEYFRAMES_MAX - Object.keys(existing).length));
    for (const name of over) delete patch[name];
    const left = over.length ? dropAnimations(node, new Set(over)) : 0;
    if (left) {
      const exact = Math.min(report.exact, left);
      report.exact -= exact;
      report.approximated -= Math.min(report.approximated, left - exact);
      report.skipped.push({ name: 'motion', reason: `this file is full: it holds at most ${KEYFRAMES_MAX} keyframes`, count: left });
    }
  }
  return Object.keys(patch).length ? [{ op: 'setKeyframes', keyframes: patch }] : [];
}

/**
 * Document icons used by the pasted nodes (v25), in the same commit: the same drawing is shared; the same name with a
 * different drawing moves to `<name>-2`, … and the pasted nodes are rewritten.
 */
function iconPasteOps(node: ImportedNode, pasted: Record<string, unknown> | undefined, doc: LakarDocument): DocOp[] {
  if (!pasted) return [];
  const existing: Record<string, unknown> = doc.icons ?? {};
  const patch: Record<string, unknown> = {};
  const renamed = new Map<string, string>();
  for (const [name, icon] of Object.entries(pasted)) {
    if (existing[name] !== undefined && sameJson(existing[name], icon)) continue;
    let target = name;
    for (let n = 2; existing[target] !== undefined || patch[target] !== undefined; n++) target = `${name}-${n}`;
    patch[target] = icon;
    if (target !== name) renamed.set(name, target);
  }
  const rewrite = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(rewrite);
    if (!v || typeof v !== 'object') return;
    const o = v as Record<string, unknown>;
    if (o.lib === CUSTOM_ICON_LIB && typeof o.icon === 'string' && renamed.has(o.icon)) o.icon = renamed.get(o.icon);
    for (const x of Object.values(o)) rewrite(x);
  };
  if (renamed.size) rewrite(node);
  return Object.keys(patch).length ? [{ op: 'setIcons', icons: patch }] : [];
}

/** Fonts copied along with layers, as far as they are valid and their files are stored here. */
async function knownFonts(pasted: Record<string, unknown>, dataDir: string | undefined): Promise<Record<string, DocumentFont>> {
  const out: Record<string, DocumentFont> = {};
  for (const [name, v] of Object.entries(pasted).slice(0, DOCUMENT_FONTS_MAX)) {
    const font = DocumentFonts.safeParse({ [name]: v }).data?.[name];
    if (!font || !dataDir) continue;
    const files = await Promise.all(font.faces.map((f) => readAsset(dataDir, f.assetId)));
    if (files.every(Boolean)) out[name] = font;
  }
  return out;
}

/** Wrapper board size when the importer has no size at all (e.g. hug text without measured children). */
const PASTE_SHELL_WIDTH = 400;
const PASTE_SHELL_HEIGHT = 300;
/** Transparent paste wrapper board: top-level size/position without adding a white background to the content. */
const PASTE_SHELL_FILL = { type: 'solid', color: '#00000000' };
const SHELL_CONTENT_REF = 'paste-content';

/** Numeric padding [top,right,bottom,left]; tokens/non-numeric sizes count as 0 because they cannot be resolved here. */
function paddingNumbers(p: unknown): [number, number, number, number] {
  const n = (v: unknown) => (fin(v) ? v : 0);
  if (Array.isArray(p)) return p.length === 2 ? [n(p[0]), n(p[1]), n(p[0]), n(p[1])] : [n(p[0]), n(p[1]), n(p[2]), n(p[3])];
  const v = n(p);
  return [v, v, v, v];
}

/**
 * Extent of the children in the node's local coordinates, used only when the root size is hug or unknown. Row/column
 * layouts are summed along the main axis (an estimate without wrap or max-content text); layout none uses the
 * absolute x/y bbox.
 */
function childExtent(node: ImportedNode): { width?: number; height?: number } {
  let width = fin(node.width) ? node.width : undefined;
  let height = fin(node.height) ? node.height : undefined;
  const kids = node.children ?? [];
  const extents = kids.map((c) => childExtent(c));
  const layout = node.layout ?? 'none';
  if ((layout === 'row' || layout === 'column') && kids.length) {
    const [pt, pr, pb, pl] = paddingNumbers(node.padding);
    const gap = fin(node.gap) ? node.gap : 0;
    const main = extents.reduce((a, e) => a + (layout === 'row' ? (e.width ?? 0) : (e.height ?? 0)), 0) + gap * (kids.length - 1);
    const cross = Math.max(0, ...extents.map((e) => (layout === 'row' ? (e.height ?? 0) : (e.width ?? 0))));
    if (layout === 'row') {
      if (extents.every((e) => e.width !== undefined)) width = Math.max(width ?? 0, main + pl + pr);
      if (extents.some((e) => e.height !== undefined)) height = Math.max(height ?? 0, cross + pt + pb);
    } else {
      if (extents.some((e) => e.width !== undefined)) width = Math.max(width ?? 0, cross + pl + pr);
      if (extents.every((e) => e.height !== undefined)) height = Math.max(height ?? 0, main + pt + pb);
    }
  }
  for (const [i, c] of kids.entries()) {
    const e = extents[i]!;
    const x = fin(c.x) ? c.x : 0;
    const y = fin(c.y) ? c.y : 0;
    if (e.width !== undefined) width = Math.max(width ?? 0, x + e.width);
    if (e.height !== undefined) height = Math.max(height ?? 0, y + e.height);
  }
  return { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
}

function shellSize(node: ImportedNode, importedSize?: { width: number; height: number }): { width: number; height: number } {
  const extent = childExtent(node);
  const dim = (own: unknown, imported: number | undefined, estimated: number | undefined, fallback: number) =>
    Math.max(1, Math.round(fin(own) ? own : (imported ?? estimated ?? fallback)));
  return {
    width: dim(node.width, importedSize?.width, extent.width, PASTE_SHELL_WIDTH),
    height: dim(node.height, importedSize?.height, extent.height, PASTE_SHELL_HEIGHT),
  };
}

/** Automatic position of a new board: right of the last board, shifted until it overlaps none; an empty page starts at 0,0. */
function shellAutoPosition(doc: LakarDocument, pageId: string, width: number, height: number): { x: number; y: number } {
  const page = doc.pages.find((p) => p.id === pageId)!;
  // Only boards count: free nodes (v20) do not push a new board.
  const boards = page.children.filter((c): c is AnyNode & { type: 'board' } => c.type === 'board');
  const last = boards.at(-1);
  if (!last) return { x: 0, y: 0 };
  let x = last.x + last.width + BOARD_PASTE_GAP;
  const y = last.y;
  const overlaps = (b: { x: number; y: number; width: number; height: unknown }) =>
    x < b.x + b.width && b.x < x + width && (!fin(b.height) || (y < b.y + b.height && b.y < y + height));
  for (let k = 0; k <= boards.length; k++) {
    const hit = boards.find(overlaps);
    if (!hit) break;
    x = hit.x + hit.width + BOARD_PASTE_GAP;
  }
  return { x, y };
}

type PasteAt = { x?: number; y?: number; center?: boolean };

/**
 * A multi-root wrapper from another tool carries the source canvas x/y. For a new board the bbox is normalized to
 * (0,0) with relative geometry intact, which is what "paste at this point" means in Figma/pen.dev. Flow-layout
 * wrappers are not normalized because x/y is not how they position things.
 */
function normalizeMultiRootChildren(node: ImportedNode): void {
  if ((node.layout ?? 'none') !== 'none') return;
  const kids = node.children ?? [];
  if (!kids.length) return;
  const xs = kids.map((k) => (fin(k.x) ? k.x : 0));
  const ys = kids.map((k) => (fin(k.y) ? k.y : 0));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  if (!minX && !minY) return;
  for (const k of kids) {
    k.x = Math.round((fin(k.x) ? k.x : 0) - minX);
    k.y = Math.round((fin(k.y) ? k.y : 0) - minY);
  }
}


function shellBoardInput(body: PasteBody, imported: Imported, doc: LakarDocument, pageId: string, at: PasteAt, sizeOverride?: { width: number; height: number }): Record<string, unknown> {
  const size = sizeOverride ?? shellSize(imported.node, imported.size);
  const auto = shellAutoPosition(doc, pageId, size.width, size.height);
  const x = at.x ?? auto.x;
  const y = at.y ?? auto.y;
  const name = typeof imported.node.name === 'string' && imported.node.name.trim() ? imported.node.name : body.kind === 'image' ? 'Pasted image' : 'Pasted layers';
  return {
    type: 'board',
    name,
    screen: 'app',
    fills: [PASTE_SHELL_FILL],
    width: size.width,
    height: size.height,
    x: Math.round(x - (at.center ? size.width / 2 : 0)),
    y: Math.round(y - (at.center ? size.height / 2 : 0)),
  };
}

/** The paste root inside a wrapper board is always absolute at 0,0; the board holds the source coordinates/paste point. */
function placeShellRoot(root: Record<string, unknown>): void {
  root.position = 'absolute';
  root.x = 0;
  root.y = 0;
}

/** Chained `add` ops for one imported tree into a wrapper board that already uses ref `paste`. */
function appendShellTreeOps(ops: DocOp[], node: ImportedNode): void {
  const { children = [], ...rest } = node;
  const root: Record<string, unknown> = { ...rest };
  placeShellRoot(root);
  ops.push({ op: 'add', parentId: `@${ROOT_REF}`, node: root, ref: SHELL_CONTENT_REF });
  let seq = 0;
  const walk = (kids: readonly ImportedNode[], parentRef: string) => {
    for (const c of kids) {
      const { children: sub, ...child } = c;
      if (sub?.length) {
        const ref = `${SHELL_CONTENT_REF}-${++seq}`;
        ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...child }, ref });
        walk(sub, ref);
      } else ops.push({ op: 'add', parentId: `@${parentRef}`, node: { ...child } });
    }
  };
  walk(children, SHELL_CONTENT_REF);
}

/** Non-Lakar paste onto a page: a new wrapper board (ref `paste`) with the imported tree at 0,0. */
function shellPasteOps(body: PasteBody, imported: Imported, parent: ParentLike, doc: LakarDocument, at: PasteAt): DocOp[] {
  const board = shellBoardInput(body, imported, doc, parent.id, at);
  const ops: DocOp[] = [{ op: 'add', parentId: parent.id, node: board, ref: ROOT_REF }];
  appendShellTreeOps(ops, imported.node);
  return ops;
}

/**
 * A raster on a page becomes a board that holds the image fill directly. This is valid without a schema change because
 * boards have `fills`; the raster importer only emits name/width/height/fills, so projecting rect→board drops no
 * property. Other formats are not generalized: frame/shape/text carry typed properties a board does not have.
 */
function imageBoardInput(node: ImportedNode, x: number, y: number): Record<string, unknown> {
  return {
    type: 'board',
    name: node.name,
    screen: 'app',
    fills: node.fills,
    width: node.width,
    height: node.height,
    x: Math.round(x),
    y: Math.round(y),
  };
}

/** Raster paste onto a page: each image is its own top-level board; cascade/group as with the old wrapper. */
function imagePagePasteOps(imported: Imported, parent: ParentLike, doc: LakarDocument, at: PasteAt): DocOp[] {
  const nodes = imported.nodes ?? [imported.node];
  const size = imported.size ?? {
    width: Math.max(1, ...nodes.map((n, i) => (fin(n.width) ? n.width : 0) + i * IMAGE_PASTE_OFFSET)),
    height: Math.max(1, ...nodes.map((n, i) => (fin(n.height) ? n.height : 0) + i * IMAGE_PASTE_OFFSET)),
  };
  const auto = shellAutoPosition(doc, parent.id, size.width, size.height);
  const x = (at.x ?? auto.x) - (at.center ? size.width / 2 : 0);
  const y = (at.y ?? auto.y) - (at.center ? size.height / 2 : 0);
  return nodes.map((node, i): DocOp => ({
    op: 'add',
    parentId: parent.id,
    node: imageBoardInput(node, x + i * IMAGE_PASTE_OFFSET, y + i * IMAGE_PASTE_OFFSET),
    ...(i === 0 ? { ref: ROOT_REF } : {}),
  }));
}

function imagePasteOps(nodes: readonly ImportedNode[], parent: ParentLike, at: { x?: number; y?: number; center?: boolean }, size: { width: number; height: number }): DocOp[] {
  const absolute = parent.type === 'board' || (parent.type === 'frame' && (parent.layout ?? 'none') === 'none');
  return nodes.map((node, i) => {
    const { children: _children, ...rest } = node;
    const root: Record<string, unknown> = { ...rest };
    if (absolute) {
      const place = (a: number | undefined, parentSize: unknown, group: number) =>
        a !== undefined ? (at.center ? Math.round(a - group / 2) : a) : typeof parentSize === 'number' ? Math.round((parentSize - group) / 2) : 0;
      root.position = 'absolute';
      root.x = place(at.x, parent.width, size.width) + i * IMAGE_PASTE_OFFSET;
      root.y = place(at.y, parent.height, size.height) + i * IMAGE_PASTE_OFFSET;
    } else {
      delete root.position;
      delete root.x;
      delete root.y;
      delete root.constraints;
    }
    return { op: 'add', parentId: parent.id, node: root, ...(i === 0 ? { ref: ROOT_REF } : {}) } as DocOp;
  });
}

/**
 * Paste ops by kind: Lakar's internal clipboard → one `insert` of a subtree with new IDs (`rootId` = its root; ref
 * `paste` is synthesized for the response); otherwise chained `add`s from the importer (the ops create the IDs,
 * `rootId` comes from ref `paste`).
 */
function buildPasteOps(body: PasteBody, imported: Imported, parent: ParentLike, doc: LakarDocument): Built {
  const at = { ...(body.x !== undefined ? { x: body.x } : {}), ...(body.y !== undefined ? { y: body.y } : {}), ...(body.center ? { center: true } : {}) };
  if (parent.type === 'page' && imported.multiRoot) normalizeMultiRootChildren(imported.node);
  if (body.kind === 'lakar') {
    const deps = [...fontOps(imported.node, imported.fonts, doc), ...keyframePasteOps(imported.node, imported.keyframes, doc), ...iconPasteOps(imported.node, imported.icons, doc)];
    // Non-board layers onto a page become free nodes (v20, as in Figma) through `lakarPasteOps`, not a wrapper board.
    const pasted = lakarPasteOps(imported.node, parent, doc, at);
    return { ops: [...deps, ...pasted.ops], rootId: pasted.rootId };
  }
  // A capture can have thousands of layers: one `insert` op with final IDs, like the Lakar clipboard. A full page is always a new board.
  if (body.kind === 'capture') {
    const fonts = fontOps(imported.node, imported.fonts, doc);
    if (imported.still) fonts.push(...fontOps(imported.still, imported.fonts, withFonts(doc, fonts)));
    const keyframes = keyframePasteOps(imported.node, imported.keyframes, doc, motionOf(imported));
    const pasted = lakarPasteOps(imported.still ?? imported.node, parent, doc, at, imported.size);
    const second = imported.still && besideOps(imported.node, pasted.ops.at(-1)!, parent, doc, imported.size);
    const report = imported.report;
    const live = report.kind === 'html' && report.live ? renameLive(report.live, imported.node, ((second?.ops ?? pasted.ops).at(-1) as unknown as { node: AnyNode }).node) : undefined;
    return { ...pasted, ops: [...fonts, ...keyframes, ...pasted.ops, ...(second?.ops ?? [])], ...(second ? { playableId: second.rootId } : {}), ...(live ? { live } : {}) };
  }
  // Over the op limit per commit: one `insert`; otherwise chained `add`s as usual.
  if (body.kind !== 'image' && countNodes(imported.node) >= OPS_MAX) {
    if (parent.type !== 'page') return lakarPasteOps(imported.node, parent, doc, at, imported.size);
    const { op, boardId } = boardInsertOp(shellBoardInput(body, imported, doc, parent.id, at), imported.node, parent.id, doc);
    return { ops: [op], rootId: boardId };
  }
  if (parent.type === 'page') {
    if (body.kind === 'image') return { ops: imagePagePasteOps(imported, parent, doc, at) };
    return { ops: shellPasteOps(body, imported, parent, doc, at) };
  }
  if (body.kind === 'image') return { ops: imagePasteOps(imported.nodes ?? [imported.node], parent, at, imported.size ?? { width: 0, height: 0 }) };
  return { ops: pasteOps(imported.node, parent, at, imported.size) };
}

type Built = { ops: DocOp[]; rootId?: string; /** Capture with both versions: the playable one. */ playableId?: string; live?: LiveReport[] };

/** The playable version of a capture, right of the still one that `first` inserts. */
function besideOps(node: ImportedNode, first: DocOp, parent: ParentLike, doc: LakarDocument, size?: { width: number; height: number }): { ops: DocOp[]; rootId: string } {
  const made = lakarPasteOps(node, parent, doc, {}, size);
  const from = first as unknown as { node: { x?: unknown; y?: unknown; width?: unknown }; index?: number };
  const op = made.ops.at(-1) as unknown as { node: Record<string, unknown>; index?: number };
  if (fin(from.node.x) && fin(from.node.y)) Object.assign(op.node, { x: from.node.x + (fin(from.node.width) ? from.node.width : (size?.width ?? 0)) + PAIR_GAP, y: from.node.y });
  if (from.index !== undefined) op.index = from.index + 1;
  return made;
}

/** What a paste adds to the answer when it carried motion. */
const motionAnswer = (built: Built, imported: Imported) => ({
  report: built.live ? ({ ...imported.report, live: built.live } as PasteReport) : imported.report,
  ...(built.playableId ? { playableBoardId: built.playableId } : {}),
});

/** Import + commit under the slug lock. A document not loaded yet is read from disk (like the ops route). */
async function commitPaste(opts: PasteRoutesOptions, slug: string, body: PasteBody, actor: Actor, onMissing: () => LakarError) {
  const imported = await importContent(opts, slug, body, onMissing);
  const description =
    body.description ??
    (body.kind === 'figma' ? PASTE_FIGMA_DESCRIPTION : body.kind === 'pen' || body.kind === 'lakar' ? PASTE_LAKAR_DESCRIPTION : body.kind === 'image' ? PASTE_IMAGE_DESCRIPTION : body.kind === 'capture' ? PASTE_CAPTURE_DESCRIPTION : (body.kind ?? 'svg') === 'html' ? PASTE_HTML_DESCRIPTION : PASTE_DEFAULT_DESCRIPTION);
  // Room slug: the imported ops are committed to the sequencer; refs/created/inverse come from the broadcast ack.
  const room = opts.rooms?.get(slug);
  if (room) {
    const current = opts.rooms?.doc(slug);
    const parent = pasteParent(current, slug, body.parentId, onMissing);
    const built = buildPasteOps(body, imported, parent, current!);
    const { ops, rootId } = built;
    if (imported.assets.length || imported.fontFiles?.length) {
      if (!opts.dataDir) throw new LakarError('RENDER_FAILED', 'the asset store is not available for HTML images', { hint: 'run lakard with a dataDir', retryable: false });
      for (const a of imported.assets) await writeAsset(opts.dataDir, a.bytes);
      for (const f of imported.fontFiles ?? []) await writeFontAsset(opts.dataDir, f.bytes);
    }
    const r = await room.client.commitOps(ops, description);
    const boards = touchedRoots(resolveDocument(current!), resolveDocument(r.doc));
    const refs = rootId ? { ...r.refs, [ROOT_REF]: rootId } : r.refs;
    return { doc: r.doc, created: r.created, inverse: r.inverse, refs, nodeId: refs[ROOT_REF]!, boards, ...motionAnswer(built, imported), ...(imported.page ? { page: imported.page } : {}) };
  }
  return opts.docLocks.run(slug, async () => {
    const current = opts.docs.get(slug) ?? (await opts.store.read(slug));
    const parent = pasteParent(current, slug, body.parentId, onMissing);
    const built = buildPasteOps(body, imported, parent, current!);
    const { ops, rootId } = built;
    // Image assets (content-addressed) are written before the transaction; if the commit fails, orphan assets do no harm.
    if (imported.assets.length || imported.fontFiles?.length) {
      if (!opts.dataDir) throw new LakarError('RENDER_FAILED', 'the asset store is not available for HTML images', { hint: 'run lakard with a dataDir', retryable: false });
      for (const a of imported.assets) await writeAsset(opts.dataDir, a.bytes);
      for (const f of imported.fontFiles ?? []) await writeFontAsset(opts.dataDir, f.bytes);
    }
    const committed = await transact(current!, { sessionId: actor.sessionId, description }, (tx) => applyOps(tx, ops));
    const entry = committed.entry!;
    const boards = touchedRoots(resolveDocument(current!), resolveDocument(committed.doc));
    await opts.store.commit(slug, committed.doc, { ...entry, ...authorOf(actor) });
    opts.docs.set(slug, committed.doc);
    // The single agent write hook (undo + visual_diff base), spec-agent-visual-diff X1.
    if (actor.session) opts.agentSteps?.onAgentWrite(actor.session, committed.doc.id, current!.rev, committed.doc.rev, committed.inverse, description);
    const refs = rootId ? { ...committed.value.refs, [ROOT_REF]: rootId } : committed.value.refs;
    return { doc: committed.doc, created: committed.created, inverse: committed.inverse, refs, nodeId: refs[ROOT_REF]!, boards, ...motionAnswer(built, imported), ...(imported.page ? { page: imported.page } : {}) };
  });
}

export function registerPasteRoutes(app: FastifyInstance, opts: PasteRoutesOptions): void {
  app.post<{ Params: { slug: string } }>('/viewer/docs/:slug/paste', { bodyLimit: PASTE_BODY_LIMIT }, async (req, reply) => {
    const { slug } = req.params;
    if (!SLUG_PATTERN.test(slug)) {
      throw new LakarError('SCHEMA_INVALID', `invalid slug: ${JSON.stringify(slug)}`, {
        hint: `slug must match the pattern ${SLUG_PATTERN.source} (lowercase letters, digits, hyphens; at most 64)`,
      });
    }
    const body = parsePasteBody(req.body);
    const r = await commitPaste(opts, slug, body, { sessionId: VIEWER_CLIENT, client: VIEWER_CLIENT }, () =>
      new LakarError('NOT_FOUND', `document ${slug} does not exist`, { hint: 'use a slug from GET /viewer/docs' }),
    );
    const origin = originOf(req.headers);
    opts.activity?.change({ kind: 'edit', slug, rev: r.doc.rev, boards: r.boards, ...(origin ? { origin } : {}) });
    return reply.code(200).send({ ok: true, data: { slug, rev: r.doc.rev, created: r.created, inverse: r.inverse, refs: r.refs, nodeId: r.nodeId, ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}), report: r.report, ...('page' in r && r.page ? { page: r.page } : {}) } });
  });

  app.post('/viewer/paste', { bodyLimit: PASTE_BODY_LIMIT }, async (req, reply) => {
    const session = opts.sessions.require(req.headers[SESSION_HEADER]);
    const noDoc = () => new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    const slug = session.activeSlug;
    if (!slug) throw noDoc();
    const body = parsePasteBody(req.body);
    const r = await commitPaste(opts, slug, body, { sessionId: session.id, ...authorOf(session), session }, noDoc);
    return reply.code(200).send({
      ok: true,
      data: {
        docId: r.doc.id,
        slug,
        rev: r.doc.rev,
        ...agentCreated(r.created),
        nodeId: r.nodeId,
        ...(r.playableBoardId ? { playableBoardId: r.playableBoardId } : {}),
        boards: r.boards,
        report: r.report,
        // Write target (spec-agent-open-doc), same as execute.
        target: { slug, name: slug, boardIds: r.doc.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)) },
      },
    });
  });
}
