// Design panel model (editor-canvas story 5): property groups per node type, combined selection values ("Mixed"), and
// `update` op builders for the viewer ops route (AD-7). Pure: input = stored node (token refs intact) + resolved
// counterpart (AD-10); output = DocOp[] with no op for nodes whose value does not change. Patches use only
// schema v3 properties (AD-1, AD-13); `null` removes an optional property (core `update`).
import { GRID_TRACKS_MAX, STROKE_DASH_MAX, STROKE_MITERLIMIT_MAX, type DocOp } from '@lakar/schema';
import { isTokenRef, joinHex, parseNumber, round2, sameValue, splitHex, withHex } from './designValues.js';

export type Raw = Record<string, unknown>;
export type ParentLayout = 'row' | 'column' | 'grid' | 'none';

/** One selected node for the Design panel. */
export type DesignTarget = {
  id: string;
  type: string;
  name: string;
  /** Stored node (`{$token}` refs intact). */
  stored: Raw;
  /** The same node from `resolveDocument` (active mode token values); same as `stored` when unavailable. */
  resolved: Raw;
  /** Parent layout; undefined for a board. */
  parentLayout: ParentLayout | undefined;
  /** Measured live DOM size (design coordinates). */
  measured?: { w: number; h: number } | undefined;
  /** Effective theme mode of the owning board (`themeMode` ?? first mode; AD-11): token values in the picker and detach. */
  mode?: string | undefined;
  /**
   * Outermost instance override entry for this address (component epic story 4): present for instance roots and instance
   * contents (composite address), `stored` = effective node. Override Marker and Reset read it.
   */
  overrides?: Readonly<Record<string, unknown>> | undefined;
};

export type Group = 'position' | 'autoLayout' | 'typography' | 'icon' | 'appearance' | 'fill' | 'stroke' | 'effects';

/**
 * Groups per type (display order, spec-design-panel-figma). `appearance` = Opacity + Blend + Radius; the Radius
 * control itself only shows when all targets are in RADIUS_TYPES (frame/rect — the only ones with
 * `radius` in the schema). Text has no stroke; its `fills` (v26, gradient text) paint the letters instead of `color`.
 */
export const RADIUS_TYPES: ReadonlySet<string> = new Set(['frame', 'rect']);
const GROUPS: Record<string, readonly Group[]> = {
  board: ['position', 'fill'],
  frame: ['position', 'autoLayout', 'appearance', 'fill', 'stroke', 'effects'],
  rect: ['position', 'appearance', 'fill', 'stroke', 'effects'],
  ellipse: ['position', 'appearance', 'fill', 'stroke', 'effects'],
  path: ['position', 'appearance', 'fill', 'stroke', 'effects'],
  text: ['position', 'typography', 'appearance', 'fill', 'effects'],
  icon: ['position', 'icon', 'appearance', 'effects'],
};
const ORDER: readonly Group[] = ['position', 'autoLayout', 'typography', 'icon', 'appearance', 'fill', 'stroke', 'effects'];

/** Groups that apply to all selected nodes. */
export function designGroups(targets: readonly DesignTarget[]): Group[] {
  if (targets.length === 0) return [];
  return ORDER.filter((g) => targets.every((t) => (GROUPS[t.type] ?? []).includes(g)));
}

export type FieldState = { mixed: true } | { mixed: false; value: unknown; resolved: unknown };

/** Combined value: equal on all nodes → stored value + resolved (first node); different → mixed. */
export function readField(targets: readonly DesignTarget[], get: (n: Raw) => unknown): FieldState {
  const first = targets[0];
  if (!first) return { mixed: false, value: undefined, resolved: undefined };
  const v = get(first.stored);
  if (targets.some((t) => !sameValue(get(t.stored), v))) return { mixed: true };
  return { mixed: false, value: v, resolved: get(first.resolved) };
}

/**
 * A new field value equal to the resolved value of a token ref → no change (the ref is kept);
 * otherwise a new value (literal, detach AD-11).
 */
export function keepsToken(state: FieldState, next: unknown): boolean {
  return !state.mixed && isTokenRef(state.value) && sameValue(state.resolved, next);
}

export type Patch = Record<string, unknown>;

/** `update` op per node from `patchFor`; keys whose value is already the same are skipped, unchanged nodes get no op. */
export function opsFor(targets: readonly DesignTarget[], patchFor: (t: DesignTarget) => Patch | undefined): DocOp[] {
  const ops: DocOp[] = [];
  for (const t of targets) {
    const raw = patchFor(t);
    if (!raw) continue;
    const patch: Patch = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined) continue;
      const cur = t.stored[k];
      if (v === null ? cur === undefined : sameValue(cur, v)) continue;
      patch[k] = v;
    }
    if (Object.keys(patch).length) ops.push({ op: 'update', id: t.id, patch });
  }
  return ops;
}

/** One property, the same for all nodes. */
export const setProp = (targets: readonly DesignTarget[], key: string, value: unknown): DocOp[] => opsFor(targets, () => ({ [key]: value }));

/** History entry description: `Change width` / `Change width on 3 layers`. */
export const describeEdit = (label: string, n: number) => (n > 1 ? `${label} on ${n} layers` : label);

// ---------------------------------------------------------------------------
// Position & size
// ---------------------------------------------------------------------------

export type Sizing = 'fixed' | 'hug' | 'fill';
export type Axis = 'width' | 'height';

/** Sizing mode of a stored value; absent = hug (render layout.ts: own content size), except boards (a number, or height `'hug'` since v8). */
export function sizingMode(type: string, v: unknown): Sizing {
  if (v === 'hug' || v === 'fill') return v;
  if (v === undefined && type !== 'board') return 'hug';
  return 'fixed';
}

/** Combined sizing mode of the selection (undefined = mixed). */
export function readSizing(targets: readonly DesignTarget[], axis: Axis): Sizing | undefined {
  const modes = new Set(targets.map((t) => sizingMode(t.type, t.stored[axis])));
  return modes.size === 1 ? [...modes][0] : undefined;
}

/** Change sizing mode: hug/fill directly; fixed = measured size rounded (a stored number stays). */
export function setSizing(targets: readonly DesignTarget[], axis: Axis, mode: Sizing): DocOp[] {
  return opsFor(targets, (t) => {
    if (mode !== 'fixed') return { [axis]: mode };
    const cur = t.stored[axis];
    if (typeof cur === 'number' || isTokenRef(cur)) return undefined;
    const m = t.measured?.[axis === 'width' ? 'w' : 'h'];
    return m === undefined ? undefined : { [axis]: Math.max(0, Math.round(m)) };
  });
}

/**
 * Parent layout for `DesignTarget.parentLayout`, matching core `implicitAbsolute` and render layout.ts: board
 * = column (flow children), frame without `layout`/`none` = none (absolute children), row/column as is; board node → undefined.
 */
export function parentLayoutOf(type: string, parent: Raw | undefined): ParentLayout | undefined {
  if (type === 'board') return undefined;
  if (parent?.type === 'board') return 'column';
  return parent?.layout === 'row' || parent?.layout === 'column' || parent?.layout === 'grid' ? parent.layout : 'none';
}

/** X/Y is editable: a board, an absolute node, or a child of a `none` frame (core adds `position` through implicitAbsolute). */
export const canEditXY = (t: DesignTarget) => t.type === 'board' || t.stored.position === 'absolute' || t.parentLayout === 'none';

// ---------------------------------------------------------------------------
// Auto layout
// ---------------------------------------------------------------------------

/** Stored layout direction (absent = none). */
export const layoutOf = (n: Raw) => (n.layout === 'row' || n.layout === 'column' || n.layout === 'grid' ? n.layout : 'none');

/**
 * Change layout direction. Leaving grid removes `columnGap`/`rowGap`: in flex both still apply (CSS) but the
 * flex panel only shows Gap, so without this Gap is overridden by an invisible value. Track templates are kept.
 * Leaving flex (to grid/none) also removes `wrap` (v9): that property only means something in row/column and the panel
 * hides it outside flex, so it must not stay stored as an invisible value.
 */
export const setLayout = (targets: readonly DesignTarget[], layout: ParentLayout | null) =>
  opsFor(targets, (t) => ({
    layout,
    ...(layout === 'row' || layout === 'column' ? {} : { wrap: null }),
    ...(t.stored.layout === 'grid' && layout !== 'grid' ? { columnGap: null, rowGap: null } : {}),
  }));

export { GRID_TRACKS_MAX };

/** Columns field text → count 1..GRID_TRACKS_MAX (rounded); 0/invalid text → undefined (cancel). */
export const parseColumnCount = (text: string) => parseNumber(text, { int: true, min: 1, max: GRID_TRACKS_MAX });
/** Rows field text → count 0..GRID_TRACKS_MAX; empty = 0 (remove template, "Auto"). */
export const parseRowCount = (text: string) => (text.trim() === '' ? 0 : parseNumber(text, { int: true, min: 0, max: GRID_TRACKS_MAX }));
/** Rows value → field text: 0 (no template) shows empty with placeholder "Auto". */
export const formatRowCount = (v: unknown) => (typeof v === 'number' && v > 0 ? String(v) : '');

/**
 * Axis gap shown in the grid panel: `columnGap`/`rowGap`, then `gap` if ≥ 0 (grid render ignores negative gaps).
 */
export const axisGapOf = (n: Raw, key: 'columnGap' | 'rowGap') => n[key] ?? (typeof n.gap === 'number' && n.gap < 0 ? 0 : n.gap) ?? 0;

export type TrackAxis = 'gridTemplateColumns' | 'gridTemplateRows';
/** Track added when the count goes up: column `1fr`, row `auto`. */
const TRACK_DEFAULT: Record<TrackAxis, unknown> = { gridTemplateColumns: { fr: 1 }, gridTemplateRows: 'auto' };

const tracksOf = (n: Raw, axis: TrackAxis): unknown[] => (Array.isArray(n[axis]) ? (n[axis] as unknown[]) : []);

/** Stored track count (0 = no template). */
export const trackCount = (n: Raw, axis: TrackAxis) => tracksOf(n, axis).length;

/**
 * Change the track count: first tracks are kept, the rest get the default (column `{fr:1}`, row `'auto'`); 0 removes the
 * template (`null`). Outside 0..GRID_TRACKS_MAX or not an integer → no op.
 */
export function setTrackCount(targets: readonly DesignTarget[], axis: TrackAxis, count: number): DocOp[] {
  if (!Number.isInteger(count) || count < 0 || count > GRID_TRACKS_MAX) return [];
  return opsFor(targets, (t) => {
    if (count === 0) return { [axis]: null };
    const cur = tracksOf(t.stored, axis);
    const next = Array.from({ length: count }, (_, i) => (i < cur.length ? cur[i] : structuredClone(TRACK_DEFAULT[axis])));
    return { [axis]: next };
  });
}

/** Enter grid mode: `layout:'grid'` + `{fr:1}` columns, min(max(children, 1), 3) of them, when there is no column template. `wrap` (flex only) is removed. */
export function enterGrid(targets: readonly DesignTarget[]): DocOp[] {
  return opsFor(targets, (t) => {
    if (tracksOf(t.stored, 'gridTemplateColumns').length) return { layout: 'grid', wrap: null };
    const kids = Array.isArray(t.stored.children) ? t.stored.children.length : 0;
    return { layout: 'grid', wrap: null, gridTemplateColumns: Array.from({ length: Math.min(Math.max(kids, 1), 3) }, () => ({ fr: 1 })) };
  });
}

/** Panel padding axis: 'h' = left/right, 'v' = top/bottom. */
export type PadAxis = 'h' | 'v';

/** Stored padding → 4 sides [top, right, bottom, left]; number = all sides; [v,h] = CSS shorthand. */
export function paddingEdges(v: unknown): unknown[] {
  if (Array.isArray(v)) {
    if (v.length === 4) return [...v];
    if (v.length === 2) return [v[0] ?? 0, v[1] ?? 0, v[0] ?? 0, v[1] ?? 0];
  }
  return [v ?? 0, v ?? 0, v ?? 0, v ?? 0];
}

/** Rewrite the side tuple into the smallest schema form: all equal → number; [v,h] → array of 2; otherwise array of 4. */
const padTuple = (e: unknown[]): unknown => {
  if (e.every((x) => sameValue(x, e[0]))) return e[0];
  if (sameValue(e[0], e[2]) && sameValue(e[1], e[3])) return [e[0], e[1]];
  return e;
};

/**
 * FieldState of a padding axis (Pad H/V fields, spec-design-panel-figma): the two sides of the axis differ on one node, or
 * the axis values differ between nodes → mixed. A token ref on one side is read too (shown as is).
 */
export function paddingAxisState(targets: readonly DesignTarget[], axis: PadAxis): FieldState {
  const idx: [number, number] = axis === 'h' ? [1, 3] : [0, 2];
  const axisOf = (n: Raw): { same: boolean; value: unknown } => {
    const e = paddingEdges(n.padding);
    return sameValue(e[idx[0]], e[idx[1]]) ? { same: true, value: e[idx[0]] } : { same: false, value: undefined };
  };
  const first = targets[0];
  if (!first) return { mixed: false, value: undefined, resolved: undefined };
  const vals = targets.map((t) => axisOf(t.stored));
  if (vals.some((v) => !v.same || !sameValue(v.value, vals[0]!.value))) return { mixed: true };
  const res = axisOf(first.resolved);
  return { mixed: false, value: vals[0]!.value, resolved: res.same ? res.value : vals[0]!.value };
}

/** Single padding side (tuple index [t,r,b,l]) for the Independent mode fields. */
export const paddingEdgeOf = (n: Raw, i: number): unknown => paddingEdges(n.padding)[i];

/** Change both sides of one padding axis (the other sides are kept), then normalize the tuple. */
export function setPaddingAxis(targets: readonly DesignTarget[], axis: PadAxis, value: unknown): DocOp[] {
  const idx: [number, number] = axis === 'h' ? [1, 3] : [0, 2];
  return opsFor(targets, (t) => {
    const e = paddingEdges(t.stored.padding);
    e[idx[0]] = value;
    e[idx[1]] = value;
    return { padding: padTuple(e) };
  });
}

/** Change one padding side (tuple of 4), then normalize. */
export function setPaddingEdge(targets: readonly DesignTarget[], index: number, value: unknown): DocOp[] {
  return opsFor(targets, (t) => {
    const e = paddingEdges(t.stored.padding);
    e[index] = value;
    return { padding: padTuple(e) };
  });
}

// ---------------------------------------------------------------------------
// Fill
// ---------------------------------------------------------------------------

export type FillLike = Raw & { type?: unknown };
export type FillRow = { index: number; fill: FillLike; resolved: FillLike };
export const FILL_DEFAULT = '#D9D9D9';

const fillsOf = (n: Raw): FillLike[] => (Array.isArray(n.fills) ? (n.fills as FillLike[]) : []);

/** Fill rows in display order: top = topmost layer = last index (render: `fills[0]` is at the bottom). */
export function fillRows(t: DesignTarget): FillRow[] {
  const s = fillsOf(t.stored);
  const r = fillsOf(t.resolved);
  return s.map((fill, index) => ({ index, fill, resolved: r[index] ?? fill })).reverse();
}

const withFills = (fills: FillLike[]): Patch => ({ fills: fills.length ? fills : null });

export const addFill = (targets: readonly DesignTarget[]) =>
  opsFor(targets, (t) => withFills([...fillsOf(t.stored), { type: 'solid', color: FILL_DEFAULT }]));

export const removeFill = (targets: readonly DesignTarget[], index: number) =>
  opsFor(targets, (t) => withFills(fillsOf(t.stored).filter((_, i) => i !== index)));

/** Move the fill at index `from` to index `to` (stored array indices). */
export function moveFill(targets: readonly DesignTarget[], from: number, to: number): DocOp[] {
  return opsFor(targets, (t) => {
    const f = [...fillsOf(t.stored)];
    if (from === to || from < 0 || from >= f.length || to < 0 || to >= f.length) return undefined;
    const [x] = f.splice(from, 1);
    f.splice(to, 0, x!);
    return { fills: f };
  });
}

/** Replace the fill at index `index` through `edit(fill, resolved)`. */
export function editFill(targets: readonly DesignTarget[], index: number, edit: (fill: FillLike, resolved: FillLike) => FillLike | undefined): DocOp[] {
  return opsFor(targets, (t) => {
    const s = fillsOf(t.stored);
    const fill = s[index];
    if (!fill) return undefined;
    const next = edit(fill, fillsOf(t.resolved)[index] ?? fill);
    if (!next) return undefined;
    return { fills: s.map((f, i) => (i === index ? next : f)) };
  });
}

/** Selection with different fills: replace them all with one solid (the "Mixed" row). */
export const setAllFills = (targets: readonly DesignTarget[], fills: FillLike[] | null) => opsFor(targets, () => ({ fills }));

/** New solid color from hex text: the old alpha is kept (from the resolved value when stored as a token). */
export function solidColor(fill: FillLike, resolved: FillLike, hexText: string): FillLike | undefined {
  if (fill.type !== 'solid') return undefined;
  const next = withHex(resolved.color, hexText);
  return next.startsWith('#') && splitHex(next) ? { ...fill, color: next } : undefined;
}

/** Solid alpha (0–1) of a resolved color. */
export function solidAlpha(fill: FillLike, resolved: FillLike, alpha: number): FillLike | undefined {
  const c = splitHex(resolved.color);
  if (fill.type !== 'solid' || !c) return undefined;
  return { ...fill, color: joinHex(c.hex, alpha) };
}

export type PaintKind = 'solid' | 'linear' | 'radial';
type Stop = { offset: number; color: unknown };

/** Convert the fill kind keeping the color: solid → gradient (color → transparent color), gradient → solid (first stop). */
export function convertFill(fill: FillLike, resolved: FillLike, kind: PaintKind): FillLike | undefined {
  if (fill.type === kind) return undefined;
  const stops = (Array.isArray(fill.stops) ? fill.stops : undefined) as Stop[] | undefined;
  if (kind === 'solid') {
    if (!stops?.length) return undefined;
    return { type: 'solid', color: stops[0]!.color };
  }
  let nextStops = stops;
  if (!nextStops) {
    if (fill.type !== 'solid') return undefined;
    const c = splitHex(resolved.color);
    nextStops = [
      { offset: 0, color: fill.color },
      { offset: 1, color: c ? joinHex(c.hex, 0) : '#00000000' },
    ];
  }
  // Position, size, repeat and colour space (v26) belong to every gradient, so they survive a change of kind.
  const keep: Raw = {};
  for (const k of ['placement', 'repeating', 'space']) if (stops && fill[k] !== undefined) keep[k] = fill[k];
  return kind === 'linear' ? { type: 'linear', angle: typeof fill.angle === 'number' ? fill.angle : 180, stops: nextStops, ...keep } : { type: 'radial', stops: nextStops, ...keep };
}

/** Change one gradient stop: color (hex text, alpha kept) and/or offset 0–1 (clamped). */
export function editStop(fill: FillLike, resolved: FillLike, k: number, change: { hex?: string; offset?: number }): FillLike | undefined {
  const stops = Array.isArray(fill.stops) ? (fill.stops as Stop[]) : undefined;
  const rs = Array.isArray(resolved.stops) ? (resolved.stops as Stop[]) : stops;
  const stop = stops?.[k];
  if (!stops || !stop) return undefined;
  const next: Stop = { ...stop };
  if (change.hex !== undefined) {
    const c = withHex(rs?.[k]?.color, change.hex);
    if (!splitHex(c)) return undefined;
    next.color = c;
  }
  if (change.offset !== undefined) next.offset = round2(Math.min(1, Math.max(0, change.offset)));
  return { ...fill, stops: stops.map((s, i) => (i === k ? next : s)) };
}

// ---------------------------------------------------------------------------
// Stroke
// ---------------------------------------------------------------------------

export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof SIDES)[number];
export const STROKE_DEFAULT = { color: '#000000', width: 1, align: 'inside' } as const;

export const addStroke = (targets: readonly DesignTarget[]) =>
  opsFor(targets, (t) => (t.stored.stroke ? undefined : { stroke: { ...STROKE_DEFAULT } }));

export const removeStroke = (targets: readonly DesignTarget[]) => setProp(targets, 'stroke', null);

/** Merge changes into each node's stroke (a node without stroke gets the default + changes). */
export function setStroke(targets: readonly DesignTarget[], change: Raw): DocOp[] {
  return opsFor(targets, (t) => ({ stroke: { ...((t.stored.stroke as Raw | undefined) ?? STROKE_DEFAULT), ...change } }));
}

/** Line style of a box stroke (v26); solid is the default and is not stored. */
export const setStrokeStyle = (targets: readonly DesignTarget[], style: string): DocOp[] =>
  opsFor(targets, (t) => {
    if (!t.stored.stroke) return undefined;
    const { style: _old, ...rest } = t.stored.stroke as Raw;
    return { stroke: style === 'solid' ? rest : { ...rest, style } };
  });

/** New stroke color from hex text (alpha kept). */
export function strokeColor(targets: readonly DesignTarget[], hexText: string): DocOp[] {
  return opsFor(targets, (t) => {
    const s = t.stored.stroke as Raw | undefined;
    if (!s) return undefined;
    const c = withHex((t.resolved.stroke as Raw | undefined)?.color, hexText);
    return splitHex(c) ? { stroke: { ...s, color: c } } : undefined;
  });
}

/** Active stroke sides (no `sides` = all). */
export const strokeSides = (stroke: unknown): Side[] => {
  const s = (stroke as Raw | undefined)?.sides;
  return Array.isArray(s) ? SIDES.filter((x) => s.includes(x)) : [...SIDES];
};

/**
 * Toggle one side; the last side cannot be turned off; all sides active → `sides` removed. The new sides are computed
 * from the primary (last) node then applied to all nodes, so a selection with mixed sides converges.
 */
export function toggleSide(targets: readonly DesignTarget[], side: Side): DocOp[] {
  const primary = targets[targets.length - 1]?.stored.stroke;
  const cur = strokeSides(primary);
  const next = cur.includes(side) ? cur.filter((x) => x !== side) : SIDES.filter((x) => x === side || cur.includes(x));
  if (next.length === 0) return [];
  return opsFor(targets, (t) => {
    const s = t.stored.stroke as Raw | undefined;
    if (!s) return undefined;
    const { sides: _drop, ...rest } = s;
    return { stroke: next.length === SIDES.length ? rest : { ...rest, sides: next } };
  });
}

// ---------------------------------------------------------------------------
// Vector (paste-vector epic story 2, AD-14; design J7AmQi/S8w37): fill rule, cap, join, dash, miter on a path
// ---------------------------------------------------------------------------

/** Vector controls show only when all selected nodes are paths. */
export const isVectorSelection = (targets: readonly DesignTarget[]) => targets.length > 0 && targets.every((t) => t.type === 'path');

/** SVG/render defaults shown when a property is not set. */
export const VECTOR_DEFAULTS = { fillRule: 'nonzero', strokeLinecap: 'butt', strokeLinejoin: 'miter', strokeMiterlimit: 4 } as const;
export type VectorProp = 'fillRule' | 'strokeLinecap' | 'strokeLinejoin' | 'strokeDasharray' | 'strokeMiterlimit';
export const DASH_MAX = STROKE_DASH_MAX;
export const MITER_MAX = STROKE_MITERLIMIT_MAX;

/** Node vector value or its default (for display). */
export const vectorValue = (n: Raw, key: Exclude<VectorProp, 'strokeDasharray'>): unknown => n[key] ?? VECTOR_DEFAULTS[key];

/** Write one vector property to all selected paths (`null` = remove). */
export const setVector = (targets: readonly DesignTarget[], key: VectorProp, value: unknown): DocOp[] =>
  opsFor(targets, (t) => (t.type === 'path' ? { [key]: value } : undefined));

/**
 * Dash text → `strokeDasharray`: numbers ≥ 0 separated by spaces/commas (max 16). Empty, `none`, or all 0 → `null`
 * (solid line, property removed). Invalid → undefined.
 */
export function parseDash(text: string): number[] | null | undefined {
  const t = text.trim();
  if (t === '' || t.toLowerCase() === 'none') return null;
  const parts = t.split(/[\s,]+/).filter(Boolean);
  if (parts.length > DASH_MAX) return undefined;
  const nums = parts.map((p) => parseNumber(p, { min: 0 }));
  if (nums.some((n) => n === undefined)) return undefined;
  return (nums as number[]).every((n) => n === 0) ? null : (nums as number[]);
}

/** `strokeDasharray` → Dash text (`4 2`); unset → empty. */
export const formatDash = (v: unknown): string => (Array.isArray(v) ? v.map((n) => String(round2(Number(n)))).join(' ') : '');

/** Miter text → `strokeMiterlimit` (1..100). */
export const parseMiter = (text: string) => parseNumber(text, { min: 1, max: MITER_MAX });

// ---------------------------------------------------------------------------
// Radius
// ---------------------------------------------------------------------------

export const CORNERS = ['TL', 'TR', 'BR', 'BL'] as const;

/** Stored radius → 4 corners (TL, TR, BR, BL); absent = 0. */
export function radiusCorners(v: unknown): unknown[] {
  if (Array.isArray(v) && v.length === 4) return [...v];
  return [v ?? 0, v ?? 0, v ?? 0, v ?? 0];
}

/** All field value: a single number/token, or a tuple with four equal corners. */
export function radiusAll(v: unknown): { mixed: true } | { mixed: false; value: unknown } {
  const c = radiusCorners(v);
  return c.every((x) => sameValue(x, c[0])) ? { mixed: false, value: c[0] } : { mixed: true };
}

export const setRadiusAll = (targets: readonly DesignTarget[], value: unknown) => setProp(targets, 'radius', value);

/** Change one corner: each node's radius becomes a tuple of 4. */
export function setRadiusCorner(targets: readonly DesignTarget[], corner: number, value: unknown): DocOp[] {
  return opsFor(targets, (t) => {
    const c = radiusCorners(t.stored.radius);
    c[corner] = value;
    return { radius: c };
  });
}

// ---------------------------------------------------------------------------
// Effects: shadow
// ---------------------------------------------------------------------------

export const SHADOW_DEFAULT = { type: 'drop', x: 0, y: 4, blur: 12, color: '#00000033' } as const;
const shadowsOf = (n: Raw): Raw[] => (Array.isArray(n.shadows) ? (n.shadows as Raw[]) : []);
const withShadows = (s: Raw[]): Patch => ({ shadows: s.length ? s : null });

/** Effect list kinds (spec-design-panel-figma): two shadow kinds + layer blur + background blur. */
export type EffectKind = 'drop' | 'inner' | 'blur' | 'backdropBlur';
/** One effect row of a node: a shadow carries its array index; the blur/backdropBlur scalars have none. */
export type EffectRow = { kind: 'drop' | 'inner'; index: number; shadow: Raw; resolved: Raw } | { kind: 'blur' | 'backdropBlur'; value: unknown; resolved: unknown };

/** Effect row kinds already used by the node (to disable duplicate scalars in the "+" menu). */
export const effectKindsOf = (n: Raw): Set<EffectKind> => {
  const k = new Set<EffectKind>();
  for (const s of shadowsOf(n)) k.add(s.type === 'inner' ? 'inner' : 'drop');
  if (typeof n.blur === 'number' && n.blur !== 0) k.add('blur');
  if (typeof n.backdropBlur === 'number' && n.backdropBlur !== 0) k.add('backdropBlur');
  return k;
};

export const addShadow = (targets: readonly DesignTarget[], type: 'drop' | 'inner' = 'drop') =>
  opsFor(targets, (t) => withShadows([...shadowsOf(t.stored), { ...SHADOW_DEFAULT, type }]));

/** Add an effect row: a new shadow of type `kind`, or scalar blur/backdropBlur = 8 when not set. */
export function addEffect(targets: readonly DesignTarget[], kind: EffectKind): DocOp[] {
  if (kind === 'drop' || kind === 'inner') return addShadow(targets, kind);
  return opsFor(targets, (t) => (typeof t.stored[kind] === 'number' && t.stored[kind] !== 0 ? undefined : { [kind]: 8 }));
}

export const removeShadow = (targets: readonly DesignTarget[], index: number) =>
  opsFor(targets, (t) => withShadows(shadowsOf(t.stored).filter((_, i) => i !== index)));

/** Remove one effect row: the shadow at `index`, or the blur/backdropBlur scalar. */
export function removeEffect(targets: readonly DesignTarget[], kind: EffectKind, index = 0): DocOp[] {
  return kind === 'blur' || kind === 'backdropBlur' ? setProp(targets, kind, null) : removeShadow(targets, index);
}

/**
 * Change one effect row's kind (kind menu on the row, spec-design-panel-figma): shadow↔shadow changes `type` in
 * place; shadow→scalar drops the shadow and sets the scalar to 8; scalar→shadow drops the scalar and adds a
 * `SHADOW_DEFAULT` shadow; scalar↔scalar moves the value to the other key.
 */
export function convertEffect(targets: readonly DesignTarget[], from: { index: number } | 'blur' | 'backdropBlur', to: EffectKind): DocOp[] {
  const toShadow = to === 'drop' || to === 'inner';
  return opsFor(targets, (t) => {
    const list = shadowsOf(t.stored);
    const patch: Patch = {};
    if (typeof from === 'object') {
      const cur = list[from.index];
      if (!cur) return undefined;
      if (toShadow) {
        patch.shadows = list.map((s, i) => (i === from.index ? { ...s, type: to } : s));
        return patch;
      }
      const next = list.filter((_, i) => i !== from.index);
      patch.shadows = next.length ? next : null;
    } else {
      patch[from] = null;
    }
    if (toShadow) {
      const base = Array.isArray(patch.shadows) ? (patch.shadows as Raw[]) : list.filter((_, i) => i !== (typeof from === 'object' ? from.index : -1));
      patch.shadows = [...base, { ...SHADOW_DEFAULT, type: to }];
    } else {
      // The old value carries over when the source scalar is of the same type (e.g. blur → backdropBlur).
      patch[to] = typeof from === 'object' ? 8 : t.stored[from] ?? 8;
    }
    return patch;
  });
}

/** Change the shadow at `index` through `edit(shadow, resolved)`. */
export function editShadow(targets: readonly DesignTarget[], index: number, edit: (s: Raw, resolved: Raw) => Raw | undefined): DocOp[] {
  return opsFor(targets, (t) => {
    const all = shadowsOf(t.stored);
    const s = all[index];
    if (!s) return undefined;
    const next = edit(s, shadowsOf(t.resolved)[index] ?? s);
    return next ? { shadows: all.map((x, i) => (i === index ? next : x)) } : undefined;
  });
}
