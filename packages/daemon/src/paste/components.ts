// Turns parts that repeat on an imported page into components: the first one becomes the master, the others become
// instances that keep only what differs. Pure and deterministic. Every instance is resolved with the schema's own
// resolver and compared with the layers it replaces, so a part that would not look exactly the same stays as it was.
//
// A master cannot contain another master, so a repeat inside a master only becomes an instance when the same part also
// exists outside every master.
import {
  COMPONENT_PROPS_MAX,
  ID_PATTERN,
  OVERRIDABLE_PROPS,
  SCHEMA_VERSION,
  expandInstanceAt,
  type ComponentDef,
  type LakarDocument,
} from '@lakar/schema';
import type { ImportedNode } from './html.js';

/** An import with its repeated parts as components, counted in the report. Anything that is not a page stays as it is. */
export function withComponents<T extends { node: ImportedNode; report: object }>(imported: T): T {
  const r = extractComponents(imported.node);
  if (!r.components) return imported;
  const live = (imported.report as { live?: { nodeId: string }[] }).live;
  return { ...imported, node: r.node, report: { ...imported.report, components: { masters: r.components, instances: r.instances }, ...(live ? { live: stillThere(live, imported.node, r.node) } : {}) } };
}

/** Notes on layers that now live inside an instance point to that instance. */
function stillThere<T extends { nodeId: string }>(notes: readonly T[], before: ImportedNode, after: ImportedNode): T[] {
  if (!notes.length) return [];
  const present = new Set<unknown>();
  const collect = (n: ImportedNode) => {
    present.add(n.id);
    n.children?.forEach(collect);
  };
  collect(after);
  const home = new Map<unknown, string>();
  const walk = (n: ImportedNode, around: string) => {
    const own = present.has(n.id) ? String(n.id) : around;
    home.set(n.id, own);
    n.children?.forEach((c) => walk(c, own));
  };
  walk(before, String(after.id));
  return notes.map((n) => ({ ...n, nodeId: home.get(n.nodeId) ?? n.nodeId }));
}

export type ExtractedComponents = { node: ImportedNode; components: number; instances: number };

/** Layers a part needs when it appears three times or more, and when it appears only twice. */
const MIN_LAYERS = 3;
const MIN_LAYERS_PAIR = 4;
/** Groups a part is compared with before it starts its own; keeps pages with many unlike parts fast. */
const COMPARE_MAX = 12;
/** Safety checks before giving up; each failed one drops the groups that did not match. */
const CHECKS_MAX = 4;

/** Where the root sits in its parent: stored on the instance itself, never inherited from the master. */
const PLACEMENT: readonly string[] = ['name', 'position', 'x', 'y', 'gridColumn', 'gridRow'];
/** Values that say what a part shows, not how it looks. */
const CONTENT = new Set(['name', 'content', 'runs', 'x', 'y', 'd', 'viewBox', 'icon']);
/** Values that may differ freely between parts of one component. Anything else counts as a style difference. */
const FREE = new Set([...CONTENT, ...PLACEMENT, 'width', 'height', 'size', 'color', 'fills', 'animations']);
const OVERRIDABLE = new Set(OVERRIDABLE_PROPS);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deep equality for JSON values; a key set to `undefined` counts as missing. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  for (const k of Object.keys(a)) if (!same(a[k], b[k])) return false;
  for (const k of Object.keys(b)) if (b[k] !== undefined && a[k] === undefined) return false;
  return true;
}

/** Keys of either node that hold different values (`id`, `type` and `children` aside). */
function differing(a: ImportedNode, b: ImportedNode): string[] {
  const out: string[] = [];
  for (const k of Object.keys(a)) if (k !== 'id' && k !== 'type' && k !== 'children' && !same(a[k], b[k])) out.push(k);
  for (const k of Object.keys(b)) if (k !== 'id' && k !== 'type' && k !== 'children' && a[k] === undefined && b[k] !== undefined) out.push(k);
  return out;
}

const without = (v: unknown, key: string): unknown => (isObj(v) ? { ...v, [key]: undefined } : v);
const hasImage = (n: ImportedNode) => Array.isArray(n.fills) && n.fills.some((f) => isObj(f) && f.type === 'image');

/** The tree as flat arrays in document order: two parts with the same shape have matching layers at equal offsets. */
type Tree = {
  nodes: ImportedNode[];
  parent: number[];
  /** Layers in the subtree, the node included. */
  size: number[];
  ids: string[];
  /** Equal numbers: same structure, so every difference can be written as an override. */
  shape: number[];
  /** Equal numbers: same own style. */
  own: number[];
  /** Equal numbers: whole part identical apart from content, placement and outer size. */
  look: number[];
  candidate: boolean[];
};

/** Layers that a click scrolls to keep their place in the document. */
function scrollTargets(root: ImportedNode): Set<unknown> {
  const out = new Set<unknown>();
  const walk = (n: ImportedNode) => {
    for (const i of (n.interactions as { action?: { kind?: string; nodeId?: unknown } }[] | undefined) ?? []) if (i.action?.kind === 'scrollTo') out.add(i.action.nodeId);
    n.children?.forEach(walk);
  };
  walk(root);
  return out;
}

function readTree(root: ImportedNode): Tree | undefined {
  const targets = scrollTargets(root);
  const t: Tree = { nodes: [], parent: [], size: [], ids: [], shape: [], own: [], look: [], candidate: [] };
  const known = new Map<string, number>();
  const key = (s: string) => {
    const hit = known.get(s);
    if (hit !== undefined) return hit;
    known.set(s, known.size);
    return known.size - 1;
  };
  type Seen = { inner: number; text: boolean; vector: boolean; fixed: boolean };
  const visit = (n: ImportedNode, parent: number): Seen => {
    const i = t.nodes.length;
    t.nodes.push(n);
    t.parent.push(parent);
    const kids = (n.children ?? []).map((c) => ({ at: t.nodes.length, ...visit(c, i) }));
    const size = t.nodes.length - i;
    t.size[i] = size;

    const structure: unknown[] = [n.type, n.layout ?? null];
    const style: unknown[] = [];
    const outer: unknown[] = [];
    for (const k of Object.keys(n).sort()) {
      const v = n[k];
      if (v === undefined || k === 'id' || k === 'type' || k === 'children') continue;
      if (k === 'animations' && Array.isArray(v)) structure.push(k, v.map((a) => without(a, 'delayMs')));
      else if (k === 'interactions' || !OVERRIDABLE.has(k)) structure.push(k, v);
      if (CONTENT.has(k) || k === 'animations') continue;
      const looks = k === 'fills' && Array.isArray(v) ? v.map((f) => without(f, 'assetId')) : (k === 'width' || k === 'height') && typeof v === 'number' ? 'px' : v;
      style.push(k, looks);
      if (!PLACEMENT.includes(k) && k !== 'width' && k !== 'height') outer.push(k, looks);
    }
    // Components that are already in the tree keep their links: nothing around them may turn into an instance. What a click
    // does, or what it changes, belongs to one place on the page.
    const fixed = n.type === 'instance' || n.type === 'board' || n.component !== undefined || n.stateStyles !== undefined || n.interactions !== undefined || (n.id !== undefined && targets.has(n.id)) || kids.some((k) => k.fixed);
    const shape = key(JSON.stringify(['shape', fixed ? i : structure, kids.map((k) => t.shape[k.at])]));
    const inner = key(JSON.stringify(['look', shape, style, kids.map((k) => k.inner)]));
    t.shape[i] = shape;
    t.own[i] = key(JSON.stringify(['own', style]));
    t.look[i] = key(JSON.stringify(['root', shape, outer, kids.map((k) => k.inner)]));
    const text = n.type === 'text' || hasImage(n) || kids.some((k) => k.text);
    const vector = n.type === 'path' || n.type === 'icon' || kids.some((k) => k.vector);
    // Vector layers without text or an image are one icon.
    t.candidate[i] = i > 0 && n.type === 'frame' && !fixed && size >= MIN_LAYERS && (text || !vector);
    return { inner, text, vector, fixed };
  };
  visit(root, -1);

  // Imports that skip `capture.ts` have no ids yet.
  const used = new Set<string>();
  for (const n of t.nodes) {
    if (n.id === undefined) continue;
    if (typeof n.id !== 'string' || !ID_PATTERN.test(n.id) || used.has(n.id)) return undefined;
    used.add(n.id);
  }
  let next = 0;
  const fresh = () => {
    for (;;) {
      const id = `n${(next++).toString(36).padStart(7, '0')}`;
      if (!used.has(id)) return id;
    }
  };
  t.ids = t.nodes.map((n) => (n.id as string | undefined) ?? fresh());
  return t;
}

/** Style differences between two parts of the same shape, counted up to `limit` + 1. */
function styleDistance(t: Tree, a: number, b: number, limit: number): number {
  let count = 0;
  for (let k = 0; k < t.size[a]! && count <= limit; k++) {
    if (t.own[a + k] === t.own[b + k]) continue;
    const x = t.nodes[a + k]!;
    const y = t.nodes[b + k]!;
    for (const p of differing(x, y)) if (!FREE.has(p) && !(p === 'stroke' && isObj(x.stroke) && isObj(y.stroke) && same(without(x.stroke, 'color'), without(y.stroke, 'color')))) count++;
  }
  return count;
}

/** Parts that belong together, in document order; the largest parts come first. */
function findGroups(t: Tree): number[][] {
  const shapes = new Map<number, Map<number, number[]>>();
  t.nodes.forEach((_n, i) => {
    if (!t.candidate[i]) return;
    const looks = shapes.get(t.shape[i]!) ?? new Map<number, number[]>();
    shapes.set(t.shape[i]!, looks);
    const list = looks.get(t.look[i]!);
    if (list) list.push(i);
    else looks.set(t.look[i]!, [i]);
  });
  const out: number[][] = [];
  for (const looks of shapes.values()) {
    const lists = [...looks.values()].sort((a, b) => b.length - a.length || a[0]! - b[0]!);
    const limit = Math.floor(t.size[lists[0]![0]!]! / 2);
    // The same few boxes can also be unrelated (a page title, a statistic), so parts that are styled too differently stay apart.
    const groups: number[][] = [];
    for (const list of lists) {
      const home = groups.slice(0, COMPARE_MAX).find((g) => styleDistance(t, g[0]!, list[0]!, limit) <= limit);
      if (home) home.push(...list);
      else groups.push([...list]);
    }
    for (const g of groups) if (g.length > 1) out.push(g.sort((a, b) => a - b));
  }
  return out.sort((a, b) => t.size[b[0]!]! - t.size[a[0]!]! || b.length - a.length || a[0]! - b[0]!);
}

type Plan = {
  /** Master index → group. */
  masters: Map<number, { group: number; instances: number[] }>;
  /** Instance index → master index. */
  instances: Map<number, number>;
};

function plan(t: Tree, groups: readonly (readonly number[])[], dropped: ReadonlySet<number>): Plan {
  const out: Plan = { masters: new Map(), instances: new Map() };
  /** Layers that disappear into an instance, and layers that belong to a master. */
  const gone = new Uint8Array(t.nodes.length);
  const inMaster = new Uint8Array(t.nodes.length);
  groups.forEach((g, group) => {
    if (dropped.has(group)) return;
    const live = g.filter((i) => !gone[i]);
    const master = live.find((i) => !inMaster[i]);
    if (master === undefined || live.length < 2) return;
    if (live.length === 2 && (t.size[master]! < MIN_LAYERS_PAIR || t.look[live[0]!] !== t.look[live[1]!])) return;
    const instances = live.filter((i) => i !== master);
    out.masters.set(master, { group, instances });
    inMaster.fill(1, master, master + t.size[master]!);
    for (const i of instances) {
      out.instances.set(i, master);
      gone.fill(1, i, i + t.size[i]!);
    }
  });
  return out;
}

// --- Names -----------------------------------------------------------------------------------------------------------

/** Words from CSS that say nothing about the part. */
const NOISE = /^(?:.|\d+|frame|div|span|flex|grid|relative|absolute|block|inline|container|wrapper|inner|css|jsx|sc|svelte|html)$/i;
const TAG_LABELS: Readonly<Record<string, string>> = { a: 'Link', article: 'Article', aside: 'Aside', blockquote: 'Quote', button: 'Button', figure: 'Figure', footer: 'Footer', header: 'Header', li: 'List item', nav: 'Nav', ol: 'List', section: 'Section', ul: 'List' };
/** Names that the React and Flutter export cannot use for a prop. */
const RESERVED = /^(?:abstract|as|assert|async|await|break|build|case|catch|class|className|const|context|continue|default|delete|do|else|enum|export|extends|external|factory|false|final|finally|for|function|get|if|implements|import|in|interface|is|key|late|library|new|null|operator|package|part|private|protected|public|ref|required|return|set|static|style|styles|super|switch|this|throw|true|try|typeof|typedef|var|void|while|with|yield)$/;

/** Layer name without generated pieces (`Card root a1b2` → `Card root`, `C 12ab` → nothing). */
function readable(name: string): string | undefined {
  const words = name
    .split(/[\s_/-]+/)
    .filter((w) => w && !NOISE.test(w) && !/[a-z]\d|\d[a-z]/i.test(w) && !/^[^aeiouy\W\d]{4,}$/i.test(w));
  const s = words.join(' ').slice(0, 60).trim();
  return /\p{L}/u.test(s) ? s[0]!.toUpperCase() + s.slice(1) : undefined;
}

function masterName(t: Tree, parts: readonly number[], taken: Set<string>): string {
  const first = t.nodes[parts[0]!]!;
  let base: string | undefined;
  for (const i of parts) if ((base = readable(t.nodes[i]!.name))) break;
  base ??= TAG_LABELS[String(first.tag)];
  base ??= t.nodes.slice(parts[0]!, parts[0]! + t.size[parts[0]!]!).some(hasImage) ? 'Card' : 'Block';
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  taken.add(name.toLowerCase());
  return name;
}

const camel = (s: string): string | undefined => {
  const words = s.match(/[a-z][a-z0-9]*/gi) ?? [];
  const out = words.map((w, i) => (i ? w[0]!.toUpperCase() : w[0]!.toLowerCase()) + w.slice(1)).join('').slice(0, 28);
  return out ? (RESERVED.test(out) ? `${out}Text` : out) : undefined;
};

/** Prop name for a text layer: its role on the page, or the name of the layer around it. */
function propBase(t: Tree, master: number, i: number): string {
  const n = t.nodes[i]!;
  const tag = String(n.tag ?? '');
  if (/^h[1-6]$/.test(tag)) return 'title';
  if (tag === 'figcaption') return 'caption';
  if (tag === 'blockquote') return 'quote';
  const shown = String(n.content).replace(/\s+/g, ' ').trim();
  // Text layers are usually named after what they say, which is not a name for the prop.
  const own = shown.startsWith(n.name) || n.name === 'Text' ? undefined : readable(n.name);
  if (own && camel(own)) return camel(own)!;
  if (tag === 'button' || tag === 'a') return 'label';
  const p = t.parent[i]!;
  const around = t.nodes[p]!;
  if ((around.children ?? []).filter((c) => c.type === 'text').length === 1) {
    if (around.tag === 'button' || around.tag === 'a') return 'label';
    const outer = p === master ? undefined : readable(around.name);
    if (outer && camel(outer)) return camel(outer)!;
  }
  return 'text';
}

/** Text props for the master: offset in the part → prop name. */
function textProps(t: Tree, master: number, instances: readonly number[], path: readonly string[]): Map<number, string> {
  const at: number[] = [];
  for (let k = 1; k < t.size[master]! && at.length < COMPONENT_PROPS_MAX; k++) {
    const n = t.nodes[master + k]!;
    // A bind reaches only the master's own layers; styled ranges must change together with their text.
    if (n.type !== 'text' || path[k]!.includes('/') || n.runs !== undefined) continue;
    const others = instances.map((i) => t.nodes[i + k]!);
    if (others.some((o) => o.content !== n.content) && others.every((o) => o.runs === undefined)) at.push(k);
  }
  const bases = at.map((k) => propBase(t, master, master + k));
  // No heading: the largest text reads as the title.
  if (!bases.includes('title') && at.length > 1) {
    const sizes = at.map((k) => Number(t.nodes[master + k]!.size) || 0);
    const max = Math.max(...sizes);
    const big = sizes.indexOf(max);
    if (sizes.lastIndexOf(max) === big && bases[big] === 'text') bases[big] = 'title';
  }
  const out = new Map<number, string>();
  const taken = new Set<string>();
  at.forEach((k, j) => {
    let name = bases[j]!;
    for (let n = 2; taken.has(name); n++) name = `${bases[j]!}${n}`;
    taken.add(name);
    out.set(k, name);
  });
  return out;
}

// --- Building and checking -------------------------------------------------------------------------------------------

/** Override key of every layer in a master, by offset. Layers inside a nested instance get `<instance>/<layer>`. */
function pathsOf(t: Tree, p: Plan, master: number, cache: Map<number, string[]>): string[] {
  const hit = cache.get(master);
  if (hit) return hit;
  const out: string[] = [];
  for (let k = 0; k < t.size[master]!; ) {
    const i = master + k;
    const inner = p.instances.get(i);
    out.push(t.ids[i]!);
    if (inner === undefined) k++;
    else {
      for (const s of pathsOf(t, p, inner, cache).slice(1)) out.push(`${t.ids[i]!}/${s}`);
      k += t.size[i]!;
    }
  }
  cache.set(master, out);
  return out;
}

/** The new tree, and its masters and instances by index. */
function build(t: Tree, p: Plan): { node: ImportedNode; parts: Map<number, ImportedNode> } {
  const parts = new Map<number, ImportedNode>();
  const paths = new Map<number, string[]>();
  const props = new Map<number, Map<number, string>>();
  const names = new Map<number, string>();
  const taken = new Set(t.nodes.filter((n) => n.component !== undefined).map((n) => n.name.toLowerCase()));
  for (const [m, { instances }] of p.masters) {
    props.set(m, textProps(t, m, instances, pathsOf(t, p, m, paths)));
    names.set(m, masterName(t, [m, ...instances], taken));
  }

  const instance = (i: number, m: number): ImportedNode => {
    const n = t.nodes[i]!;
    const out: ImportedNode = { type: 'instance', id: t.ids[i]!, name: n.name, componentId: t.ids[m]! };
    for (const k of PLACEMENT) if (n[k] !== undefined) out[k] = n[k];
    const given: Obj = {};
    const overrides: Record<string, Obj> = {};
    for (let k = 0; k < t.size[m]!; k++) {
      const a = t.nodes[m + k]!;
      const b = t.nodes[i + k]!;
      const patch: Obj = {};
      for (const key of differing(a, b)) {
        const prop = key === 'content' ? props.get(m)!.get(k) : undefined;
        if (k === 0 && PLACEMENT.includes(key)) continue;
        if (prop) given[prop] = b.content;
        else if (k === 0 && key === 'animations') out.animations = b.animations;
        else patch[key] = b[key] === undefined ? null : b[key];
      }
      if (Object.keys(patch).length) overrides[paths.get(m)![k]!] = patch;
    }
    if (Object.keys(given).length) out.props = given;
    if (Object.keys(overrides).length) out.overrides = overrides;
    return out;
  };

  /** Parts without a change are returned as they are. */
  const make = (i: number): ImportedNode => {
    const from = p.instances.get(i);
    if (from !== undefined) {
      const made = instance(i, from);
      parts.set(i, made);
      return made;
    }
    const n = t.nodes[i]!;
    let changed = n.id !== t.ids[i];
    let at = i + 1;
    const children = (n.children ?? []).map((c) => {
      const made = make(at);
      at += t.size[at]!;
      changed ||= made !== c;
      return made;
    });
    if (!p.masters.has(i)) return changed ? { ...n, id: t.ids[i]!, ...(n.children ? { children } : {}) } : n;
    const component: ComponentDef = {
      props: [...props.get(i)!].map(([k, name]) => ({ name, type: 'text', default: String(t.nodes[i + k]!.content), binds: [{ nodeId: t.ids[i + k]!, prop: 'content' }] })),
      slots: [],
    };
    const made = { ...n, id: t.ids[i]!, name: names.get(i)!, component, children };
    parts.set(i, made);
    return made;
  };
  return { node: make(0), parts };
}

/** Masters that `master` needs to resolve: itself and those of the instances inside it. */
function needed(t: Tree, p: Plan, master: number, cache: Map<number, Set<number>>): Set<number> {
  const hit = cache.get(master);
  if (hit) return hit;
  const out = new Set([master]);
  for (let i = master; i < master + t.size[master]!; i++) {
    const inner = p.instances.get(i);
    if (inner !== undefined) for (const m of needed(t, p, inner, cache)) out.add(m);
  }
  cache.set(master, out);
  return out;
}

/** True when the resolved layers equal the layers at `i`, ids aside. */
function matches(t: Tree, i: number, got: ImportedNode): boolean {
  const want = t.nodes[i]!;
  const kids = got.children ?? [];
  if (got.type !== want.type || kids.length !== (want.children?.length ?? 0) || differing(want, got).length) return false;
  let at = i + 1;
  for (const k of kids) {
    if (!matches(t, at, k)) return false;
    at += t.size[at]!;
  }
  return true;
}

/**
 * Groups with an instance that does not resolve to the layers it replaced. Each instance is resolved in a page of its own
 * with only the masters it needs: resolving the whole page would also parse every untouched layer again.
 */
function mismatches(t: Tree, p: Plan, parts: ReadonlyMap<number, ImportedNode>): Set<number> {
  const bad = new Set<number>();
  const cache = new Map<number, Set<number>>();
  for (const [i, m] of p.instances) {
    const { group } = p.masters.get(m)!;
    if (bad.has(group)) continue;
    const children = [...[...needed(t, p, m, cache)].map((x) => parts.get(x)!), parts.get(i)!];
    const board = { type: 'board', id: 'chkBoard', name: 'Check', x: 0, y: 0, width: 1, height: 1, screen: 'app', children };
    const doc = { schemaVersion: SCHEMA_VERSION, id: 'chkDoc00', rev: 0, tokens: {}, pages: [{ id: 'chkPage0', name: 'Check', children: [board] }] } as unknown as LakarDocument;
    let got: ReturnType<typeof expandInstanceAt>;
    try {
      got = expandInstanceAt(doc, t.ids[i]!);
    } catch {
      got = undefined;
    }
    if (!got || !matches(t, i, got as unknown as ImportedNode)) bad.add(group);
  }
  return bad;
}

/**
 * Finds repeated parts below `root` and turns them into components. The input is not changed; without a usable repeat,
 * or when anything goes wrong, `node` is the input itself. Instances keep their own layer name; only the master can be
 * renamed, so that components have readable names that are unique on the page.
 */
export function extractComponents(root: ImportedNode): ExtractedComponents {
  const unchanged: ExtractedComponents = { node: root, components: 0, instances: 0 };
  try {
    const t = readTree(root);
    if (!t) return unchanged;
    const groups = findGroups(t);
    const dropped = new Set<number>();
    for (let round = 0; round < CHECKS_MAX; round++) {
      const p = plan(t, groups, dropped);
      if (!p.masters.size) return unchanged;
      const { node, parts } = build(t, p);
      const bad = mismatches(t, p, parts);
      if (!bad.size) return { node, components: p.masters.size, instances: p.instances.size };
      bad.forEach((g) => dropped.add(g));
    }
  } catch {
    // A page without components is still a good import.
  }
  return unchanged;
}
