// Ikon milik dokumen (v25, spec-custom-icons): pemakaian, pencarian, dan validasi referensi `lib: 'custom'`. Murni.
import { LakarError } from './errors.js';
import { CUSTOM_ICON_LIB, type IconMatch } from './icons.js';
import type { CustomIcon } from './nodes.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CustomIconUse = { name: string; nodeId?: string };

/**
 * Semua rujukan ikon dokumen di JSON `value` (node, master, slot, override instance, override breakpoint). Patch
 * override yang hanya menulis `icon` tidak menyebut pustakanya, jadi ikut dihitung (hapus ikon harus aman).
 */
export function findCustomIconUses(value: unknown): CustomIconUse[] {
  const out: CustomIconUse[] = [];
  const walk = (v: unknown, nodeId: string | undefined): void => {
    if (Array.isArray(v)) return v.forEach((x) => walk(x, nodeId));
    if (!isObj(v)) return;
    const id = typeof v.id === 'string' ? v.id : nodeId;
    if (typeof v.icon === 'string' && (v.lib === CUSTOM_ICON_LIB || (v.lib === undefined && v.type === undefined))) out.push({ name: v.icon, ...(id !== undefined ? { nodeId: id } : {}) });
    for (const x of Object.values(v)) walk(x, id);
  };
  // Di dokumen hanya halaman yang memuat node; tabel lain (ikon, komentar, token) tidak ditelusuri.
  walk(isObj(value) && Array.isArray(value.pages) ? value.pages : value, undefined);
  return out;
}

/** Nama ikon dokumen yang dirujuk `value` (unik, urut kemunculan). */
export const customIconNames = (value: unknown): string[] => [...new Set(findCustomIconUses(value).map((u) => u.name))];

type WithIcons = { readonly icons?: Readonly<Record<string, CustomIcon>> | undefined };

/** Ikon dokumen `name`, atau ICON_UNKNOWN dengan nama yang mirip. */
export function requireCustomIcon(doc: WithIcons, name: string): CustomIcon {
  const icons = doc.icons ?? {};
  if (Object.hasOwn(icons, name)) return icons[name]!;
  const near = searchCustomIcons(doc, name, 3).map((m) => m.icon);
  const names = near.length ? near : Object.keys(icons).slice(0, 3);
  throw new LakarError('ICON_UNKNOWN', `ikon custom/${name} tidak ada di dokumen ini`, {
    hint: names.length ? `ikon dokumen yang ada: ${names.join(', ')}; tambah ikon baru dengan add_icons` : 'dokumen ini belum punya ikon sendiri; tambah dengan add_icons {icons:[{name, svg}]}',
  });
}

/** Cari ikon dokumen: semua kata `query` harus ada di nama (tanpa kata, mis. `*` → semua). Nama persis, lalu awalan, lalu urutan dokumen. */
export function searchCustomIcons(doc: WithIcons, query: string, limit = Infinity): IconMatch[] {
  const words = query.trim().toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const q = words.join('-');
  const rank = (name: string) => (name === q ? 0 : name.startsWith(q) ? 1 : 2);
  return Object.keys(doc.icons ?? {})
    .filter((name) => words.every((w) => name.includes(w)))
    .map((icon, i) => ({ icon, i }))
    .sort((a, b) => rank(a.icon) - rank(b.icon) || a.i - b.i)
    .slice(0, limit)
    .map(({ icon }) => ({ lib: CUSTOM_ICON_LIB, icon }));
}
