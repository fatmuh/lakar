// Component props and slots in the Design panel (components epic story 5, design 08 Components: C2xbUQ/yjpLy Component group,
// xTIr4/rmfSe Instance group, Prop Row zbNXr). Pure: panel row model and `DocOp`s built from the latest stored
// document. The master definition is written whole through `setComponent`, instance prop values through `update(I, {props})`, and slot
// content through `add`/`move` to the slot address `I/<frameSlot>` (story 3, AD-12); inverses from core (AD-8).
import { Align, Blend, COMPONENT_NAME_PATTERN, Justify, Layout, VISIBLE_BIND, type ComponentDef, type ComponentProp, type DocOp, type LakarDocument } from '@lakar/schema';
import { instanceRootOf, isComposite, type ComponentInfo } from './componentModel.js';

type Raw = Record<string, unknown> & { id: string; name: string; type: string; children?: Raw[] };
export type PropType = ComponentProp['type'];
type Bind = { nodeId: string; prop: string };

/** Stored node by ID, including instance slot content. */
export function findStored(doc: LakarDocument, id: string): Raw | undefined {
  let hit: Raw | undefined;
  const walk = (n: Raw) => {
    if (hit) return;
    if (n.id === id) {
      hit = n;
      return;
    }
    for (const c of n.children ?? []) walk(c);
    if (n.type === 'instance') for (const list of Object.values((n.slots ?? {}) as Record<string, Raw[]>)) for (const c of list ?? []) walk(c);
  };
  for (const p of doc.pages) for (const b of p.children as unknown as Raw[]) walk(b);
  return hit;
}

/** Master component definition (safe shallow copy: used as the base of a new definition). */
export function masterDef(doc: LakarDocument, masterId: string): ComponentDef | undefined {
  const n = findStored(doc, masterId);
  return n && n.type !== 'instance' && n.component ? (n.component as ComponentDef) : undefined;
}

export type LayerOption = { id: string; name: string; type: string; depth: number; root: boolean };

/** Master + its stored descendants (children chain, without nested instance content), document order. */
export function masterLayers(doc: LakarDocument, masterId: string): LayerOption[] {
  const root = findStored(doc, masterId);
  if (!root) return [];
  const out: LayerOption[] = [];
  const walk = (n: Raw, depth: number) => {
    out.push({ id: n.id, name: n.name, type: n.type, depth, root: depth === 0 });
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(root, 0);
  return out;
}

/** Schema enum values per property (bound enum: default options are replaced by these). */
const TEXT_ALIGN = ['left', 'center', 'right', 'justify'] as const;
export function enumValuesOf(nodeType: string, prop: string): readonly string[] | undefined {
  if (prop === 'align') return nodeType === 'text' ? TEXT_ALIGN : Align.options;
  if (prop === 'justify') return Justify.options;
  if (prop === 'layout') return Layout.options;
  if (prop === 'blend') return Blend.options;
  return undefined;
}

/**
 * Bindable properties per prop type and node type. The prop value is written as is, so enum only goes to properties
 * with string values. Boolean `visible` is not offered for the master root (the instance would vanish from canvas/Layers).
 */
export function bindProps(propType: PropType, nodeType: string, root: boolean): string[] {
  // Icon names unknown to the catalog are rejected by the ops route (ICON_UNKNOWN + suggestions) at commit, not rendered broken.
  if (propType === 'text') return nodeType === 'text' ? ['content'] : nodeType === 'icon' ? ['icon'] : [];
  if (propType === 'boolean') return root ? [] : [VISIBLE_BIND];
  const out: string[] = [];
  if (nodeType === 'text') out.push('content', 'color', 'align', 'family');
  else if (nodeType === 'frame') out.push('layout', 'align', 'justify');
  else if (nodeType === 'icon') out.push('icon', 'color');
  if (nodeType !== 'instance') out.push('blend');
  return out;
}

const BIND_LABEL: Record<string, string> = { content: 'Text', visible: 'Visibility', color: 'Color', align: 'Align', family: 'Font', layout: 'Layout', justify: 'Justify', blend: 'Blend', icon: 'Icon' };
export const bindLabel = (prop: string): string => BIND_LABEL[prop] ?? prop;

/** camelCase name from a layer name ("Brand title" → "brandTitle"); invalid → fallback. */
export function camelName(source: string, fallback: string): string {
  // Leading non-letters are dropped before camelCase ("2 Column" → "column", not "olumn").
  const words = source
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .replace(/^[^A-Za-z]+/, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const s = words
    .map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1)))
    .join('')
    .slice(0, 32);
  return COMPONENT_NAME_PATTERN.test(s) ? s : fallback;
}

const namesOf = (def: ComponentDef) => [...def.props.map((p) => p.name), ...def.slots.map((s) => s.name)];

/** Unique name across props + slots: `base`, `base2`, `base3`, … */
export function uniqueName(def: ComponentDef, base: string): string {
  const taken = new Set(namesOf(def));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const n = `${base.slice(0, 32 - String(i).length)}${i}`;
    if (!taken.has(n)) return n;
  }
}

/** Inline message for a prop/slot name (undefined = valid). `current` = the old name being replaced. */
export function nameProblem(def: ComponentDef, name: string, current?: string): string | undefined {
  if (!COMPONENT_NAME_PATTERN.test(name)) return 'Use a camelCase name like showBadge (letters and digits, up to 32)';
  if (name !== current && namesOf(def).includes(name)) return `“${name}” is already used in this component`;
  return undefined;
}

const setDef = (masterId: string, def: ComponentDef): DocOp => ({ op: 'setComponent', id: masterId, component: def });
const instancesOf = (info: ComponentInfo, masterId: string) => (info.masterById.get(masterId)?.instances ?? []).map((id) => info.instances.get(id)!).filter(Boolean);
const propsOf = (inst: Record<string, unknown>) => (inst.props ?? {}) as Record<string, string | boolean>;
const propsPatch = (props: Record<string, string | boolean>) => (Object.keys(props).length ? props : null);

/** Default options of a new enum prop (replaced by schema enum values when bound to align/justify/layout/blend). */
export const DEFAULT_ENUM_OPTIONS: readonly string[] = ['default', 'alternate'];

/** Add a prop (Add property menu). Text: auto bind to the first master text not yet bound to `content`. */
export function addPropOps(doc: LakarDocument, masterId: string, type: PropType): { ops: DocOp[]; name: string } | undefined {
  const def = masterDef(doc, masterId);
  if (!def) return undefined;
  let prop: ComponentProp;
  if (type === 'text') {
    const bound = new Set(def.props.flatMap((p) => p.binds.filter((b) => b.prop === 'content').map((b) => b.nodeId)));
    const layer = masterLayers(doc, masterId).find((l) => l.type === 'text' && !bound.has(l.id));
    const node = layer ? findStored(doc, layer.id) : undefined;
    const name = uniqueName(def, camelName(layer?.name ?? '', 'text'));
    prop = { name, type: 'text', default: typeof node?.content === 'string' ? node.content : '', binds: layer ? [{ nodeId: layer.id, prop: 'content' }] : [] };
  } else if (type === 'boolean') {
    prop = { name: uniqueName(def, 'show'), type: 'boolean', default: true, binds: [] };
  } else {
    prop = { name: uniqueName(def, 'variant'), type: 'enum', options: [...DEFAULT_ENUM_OPTIONS], default: DEFAULT_ENUM_OPTIONS[0]!, binds: [] };
  }
  return { ops: [setDef(masterId, { props: [...def.props, prop], slots: def.slots })], name: prop.name };
}

/** Enum options from comma separated text: trimmed, no empties/duplicates. */
export function parseOptions(text: string): string[] {
  return [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))];
}

export type PropChange = { name?: string; default?: string | boolean; options?: readonly string[]; binds?: readonly Bind[] };

/**
 * Change prop `name`: one `setComponent` + `update(I, {props})` that moves values to the new name (rename) or
 * drops enum values gone from options. Empty enum options are rejected; a default gone from options → first
 * option. Changing an enum bind to a schema enum property when options don't match → options = schema enum values, default =
 * that node's value (or first option); typed options must match every bound enum property.
 */
export function updatePropOps(doc: LakarDocument, info: ComponentInfo, masterId: string, name: string, change: PropChange): DocOp[] | { error: string } {
  const def = masterDef(doc, masterId);
  const i = def ? def.props.findIndex((p) => p.name === name) : -1;
  if (!def || i < 0) return { error: 'This property no longer exists' };
  const old = def.props[i]!;
  const next = { ...old } as Record<string, unknown> & ComponentProp;
  if (change.name !== undefined && change.name !== old.name) {
    const problem = nameProblem(def, change.name, old.name);
    if (problem) return { error: problem };
    next.name = change.name;
  }
  if (change.binds) next.binds = change.binds.map((b) => ({ nodeId: b.nodeId, prop: b.prop }));
  if (next.type === 'enum') {
    let options = change.options ? [...change.options] : [...next.options];
    let dflt = change.default !== undefined ? String(change.default) : next.default;
    // Bind to a schema enum property (align/justify/layout/blend): options must be valid values of that property.
    const enums = next.binds.flatMap((b) => {
      const node = findStored(doc, b.nodeId);
      const values = node ? enumValuesOf(node.type, b.prop) : undefined;
      return values ? [{ values, prop: b.prop, current: node?.[b.prop] }] : [];
    });
    const fits = (vals: readonly string[]) => options.every((o) => vals.includes(o));
    const first = enums[0];
    if (first && change.binds && !change.options && !fits(first.values)) {
      options = [...first.values];
      dflt = typeof first.current === 'string' && first.values.includes(first.current) ? first.current : first.values[0]!;
    }
    const misfit = enums.find((e) => !fits(e.values));
    if (misfit) return { error: `Options bound to ${bindLabel(misfit.prop)} must be among: ${misfit.values.join(', ')}` };
    if (!options.length) return { error: 'An enum needs at least one option' };
    next.options = options;
    next.default = options.includes(dflt) ? dflt : options[0]!;
  } else if (change.default !== undefined) {
    if (next.type === 'boolean' && typeof change.default === 'boolean') next.default = change.default;
    if (next.type === 'text' && typeof change.default === 'string') next.default = change.default;
  }
  if (JSON.stringify(next) === JSON.stringify(old)) return [];
  const props = def.props.map((p, j) => (j === i ? (next as ComponentProp) : p));
  const ops: DocOp[] = [setDef(masterId, { props, slots: def.slots })];
  // Instances: values move to the new name (an orphan value with the same name is dropped), and enum values no longer in
  // options are dropped (back to default) in the same rev.
  for (const inst of instancesOf(info, masterId)) {
    const cur = propsOf(inst);
    if (!Object.hasOwn(cur, old.name)) continue;
    const { [old.name]: value, [next.name]: _orphan, ...rest } = cur;
    const keep = next.type !== 'enum' || (typeof value === 'string' && next.options.includes(value));
    const moved = keep ? { ...rest, [next.name]: value! } : rest;
    if (!sameRecord(moved, cur)) ops.push({ op: 'update', id: inst.id, patch: { props: propsPatch(moved) } });
  }
  return ops;
}
const sameRecord = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => Object.hasOwn(b, k) && b[k] === v);

/** Delete a prop: `setComponent` without it + drop its value on every instance. */
export function removePropOps(doc: LakarDocument, info: ComponentInfo, masterId: string, name: string): DocOp[] {
  const def = masterDef(doc, masterId);
  if (!def || !def.props.some((p) => p.name === name)) return [];
  const ops: DocOp[] = [setDef(masterId, { props: def.props.filter((p) => p.name !== name), slots: def.slots })];
  for (const inst of instancesOf(info, masterId)) {
    const cur = propsOf(inst);
    if (!Object.hasOwn(cur, name)) continue;
    const { [name]: _, ...rest } = cur;
    ops.push({ op: 'update', id: inst.id, patch: { props: propsPatch(rest) } });
  }
  return ops;
}

// ---------------------------------------------------------------------------
// Master panel rows (Prop Row zbNXr)
// ---------------------------------------------------------------------------

export type MasterPropRow = { name: string; type: PropType; prop: ComponentProp; defaultText: string; bindText: string };
export type MasterSlotRow = { name: string; nodeId: string; frameName: string; countText: string };

const layersText = (n: number) => `${n} layer${n === 1 ? '' : 's'}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Default text of a prop row: text “…”, boolean true/false, enum `<default> · <option count>`. */
export function defaultText(p: ComponentProp): string {
  if (p.type === 'text') return `“${p.default}”`;
  if (p.type === 'boolean') return String(p.default);
  return `${p.default} · ${p.options.length}`;
}

/** Bind target: master root → property label ("Fill"); other layers → layer name (+ property when not text/visibility). */
export function bindText(binds: readonly Bind[], masterId: string, nameOf: (id: string) => string | undefined): string {
  if (!binds.length) return 'Not bound';
  if (binds.length > 1) return `${binds.length} bindings`;
  const b = binds[0]!;
  if (b.nodeId === masterId) return cap(bindLabel(b.prop));
  const name = nameOf(b.nodeId) ?? 'Missing layer';
  return b.prop === 'content' || b.prop === VISIBLE_BIND ? name : `${name} · ${bindLabel(b.prop)}`;
}

export type MasterModel = { masterId: string; props: MasterPropRow[]; slots: MasterSlotRow[]; layers: LayerOption[]; frames: LayerOption[] };

/** Component group model of a master (prop/slot rows, layers to bind, slot candidate frames). */
export function masterModel(doc: LakarDocument, masterId: string): MasterModel | undefined {
  const def = masterDef(doc, masterId);
  if (!def) return undefined;
  const layers = masterLayers(doc, masterId);
  const nameOf = (id: string) => layers.find((l) => l.id === id)?.name;
  return {
    masterId,
    props: def.props.map((p) => ({ name: p.name, type: p.type, prop: p, defaultText: defaultText(p), bindText: bindText(p.binds, masterId, nameOf) })),
    slots: def.slots.map((s) => {
      const frame = findStored(doc, s.nodeId);
      return { name: s.name, nodeId: s.nodeId, frameName: frame?.name ?? 'Missing frame', countText: layersText(frame?.children?.length ?? 0) };
    }),
    layers,
    frames: slotFrameCandidates(doc, masterId),
  };
}

// ---------------------------------------------------------------------------
// Slots on the master
// ---------------------------------------------------------------------------

/** Master descendant frames (not the root, stored children chain) not yet slots. */
export function slotFrameCandidates(doc: LakarDocument, masterId: string): LayerOption[] {
  const def = masterDef(doc, masterId);
  if (!def) return [];
  const used = new Set(def.slots.map((s) => s.nodeId));
  return masterLayers(doc, masterId).filter((l) => !l.root && l.type === 'frame' && !used.has(l.id));
}

/** Ancestor master of a stored node (stored parent chain, stops at slot content/composite); not the node itself. */
export function masterOfNode(info: ComponentInfo, id: string): string | undefined {
  if (isComposite(id)) return undefined;
  for (let p = info.stored.get(id)?.parentId; p && !isComposite(p); p = info.stored.get(p)?.parentId) {
    if (info.kinds.get(p) === 'master') return p;
    if (info.kinds.get(p) === 'instance') return undefined;
  }
  return undefined;
}

/** "Slot" group info for a frame inside a master: owning master and slot name (when already a slot). */
export function slotFrameInfo(doc: LakarDocument, info: ComponentInfo, id: string): { masterId: string; masterName: string; slot: string | undefined } | undefined {
  if (info.stored.get(id)?.type !== 'frame') return undefined;
  const masterId = masterOfNode(info, id);
  const def = masterId ? masterDef(doc, masterId) : undefined;
  if (!masterId || !def) return undefined;
  return { masterId, masterName: info.masterById.get(masterId)?.name ?? 'Component', slot: def.slots.find((s) => s.nodeId === id)?.name };
}

/** Mark a frame as a slot (name = camelCase of the frame name, unique). */
export function addSlotOps(doc: LakarDocument, masterId: string, frameId: string): { ops: DocOp[]; name: string } | undefined {
  const def = masterDef(doc, masterId);
  const frame = findStored(doc, frameId);
  if (!def || !frame || frame.type !== 'frame' || frameId === masterId || def.slots.some((s) => s.nodeId === frameId)) return undefined;
  if (!masterLayers(doc, masterId).some((l) => l.id === frameId)) return undefined;
  const name = uniqueName(def, camelName(frame.name, 'content'));
  return { ops: [setDef(masterId, { props: def.props, slots: [...def.slots, { name, nodeId: frameId }] })], name };
}

/** Rename a slot: `setComponent` + move instances' `slots` content to the new name. */
export function renameSlotOps(doc: LakarDocument, info: ComponentInfo, masterId: string, name: string, to: string): DocOp[] | { error: string } {
  const def = masterDef(doc, masterId);
  if (!def || !def.slots.some((s) => s.name === name)) return { error: 'This slot no longer exists' };
  if (to === name) return [];
  const problem = nameProblem(def, to, name);
  if (problem) return { error: problem };
  const ops: DocOp[] = [setDef(masterId, { props: def.props, slots: def.slots.map((s) => (s.name === name ? { ...s, name: to } : s)) })];
  for (const inst of instancesOf(info, masterId)) {
    const slots = (inst.slots ?? {}) as Record<string, unknown>;
    if (!Object.hasOwn(slots, name)) continue;
    ops.push({ op: 'update', id: inst.id, patch: { slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k === name ? to : k, v])) } });
  }
  return ops;
}

/** Remove a slot: `setComponent` without it (instance slot content becomes orphaned, LC-32; undoable). */
export function removeSlotOps(doc: LakarDocument, masterId: string, name: string): DocOp[] {
  const def = masterDef(doc, masterId);
  if (!def || !def.slots.some((s) => s.name === name)) return [];
  return [setDef(masterId, { props: def.props, slots: def.slots.filter((s) => s.name !== name) })];
}

// ---------------------------------------------------------------------------
// Instance: prop values and slot content
// ---------------------------------------------------------------------------

export type InstancePropRow = { name: string; type: PropType; value: string | boolean; options: readonly string[]; visibility: boolean };
export type InstanceSlotRow = { name: string; frameId: string; address: string; filled: boolean; text: string };
export type InstanceModel = { instanceId: string; masterId: string; props: InstancePropRow[]; slots: InstanceSlotRow[] };

/** Effective instance prop value: the valid stored value, or the default (same as expansion). */
export function propValue(p: ComponentProp, given: Record<string, unknown>): string | boolean {
  if (!Object.hasOwn(given, p.name)) return p.default;
  const g = given[p.name];
  const ok = p.type === 'boolean' ? typeof g === 'boolean' : typeof g === 'string' && (p.type !== 'enum' || p.options.includes(g));
  return ok ? (g as string | boolean) : p.default;
}

/** Properties/Slots model of the Instance group. */
export function instanceModel(doc: LakarDocument, info: ComponentInfo, instanceId: string): InstanceModel | undefined {
  const inst = info.instances.get(instanceId);
  const masterId = inst?.componentId as string | undefined;
  const def = masterId ? masterDef(doc, masterId) : undefined;
  if (!inst || !masterId || !def) return undefined;
  const given = propsOf(inst);
  const slots = (inst.slots ?? {}) as Record<string, unknown[]>;
  return {
    instanceId,
    masterId,
    props: def.props.map((p) => ({ name: p.name, type: p.type, value: propValue(p, given), options: p.type === 'enum' ? p.options : [], visibility: p.binds.some((b) => b.prop === VISIBLE_BIND) })),
    slots: def.slots.map((s) => {
      const filled = Object.hasOwn(slots, s.name);
      const n = filled ? (slots[s.name]?.length ?? 0) : (findStored(doc, s.nodeId)?.children?.length ?? 0);
      return { name: s.name, frameId: s.nodeId, address: `${instanceId}/${s.nodeId}`, filled, text: filled ? layersText(n) : `Default · ${layersText(n)}` };
    }),
  };
}

/** Instance prop value: `update(I, {props})`; value = default drops the key, empty map → `props:null`. */
export function setInstancePropOps(doc: LakarDocument, info: ComponentInfo, instanceId: string, name: string, value: string | boolean): DocOp[] {
  const inst = info.instances.get(instanceId);
  const def = inst ? masterDef(doc, inst.componentId as string) : undefined;
  const p = def?.props.find((x) => x.name === name);
  if (!inst || !p) return [];
  if (p.type === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string' || (p.type === 'enum' && !p.options.includes(value))) return [];
  const cur = propsOf(inst);
  const { [name]: had, ...rest } = cur;
  const next = value === p.default ? rest : { ...rest, [name]: value };
  if (value === p.default ? had === undefined : had === value) return [];
  return [{ op: 'update', id: instanceId, patch: { props: propsPatch(next) } }];
}

/** Insert a new node into an instance slot (`ref` = new node in the response). */
export const slotAddOp = (address: string, node: Record<string, unknown>): DocOp => ({ op: 'add', parentId: address, node, ref: 'slotted' });
/** Move a stored layer to the end of an instance slot. */
export const slotMoveOp = (id: string, address: string): DocOp => ({ op: 'move', id, parentId: address });

export const MOVE_CANDIDATES_MAX = 20;

/**
 * Layers that can move into a slot of instance `instanceId` ("Move into slot" menu): stored nodes of the instance's board
 * (children chain, document order), without the board, the instance and its ancestors, any master and its descendants, and
 * ancestors of the instance's master. Max `MOVE_CANDIDATES_MAX`.
 */
export function moveCandidates(doc: LakarDocument, info: ComponentInfo, instanceId: string): { id: string; name: string; type: string }[] {
  const s = info.stored.get(instanceId);
  const masterId = info.instances.get(instanceId)?.componentId as string | undefined;
  const board = s ? findStored(doc, s.boardId) : undefined;
  if (!s || !board) return [];
  const ancestorsOf = (id: string | undefined) => {
    const out = new Set<string>();
    for (let p = id ? info.stored.get(id)?.parentId : undefined; p; ) {
      const pid: string = isComposite(p) ? instanceRootOf(p) : p;
      out.add(pid);
      p = info.stored.get(pid)?.parentId;
    }
    return out;
  };
  const blocked = new Set([...ancestorsOf(instanceId), ...ancestorsOf(masterId)]);
  const out: { id: string; name: string; type: string }[] = [];
  const walk = (n: Raw) => {
    // No master (or its content) is offered: moving its content changes all instances of that master.
    if (n.id === instanceId || n.id === masterId || info.kinds.get(n.id) === 'master') return;
    if (n.type !== 'board' && !blocked.has(n.id)) out.push({ id: n.id, name: n.name, type: n.type });
    for (const c of n.children ?? []) walk(c);
  };
  walk(board);
  return out.slice(0, MOVE_CANDIDATES_MAX);
}
