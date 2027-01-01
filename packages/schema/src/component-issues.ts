// Structural validation of components (AD-12): masters referenced by instances exist, no cycles, no nested masters,
// unique stored IDs (slot content included). Used by `LakarDocument` (superRefine) and `expandInstances`.
// On purpose imports no values from nodes.ts (nodes.ts imports this module) and tolerates raw input.

export type ComponentIssue = { path: (string | number)[]; message: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One visited stored node, with its tree context. */
export type StoredVisit = {
  node: Obj;
  path: (string | number)[];
  /** Index of the owner board (`pages[page].children[board]`). */
  page: number;
  board: number;
  /** Id of the nearest master containing this node (not the node itself). */
  master: string | undefined;
  /** True when the node is in the slot content of an instance. */
  inSlot: boolean;
};

/**
 * Visits every stored node under the boards (pre-order): frame children and instance slot content. The board itself is not
 * visited. Tolerates raw input.
 */
export function visitStored(doc: unknown, visit: (v: StoredVisit) => void): void {
  if (!isObj(doc) || !Array.isArray(doc.pages)) return;
  const walk = (node: unknown, path: (string | number)[], page: number, board: number, master: string | undefined, inSlot: boolean) => {
    if (!isObj(node)) return;
    visit({ node, path, page, board, master, inSlot });
    const inner = isObj(node.component) && typeof node.id === 'string' ? (master ?? node.id) : master;
    if (Array.isArray(node.children)) node.children.forEach((c, i) => walk(c, [...path, 'children', i], page, board, inner, inSlot));
    if (node.type === 'instance' && isObj(node.slots)) {
      for (const [name, list] of Object.entries(node.slots)) {
        if (Array.isArray(list)) list.forEach((c, i) => walk(c, [...path, 'slots', name, i], page, board, inner, true));
      }
    }
  };
  doc.pages.forEach((p, pi) => {
    if (!isObj(p) || !Array.isArray(p.children)) return;
    p.children.forEach((b, bi) => {
      // Free node (v20): non-board page roots are visited like board children (may be master/instance).
      if (isObj(b) && b.type !== 'board') walk(b, ['pages', pi, 'children', bi], pi, bi, undefined, false);
      else if (isObj(b) && Array.isArray(b.children)) b.children.forEach((c, i) => walk(c, ['pages', pi, 'children', bi, 'children', i], pi, bi, undefined, false));
    });
  });
}

/** True when the document has at least one instance. */
export function hasInstances(doc: unknown): boolean {
  let found = false;
  visitStored(doc, ({ node }) => {
    if (node.type === 'instance') found = true;
  });
  return found;
}

/** True when the document has instances or masters (decides the fast path); orphan `variantOf` counts too. */
export function hasComponents(doc: unknown): boolean {
  let found = false;
  visitStored(doc, ({ node }) => {
    if (node.type === 'instance' || node.component !== undefined || node.variantOf !== undefined) found = true;
  });
  return found;
}

/** Structural component problems; empty for a document without masters/instances. */
export function componentIssues(doc: unknown): ComponentIssue[] {
  if (!hasComponents(doc)) return [];
  const out: ComponentIssue[] = [];
  const masters = new Map<string, StoredVisit>();
  const instances: StoredVisit[] = [];
  const seen = new Map<string, (string | number)[]>();
  const outerIds = new Set<string>();
  if (isObj(doc) && Array.isArray(doc.pages)) {
    for (const p of doc.pages) {
      if (isObj(p) && typeof p.id === 'string') outerIds.add(p.id);
      if (isObj(p) && Array.isArray(p.children)) for (const b of p.children) if (isObj(b) && b.type === 'board' && typeof b.id === 'string') outerIds.add(b.id);
    }
  }
  visitStored(doc, (v) => {
    const id = typeof v.node.id === 'string' ? v.node.id : undefined;
    if (id !== undefined) {
      const prev = seen.get(id);
      if (prev || outerIds.has(id)) {
        out.push({ path: [...v.path, 'id'], message: `ID ${id} is used more than once${prev ? ` (also at ${prev.join('.')})` : ''}; node IDs must be unique in the document, slot content included` });
      } else seen.set(id, v.path);
    }
    if (v.node.component !== undefined && id !== undefined) {
      if (v.master !== undefined) out.push({ path: [...v.path, 'component'], message: `master ${id} is inside master ${v.master}; masters must not be nested` });
      else if (v.inSlot) out.push({ path: [...v.path, 'component'], message: `master ${id} is in instance slot content; masters are only allowed in the board tree` });
      else masters.set(id, v);
    }
    // v16: `variantOf` on a non-master is reported right away (its masters are collected above).
    if (isObj(v.node.variantOf) && v.node.component === undefined) {
      out.push({ path: [...v.path, 'variantOf'], message: `variantOf is only for master nodes (nodes with component); remove variantOf or make it a master with setComponent` });
    }
    if (v.node.type === 'instance') instances.push(v);
  });

  // Variant sets (v16): all masters of one `set` need the same axes and unique value combinations; axis = enum prop
  // of the master itself (name exists + value is one of its options).
  /** Key of an axis value combination: entries are sorted so {a:1,b:2} ≡ {b:2,a:1}. */
  const comboKey = (props: Obj) => Object.keys(props).sort().map((k) => `${k}=${String(props[k])}`).join('\n');
  const axesOf = (props: Obj) => Object.keys(props).sort().join(',');
  /** set → first master (axis reference) and the map of combination → master id. */
  const sets = new Map<string, { axes: string; combos: Map<string, string> }>();
  for (const [id, v] of masters) {
    const vo = v.node.variantOf;
    if (!isObj(vo) || typeof vo.set !== 'string' || !isObj(vo.props)) continue;
    const comp = isObj(v.node.component) ? v.node.component : {};
    const props = Array.isArray(comp.props) ? comp.props : [];
    const enums = new Map<string, unknown[]>();
    for (const p of props) if (isObj(p) && p.type === 'enum' && typeof p.name === 'string') enums.set(p.name, Array.isArray(p.options) ? p.options : []);
    for (const [axis, value] of Object.entries(vo.props)) {
      const opts = enums.get(axis);
      if (opts === undefined) {
        out.push({ path: [...v.path, 'variantOf', 'props', axis], message: `axis ${JSON.stringify(axis)} is not an enum prop of master ${id}; an axis name must be the name of an enum prop` });
      } else if (!opts.includes(value)) {
        out.push({ path: [...v.path, 'variantOf', 'props', axis], message: `axis ${JSON.stringify(axis)} value must be one of options [${opts.map(String).join(', ')}]` });
      }
    }
    const s = sets.get(vo.set) ?? { axes: axesOf(vo.props), combos: new Map<string, string>() };
    if (!sets.has(vo.set)) sets.set(vo.set, s);
    else if (axesOf(vo.props) !== s.axes) {
      out.push({ path: [...v.path, 'variantOf', 'props'], message: `master ${id}: axis ${JSON.stringify(axesOf(vo.props))} ≠ set ${JSON.stringify(vo.set)} axis (${s.axes}); all masters in one set need the same axes` });
    }
    const key = comboKey(vo.props);
    const dup = s.combos.get(key);
    if (dup !== undefined) {
      out.push({ path: [...v.path, 'variantOf', 'props'], message: `combination ${key.split('\n').join(', ')} is already used by master ${dup} in set ${JSON.stringify(vo.set)}; variant combinations must be unique` });
    } else s.combos.set(key, id);
  }
  /** Graph edges: master → components used by the instances inside it. */
  const edges = new Map<string, { to: string; path: (string | number)[] }[]>();
  for (const inst of instances) {
    const cid = inst.node.componentId;
    if (typeof cid !== 'string') continue;
    if (!masters.has(cid)) {
      out.push({
        path: [...inst.path, 'componentId'],
        message: `instance ${String(inst.node.id)}: component ${cid} does not exist (componentId must be the node id of a master that carries component in this document)`,
      });
      continue;
    }
    // v16: `variant` picks a master in the anchor's set: the anchor needs `variantOf`, all axes, and an existing combination.
    const variant = inst.node.variant;
    if (isObj(variant)) {
      const anchor = masters.get(cid)!.node;
      const vo = isObj(anchor.variantOf) && typeof anchor.variantOf.set === 'string' && isObj(anchor.variantOf.props) ? anchor.variantOf : undefined;
      const s = vo ? sets.get(vo.set as string) : undefined;
      if (!vo || !s) {
        out.push({ path: [...inst.path, 'variant'], message: `instance ${String(inst.node.id)}: variant is only for instances whose componentId is a variant master (has variantOf)` });
      } else {
        const want = axesOf(variant);
        if (want !== s.axes) {
          out.push({ path: [...inst.path, 'variant'], message: `instance ${String(inst.node.id)}: variant axis ${JSON.stringify(want)} ≠ set ${JSON.stringify(String(vo.set))} axis (${s.axes}); all axes are required` });
        } else if (!s.combos.has(comboKey(variant))) {
          out.push({ path: [...inst.path, 'variant'], message: `instance ${String(inst.node.id)}: there is no variant ${comboKey(variant).split('\n').join(', ')} in set ${JSON.stringify(String(vo.set))}` });
        }
      }
    }
    if (inst.master !== undefined) {
      const list = edges.get(inst.master) ?? [];
      list.push({ to: cid, path: [...inst.path, 'componentId'] });
      edges.set(inst.master, list);
    }
  }
  // Colored DFS: an edge to a gray vertex = cycle. Each back edge is reported once.
  const state = new Map<string, 'grey' | 'black'>();
  const stack: string[] = [];
  const dfs = (m: string) => {
    state.set(m, 'grey');
    stack.push(m);
    for (const e of edges.get(m) ?? []) {
      const s = state.get(e.to);
      if (s === 'grey') {
        const cycle = [...stack.slice(stack.indexOf(e.to)), e.to];
        out.push({ path: e.path, message: `component cycle: ${cycle.join(' → ')}; a master must not contain an instance of itself (directly or through another component)` });
      } else if (s === undefined) dfs(e.to);
    }
    stack.pop();
    state.set(m, 'black');
  };
  for (const m of masters.keys()) if (!state.has(m)) dfs(m);
  return out;
}
