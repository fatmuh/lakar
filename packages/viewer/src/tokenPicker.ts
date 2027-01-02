// Design panel Token Picker model (tokens-theme epic story 4, design 07: u5v2n/XvZQy, Token Field zjtyn). Pure:
// token filtering per slot using the @lakar/schema `tokenSlot` table (AD-11, the only source), then op builders
// to set a `{$token}` ref, detach to the board's effective mode value (AD-11), and create a token from the field value — all
// as DocOp[] for the viewer ops route (AD-7). Slot setter = the literal edit op builder of the same field (designModel).
import { isTokenValueOf, LENGTH_TOKEN_TYPES, tokenSlot, type DocOp, type TokenType } from '@lakar/schema';
// History label without the " on N layers" suffix: the Design panel queue (`ctx.run`) adds it through `describeEdit`.
import { editFill, paddingEdges, radiusAll, radiusCorners, readField, setPaddingAxis, setPaddingEdge, setProp, setRadiusAll, setRadiusCorner, setStroke, type DesignTarget, type FieldState, type PadAxis, type Raw } from './designModel.js';
import { isTokenRef } from './designValues.js';
import { cellOf, groupOf, modeLabel, tokenNameError, TYPE_META, type Built, type TokenDefLike, type TokenMap } from './themeModel.js';

/** Write `value` (literal or ref) into the field slot on `targets`; no op for unchanged nodes. */
export type SlotSetter = (targets: readonly DesignTarget[], value: unknown) => DocOp[];

/** Token slot of a Design panel field. */
export type TokenSpec = {
  /** Ref path inside the node (e.g. `['fills', 0, 'color']`), for the slot table. */
  propPath: readonly (string | number)[];
  /** Stored field value of the node. */
  read: (n: Raw) => unknown;
  set: SlotSetter;
  /** Field name for aria/title ("Gap", "Fill"). */
  label: string;
};

// ---------------------------------------------------------------------------
// Design panel field slot specs (setter = the literal edit op builder of the same field)
// ---------------------------------------------------------------------------

/** Token slot of one top-level property (`setProp`); default `read` = the stored value as is. */
export const propSpec = (key: string, label: string, read: (n: Raw) => unknown = (n) => n[key]): TokenSpec => ({
  propPath: [key],
  read,
  set: (ts, v) => setProp(ts, key, v),
  label,
});

const fillAt = (n: Raw, index: number) => (Array.isArray(n.fills) ? (n.fills[index] as Raw | undefined) : undefined);

/** Solid fill color at index `index` (stored array index); non-solid fills are not changed. */
export const fillColorSpec = (index: number): TokenSpec => ({
  propPath: ['fills', index, 'color'],
  label: 'Fill',
  read: (n) => fillAt(n, index)?.color,
  set: (ts, v) => editFill(ts, index, (f) => (f.type === 'solid' ? { ...f, color: v } : undefined)),
});

/** Color of stop `k` of gradient fill `index`. */
export const stopColorSpec = (index: number, k: number): TokenSpec => ({
  propPath: ['fills', index, 'stops', k, 'color'],
  label: 'Gradient stop',
  read: (n) => {
    const stops = fillAt(n, index)?.stops;
    return Array.isArray(stops) ? (stops[k] as Raw | undefined)?.color : undefined;
  },
  set: (ts, v) =>
    editFill(ts, index, (f) => (Array.isArray(f.stops) && f.stops[k] ? { ...f, stops: (f.stops as Raw[]).map((s, i) => (i === k ? { ...s, color: v } : s)) } : undefined)),
});

/** Stroke color or width. */
export const strokeSpec = (key: 'color' | 'width', label: string): TokenSpec => ({
  propPath: ['stroke', key],
  label,
  read: (n) => (n.stroke as Raw | undefined)?.[key],
  set: (ts, v) => setStroke(ts, { [key]: v }),
});

/**
 * Radius All (single `radius`; a tuple of 4 equal corners reads as one value, like the All field) or one corner
 * (`radius[i]`, tuple 4).
 */
export const radiusSpec = (corner?: number, label = 'Radius'): TokenSpec =>
  corner === undefined
    ? {
        propPath: ['radius'],
        label,
        read: (n) => {
          const all = radiusAll(n.radius ?? 0);
          return all.mixed ? n.radius : all.value;
        },
        set: setRadiusAll,
      }
    : { propPath: ['radius', corner], label, read: (n) => radiusCorners(n.radius)[corner], set: (ts, v) => setRadiusCorner(ts, corner, v) };

/** Padding axis token slot (Pad H/V field): the token applies to both sides of the axis (the other sides kept). */
export const paddingAxisSpec = (axis: PadAxis, label: string): TokenSpec => ({
  propPath: ['padding', axis === 'h' ? 1 : 0],
  label,
  read: (n) => paddingEdges(n.padding)[axis === 'h' ? 1 : 0],
  set: (ts, v) => setPaddingAxis(ts, axis, v),
});

/** Token slot of one padding side (Independent T/R/B/L field; tuple index [t,r,b,l]). */
export const paddingEdgeSpec = (index: number, label: string): TokenSpec => ({
  propPath: ['padding', index],
  label,
  read: (n) => paddingEdges(n.padding)[index],
  set: (ts, v) => setPaddingEdge(ts, index, v),
});

export type SlotTypes = { accepts: TokenType[]; primary: TokenType };

/** Token type the slot accepts on all selected nodes (intersection); undefined = not a token slot / no common type. */
export function slotAccepts(targets: readonly DesignTarget[], propPath: readonly (string | number)[]): SlotTypes | undefined {
  let accepts: TokenType[] | undefined;
  let primary: TokenType | undefined;
  for (const t of targets) {
    const slot = tokenSlot(t.type, propPath);
    if (!slot) return undefined;
    accepts = accepts ? accepts.filter((a) => slot.accepts.includes(a)) : [...slot.accepts];
    primary ??= slot.primary;
  }
  if (!accepts?.length) return undefined;
  return { accepts, primary: primary && accepts.includes(primary) ? primary : accepts[0]! };
}

export type PickerRow = { name: string; type: TokenType; value: string | number; text: string };
export type PickerGroup = { group: string; rows: PickerRow[] };

/** Token value text at a mode (Theme panel cell format; color without `#`). */
export const tokenValueText = (def: TokenDefLike, mode: string | undefined, modes: readonly string[] = []) =>
  TYPE_META[def.type].format(cellOf(def, mode, modes).value);

/** Tokens of type `accepts` whose name contains `query`, grouped (appearance order), values of mode `mode`. */
export function pickerGroups(tokens: TokenMap = {}, accepts: readonly TokenType[], query: string, mode: string | undefined, modes: readonly string[] = []): PickerGroup[] {
  const q = query.trim().toLowerCase();
  const out: PickerGroup[] = [];
  const at = new Map<string, PickerGroup>();
  for (const [name, def] of Object.entries(tokens)) {
    if (!accepts.includes(def.type) || (q && !name.includes(q))) continue;
    const g = groupOf(name);
    let grp = at.get(g);
    if (!grp) {
      grp = { group: g, rows: [] };
      at.set(g, grp);
      out.push(grp);
    }
    grp.rows.push({ name, type: def.type, value: cellOf(def, mode, modes).value, text: tokenValueText(def, mode, modes) });
  }
  return out;
}

const isLengthGroup = (accepts: readonly TokenType[]) => accepts.length === LENGTH_TOKEN_TYPES.length && LENGTH_TOKEN_TYPES.every((t) => accepts.includes(t));

/** Kind name for hints/empty: one type = the type label, a length group = "Length". */
export const acceptsLabel = (accepts: readonly TokenType[]) => (accepts.length === 1 ? TYPE_META[accepts[0]!].label : isLengthGroup(accepts) ? 'Length' : 'Matching');

/** Hint under the search: "Color tokens · values for Dark" (a document without modes: without the second part). */
export const pickerHint = (accepts: readonly TokenType[], mode: string | undefined, modes: readonly string[] = []) =>
  `${acceptsLabel(accepts)} tokens${modes.length && mode ? ` · values for ${modeLabel(mode)}` : ''}`;

/** Empty list text. */
export const pickerEmpty = (accepts: readonly TokenType[], query: string) =>
  query.trim() ? `No tokens match “${query.trim()}”.` : `No ${acceptsLabel(accepts).toLowerCase()} tokens yet.`;

/** Token name the field refers to (not mixed), or undefined. */
export const refAt = (state: FieldState): string | undefined => (!state.mixed && isTokenRef(state.value) ? state.value.$token : undefined);

/** A selected node holds a ref in the field slot (Detach available, also for mixed values). */
export const anyRef = (targets: readonly DesignTarget[], read: TokenSpec['read']) => targets.some((t) => isTokenRef(read(t.stored)));

/** Set token `name` on the slot of all selected nodes (no op for nodes already using it). */
export function applyTokenOps(targets: readonly DesignTarget[], spec: Pick<TokenSpec, 'set'>, name: string): Built {
  const ops = spec.set(targets, { $token: name });
  return { ops, label: ops.length ? `Apply token ${name}` : '' };
}

/**
 * Detach: each node holding a ref in the slot gets the literal `modes[mode]` ?? `value` with its board's
 * effective mode (`DesignTarget.mode`, AD-11). One commit; refs to missing tokens are skipped.
 */
export function detachOps(targets: readonly DesignTarget[], spec: Pick<TokenSpec, 'read' | 'set'>, tokens: TokenMap = {}, modes: readonly string[] = []): Built {
  const ops: DocOp[] = [];
  const names = new Set<string>();
  for (const t of targets) {
    const v = spec.read(t.stored);
    if (!isTokenRef(v)) continue;
    const def = tokens[v.$token];
    if (!def) continue;
    names.add(v.$token);
    ops.push(...spec.set([t], cellOf(def, t.mode, modes).value));
  }
  if (!ops.length) return { ops: [], label: '' };
  const label = names.size === 1 ? `Detach token ${[...names][0]}` : 'Detach tokens';
  return { ops, label };
}

/** Value for "Create token from value": the resolved field value when valid for the slot's main type, otherwise undefined. */
export function createValue(state: FieldState, type: TokenType): string | number | undefined {
  if (state.mixed) return undefined;
  const v = state.resolved;
  return (typeof v === 'string' || typeof v === 'number') && isTokenValueOf(type, v) ? v : undefined;
}

/** Create token `name` of the slot's main type from the field value, then set it on all selected nodes — one commit. */
export function createTokenOps(tokens: TokenMap = {}, rawName: string, type: TokenType, state: FieldState, targets: readonly DesignTarget[], spec: Pick<TokenSpec, 'set'>): Built {
  const name = rawName.trim();
  const error = tokenNameError(tokens, name);
  if (error) return { error };
  if (state.mixed) return { error: 'Selected layers have different values.' };
  const value = createValue(state, type);
  if (value === undefined) return { error: `This value can't be a ${TYPE_META[type].label.toLowerCase()} token.` };
  return {
    ops: [{ op: 'setTokens', tokens: { [name]: { type, value } } }, ...spec.set(targets, { $token: name })],
    label: `Create token ${name}`,
  };
}

/** Field status for the picker (re-read from the latest targets). */
export const specState = (targets: readonly DesignTarget[], spec: Pick<TokenSpec, 'read'>) => readField(targets, spec.read);
