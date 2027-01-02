// Matching a capture import against the original page (spec-browser-capture). The auto layout built by `html.ts` guesses
// CSS rules from computed styles; a guess can miss (grid areas, negative margins, substitute fonts). Here the imported
// tree is measured in the daemon's Chromium and compared with the original boxes, and only the parts that are off get locked:
// - a size its content cannot explain → numeric width/height;
// - a child position its siblings' sizes cannot explain → `layout:'none'` with the original positions;
// - text that gains lines because the substitute font is wider → tighter letter spacing.
// Without Chromium the import still works, just without matching.
import { applyOps, createDocument, transact } from '@lakar/core';
import type { BoardMeasure } from '@lakar/ports';
import { resolveDocument, type AnyNode, type ResolvedDocument } from '@lakar/schema';
import { hugLine, type ImportedNode, type Origin } from './html.js';

/** Measure one board of a temporary document (`RenderPort.measure`). */
export type CaptureMeasure = (doc: ResolvedDocument, boardId: string) => Promise<BoardMeasure>;

/** Maximum measuring rounds; the last one locks everything that is still off. */
const ROUNDS = 4;
/** Extra rounds that hold text to its original place, and how far off it may stay (px). */
const STRICT_ROUNDS = 3;
const TEXT_NEAR = 1.5;
/** Differences treated as equal (px). */
const NEAR = 3;
/** Largest letter tightening per adjustment, and its final limit (em): below this, letters touch each other. */
const TIGHTEN_MAX = 0.05;
const TRACK_MIN = -0.08;

export type Rect = { x: number; y: number; width: number; height: number };
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const r2 = (n: number) => Math.round(n * 100) / 100;
const flowing = (n: ImportedNode) => n.type === 'frame' && typeof n.layout === 'string' && n.layout !== 'none';

/** Properties that do not affect geometry; dropped so large pages measure quickly. */
const PAINT = new Set(['fills', 'stroke', 'shadows', 'radius', 'blur', 'backdropBlur', 'blend', 'opacity', 'children', 'filters', 'backdropFilters', 'clipPath', 'mask', 'transform', 'textStroke', 'features', 'variations']);

/** A layer as it is in some state: left out, or with other values. */
export type LookEdit = (n: ImportedNode) => 'gone' | Record<string, unknown> | undefined;

/** Where every layer is, by id and against the board, when the tree looks the way `edit` says. */
export async function measureLook(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, size: { width: number; height: number }, measure: CaptureMeasure, flat: boolean, edit: LookEdit): Promise<Map<string, Rect>> {
  return new Map((await measured(root, origins, size, measure, flat, edit)).nodes.map((n) => [n.id, n]));
}

/** Copy to measure: no paint, and vector/column contents (no original box) are left out because their size is already fixed. */
function bare(n: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, flat: boolean, edit?: LookEdit): ImportedNode {
  const at = origins.get(n);
  // Text in the page's own font is as large as it was there: a box of that size stands in for it.
  const exact = n.type === 'text' && at?.exact;
  const box = (n.type !== 'frame' && n.type !== 'text') || exact;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(n)) if (!PAINT.has(k) && (!box || /^(id|name|x|y|width|height|position|rotation|gridColumn|gridRow)$/.test(k))) out[k] = v;
  if (flat) delete out.rotation;
  if (exact) Object.assign(out, { width: num(n.width) ? n.width : r2(at.box[2]), height: r2(at.box[3]) });
  out.type = box ? 'rect' : n.type;
  const set = edit?.(n);
  if (set && set !== 'gone') Object.assign(out, set);
  if (n.type === 'frame') out.children = (n.children ?? []).filter((c) => origins.has(c) && edit?.(c) !== 'gone').map((c) => bare(c, origins, flat, edit));
  return out as ImportedNode;
}

/**
 * Site fonts are replaced with Lakar fonts, which are often wider. Letter spacing is adjusted per source font (not per text)
 * so the total width matches and the style stays even across texts.
 */
function matchWidths(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, m: BoardMeasure, flat: boolean): boolean {
  const ink = new Map(m.texts.map((t) => [t.id, t]));
  const faces = new Map<string, { nodes: ImportedNode[]; extra: number; em: number }>();
  const visit = (n: ImportedNode) => {
    const o = origins.get(n);
    if (o?.text && o.face && !o.exact) {
      const f = faces.get(o.face) ?? { nodes: [], extra: 0, em: 0 };
      faces.set(o.face, f);
      f.nodes.push(n);
      const t = ink.get(n.id as string);
      if (t?.ink && o.ink && o.lines === 1 && t.lines === 1) {
        f.extra += t.ink.width - o.ink;
        f.em += String(n.content).length * (num(n.size) ? n.size : 16);
      }
    }
    for (const c of n.children ?? []) visit(c);
  };
  visit(root);
  let changed = false;
  for (const f of faces.values()) {
    const by = f.em ? Math.round((f.extra / f.em) * 200) / 200 : 0;
    // New captures also spread letters of a narrower font, so no gap opens next to an inline icon or link.
    if ((flat ? Math.abs(by) : by) < 0.005) continue;
    for (const n of f.nodes) n.letterSpacing = Math.round(((num(n.letterSpacing) ? n.letterSpacing : 0) - Math.max(-TIGHTEN_MAX, Math.min(by, TIGHTEN_MAX))) * 1000) / 1000;
    changed = true;
  }
  return changed;
}

async function measured(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, size: { width: number; height: number }, measure: CaptureMeasure, flat: boolean, edit?: LookEdit): Promise<BoardMeasure> {
  const doc = createDocument();
  const board = { id: 'capBoard', type: 'board', name: 'Capture', x: 0, y: 0, width: Math.max(1, Math.round(size.width)), height: Math.max(1, Math.round(size.height)), screen: 'app', fills: [], children: [{ ...bare(root, origins, flat, edit), position: 'absolute', x: 0, y: 0 }] };
  const done = await transact(doc, { sessionId: 'capture', description: 'capture' }, (tx) => applyOps(tx, [{ op: 'insert', parentId: doc.pages[0]!.id, node: board as unknown as AnyNode }]));
  return measure(resolveDocument(done.doc), board.id);
}

/** A frame becomes `layout:'none'`: children at their original positions, fixed size. */
function pinChildren(n: ImportedNode, o: Origin, origins: ReadonlyMap<ImportedNode, Origin>): void {
  for (const k of ['gap', 'rowGap', 'columnGap', 'padding', 'align', 'justify', 'wrap', 'gridTemplateColumns', 'gridTemplateRows']) delete n[k];
  n.layout = 'none';
  pinSize(n, o, 'width');
  pinSize(n, o, 'height');
  for (const c of n.children ?? []) {
    const at = origins.get(c);
    if (!at) continue;
    for (const k of ['gridColumn', 'gridRow']) delete c[k];
    c.position = 'absolute';
    c.x = r2(at.box[0] - o.box[0]);
    c.y = r2(at.box[1] - o.box[1]);
    if (at.text) {
      c.width = r2(at.box[2] + 0.02);
      hugLine(c);
    } else {
      pinSize(c, at, 'width');
      pinSize(c, at, 'height');
    }
  }
}

function pinSize(n: ImportedNode, o: Origin, k: 'width' | 'height'): void {
  n[k] = r2(o.box[k === 'width' ? 2 : 3]);
  for (const m of k === 'width' ? ['minWidth', 'maxWidth'] : ['minHeight', 'maxHeight']) delete n[m];
}

/**
 * Match `root` (mutated; every node already has a unique `id`) with its original boxes. Returns the number of frames
 * whose auto layout was removed.
 */
export async function settleCapture(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, size: { width: number; height: number }, measure: CaptureMeasure, flat = false): Promise<number> {
  if (flat) holdWidths(root, origins);
  let pinned = 0;
  let m!: BoardMeasure;
  let fresh = false;
  for (let round = 1; round <= ROUNDS; round++) {
    m = await measured(root, origins, size, measure, flat);
    if (round === 1 && matchWidths(root, origins, m, flat)) m = await measured(root, origins, size, measure, flat);
    const at = new Map<string, Rect>(m.nodes.map((n) => [n.id, n]));
    const lines = new Map(m.texts.map((t) => [t.id, t]));
    let changed = false;

    /** Size difference that is fair to pass to the parent: bounded text (substitute font), frames as they are. */
    const visit = (n: ImportedNode): { w: number; h: number } => {
      const o = origins.get(n);
      const r = at.get(n.id as string);
      const kids = (n.children ?? []).map((c) => ({ c, d: visit(c) }));
      if (!o || !r || (n.rotation && !flat)) return { w: 0, h: 0 };
      const dw = Math.abs(r.width - o.box[2]);
      const dh = Math.abs(r.height - o.box[3]);
      if (o.text) {
        const t = lines.get(n.id as string);
        if (t && t.lines > o.lines && round < ROUNDS) {
          // Lines were added: tighten by the average excess width, a step per round.
          const now = num(n.letterSpacing) ? n.letterSpacing : 0;
          const next = Math.max(Math.min(now, TRACK_MIN), now - 0.015);
          if (next < now) {
            n.letterSpacing = Math.round(next * 1000) / 1000;
            changed = true;
          }
        }
        return { w: Math.min(dw, Math.max(NEAR, o.box[2] * 0.2)), h: Math.min(dh, Math.max(NEAR, (o.box[3] / o.lines) * 1.5)) };
      }
      if (n.type !== 'frame') return { w: Math.min(dw, NEAR), h: Math.min(dh, NEAR) };
      if (flowing(n)) {
        const flow = kids.filter(({ c }) => origins.get(c) && !origins.get(c)!.absolute && !(c.rotation && !flat) && at.get(c.id as string));
        const sumW = flow.reduce((a, k) => a + k.d.w, 0);
        const sumH = flow.reduce((a, k) => a + k.d.h, 0);
        const off = flow.some(({ c }) => {
          const co = origins.get(c)!;
          const cr = at.get(c.id as string)!;
          return Math.abs(cr.x - r.x - (co.box[0] - o.box[0])) > NEAR + sumW + dw || Math.abs(cr.y - r.y - (co.box[1] - o.box[1])) > NEAR + sumH + dh;
        });
        if (off || (round === ROUNDS && (dw > NEAR + sumW || dh > NEAR + sumH))) {
          pinChildren(n, o, origins);
          pinned++;
          changed = true;
          return { w: 0, h: 0 };
        }
        for (const [k, d, sum] of [['width', dw, sumW], ['height', dh, sumH]] as const) {
          // A clipping frame cuts its content (e.g. line-clamp), so larger content is no reason to stretch.
          if (d <= NEAR + (n.clip ? 0 : sum) || num(n[k])) continue;
          pinSize(n, o, k);
          changed = true;
        }
        return { w: num(n.width) ? Math.min(dw, NEAR) : dw, h: num(n.height) ? Math.min(dh, NEAR) : dh };
      }
      for (const [k, d] of [['width', dw], ['height', dh]] as const) {
        if (d <= NEAR || num(n[k])) continue;
        pinSize(n, o, k);
        changed = true;
      }
      return { w: 0, h: 0 };
    };
    visit(root);
    if (!changed) {
      fresh = true;
      break;
    }
  }
  for (let round = 1; flat && round <= STRICT_ROUNDS; round++) {
    if (!fresh) m = await measured(root, origins, size, measure, flat);
    fresh = false;
    const moved = holdText(root, origins, m);
    if (!moved) break;
    pinned += moved.pinned;
  }
  return pinned;
}

/**
 * Wrapped text that fills a box which itself takes the width of its contents would spread out on one line: such a box
 * keeps its original width. (Measuring cannot show it, as text in the page's own font is measured as a fixed box.)
 */
function holdWidths(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>): void {
  const path: ImportedNode[] = [];
  const visit = (n: ImportedNode) => {
    const o = origins.get(n);
    if (o?.exact && o.lines > 1 && n.width === 'fill') {
      for (let i = path.length - 1; i > 0; i--) {
        const [box, up] = [path[i]!, path[i - 1]!];
        if (num(box.width) || !origins.has(box)) break;
        const stretched = up.type === 'board' || up.layout === 'grid' || (up.layout === 'column' && (up.align === undefined || up.align === 'stretch'));
        if (box.width === 'fill' || (box.width === undefined && box.position !== 'absolute' && stretched)) continue;
        pinSize(box, origins.get(box)!, 'width');
        break;
      }
    }
    path.push(n);
    for (const c of n.children ?? []) visit(c);
    path.pop();
  };
  visit(root);
}

/**
 * Text that still sits elsewhere than on the page: the auto layout that put it there keeps its children at their original
 * positions instead. Text that still needs more lines gets a little more width. Undefined = nothing to do.
 */
function holdText(root: ImportedNode, origins: ReadonlyMap<ImportedNode, Origin>, m: BoardMeasure): { pinned: number } | undefined {
  const at = new Map<string, Rect>(m.nodes.map((n) => [n.id, n]));
  const lines = new Map(m.texts.map((t) => [t.id, t.lines]));
  const base = at.get(root.id as string);
  const origin = origins.get(root);
  if (!base || !origin) return undefined;
  const pins = new Set<ImportedNode>();
  let widened = false;
  const path: ImportedNode[] = [];
  const visit = (n: ImportedNode) => {
    const o = origins.get(n);
    const r = at.get(n.id as string);
    if (o?.text && r) {
      const off = Math.max(Math.abs(r.x - base.x - (o.box[0] - origin.box[0])), Math.abs(r.y - base.y - (o.box[1] - origin.box[1])));
      if (off > TEXT_NEAR) {
        // From the top: the first auto layout that moved the child on this path.
        const chain = [...path, n];
        const guilty = path.findIndex((p, i) => {
          const [po, pr, co, cr] = [origins.get(p), at.get(p.id as string), origins.get(chain[i + 1]!), at.get(chain[i + 1]!.id as string)];
          return flowing(p) && po && pr && co && cr && Math.max(Math.abs(cr.x - pr.x - (co.box[0] - po.box[0])), Math.abs(cr.y - pr.y - (co.box[1] - po.box[1]))) > TEXT_NEAR / 3;
        });
        if (guilty >= 0) pins.add(path[guilty]!);
      }
      if ((lines.get(n.id as string) ?? 0) > o.lines && num(n.width) && n.width < o.box[2] * 1.12) {
        n.width = r2(n.width + o.box[2] * 0.04);
        widened = true;
      }
    }
    path.push(n);
    for (const c of n.children ?? []) visit(c);
    path.pop();
  };
  visit(root);
  for (const p of pins) pinChildren(p, origins.get(p)!, origins);
  return pins.size || widened ? { pinned: pins.size } : undefined;
}
