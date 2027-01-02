// Pure model of the Variables manager (Figma "Local variables" parity): Collections and Groups are derived from dotted
// token names — first segment = collection, middle segments = group (may be nested), last segment = variable.
// `dimension.spacing.4` → collection "Dimension", group "Spacing", variable "4". A single segment token (`primary`)
// is in the unnamed collection ("Ungrouped"). No new schema: renaming a collection/group = a bulk `renameToken`.
import type { DocOp } from '@lakar/schema';
import { tokenNameError, type Built, type TokenDefLike, type TokenMap } from './themeModel.js';

/** Collection key of a token (`''` = no collection). */
export const collectionOf = (name: string): string => (name.includes('.') ? name.slice(0, name.indexOf('.')) : '');
/** Group path inside the collection (`''` = directly in the collection). */
export function groupOf(name: string): string {
  const segs = name.split('.');
  if (segs.length <= 2) return '';
  return segs.slice(1, -1).join('.');
}
/** Variable display name (last segment). */
export const leafOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

/** Segment display label: first letter capitalized, `-` → space ("font-size" → "Font size"). */
export const segLabel = (seg: string): string => (seg ? seg.charAt(0).toUpperCase() + seg.slice(1).replace(/-/g, ' ') : 'Ungrouped');
/** Label path group: "font.size" → "Font / Size". */
export const groupLabel = (group: string): string => group.split('.').map(segLabel).join(' / ');

export type CollectionRow = { key: string; label: string; count: number };
export type GroupRow = {
  key: string;
  label: string;
  depth: number;
  count: number;
};

/** Collection list (alphabetical, "Ungrouped" last) + local empty collections (`extra`). */
export function collections(tokens: TokenMap = {}, extra: readonly string[] = []): CollectionRow[] {
  const counts = new Map<string, number>();
  for (const name of Object.keys(tokens)) counts.set(collectionOf(name), (counts.get(collectionOf(name)) ?? 0) + 1);
  for (const e of extra) if (!counts.has(e)) counts.set(e, 0);
  return [...counts.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([key, count]) => ({ key, label: segLabel(key), count }));
}

/** Groups in `collection` as a flat tree (parent before child, `depth` for indentation), with counts. */
export function groups(tokens: TokenMap = {}, collection: string): GroupRow[] {
  const counts = new Map<string, number>();
  for (const name of Object.keys(tokens)) {
    if (collectionOf(name) !== collection) continue;
    const g = groupOf(name);
    if (!g) continue;
    const segs = g.split('.');
    for (let i = 1; i <= segs.length; i++) {
      const k = segs.slice(0, i).join('.');
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return [...counts.keys()].sort().map((key) => ({
    key,
    label: segLabel(key.slice(key.lastIndexOf('.') + 1)),
    depth: key.split('.').length - 1,
    count: counts.get(key)!,
  }));
}

export type VariableSection = {
  group: string;
  rows: { name: string; def: TokenDefLike }[];
};

/**
 * Variables of a collection (optionally limited to `group` and its subgroups), grouped by group (order: no
 * group first, then alphabetical); `search` matches the full name case-insensitively.
 */
export function sections(tokens: TokenMap = {}, collection: string, group: string | undefined, search = ''): VariableSection[] {
  const q = search.trim().toLowerCase();
  const by = new Map<string, { name: string; def: TokenDefLike }[]>();
  for (const [name, def] of Object.entries(tokens)) {
    if (collectionOf(name) !== collection) continue;
    const g = groupOf(name);
    if (group && g !== group && !g.startsWith(`${group}.`)) continue;
    if (q && !name.toLowerCase().includes(q)) continue;
    const list = by.get(g) ?? [];
    list.push({ name, def });
    by.set(g, list);
  }
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  return [...by.entries()]
    .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : natural(a, b)))
    .map(([g, rows]) => ({
      group: g,
      rows: rows.sort((a, b) => natural(leafOf(a.name), leafOf(b.name))),
    }));
}

/** Full token name from collection + group + variable name. */
export const joinName = (collection: string, group: string, leaf: string): string =>
  [collection, ...(group ? group.split('.') : []), leaf].filter(Boolean).join('.');

/** New unique variable name in the collection/group: `new`, `new-2`, … */
export function newVariableName(tokens: TokenMap = {}, collection: string, group: string): string {
  let name = joinName(collection, group, 'new');
  for (let i = 2; Object.hasOwn(tokens, name); i++) name = joinName(collection, group, `new-${i}`);
  return name;
}

/**
 * Change a name prefix (rename collection or group): `renameToken` for every token under `from` (whole segments)
 * to `to`; one commit. Invalid/clashing result names → error.
 */
export function renamePrefixOps(tokens: TokenMap = {}, from: string, to: string, what: 'collection' | 'group'): Built {
  const next = to.trim();
  if (next === from) return { ops: [], label: '' };
  const hits = Object.keys(tokens).filter((n) => n.startsWith(`${from}.`));
  if (!hits.length) return { ops: [], label: '' };
  const ops: DocOp[] = [];
  const taken = new Set(Object.keys(tokens).filter((n) => !hits.includes(n)));
  for (const name of hits) {
    const renamed = `${next}${name.slice(from.length)}`;
    const err = tokenNameError({}, renamed);
    if (err)
      return {
        error: `Use lowercase letters, numbers and dashes for the ${what} name.`,
      };
    if (taken.has(renamed)) return { error: `${renamed} already exists.` };
    ops.push({ op: 'renameToken', from: name, to: renamed });
  }
  return { ops, label: `Rename ${what} ${from} to ${next}` };
}
