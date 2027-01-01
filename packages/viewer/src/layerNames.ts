/**
 * Penamaan layer bawaan bergaya Figma: layer baru dari UI diberi "Base N" unik di dokumen ("Rectangle 1",
 * "Rectangle 2", "Frame 3"). Hanya nama bawaan yang dinomori; rename manual boleh sama dengan layer lain, dan
 * duplikat mempertahankan nama aslinya (paritas Figma).
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Semua nama node di dokumen (seluruh halaman, termasuk board dan node bebas). */
function* names(doc: unknown): Generator<string> {
  const pages = (doc as { pages?: { children?: unknown[] }[] } | undefined)?.pages ?? [];
  const stack: unknown[] = pages.flatMap((p) => p.children ?? []);
  while (stack.length) {
    const n = stack.pop() as { name?: unknown; children?: unknown[] } | undefined;
    if (!n || typeof n !== 'object') continue;
    if (typeof n.name === 'string') yield n.name;
    if (Array.isArray(n.children)) stack.push(...n.children);
  }
}

/** Nama bawaan berikutnya untuk `base`: nomor = nomor terbesar "base N" yang ada + 1 (mulai dari 1). */
export function nextLayerName(doc: unknown, base: string): string {
  const re = new RegExp(`^${escape(base)} (\\d+)$`);
  let max = 0;
  for (const name of names(doc)) {
    const m = re.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${base} ${max + 1}`;
}

/** Pembuat nama bawaan berurutan dalam satu operasi (beberapa layer sekaligus tidak mendapat nomor yang sama). */
export function layerNamer(doc: unknown): (base: string) => string {
  const used = new Map<string, number>();
  return (base) => {
    const next = used.get(base) ?? Number(nextLayerName(doc, base).slice(base.length + 1));
    used.set(base, next + 1);
    return `${base} ${next}`;
  };
}

/** Nama layer teks dari isinya (Figma): baris pertama, spasi dirapikan, maks 80 karakter. */
export function textLayerName(content: string): string {
  const line = content.split('\n').find((l) => l.trim() !== '') ?? '';
  const t = line.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

/** Nama teks masih otomatis (belum di-rename): sama dengan nama dari isi lama, atau bawaan "Text"/"Text N". */
export function isAutoTextName(name: string, content: string): boolean {
  return name === textLayerName(content) || /^Text( \d+)?$/.test(name);
}

/** Nama bawaan yang dinomori ulang saat disalin (Figma: salinan "Frame 1" = "Frame 2"; nama manual dipertahankan). */
const COPY_BASES = ['Frame', 'Group', 'Rectangle', 'Ellipse', 'Section', 'Line', 'Polygon', 'Star', 'Vector', 'Image', 'Path'];
const COPY_RE = new RegExp(`^(${COPY_BASES.join('|')}) \\d+$`);

/** Nama salinan: nama bawaan "Base N" → nomor berikutnya lewat `nameFor`; selain itu undefined (nama tetap). */
export function copyName(name: string | undefined, nameFor: ((base: string) => string) | undefined): string | undefined {
  const m = name && nameFor ? COPY_RE.exec(name) : null;
  return m ? nameFor!(m[1]!) : undefined;
}

/** Envelope clipboard Lakar (`{"$lakar":1,"nodes":[…]}`): akar bernama bawaan dinomori ulang; isi lain apa adanya. */
export function renameEnvelope(content: string, nameFor: (base: string) => string): string {
  try {
    const env = JSON.parse(content) as { nodes?: { name?: string }[] };
    if (!Array.isArray(env.nodes)) return content;
    let changed = false;
    const nodes = env.nodes.map((n) => {
      const name = n && typeof n === 'object' ? copyName(n.name, nameFor) : undefined;
      if (!name) return n;
      changed = true;
      return { ...n, name };
    });
    return changed ? JSON.stringify({ ...env, nodes }) : content;
  } catch {
    return content;
  }
}
