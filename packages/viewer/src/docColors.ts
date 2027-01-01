// Warna yang dipakai di halaman (paritas Figma "On this page" di color picker): fill solid, stop gradien, warna
// teks/ikon, stroke dan shadow dari semua node di halaman aktif, unik, urut kemunculan pertama, maksimal `max`.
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
