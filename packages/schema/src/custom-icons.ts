// Document-owned icons (v25, spec-custom-icons): usage, search, and validation of `lib: 'custom'` references. Pure.
import { LakarError } from './errors.js';
import { CUSTOM_ICON_LIB, type IconMatch } from './icons.js';
import type { CustomIcon } from './nodes.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CustomIconUse = { name: string; nodeId?: string };

/**
 * All document icon references in the JSON `value` (node, master, slot, instance override, breakpoint override). An override
 * patch that only writes `icon` does not name its library, so it counts too (removing an icon must be safe).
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
  // In a document only pages hold nodes; other tables (icons, comments, tokens) are not traversed.
  walk(isObj(value) && Array.isArray(value.pages) ? value.pages : value, undefined);
  return out;
}

/** Names of document icons referenced by `value` (unique, in order of appearance). */
export const customIconNames = (value: unknown): string[] => [...new Set(findCustomIconUses(value).map((u) => u.name))];

type WithIcons = { readonly icons?: Readonly<Record<string, CustomIcon>> | undefined };

/** Document icon `name`, or ICON_UNKNOWN with similar names. */
export function requireCustomIcon(doc: WithIcons, name: string): CustomIcon {
  const icons = doc.icons ?? {};
  if (Object.hasOwn(icons, name)) return icons[name]!;
  const near = searchCustomIcons(doc, name, 3).map((m) => m.icon);
  const names = near.length ? near : Object.keys(icons).slice(0, 3);
  throw new LakarError('ICON_UNKNOWN', `icon custom/${name} is not in this document`, {
    hint: names.length ? `document icons: ${names.join(', ')}; add new icons with add_icons` : 'this document has no icons of its own yet; add them with add_icons {icons:[{name, svg}]}',
  });
}

/** Searches document icons: every word of `query` must be in the name (no words, e.g. `*` → all). Exact name, then prefix, then document order. */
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
