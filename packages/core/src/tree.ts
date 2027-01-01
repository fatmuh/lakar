// Document tree navigation (page → board → node, instance slot content included, AD-12). No IO.
import type { AnyNode, BoardNode, ChildNode, FrameNode, InstanceNode, LakarDocument as Doc, Page } from '@lakar/schema';

export type Container = BoardNode | FrameNode;

/** The node is in the content of slot `name` of `instance`. `address` = `<instanceId>/<masterSlotFrame>` (undefined for an orphan slot). */
export type SlotPlace = { instance: InstanceNode; name: string; address: string | undefined };

/** Node location: direct container (`siblings` = children array of page/board/frame or slot content), index, ancestors. */
export type Location = {
  node: AnyNode;
  page: Page;
  /**
   * `null` = the node is a board (page child), or orphan slot content. For slot content: the slot frame in the master
   * (effective layout container), not the storage container; use `parentAddress` for the container address.
   */
  parent: Container | null;
  siblings: AnyNode[];
  index: number;
  /** Stored ancestors from the board to the direct container (the slot owner instance included), without the node itself. */
  ancestors: AnyNode[];
  /** Set when the node is in the slot content of an instance. */
  slot?: SlotPlace;
};

export const isContainer = (n: AnyNode): n is Container => n.type === 'board' || n.type === 'frame';

/** Slot content list of an instance (in key order). */
const slotLists = (n: AnyNode): [string, ChildNode[]][] => (n.type === 'instance' ? Object.entries(n.slots ?? {}) : []);

/** Master (stored node with `component`) with id `id`, or undefined. A master is never inside slot content. */
export function findMaster(doc: Doc, id: string): ChildNode | undefined {
  const loc = locate(doc, id, false);
  return loc && loc.node.type !== 'board' && loc.node.type !== 'instance' && loc.node.component !== undefined ? (loc.node as ChildNode) : undefined;
}

/** Slot frame `name` in the instance's master, with the slot address. */
function slotPlace(doc: Doc, instance: InstanceNode, name: string): { place: SlotPlace; frame: FrameNode | null } {
  const master = findMaster(doc, instance.componentId);
  const def = master && 'component' in master ? master.component?.slots.find((s) => s.name === name) : undefined;
  const frameLoc = def ? locate(doc, def.nodeId, false) : undefined;
  const frame = frameLoc && frameLoc.node.type === 'frame' ? frameLoc.node : null;
  return { place: { instance, name, address: def ? `${instance.id}/${def.nodeId}` : undefined }, frame };
}

/** Finds stored node `id` (slot content included). `resolveSlot` false = without looking up the slot frame in the master (internal). */
export function locate(doc: Doc, id: string, resolveSlot = true): Location | undefined {
  const walk = (page: Page, list: AnyNode[], parent: Container | null, ancestors: AnyNode[]): Location | undefined => {
    for (let i = 0; i < list.length; i++) {
      const n = list[i]!;
      if (n.id === id) return { node: n, page, parent, siblings: list, index: i, ancestors };
      if (n.type === 'frame' || n.type === 'board') {
        const hit = walk(page, n.children, n, [...ancestors, n]);
        if (hit) return hit;
      }
      for (const [name, content] of slotLists(n)) {
        const hit = walk(page, content, null, [...ancestors, n]);
        if (hit) {
          // Slot content directly owned by this instance (deeper slots are marked at their own level).
          if (hit.siblings === content) hit.slot = { instance: n as InstanceNode, name, address: undefined };
          return hit;
        }
      }
    }
    return undefined;
  };
  for (const page of doc.pages) {
    const hit = walk(page, page.children, null, []);
    if (hit) {
      if (hit.slot && resolveSlot) {
        const { place, frame } = slotPlace(doc, hit.slot.instance, hit.slot.name);
        hit.slot = place;
        hit.parent = frame;
      }
      return hit;
    }
  }
  return undefined;
}

/** Container address of a location for `move`/`insert` ops: board/frame ID, slot address, or `null` (board on a page). */
export function parentAddress(loc: Location): string | null {
  if (loc.slot) return loc.slot.address ?? null;
  return loc.parent ? loc.parent.id : null;
}

/** Map ID → {node, name path from board to node} for the whole document, slot content included. */
export function indexNodes(doc: Doc): Map<string, { node: AnyNode; path: string[] }> {
  const out = new Map<string, { node: AnyNode; path: string[] }>();
  const walk = (n: AnyNode, prefix: string[]) => {
    const path = [...prefix, n.name];
    out.set(n.id, { node: n, path });
    if ('children' in n) for (const c of n.children) walk(c, path);
    for (const [, content] of slotLists(n)) for (const c of content) walk(c, path);
  };
  for (const p of doc.pages) for (const b of p.children) walk(b, []);
  return out;
}

/** All nodes in a subtree (pre-order, root and instance slot content included). */
export function subtree(n: AnyNode): AnyNode[] {
  const out: AnyNode[] = [n];
  if ('children' in n) for (const c of n.children) out.push(...subtree(c));
  for (const [, content] of slotLists(n)) for (const c of content) out.push(...subtree(c));
  return out;
}
