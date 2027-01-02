// Instance expansion stage (AD-10 stage 1, AD-12): instance → copy of the master with composite addresses, with props,
// overrides, and slot content applied. Consumers outside schema call `resolveDocument`, not these functions
// (except codegen later). Pure: input is not mutated, deterministic, no IO.
import { componentIssues, hasComponents, hasInstances, visitStored } from './component-issues.js';
import { LakarError } from './errors.js';
import { flattenOverrides, splitFlatOverrideKey } from './override-map.js';
import {
  EXPANDED_NODE_SHALLOW,
  ExpandedLakarDocument,
  VISIBLE_BIND,
  zodToLakarError,
  type ChildNode,
  type ComponentDef,
  type ExpandedChildNode,
  type ExpandedDocument,
  type InstanceNode,
  type LakarDocument as Doc,
} from './nodes.js';

/** Kinds of stale reference: instance override/prop/slot, or a master bind/slot that points at a missing node. */
export type InstanceIssueKind = 'override' | 'prop' | 'slot' | 'bind';

/**
 * Stale reference on an instance (AD-12: ignored at expansion and reported). Only instances in their stored
 * location report; copies inside other instances do not (so nothing is reported twice).
 */
export type InstanceIssue = {
  boardId: string;
  instanceId: string;
  instanceName: string;
  kind: InstanceIssueKind;
  /** Stale key: override key, prop name, slot name, or `<prop>.<nodeId>` for a bind. */
  key: string;
  detail: string;
};

/** Limit of expanded nodes per document (guard against nested instance explosion). */
export const EXPANSION_NODES_MAX = 50_000;

const ISSUES = new WeakMap<object, readonly InstanceIssue[]>();

/** Stale reference report of an `expandInstances`/`resolveDocument` result (empty for other objects). */
export function instanceIssues(doc: object): readonly InstanceIssue[] {
  return ISSUES.get(doc) ?? [];
}

/** Attaches the report to the result object (`resolveDocument` uses it to pass on the expansion report). */
export function attachInstanceIssues<T extends object>(doc: T, issues: readonly InstanceIssue[]): T {
  if (issues.length) ISSUES.set(doc, Object.freeze([...issues]));
  return doc;
}

/** Position keys of the instance root: taken from the instance, not the master. */
const ROOT_KEYS = ['name', 'position', 'x', 'y', 'gridColumn', 'gridRow'] as const;

type Mut = Record<string, unknown> & { id: string; type: string; children?: Mut[] };

const ABSENT = Symbol('absent');

/**
 * Keys (from `candidates`) that make the node invalid against the shallow schema of its type; `null` = the node is valid;
 * `'all'` = invalid but the cause cannot be attributed to the candidates.
 */
function invalidKeys(node: Mut, candidates: readonly string[]): string[] | 'all' | null {
  const schema = EXPANDED_NODE_SHALLOW[node.type];
  if (!schema) return null;
  const { children: _c, ...flat } = node;
  const r = schema.safeParse(flat);
  if (r.success) return null;
  const hit = new Set<string>();
  for (const i of r.error.issues) {
    const keys = i.code === 'unrecognized_keys' ? i.keys : typeof i.path[0] === 'string' ? [i.path[0]] : [];
    for (const k of keys) if (candidates.includes(k)) hit.add(k);
  }
  return hit.size ? [...hit] : 'all';
}

/**
 * Applies `patch` (null removes) to `target`. Properties that make the node invalid are restored to their previous
 * value and returned as a list; attribution fails → the whole patch is reverted (AD-12: ignored).
 */
export function applyLenient(target: Mut, patch: Readonly<Record<string, unknown>>): string[] {
  const before = new Map<string, unknown>();
  for (const [prop, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    before.set(prop, Object.hasOwn(target, prop) ? target[prop] : ABSENT);
    if (value === null) delete target[prop];
    else target[prop] = value;
  }
  const keys = [...before.keys()];
  const revert = (k: string) => {
    const v = before.get(k);
    if (v === ABSENT) delete target[k];
    else target[k] = v;
  };
  const bad = invalidKeys(target, keys);
  if (bad === null) return [];
  if (bad !== 'all') {
    bad.forEach(revert);
    if (invalidKeys(target, keys) === null) return bad;
  }
  keys.forEach(revert);
  return keys;
}

type Expander = {
  /** Copies a stored node (instances are expanded). `owner` = address of the instance that owns the copy (undefined = stored). */
  copy(node: ChildNode, owner: string | undefined, stack: readonly string[]): Mut | null;
  issues: InstanceIssue[];
  setBoard(id: string): void;
};

type MasterNode = ChildNode & { component: ComponentDef };

type MasterIndex = {
  masters: Map<string, MasterNode>;
  /** v16: variant set index → axis combination → master (key = sorted entries, same as comboKey in component-issues). */
  variantSets: Map<string, Map<string, MasterNode>>;
};

/** Key of a variant axis combination: entries sorted so {a:1,b:2} ≡ {b:2,a:1}. */
const variantKey = (props: Record<string, string>) => Object.keys(props).sort().map((k) => `${k}=${props[k]}`).join('\n');

/** Index of the document masters (id → node) + their variant sets; used by expansion and read-only introspection. */
function masterIndex(doc: Doc): MasterIndex {
  const masters = new Map<string, MasterNode>();
  visitStored(doc, ({ node }) => {
    if (node.component !== undefined) masters.set(node.id as string, node as unknown as MasterNode);
  });
  const variantSets = new Map<string, Map<string, MasterNode>>();
  for (const m of masters.values()) {
    const vo = (m as { variantOf?: { set: string; props: Record<string, string> } }).variantOf;
    if (!vo) continue;
    const key = variantKey(vo.props);
    const s = variantSets.get(vo.set) ?? new Map<string, MasterNode>();
    if (!variantSets.has(vo.set)) variantSets.set(vo.set, s);
    s.set(key, m);
  }
  return { masters, variantSets };
}

/**
 * The master that instance `inst` uses after variant selection (v16), exactly the master selection step of
 * expansion: anchor = master `componentId`; when the instance names `variant` and the anchor is part of a variant set,
 * the master with the matching axis combination replaces it (fallback: anchor). `undefined` when `componentId`
 * does not refer to a master. Read-only, for introspection (spec-perceptual-parity); no structural validation.
 */
export function masterForInstance(doc: Doc, inst: { componentId: string; variant?: Record<string, string> | undefined }): MasterNode | undefined {
  return pickMaster(masterIndex(doc), inst);
}

function pickMaster({ masters, variantSets }: MasterIndex, inst: { componentId: string; variant?: Record<string, string> | undefined }): MasterNode | undefined {
  const anchor = masters.get(inst.componentId);
  if (!anchor) return undefined;
  const vo = (anchor as { variantOf?: { set: string } }).variantOf;
  if (inst.variant && vo) return variantSets.get(vo.set)?.get(variantKey(inst.variant)) ?? anchor;
  return anchor;
}

/**
 * Tells whether stored node `owner` shows a copy that starts at `nodeId`: the master of an instance (by its `componentId`
 * or its variant, like override keys), or the base of a breakpoint board.
 */
export function copyRoots(doc: Doc): (owner: string, nodeId: string) => boolean {
  const index = masterIndex(doc);
  const roots = new Map<string, readonly (string | undefined)[]>();
  for (const b of doc.pages.flatMap((p) => p.children)) if (b.type === 'board' && b.breakpoint) roots.set(b.id, [b.breakpoint.baseId]);
  visitStored(doc, ({ node }) => {
    if (node.type !== 'instance') return;
    const inst = node as unknown as InstanceNode;
    roots.set(inst.id, [inst.componentId, pickMaster(index, inst as Parameters<typeof pickMaster>[1])?.id]);
  });
  return (owner, nodeId) => roots.get(owner)?.includes(nodeId) === true;
}

/** Expansion factory for one document that passed `componentIssues`. */
function expander(doc: Doc): Expander {
  const { masters, variantSets } = masterIndex(doc);
  const issues: InstanceIssue[] = [];
  let count = 0;
  let boardId = '';
  /** Copy addresses that were dropped (visible:false, replaced default slot children): not orphans when referenced. */
  const removed = new Set<string>();
  const forget = (n: Mut) => {
    removed.add(n.id);
    n.children?.forEach(forget);
  };

  const copy = (node: ChildNode, owner: string | undefined, stack: readonly string[]): Mut | null => {
    // Only copies inside instances count (expanded nodes), not ordinary stored nodes.
    if (owner !== undefined && ++count > EXPANSION_NODES_MAX) {
      throw new LakarError('SCHEMA_INVALID', `instance expansion exceeds ${EXPANSION_NODES_MAX} nodes`, {
        hint: 'reduce nested instances or detach some instances',
      });
    }
    const addr = owner === undefined ? node.id : `${owner}/${node.id}`;
    if (node.type === 'instance') return expand(node, addr, owner, stack);
    const { children, ...rest } = node as ChildNode & { children?: ChildNode[] };
    const out = { ...rest, id: addr } as Mut;
    if (owner !== undefined) delete out.component;
    if (children) out.children = children.map((c) => copy(c, owner, stack)).filter((c): c is Mut => c !== null);
    return out;
  };

  const expand = (inst: InstanceNode, addr: string, owner: string | undefined, stack: readonly string[]): Mut | null => {
    const cid = inst.componentId;
    const anchor = masters.get(cid);
    // componentIssues already guarantees this; a defensive guard for calls with a document that was not validated.
    if (!anchor || stack.includes(cid)) {
      throw new LakarError('SCHEMA_INVALID', `invalid component: instance ${addr} refers to ${cid} (${anchor ? 'cycle' : 'missing'})`, {
        hint: 'an instance may only refer to a master in the same document, without cycles',
      });
    }
    // v16: `variant` picks another master in the anchor's set (the doc passed componentIssues,
    // so a valid combination always exists; fall back to the anchor for defensive calls without validation).
    let master = anchor;
    const vo = (anchor as { variantOf?: { set: string } }).variantOf;
    if (inst.variant && vo) {
      const key = Object.keys(inst.variant).sort().map((k) => `${k}=${inst.variant![k]}`).join('\n');
      master = variantSets.get(vo.set)?.get(key) ?? anchor;
    }
    const mid = master.id as string;
    const mark = issues.length;
    const issue = (kind: InstanceIssueKind, key: string, detail: string) => {
      if (owner === undefined) issues.push({ boardId, instanceId: inst.id, instanceName: inst.name, kind, key, detail });
    };
    const root = copy(master, addr, mid === cid ? [...stack, cid] : [...stack, cid, mid])!;
    root.id = addr;
    for (const k of ROOT_KEYS) {
      delete root[k];
      if (inst[k] !== undefined) root[k] = inst[k];
    }
    // v17: `animations` directly on the instance replaces the master root list; without it the master animation
    // still applies. A `<instanceId>` root override can still remove or replace it after this.
    if (inst.animations !== undefined) root.animations = inst.animations;
    // v27: the same for state looks.
    if (inst.stateStyles !== undefined) root.stateStyles = inst.stateStyles;
    const index = new Map<string, Mut>();
    const walk = (n: Mut) => {
      index.set(n.id, n);
      n.children?.forEach(walk);
    };
    walk(root);
    // Root key = componentId (anchor) OR the resolved master id: overrides/binds that name either one
    // still hit the root when `variant` swaps the master (v16).
    const full = (key: string) => (key === cid || key === mid ? addr : `${addr}/${key}`);
    const at = (key: string) => index.get(full(key));
    /** The node is in the copy but a nested instance dropped it (hidden/replaced by a slot): silent, not an orphan. */
    const gone = (key: string) => removed.has(full(key));
    const def = master.component;

    // Props: a valid instance value, or the default; written to every bind (a value that makes the node invalid is ignored).
    const hidden = new Set<Mut>();
    const given = inst.props ?? {};
    for (const name of Object.keys(given)) {
      if (!def.props.some((p) => p.name === name)) issue('prop', name, `not in master ${mid}`);
    }
    for (const p of def.props) {
      let value: string | boolean = p.default;
      if (Object.hasOwn(given, p.name)) {
        const g = given[p.name]!;
        const ok = p.type === 'boolean' ? typeof g === 'boolean' : typeof g === 'string' && (p.type !== 'enum' || p.options.includes(g));
        if (ok) value = g;
        else issue('prop', p.name, `value ${JSON.stringify(g)} is not valid for prop ${p.type}${p.type === 'enum' ? ` (options: ${p.options.join(', ')})` : ''}; the default is used`);
      }
      for (const b of p.binds) {
        const target = at(b.nodeId);
        if (!target) {
          if (!gone(b.nodeId)) issue('bind', `${p.name}.${b.nodeId}`, `node ${b.nodeId} is not in master ${mid}`);
        } else if (b.prop === VISIBLE_BIND) {
          if (p.type !== 'boolean') issue('bind', `${p.name}.${b.nodeId}`, `bind "${VISIBLE_BIND}" is only for boolean props (type is ${p.type})`);
          else if (value === false) hidden.add(target);
        } else if (applyLenient(target, { [b.prop]: value }).length) {
          issue('bind', `${p.name}.${b.nodeId}`, `value ${JSON.stringify(value)} is not valid for ${b.prop} on ${target.type} ${b.nodeId}; bind ignored`);
        }
      }
    }

    // Overrides: flat internal algebra per property (null removes the master property), then grouped
    // per layer only for lenient validation against the effective node. Properties that are no longer valid are ignored.
    const flat = flattenOverrides(inst.overrides);
    const patches = new Map<string, Record<string, unknown>>();
    for (const [flatKey, value] of flat) {
      const { layerKey, prop } = splitFlatOverrideKey(flatKey);
      let patch = patches.get(layerKey);
      if (!patch) patches.set(layerKey, (patch = {}));
      patch[prop] = value;
    }
    // Inherited empty entries are still checked for existence: the per-property flat form cannot represent them,
    // but the old orphan override diagnostic must not disappear.
    const overrideKeys = new Set([...Object.keys(inst.overrides ?? {}), ...patches.keys()]);
    for (const key of overrideKeys) {
      const patch = patches.get(key) ?? {};
      const target = at(key);
      if (!target) {
        if (!gone(key)) issue('override', key, `the master node no longer exists in ${mid}; override ignored`);
        continue;
      }
      const bad = applyLenient(target, patch);
      if (bad.length) issue('override', key, `${bad.join(', ')} no longer valid for ${target.type} in master ${mid}; that property override is ignored`);
    }

    // Slots: the instance's stored content replaces the children of the slot frame (prefixed with the instance owner).
    const slots = inst.slots ?? {};
    for (const name of Object.keys(slots)) {
      if (!def.slots.some((s) => s.name === name)) issue('slot', name, `not in master ${mid}; its content is not shown`);
    }
    for (const s of def.slots) {
      const target = at(s.nodeId);
      if (!target || target.type !== 'frame') {
        if (target || !gone(s.nodeId)) issue('slot', s.name, target ? `node ${s.nodeId} is not a frame` : `frame ${s.nodeId} is not in master ${mid}`);
        continue;
      }
      if (!Object.hasOwn(slots, s.name)) continue;
      target.children?.forEach(forget);
      target.children = slots[s.name]!.map((c) => copy(c, owner, stack)).filter((c): c is Mut => c !== null);
    }

    if (hidden.has(root)) {
      // The instance is fully hidden: its stale report has no node on the board to point at.
      issues.length = mark;
      forget(root);
      return null;
    }
    if (hidden.size) {
      const prune = (n: Mut) => {
        if (!n.children) return;
        n.children = n.children.filter((c) => {
          if (!hidden.has(c)) return true;
          forget(c);
          return false;
        });
        n.children.forEach(prune);
      };
      prune(root);
    }
    return root;
  };

  return {
    copy,
    issues,
    setBoard(id) {
      boardId = id;
    },
  };
}

function assertStructure(doc: Doc): void {
  const structural = componentIssues(doc);
  if (structural.length) {
    throw new LakarError('SCHEMA_INVALID', `invalid component: ${structural.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
      hint: 'an instance may only refer to a master (node with component) in the same document, without cycles; masters must not be nested; node IDs are unique',
    });
  }
}

/**
 * Expands every instance into a copy of its master (AD-12). Addresses: root = instance id, descendants
 * `<instanceAddress>/<storedId>`, nested `I/J/x`. Order: copy → props → override → slot → drop `visible:false`
 * nodes. A broken structure (cycle, missing master, nested master, duplicate ID) → SCHEMA_INVALID. Bind/override
 * values that make the effective node invalid are ignored and reported (`instanceIssues`), so editing a master
 * never fails because of an old override. A document without instances is returned as is.
 */
export function expandInstances(doc: Doc): ExpandedDocument {
  if (!hasComponents(doc)) return doc as unknown as ExpandedDocument;
  assertStructure(doc);
  if (!hasInstances(doc)) return doc as unknown as ExpandedDocument;
  const x = expander(doc);
  const pages = doc.pages.map((p) => ({
    ...p,
    children: p.children
      .map((b) => {
        x.setBoard(b.id);
        // Free node (v20): expanded like a board child; a hidden instance root disappears from the page.
        if (b.type !== 'board') return x.copy(b, undefined, []);
        return { ...b, children: b.children.map((c) => x.copy(c, undefined, [])).filter((c): c is Mut => c !== null) };
      })
      .filter((b) => b !== null),
  }));
  const out = { ...doc, pages };
  const r = ExpandedLakarDocument.safeParse(out);
  if (!r.success) {
    const where = [...new Set(r.error.issues.map((i) => addressAt(out, i.path)).filter((a): a is string => a !== undefined))];
    const e = zodToLakarError(r.error, 'invalid instance');
    throw new LakarError('SCHEMA_INVALID', where.length ? `${e.message} [node ${where.join(', ')}]` : e.message, {
      hint: 'instance props/override values must be valid for the master node properties (same schema as regular nodes); null removes a property',
    });
  }
  return attachInstanceIssues(r.data, x.issues);
}

/**
 * Expands one stored instance `instanceId` in its stored location (root address = `instanceId`), like the
 * same part of `expandInstances`. `undefined` = no stored instance has that id; `null` = the root is
 * hidden by the instance's own boolean prop. Used by core (composite override, detach) and exec (`get`).
 */
export function expandInstanceAt(doc: Doc, instanceId: string): ExpandedChildNode | null | undefined {
  let inst: InstanceNode | undefined;
  visitStored(doc, ({ node }) => {
    if (inst === undefined && node.type === 'instance' && node.id === instanceId) inst = node as unknown as InstanceNode;
  });
  if (!inst) return undefined;
  assertStructure(doc);
  return expander(doc).copy(inst, undefined, []) as unknown as ExpandedChildNode | null;
}

/**
 * Effective node at an address (instance ID or composite `I/…`). `parentId`/`parent` = parent address and node inside
 * the expansion (`null` for the instance root); `names` = names from the instance root to the node.
 */
export type ExpandedHit = { node: ExpandedChildNode; parentId: string | null; parent: ExpandedChildNode | null; names: string[] };

/**
 * Finds the expanded node at `address` inside the outermost stored instance (first segment). `undefined` when
 * the instance does not exist, its root is hidden, or the address is not in the expansion.
 */
export function expandedNodeAt(doc: Doc, address: string): ExpandedHit | undefined {
  const root = expandInstanceAt(doc, address.split('/')[0]!);
  if (!root) return undefined;
  const find = (n: ExpandedChildNode, parent: ExpandedChildNode | null, names: string[]): ExpandedHit | undefined => {
    const path = [...names, n.name];
    if (n.id === address) return { node: n, parentId: parent ? parent.id : null, parent, names: path };
    // Full traversal: top level instance slot content uses plain stored ids, so the address prefix cannot be used to prune.
    if (n.type === 'frame') {
      for (const c of n.children) {
        const hit = find(c, n, path);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return find(root, null, []);
}

/** Address of the deepest node along an issue `path` (undefined when the path goes through no node). */
function addressAt(doc: unknown, path: readonly PropertyKey[]): string | undefined {
  let cur: unknown = doc;
  let last: string | undefined;
  for (const seg of path) {
    if (typeof cur !== 'object' || cur === null) break;
    cur = (cur as Record<PropertyKey, unknown>)[seg as string];
    const id = typeof cur === 'object' && cur !== null && !Array.isArray(cur) ? (cur as { id?: unknown; type?: unknown }) : undefined;
    if (id && typeof id.id === 'string' && typeof id.type === 'string' && id.type !== 'board') last = id.id;
  }
  return last;
}
