// Lakar internal clipboard importer (spec-clipboard-internal): the viewer writes the envelope
// `{"$lakar":1,"nodes":[…]}` to text/plain through ClipboardItem (alongside image/png).
// Lakar nodes already are stored nodes, carried whole WITH their ids (including instance slot contents and a `component`
// master that points at child ids); the paste route gives the whole subtree new IDs with `remapIdsDeep` (@lakar/core)
// and then commits it as one `insert` op (spec-paste-id-uniqueness). Only children that are not nodes (no type/name)
// and unknown keys at the envelope root are dropped. Several roots are wrapped in one
// frame: all roots with numeric x/y → `layout:'none'`, normalized to the top left corner of the bbox
// (relative geometry is kept); some root without x/y (it came from a flow child) → hug `layout:'column'`
// so the order is preserved.
import type { ImportedNode } from './html.js';
import type { PasteDropped } from './svg.js';

export class LakarImportError extends Error {}

export type LakarReport = { kind: 'lakar'; layers: number; autoLayout: number; texts: number; vectors: number; dropped: PasteDropped[] };
export type LakarImport = { node: ImportedNode; report: LakarReport; keyframes?: Record<string, unknown>; icons?: Record<string, unknown>; fonts?: Record<string, unknown>; multiRoot?: boolean };

/** Marker key of the internal clipboard envelope. */
export const LAKAR_MARKER = '$lakar';

const isNode = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && typeof (v as { type?: unknown }).type === 'string' && typeof (v as { name?: unknown }).name === 'string';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Copy a node as is (ids included; the paste route replaces them); children that are not nodes are dropped recursively.
 * A container's `children` is kept even when empty (a stored frame node requires `children`).
 */
function sanitize(n: Record<string, unknown>): ImportedNode {
  const { children, ...rest } = n;
  const out: ImportedNode = { ...(rest as ImportedNode) };
  if (Array.isArray(children)) out.children = children.filter((c): c is Record<string, unknown> => isNode(c)).map(sanitize);
  return out;
}

/** content JSON → ImportedNode; throws LakarImportError when it is not a valid internal envelope. */
export function importLakar(content: string, opts: { name?: string } = {}): LakarImport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new LakarImportError('content is not JSON');
  }
  const env = parsed as Record<string, unknown> | null;
  if (!env || (env[LAKAR_MARKER] !== 1 && env[LAKAR_MARKER] !== 2) || !Array.isArray(env.nodes)) throw new LakarImportError('content is not a Lakar clipboard envelope');
  const roots = env.nodes.filter(isNode);
  if (!roots.length) throw new LakarImportError('Lakar envelope has no valid node (type+name required)');
  const kids = roots.map(sanitize);
  let root: ImportedNode;
  if (kids.length === 1) {
    root = kids[0]!;
  } else {
    const allPos = kids.every((k) => num(k.x) && num(k.y));
    const name = opts.name ?? `Pasted ${kids.length} layers`;
    if (allPos) {
      const minX = Math.min(...kids.map((k) => k.x as number));
      const minY = Math.min(...kids.map((k) => k.y as number));
      let w = 1;
      let h = 1;
      for (const k of kids) {
        k.x = Math.round((k.x as number) - minX);
        k.y = Math.round((k.y as number) - minY);
        k.position = 'absolute';
        w = Math.max(w, (k.x as number) + (num(k.width) ? k.width : 0));
        h = Math.max(h, (k.y as number) + (num(k.height) ? k.height : 0));
      }
      root = { type: 'frame', name, layout: 'none', width: Math.ceil(w), height: Math.ceil(h), children: kids };
    } else {
      root = { type: 'frame', name, layout: 'column', width: 'hug', height: 'hug', children: kids };
    }
  }
  let layers = 0;
  let autoLayout = 0;
  let texts = 0;
  let vectors = 0;
  const count = (n: ImportedNode) => {
    layers++;
    if (n.layout === 'row' || n.layout === 'column' || n.layout === 'grid') autoLayout++;
    if (n.type === 'text') texts++;
    if (n.type === 'path') vectors++;
    for (const c of n.children ?? []) count(c);
  };
  count(root);
  // Dependencies of the copied nodes (v2): keyframe and icon definitions from the source document.
  const table = (key: 'keyframes' | 'icons' | 'fonts') => {
    const v = env[key];
    return env[LAKAR_MARKER] === 2 && v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  };
  const keyframes = table('keyframes');
  const icons = table('icons');
  const fonts = table('fonts');
  return { node: root, report: { kind: 'lakar', layers, autoLayout, texts, vectors, dropped: [] }, ...(keyframes ? { keyframes } : {}), ...(icons ? { icons } : {}), ...(fonts ? { fonts } : {}), ...(kids.length > 1 ? { multiRoot: true } : {}) };
}
