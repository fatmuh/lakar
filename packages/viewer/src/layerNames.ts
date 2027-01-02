/**
 * Figma-like default layer naming: new layers from the UI get a document-unique "Base N" ("Rectangle 1",
 * "Rectangle 2", "Frame 3"). Only default names are numbered; a manual rename may equal another layer, and
 * a duplicate keeps its original name (Figma parity).
 */

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** All node names in the document (every page, including boards and free nodes). */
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

/** Next default name for `base`: number = the largest existing "base N" + 1 (starting at 1). */
export function nextLayerName(doc: unknown, base: string): string {
  const re = new RegExp(`^${escape(base)} (\\d+)$`);
  let max = 0;
  for (const name of names(doc)) {
    const m = re.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${base} ${max + 1}`;
}

/** Sequential default name maker within one operation (several layers at once do not get the same number). */
export function layerNamer(doc: unknown): (base: string) => string {
  const used = new Map<string, number>();
  return (base) => {
    const next = used.get(base) ?? Number(nextLayerName(doc, base).slice(base.length + 1));
    used.set(base, next + 1);
    return `${base} ${next}`;
  };
}

/** Text layer name from its content (Figma): first line, whitespace tidied, max 80 characters. */
export function textLayerName(content: string): string {
  const line = content.split('\n').find((l) => l.trim() !== '') ?? '';
  const t = line.replace(/\s+/g, ' ').trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

/** The text name is still automatic (not renamed): equals the name from the old content, or the default "Text"/"Text N". */
export function isAutoTextName(name: string, content: string): boolean {
  return name === textLayerName(content) || /^Text( \d+)?$/.test(name);
}

/** Default names renumbered when copied (Figma: a copy of "Frame 1" = "Frame 2"; manual names are kept). */
const COPY_BASES = ['Frame', 'Group', 'Rectangle', 'Ellipse', 'Section', 'Line', 'Polygon', 'Star', 'Vector', 'Image', 'Path'];
const COPY_RE = new RegExp(`^(${COPY_BASES.join('|')}) \\d+$`);

/** Copy name: default name "Base N" → next number through `nameFor`; otherwise undefined (name stays). */
export function copyName(name: string | undefined, nameFor: ((base: string) => string) | undefined): string | undefined {
  const m = name && nameFor ? COPY_RE.exec(name) : null;
  return m ? nameFor!(m[1]!) : undefined;
}

/** Lakar clipboard envelope (`{"$lakar":1,"nodes":[…]}`): default named roots are renumbered; other content as is. */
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
