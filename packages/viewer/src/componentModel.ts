// Viewer component model (components epic story 4, design section 08 Components): masters and instances from the stored
// document (including slot content), override keys per address (AD-12), overridden props per Design panel group,
// override summary, reset ops, header labels, and instance insert targets. Pure: no DOM and no IO; all writes
// are still `DocOp`s for the viewer ops route (AD-7) with inverses from core (AD-8).
import { expandedDocumentNodeAt, type DocOp, type LakarDocument } from '@lakar/schema';
import type { Group } from './designModel.js';
import { containsPoint, type GeoNode, type Point } from './gesture.js';

export type ComponentKind = 'master' | 'instance';
/** Drag data type of Assets cards → canvas (content = master id). */
export const COMPONENT_DRAG_TYPE = 'application/x-lakar-component';
type Raw = Record<string, unknown> & { id: string; name: string; type: string };

/** Masters in the document (document order). */
export type MasterInfo = { id: string; name: string; type: string; boardId: string; boardName: string; pageIndex: number; instances: string[] };
/** Stored node: type, stored parent (slot content: slot address `I/<frameSlot>` when the master has that slot), board. */
export type StoredInfo = { id: string; name: string; type: string; parentId: string | undefined; boardId: string };

export type ComponentInfo = {
  kinds: ReadonlyMap<string, ComponentKind>;
  masters: readonly MasterInfo[];
  /** id master → info. */
  masterById: ReadonlyMap<string, MasterInfo>;
  /** id instance tersimpan → node instance tersimpan (componentId, overrides, …). */
  instances: ReadonlyMap<string, Raw>;
  /** All stored nodes (including slot content) → info. */
  stored: ReadonlyMap<string, StoredInfo>;
  /** id board breakpoint tersimpan → node board-nya (metadata `breakpoint`). */
  breakpoints: ReadonlyMap<string, Raw>;
};

/** Composite address (`I/…`, AD-12): expanded instance content, not a stored node. */
export const isComposite = (address: string): boolean => address.includes('/');
/** Outermost stored instance of an address (first segment). */
export const instanceRootOf = (address: string): string => address.split('/')[0]!;

/**
 * Escape with instance content selected (design dQRib "Esc to exit instance"): every composite address goes up to its
 * outermost instance, other nodes stay, without duplicates. No composite address → undefined (plain Escape: clear the selection).
 */
export function exitInstanceSelection(selection: readonly string[]): string[] | undefined {
  if (!selection.some(isComposite)) return undefined;
  return [...new Set(selection.map((id) => (isComposite(id) ? instanceRootOf(id) : id)))];
}

/** Walk the stored document, including instance slot content. */
export function componentInfo(doc: LakarDocument): ComponentInfo {
  const kinds = new Map<string, ComponentKind>();
  const masters: MasterInfo[] = [];
  const masterById = new Map<string, MasterInfo>();
  const instances = new Map<string, Raw>();
  const breakpoints = new Map<string, Raw>();
  const stored = new Map<string, StoredInfo>();
  doc.pages.forEach((page, pageIndex) => {
    for (const board of page.children as unknown as Raw[]) {
      if (board.breakpoint !== undefined) breakpoints.set(board.id, board);
      const walk = (n: Raw, parentId: string | undefined) => {
        stored.set(n.id, { id: n.id, name: n.name, type: n.type, parentId, boardId: board.id });
        if (n.type === 'instance') {
          kinds.set(n.id, 'instance');
          instances.set(n.id, n);
          const slots = (n.slots ?? {}) as Record<string, Raw[]>;
          for (const [name, list] of Object.entries(slots)) for (const c of list ?? []) walk(c, slotParent(n, name));
        } else if (n.component !== undefined && n.type !== 'board') {
          kinds.set(n.id, 'master');
          const m: MasterInfo = { id: n.id, name: n.name, type: n.type, boardId: board.id, boardName: board.name, pageIndex, instances: [] };
          masters.push(m);
          masterById.set(n.id, m);
        }
        for (const c of (n.children ?? []) as Raw[]) walk(c, n.id);
      };
      walk(board, undefined);
    }
  });
  // Slot mapping needs the master; a master can appear after its instance (document order), so it is remapped here.
  for (const [id, s] of stored) {
    const p = s.parentId;
    if (p?.startsWith('?slot:')) {
      const [, inst, name] = p.split(':');
      const master = masterNode(doc, instances.get(inst!)?.componentId as string | undefined);
      const slot = ((master?.component as { slots?: { name: string; nodeId: string }[] } | undefined)?.slots ?? []).find((x) => x.name === name);
      stored.set(id, { ...s, parentId: slot ? `${inst}/${slot.nodeId}` : inst });
    }
  }
  for (const inst of instances.values()) masterById.get(inst.componentId as string)?.instances.push(inst.id);
  return { kinds, masters, masterById, instances, breakpoints, stored };
}
const slotParent = (inst: Raw, name: string) => `?slot:${inst.id}:${name}`;
function masterNode(doc: LakarDocument, id: string | undefined): Raw | undefined {
  if (!id) return undefined;
  let hit: Raw | undefined;
  const walk = (n: Raw) => {
    if (hit) return;
    if (n.id === id) hit = n;
    for (const c of (n.children ?? []) as Raw[]) walk(c);
  };
  for (const p of doc.pages) for (const b of p.children as unknown as Raw[]) walk(b);
  return hit;
}

/**
 * Stored node inside instance slot content (directly or deeper): POST /inspect (old route, AD-4) only
 * walks children, so the viewer skips it like a composite address (story 5).
 */
export function inSlotContent(info: ComponentInfo, id: string): boolean {
  for (let p = info.stored.get(id)?.parentId; p; p = info.stored.get(p)?.parentId) {
    if (isComposite(p) || info.kinds.get(p) === 'instance') return true;
  }
  return false;
}

/** Override key for an address: instance root = `componentId`, composite = the rest of the address after the outermost instance. */
export function overrideKey(address: string, componentId: string): string {
  const i = address.indexOf('/');
  return i < 0 ? componentId : address.slice(i + 1);
}

/** Override entry of the address owner (outermost instance or breakpoint board); undefined for ordinary nodes. */
export function overrideEntry(info: ComponentInfo, address: string): Record<string, unknown> | undefined {
  const root = instanceRootOf(address);
  const bp = info.breakpoints.get(root);
  if (bp && address !== root) {
    const meta = (bp.breakpoint ?? {}) as { overrides?: Record<string, Record<string, unknown>> };
    return meta.overrides?.[address.slice(root.length + 1)] ?? {};
  }
  const inst = info.instances.get(root);
  if (!inst) return undefined;
  const overrides = (inst.overrides ?? {}) as Record<string, Record<string, unknown>>;
  return overrides[overrideKey(address, inst.componentId as string)] ?? {};
}

/** Effective node of an instance/instance content/breakpoint (token refs intact); undefined when the address does not exist/expansion fails. */
export function effectiveNode(doc: LakarDocument, address: string): Raw | undefined {
  try {
    return expandedDocumentNodeAt(doc, address)?.node as unknown as Raw | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Design panel target source for an instance root or instance content (composite address): `stored` = effective node (edits
 * become overrides in core), `overrides` = override entry of the outermost instance. Undefined for ordinary stored nodes
 * (the caller uses the stored node) or an unknown address.
 */
export function componentTarget(doc: LakarDocument, info: ComponentInfo, address: string): { stored: Raw; overrides: Record<string, unknown> | undefined } | undefined {
  const breakpointVirtual = isComposite(address) && info.breakpoints.has(instanceRootOf(address));
  if (!breakpointVirtual && !isComposite(address) && info.kinds.get(address) !== 'instance') return undefined;
  const stored = effectiveNode(doc, address);
  return stored ? { stored, overrides: overrideEntry(info, address) } : undefined;
}

/** Properties per Design panel group (override marker). `align` belongs to both Auto layout (frame) and Typography (text). */
export const GROUP_PROPS: Readonly<Record<Group, readonly string[]>> = {
  position: ['x', 'y', 'position', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'rotation', 'gridColumn', 'gridRow'],
  autoLayout: ['layout', 'gap', 'padding', 'align', 'justify', 'gridTemplateColumns', 'gridTemplateRows', 'columnGap', 'rowGap', 'wrap', 'clip', 'scrollY'],
  typography: ['content', 'family', 'weight', 'style', 'size', 'lineHeight', 'letterSpacing', 'align', 'wrap', 'numeric', 'color', 'runs', 'textStroke', 'wrapStyle', 'maxLines', 'indent', 'fallback', 'features', 'variations'],
  icon: ['lib', 'icon', 'version', 'size', 'color', 'strokeWidth', 'filled'],
  appearance: ['radius', 'opacity', 'blend'],
  fill: ['fills', 'fillRule'],
  stroke: ['stroke', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeMiterlimit', 'svg'],
  effects: ['blur', 'backdropBlur', 'shadows', 'filters', 'backdropFilters', 'mask', 'clipPath', 'transform'],
};

/** A target carrying an override entry (instance/composite DesignTarget). */
export type OverrideTarget = { id: string; overrides?: Readonly<Record<string, unknown>> | undefined };

/** Group properties overridden on one of the targets (in GROUP_PROPS order). */
export function groupOverrides(targets: readonly OverrideTarget[], group: Group): string[] {
  const keys = GROUP_PROPS[group];
  return keys.filter((k) => targets.some((t) => t.overrides !== undefined && Object.hasOwn(t.overrides, k)));
}

/** Group reset: one `resetOverride(address, props)` per target that has an override in that group. */
export function resetGroupOps(targets: readonly OverrideTarget[], group: Group): DocOp[] {
  const keys = GROUP_PROPS[group];
  return targets.flatMap((t) => {
    const props = keys.filter((k) => t.overrides !== undefined && Object.hasOwn(t.overrides, k));
    return props.length ? [{ op: 'resetOverride', id: t.id, props } satisfies DocOp] : [];
  });
}

/** Marker label: "Text overridden" when the only property is `content`, otherwise "Overridden". */
export const markerLabel = (props: readonly string[]): string => (props.length === 1 && props[0] === 'content' ? 'Text overridden' : 'Overridden');

const PROP_LABEL: Record<string, string> = { fills: 'fill', content: 'text', shadows: 'shadow', backdropBlur: 'backdrop blur', lineHeight: 'line height', letterSpacing: 'letter spacing', family: 'font', weight: 'weight', runs: 'text styles', backdropFilters: 'background filters', clipPath: 'clip shape', maxLines: 'max lines', indent: 'first line indent', fallback: 'system letters', wrapStyle: 'line balance', textStroke: 'text outline' };
const propLabel = (p: string) => PROP_LABEL[p] ?? p.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Instance override summary (design "2 overrides · Fill, Title text"): number of key×property pairs; root →
 * "Fill", other nodes → "<node name> <property>". `nameOf(key)` = master node name at the key (undefined = orphan).
 */
export function overrideSummary(instance: Raw, nameOf: (key: string) => string | undefined): { count: number; text: string } {
  const overrides = (instance.overrides ?? {}) as Record<string, Record<string, unknown>>;
  const parts: string[] = [];
  let count = 0;
  for (const [key, entry] of Object.entries(overrides)) {
    for (const p of Object.keys(entry ?? {})) {
      count++;
      if (key === instance.componentId) parts.push(cap(propLabel(p)));
      else parts.push(`${nameOf(key) ?? 'Missing layer'} ${propLabel(p)}`);
    }
  }
  const text = count === 0 ? 'No overrides' : `${count} override${count === 1 ? '' : 's'} · ${parts.join(', ')}`;
  return { count, text };
}

/** Reset all: buang seluruh peta override instance (invers core memulihkannya utuh). */
export const resetAllOps = (instanceId: string): DocOp[] => [{ op: 'update', id: instanceId, patch: { overrides: null } }];

/** `N instance(s)` for Assets meta and the master header. */
export const instancesText = (n: number): string => `${n} instance${n === 1 ? '' : 's'}`;

/** New instance node for an `add` op. */
export function instanceNode(master: { id: string; name: string }, at?: Point): Record<string, unknown> {
  return { type: 'instance', name: master.name, componentId: master.id, ...(at ? { position: 'absolute', x: Math.round(at.x) + 0, y: Math.round(at.y) + 0 } : {}) };
}

export type InsertTargetResult = { parentId: string; at?: Point } | { error: string };

/** Container `parentId` is the same as the master or its stored descendant (component cycle). */
function insideMaster(info: ComponentInfo, parentId: string, masterId: string): boolean {
  for (let p: string | undefined = parentId; p; ) {
    const id: string = isComposite(p) ? instanceRootOf(p) : p;
    if (id === masterId) return true;
    p = info.stored.get(id)?.parentId;
  }
  return false;
}
const CYCLE = "A component can't contain an instance of itself";

/**
 * Target of the Assets `+` button: a primary stored board/frame → that node; other nodes → their stored parent; composite
 * address → the outermost instance's parent; no selection → the page's first board (`firstBoard`).
 */
export function instanceTarget(info: ComponentInfo, masterId: string, primary: string | undefined, firstBoard: string | undefined): InsertTargetResult {
  let parentId: string | undefined;
  if (primary) {
    const id = isComposite(primary) ? instanceRootOf(primary) : primary;
    const s = info.stored.get(id);
    if (s) parentId = !isComposite(primary) && (s.type === 'board' || s.type === 'frame') ? s.id : s.parentId;
  }
  // Selection = the master itself or its content (e.g. after clicking an Assets card): insert next to the master, not inside.
  if (parentId && insideMaster(info, parentId, masterId)) parentId = info.stored.get(masterId)?.parentId;
  parentId ??= firstBoard;
  if (!parentId) return { error: 'Add a board first, then insert the component' };
  if (insideMaster(info, parentId, masterId)) return { error: CYCLE };
  return { parentId };
}

/**
 * Drop target of an Assets card at page point `p`: the deepest stored container (board/frame, not instance/instance content)
 * under the cursor. Parent frame `none` → absolute position relative to the parent box.
 */
export function dropTarget(info: ComponentInfo, masterId: string, scene: readonly GeoNode[], p: Point): InsertTargetResult {
  let found: GeoNode | undefined;
  let list: readonly GeoNode[] = scene;
  for (;;) {
    let hit: GeoNode | undefined;
    for (let i = list.length - 1; i >= 0; i--) if (containsPoint(list[i]!.box, p)) {
      hit = list[i];
      break;
    }
    if (!hit || isComposite(hit.id) || hit.component === 'instance') break;
    if (hit.type === 'board' || hit.type === 'frame') found = hit;
    list = hit.children;
  }
  if (!found) return { error: 'Drop the component onto a board' };
  if (insideMaster(info, found.id, masterId)) return { error: CYCLE };
  if (found.type === 'frame' && (found.layout === 'none' || found.layout === undefined)) return { parentId: found.id, at: { x: p.x - found.box.x, y: p.y - found.box.y } };
  return { parentId: found.id };
}
