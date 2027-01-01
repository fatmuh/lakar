// Model murni manajer Variables (paritas Figma "Local variables"): Collections dan Groups diturunkan dari nama token
// bertitik — segmen pertama = collection, segmen tengah = group (bisa bertingkat), segmen terakhir = variabel.
// `dimension.spacing.4` → collection "Dimension", group "Spacing", variabel "4". Token satu segmen (`primary`)
// berada di collection tanpa nama ("Ungrouped"). Tanpa skema baru: rename collection/group = `renameToken` massal.
import type { DocOp } from '@lakar/schema';
import { tokenNameError, type Built, type TokenDefLike, type TokenMap } from './themeModel.js';

/** Kunci collection token (`''` = tanpa collection). */
export const collectionOf = (name: string): string => (name.includes('.') ? name.slice(0, name.indexOf('.')) : '');
/** Path group di dalam collection (`''` = langsung di collection). */
export function groupOf(name: string): string {
  const segs = name.split('.');
  if (segs.length <= 2) return '';
  return segs.slice(1, -1).join('.');
}
/** Nama tampil variabel (segmen terakhir). */
export const leafOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1);

/** Label tampil segmen: huruf pertama kapital, `-` → spasi ("font-size" → "Font size"). */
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

/** Daftar collection (urut abjad, "Ungrouped" terakhir) + collection kosong lokal (`extra`). */
export function collections(tokens: TokenMap = {}, extra: readonly string[] = []): CollectionRow[] {
  const counts = new Map<string, number>();
  for (const name of Object.keys(tokens)) counts.set(collectionOf(name), (counts.get(collectionOf(name)) ?? 0) + 1);
  for (const e of extra) if (!counts.has(e)) counts.set(e, 0);
  return [...counts.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([key, count]) => ({ key, label: segLabel(key), count }));
}

/** Group dalam `collection` sebagai pohon datar (induk sebelum anak, `depth` untuk indentasi), dengan jumlah. */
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
 * Variabel collection (opsional terbatas pada `group` beserta sub-group-nya), dikelompokkan per group (urutan: tanpa
 * group dulu, lalu abjad); `search` mencocokkan nama penuh tanpa beda huruf besar.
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

/** Nama token penuh dari collection + group + nama variabel. */
export const joinName = (collection: string, group: string, leaf: string): string =>
  [collection, ...(group ? group.split('.') : []), leaf].filter(Boolean).join('.');

/** Nama variabel baru unik di collection/group: `new`, `new-2`, … */
export function newVariableName(tokens: TokenMap = {}, collection: string, group: string): string {
  let name = joinName(collection, group, 'new');
  for (let i = 2; Object.hasOwn(tokens, name); i++) name = joinName(collection, group, `new-${i}`);
  return name;
}

/**
 * Ganti prefiks nama (rename collection atau group): `renameToken` untuk setiap token di bawah `from` (segmen utuh)
 * menjadi `to`; satu commit. Nama hasil tidak sah/bentrok → error.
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
