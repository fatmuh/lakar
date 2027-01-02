// Code identifiers from layer names (deterministic, ASCII): CSS module classes (camelCase) and component names
// (PascalCase). Pure.
import { SKELETON_PREFIX } from '@lakar/schema';

/** Layer name without the `[Skeleton] ` placeholder marker (spec-skeleton-live-build): not part of the name in code/headers. */
export const layerName = (name: string): string => (name.startsWith(SKELETON_PREFIX) ? name.slice(SKELETON_PREFIX.length) : name);

/** ASCII words of the layer name (without the placeholder marker): diacritics removed, separator = non-alphanumerics and camelCase boundaries. */
export function words(name: string): string[] {
  return layerName(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/** camelCase; empty → `fallback`; starting with a digit → prefix `n`. */
export function camelName(name: string, fallback: string): string {
  const w = words(name);
  if (!w.length) return fallback;
  const s = w[0]! + w.slice(1).map(cap).join('');
  return /^[0-9]/.test(s) ? `n${cap(s)}` : s;
}

/** PascalCase for React component names; empty or starting with a digit → prefix `Frame`. */
export function pascalName(name: string): string {
  const s = words(name).map(cap).join('');
  if (!s) return 'Frame';
  return /^[0-9]/.test(s) ? `Frame${s}` : s;
}

/** Unique name allocator: clash → number suffix (`title`, `title2`, …). */
export class NameAllocator {
  private readonly used = new Set<string>();
  take(base: string): string {
    let name = base;
    for (let i = 2; this.used.has(name); i++) name = `${base}${i}`;
    this.used.add(name);
    return name;
  }
}
