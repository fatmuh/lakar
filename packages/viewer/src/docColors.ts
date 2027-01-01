// Colors used on the page (Figma "On this page" parity in the color picker): solid fills, gradient stops, text/icon
// colors, strokes and shadows of all nodes on the active page, unique, in order of first appearance, at most `max`.
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

type Raw = Record<string, unknown>;

export function docColors(page: { children?: readonly unknown[] } | undefined, max = 24): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (c: unknown) => {
    if (out.length >= max || typeof c !== 'string' || !HEX.test(c)) return;
    const k = c.toUpperCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(k);
  };
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object' || out.length >= max) return;
    const r = n as Raw;
    for (const f of Array.isArray(r.fills) ? r.fills : []) {
      const fr = f as Raw;
      add(fr?.color);
      for (const s of Array.isArray(fr?.stops) ? fr.stops : []) add((s as Raw)?.color);
    }
    add(r.color);
    add((r.stroke as Raw | undefined)?.color);
    for (const s of Array.isArray(r.shadows) ? r.shadows : []) add((s as Raw)?.color);
    for (const c of Array.isArray(r.children) ? r.children : []) walk(c);
  };
  for (const c of page?.children ?? []) walk(c);
  return out;
}
