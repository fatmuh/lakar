// Operation transaction (AD-4): add | update | replace | move | duplicate | remove | insert | setTokens | setTokenModes |
// renameToken | setComponent | resetOverride | detach on a copy-on-write copy. Components (AD-12): update on a composite
// address becomes an override of the outermost instance; parent `I/<frameSlot>` fills a slot; a lost master detaches
// its instances in the same op. Each op is atomic: all validation finishes before the working copy changes,
// so a failed op caught by a snippet leaves no trace. Each successful op records its inverse op (AD-8);
// commit returns the list of inverses which, applied as a new transaction, restores the document content. No IO.
import {
  CommentThread,
  ComponentDef,
  KEYFRAMES_MAX,
  KeyframeName,
  KeyframesDef,
  CONSTRAINTS_HINT,
  Flow,
  ID_PATTERN,
  Interaction,
  INSTANCE_KEYS,
  LakarError,
  NodeInput,
  OVERRIDABLE_PROPS,
  CODE_PROTOTYPES_MAX,
  CUSTOM_ICONS_MAX,
  DOCUMENT_FONTS_MAX,
  DocumentFonts,
  type DocumentFont,
  CodePrototype,
  CustomIcon,
  CustomIconName,
  Page,
  RESET_OVERRIDE_SCOPES,
  TokenDef,
  TokenModes,
  TokenName,
  TokenValue,
  XY_HINT,
  breakpointBoards,
  expandInstanceAt,
  expandedDocumentNodeAt,
  expandedNodeAt,
  findCustomIconUses,
  findKeyframeUses,
  isTokenValueOf,
  renameKeyframeRefs,
  resolveDocument,
  suggestTokens,
  zodToLakarError,
  type AnyNode,
  BoardNode,
  ChildNode,
  type DocOp,
  type CreatedEntry,
  type HistoryEntry,
  type InstanceNode,
  type LakarDocument as Doc,
  type PageChild,
  pageRootIssues,
  type ResetOverrideScope,
  type TokenDef as TokenDefT,
} from '@lakar/schema';
import { carryOverridesForVariant, detachedNode, instancesOf, isComposite, mastersIn, overrideSubtreeResetKeys, pruneSlots, remapAfterDetach, remapComponentIds, slotList, slotTarget } from './components.js';
import { remapIdsDeep } from './copy.js';
import { host } from './host.js';
import { isPlainObject } from './object.js';
import { IdAllocator, collectIds, type RandomSource } from './ids.js';
import { inferTokens, tokenTypeOfValue } from './tokens-infer.js';
import { indexNodes, isContainer, locate, parentAddress, subtree, type Container, type Location } from './tree.js';

export type OpKind =
  | 'add'
  | 'update'
  | 'replace'
  | 'move'
  | 'duplicate'
  | 'remove'
  | 'insert'
  | 'setTokens'
  | 'setTokenModes'
  | 'setFlows'
  | 'setInteractions'
  | 'renameToken'
  | 'setKeyframes'
  | 'setIcons'
  | 'setFonts'
  | 'renameKeyframe'
  | 'setComponent'
  | 'resetOverride'
  | 'detach'
  | 'setComments'
  | 'insertPage'
  | 'removePage'
  | 'renamePage'
  | 'setPageBackground'
  | 'movePage'
  | 'addCodePrototype'
  | 'updateCodePrototype'
  | 'removeCodePrototype';

/**
 * Commit result. `entry === null` means no op succeeded: no new revision, `doc` is
 * the original document (same rev), and the caller writes no file or history. `inverse` (AD-8) = ops which, committed
 * as a new transaction on `doc`, restore `pages`/`tokens`/`tokenModes` as they were before this commit
 * (same node IDs); empty when no op had an effect.
 */
/** Patch of a successful `update` op (`undefined` values are not recorded); used by post-commit feedback. */
export type RecordedUpdate = { id: string; patch: Record<string, unknown> };

export type CommitResult = { doc: Doc; entry: HistoryEntry | null; created: CreatedEntry[]; inverse: DocOp[]; updates: RecordedUpdate[] };

export interface Transaction {
  /**
   * Adds a node. `parentId` null = first page (boards only); `parentId` = page ID → a board on that
   * page (used by the viewer for the active page). Returns the new ID synchronously.
   */
  add(parentId: string | null, node: unknown): string;
  /** Shallow merge of properties; `null` removes an optional key. Must not change `type`/`id`/`children`. */
  update(id: string, patch: unknown): void;
  /** Replaces all properties (type may change); ID, position, and children (when the new type is a container) stay. */
  replace(id: string, node: unknown): void;
  /** Moves to board/frame `parentId` at `index` (default: end). `null` = page (boards only, reorder). */
  move(id: string, parentId: string | null, index?: number): void;
  /** Copies a subtree with new IDs, inserted right after the source; `patch` is merged into the copy root. */
  duplicate(id: string, patch?: unknown): string;
  /** Removes a node with its subtree. */
  remove(id: string): void;
  /**
   * Inserts a whole stored node (with `id` and `children`) keeping its IDs: `parentId` = page ID (board),
   * board/frame (child node), or `null` = first page; `index` default end. Used as the inverse of `remove` (AD-8).
   * An ID already in the document (or duplicated in the subtree) → CONFLICT. Returns the root ID.
   */
  insert(parentId: string | null, node: unknown, index?: number): string;
  /**
   * Merges a token map into `doc.tokens` (AD-11). Values: `null` removes; a flat string/number replaces the `value` of an
   * existing token (`type`/`modes` stay) or creates a new token whose type is inferred at commit; an object
   * `{type, value, modes?}` replaces the token entirely.
   */
  setTokens(map: unknown): void;
  /** Replaces the document theme mode list (first element = default); `null` removes `tokenModes`. Consistency is checked at commit. */
  setTokenModes(modes: unknown): void;
  /**
   * Replaces the whole prototype flow list (v11): array `{id, name, startBoardId}` (unique id, startBoardId must be
   * an existing board) or `null` to remove `flows`. Not a per-flow patch: send the full list.
   */
  setFlows(flows: unknown): void;
  /** Replaces the interaction list of one node/board; `null` removes the key. A composite address becomes an instance override. */
  setInteractions(id: string, interactions: unknown): void;
  /**
   * Renames token `from` → `to`: the definition moves (key position stays) and every `{$token: from}` ref on all
   * pages follows. `from` missing → TOKEN_UNKNOWN; `to` exists → CONFLICT; `from === to` has no effect.
   */
  renameToken(from: unknown, to: unknown): void;
  /**
   * Patches the document keyframes table (v17): `null` removes; an object replaces/adds. The whole map is validated
   * first; removing a definition still referenced by any animations → CONFLICT.
   */
  setKeyframes(map: unknown): void;
  /** Adds/replaces (`{name: CustomIcon}`) or removes (`null`) document icons; an icon in use cannot be removed. */
  setIcons(map: unknown): void;
  /** Adds/replaces (`{family: DocumentFont}`) or removes (`null`) document fonts (v26). */
  setFonts(map: unknown): void;
  /** Renames keyframes `from` → `to` with all `keyframesRef` in nodes/slots/overrides, atomically. */
  renameKeyframe(from: unknown, to: unknown): void;
  /**
   * Makes a child node a master (`component` = `{props, slots}`) or drops master status (`null`): instances of that
   * master are detached in the same op. Binds/slots must point at nodes inside the master (slot: a descendant frame).
   */
  setComponent(id: string, component: unknown): void;
  /** Removes the override at `address`; `props` = only those properties, `scope` = self/subtree/owner. */
  resetOverride(address: string, props?: unknown, scope?: unknown): void;
  /** Replaces an instance with a regular node with new IDs; `null` when its root is hidden by its own prop (instance removed). */
  detach(id: string): string | null;
  /** Replaces the whole document comment list; `null` removes the `comments` field. Each entry is validated as `CommentThread`. */
  setComments(comments: unknown): void;
  /**
   * Inserts a whole stored page (`{id, name, children}`) at `index` (default: end). The page ID and all
   * node IDs inside it must be unused → CONFLICT. Used by the `insertPage` op (sync client) and the inverse of `removePage`.
   */
  insertPage(page: unknown, index?: number): string;
  /** Removes page `id` with all its boards; the last page cannot be removed. Inverse: `insertPage`. */
  removePage(id: string): void;
  /** Renames page `id`; the name must be a non-empty string. Inverse: renamePage to the old name. */
  renamePage(id: unknown, name: unknown): void;
  /** Canvas background color of page `id` (hex; `null` removes). Inverse: setPageBackground to the old value. */
  setPageBackground(id: unknown, background: unknown): void;
  /** Moves page `id` to position `index` (0..count-1); other pages shift. Inverse: movePage to the old index. */
  movePage(id: unknown, index: unknown): void;
  /** Adds a whole code prototype (v21); the ID in the payload must be unused, `pageId` must exist. Inverse: remove. */
  addCodePrototype(prototype: unknown): string;
  /** Patches code prototype `id`; `id`/`pageId` cannot change. Inverse: the old values of the changed keys. */
  updateCodePrototype(id: unknown, patch: unknown): void;
  /** Removes code prototype `id`. Inverse: `addCodePrototype`. */
  removeCodePrototype(id: unknown): void;
  /**
   * Live working copy (sees the successful ops of this transaction). Read-only by contract:
   * the caller must not mutate it. Throws when the transaction is closed.
   */
  view(): Doc;
  commit(description: string): CommitResult;
  rollback(): void;
  readonly open: boolean;
}

export type TransactionOptions = { sessionId: string; random?: RandomSource; now?: () => Date };

const ADDRESS_HINT = 'address nodes only by the 8 character ID from add()/duplicate() or created[].id; names and paths are not accepted';
const FORBIDDEN_PATCH_KEYS: Record<string, string> = {
  type: 'to change the type use replace(id, {type, name, ...})',
  id: 'the ID cannot change; create a new node with add() or duplicate()',
  children: 'children are changed with add/move/remove, not with a patch',
};

const CONTENT_HINT =
  'instance content is changed with update(address, patch) (becomes an override) or resetOverride(address); to change its structure edit the master or detach(instanceId); slots are filled with parent "<instanceId>/<frameSlot>"';

const BREAKPOINT_CONTENT_HINT =
  'Breakpoint layers come from the base board. Add, move, or remove layers on the base board; on a breakpoint only style, text, size, and visibility can be changed as overrides. Use resetOverride to inherit again.';

/** Breakpoint board that owns a composite address (`<breakpointBoard>/<baseLayer>`), if any. */
function breakpointRoot(doc: Doc, address: unknown): BoardNode | undefined {
  if (typeof address !== 'string' || !address.includes('/')) return undefined;
  const loc = locate(doc, address.split('/')[0]!);
  return loc?.node.type === 'board' && loc.node.breakpoint !== undefined ? loc.node : undefined;
}

function refuseBreakpointStructure(op: string): never {
  throw new LakarError('SCHEMA_INVALID', `${op}: the layer structure of a breakpoint cannot be changed directly`, { hint: BREAKPOINT_CONTENT_HINT });
}

function requireId(op: OpKind, what: string, v: unknown): string {
  if (isComposite(v)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} ${v} is an address inside an instance; ${op} only accepts stored node IDs`, { hint: CONTENT_HINT });
  }
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} must be an 8 character ID [A-Za-z0-9], not ${JSON.stringify(v) ?? 'undefined'}`, { hint: ADDRESS_HINT });
  }
  return v;
}

function mustLocate(doc: Doc, op: OpKind, id: string, what = 'node'): Location {
  const loc = locate(doc, id);
  if (!loc) {
    throw new LakarError('NOT_FOUND', `${op}: ${what} ${id} does not exist`, {
      hint: 'use the ID returned by add()/duplicate() or created[].id; a removed node cannot be used again',
    });
  }
  return loc;
}

/** Node properties without `id`/`children` (the `NodeInput` input shape). */
function propsOf(n: AnyNode): Record<string, unknown> {
  const { id: _id, ...rest } = n as AnyNode & { children?: unknown };
  delete (rest as { children?: unknown }).children;
  return rest;
}

/** Structural equality of JSON values (object key order is ignored). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
}

/**
 * `update` patch that turns the properties of `after` back into `before`: only differing keys, the old value or
 * `null` (the key did not exist). Empty → `undefined`.
 */
const numOr = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

type Dims = { x?: number; y?: number; width?: number; height?: number };

/**
 * Propagates `constraints` (v14) one level, then recursively into children that also change size (stretch/scale).
 * `kids` = node children AFTER the patch (mutated in place); `dw`/`dh` = parent size delta;
 * `oldW`/`oldH` = parent size BEFORE (for 'scale'). Per-child inverses are pushed to `inv` (order: parent
 * first, then child: undo replay normalizes the parent before restoring child positions).
 */
function cascadeConstraints(kids: readonly AnyNode[], dw: number, dh: number, oldW: number | undefined, oldH: number | undefined, inv: DocOp[]): void {
  for (const c of kids) {
    const b = c as AnyNode & Dims & { children?: AnyNode[]; position?: unknown; constraints?: { h?: string; v?: string } };
    const con = b.constraints;
    if (!con || b.position !== 'absolute') continue;
    const old: Dims = { x: b.x, y: b.y, width: b.width, height: b.height };
    const patch: Record<string, number> = {};
    if (con.h === 'end' && b.x !== undefined) patch.x = b.x + dw;
    else if (con.h === 'center' && b.x !== undefined) patch.x = b.x + dw / 2;
    else if (con.h === 'stretch' && b.width !== undefined) patch.width = b.width + dw;
    else if (con.h === 'scale' && oldW) {
      const k = (oldW + dw) / oldW;
      if (b.x !== undefined) patch.x = b.x * k;
      if (b.width !== undefined) patch.width = b.width * k;
    }
    if (con.v === 'end' && b.y !== undefined) patch.y = b.y + dh;
    else if (con.v === 'center' && b.y !== undefined) patch.y = b.y + dh / 2;
    else if (con.v === 'stretch' && b.height !== undefined) patch.height = b.height + dh;
    else if (con.v === 'scale' && oldH) {
      const k = (oldH + dh) / oldH;
      if (b.y !== undefined) patch.y = b.y * k;
      if (b.height !== undefined) patch.height = b.height * k;
    }
    if (!Object.keys(patch).length) continue;
    Object.assign(b, patch);
    const back: Record<string, number | undefined> = {};
    for (const k of Object.keys(patch)) back[k] = (old as Record<string, number | undefined>)[k];
    inv.push({ op: 'update', id: b.id, patch: back });
    const nw = numOr(b.width);
    const nh = numOr(b.height);
    const dw2 = nw !== undefined && old.width !== undefined ? nw - old.width : 0;
    const dh2 = nh !== undefined && old.height !== undefined ? nh - old.height : 0;
    if ((dw2 || dh2) && b.children?.length) cascadeConstraints(b.children, dw2, dh2, old.width, old.height, inv);
  }
}

/** `update` patch that turns the properties of `after` back into `before`: only differing keys, the old value or
 * `null` (the key did not exist). Empty → `undefined`.
 */
function revertPatch(before: AnyNode, after: AnyNode): Record<string, unknown> | undefined {
  const b = propsOf(before);
  const a = propsOf(after);
  const patch: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (sameValue(b[key], a[key])) continue;
    patch[key] = Object.hasOwn(b, key) ? host.structuredClone(b[key]) : null;
  }
  return Object.keys(patch).length ? patch : undefined;
}

function parseInput(op: OpKind, raw: unknown): NodeInput {
  const parsed = NodeInput.safeParse(raw);
  if (!parsed.success) throw zodToLakarError(parsed.error, op);
  return parsed.data;
}

/** `update` rules (also used by `duplicate`): shallow merge + node type schema validation. */
function mergePatch(op: OpKind, node: AnyNode, patch: unknown): NodeInput {
  if (!isPlainObject(patch)) {
    throw new LakarError('SCHEMA_INVALID', `${op}: patch must be a property object, not ${Array.isArray(patch) ? 'array' : JSON.stringify(patch) ?? 'undefined'}`, {
      hint: `example: ${op}(id, {gap: 12, padding: null}); null removes an optional property`,
    });
  }
  for (const key of Object.keys(patch)) {
    if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key)) {
      throw new LakarError('SCHEMA_INVALID', `${op}: property ${key} cannot be changed with a patch`, { hint: FORBIDDEN_PATCH_KEYS[key]! });
    }
  }
  const merged = propsOf(node);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  // Rich text (v15): a patch that changes `content` without `runs` removes the styled ranges, because old offsets no
  // longer point at the same characters (clear and safe; an agent that keeps styles sends `runs` in the same patch).
  if (merged.type === 'text' && Object.hasOwn(patch, 'content') && !Object.hasOwn(patch, 'runs')) delete merged.runs;
  const parsed = NodeInput.safeParse(merged);
  if (!parsed.success) {
    const e = zodToLakarError(parsed.error, `${op} ${node.type} ${node.id}`);
    // x/y/constraints on a flow node already carry a specific hint; otherwise add how to remove or change the type.
    const hint = e.hint === XY_HINT || e.hint === CONSTRAINTS_HINT ? e.hint : `${e.hint}; null removes an optional property (required properties cannot be removed); to change the type → replace`;
    throw new LakarError('SCHEMA_INVALID', e.message, { hint });
  }
  return parsed.data;
}

/**
 * Children of a `layout:'none'` frame are always absolute: a plain input/patch without a `position` key that carries x or y
 * gets an explicit `position:'absolute'` (stored documents stay valid against the per-node schema). Flow parents
 * (row/column) and boards are not normalized: x/y without position there stays SCHEMA_INVALID + XY_HINT.
 */
function implicitAbsolute(parent: AnyNode | null | undefined, raw: unknown): unknown {
  if (!parent || parent.type !== 'frame' || (parent.layout ?? 'none') !== 'none') return raw;
  if (!isPlainObject(raw) || Object.hasOwn(raw, 'position') || raw.type === 'board') return raw;
  const has = (v: unknown) => v !== undefined && v !== null;
  return has(raw.x) || has(raw.y) ? { ...raw, position: 'absolute' } : raw;
}

/**
 * Free nodes (v20, non-board page children) are always absolute: a plain input without a `position` key gets an
 * explicit `position:'absolute'`, like children of a `layout:'none'` frame. x/y are still required (`pageRootIssues` rule).
 */
function implicitPageAbsolute(raw: unknown): unknown {
  if (!isPlainObject(raw) || Object.hasOwn(raw, 'position') || raw.type === 'board') return raw;
  return { ...raw, position: 'absolute' };
}

/** Free node rule (v20) applied right at the op, so the error points at that op (not at final document validation). */
function assertPageRoot(opName: string, node: Record<string, unknown>): void {
  const issues = pageRootIssues(node);
  if (!issues.length) return;
  throw new LakarError('SCHEMA_INVALID', `${opName}: ${issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, {
    hint: 'free node on a page: {type, position:"absolute", x, y, ...} with x/y page coordinates; or add it to a board: add(boardId, {...})',
  });
}

/** Origin address for the inverse `move`: free nodes (v20) go back to their page by page ID, others use `parentAddress`. */
function rootAddress(loc: Location): string | null {
  return !loc.slot && !loc.parent && loc.node.type !== 'board' ? loc.page.id : parentAddress(loc);
}

/** Builds a stored node from validated input; children only for containers. */
function buildNode(input: NodeInput, id: string, children: ChildNode[] | undefined): AnyNode {
  if (input.type === 'board' || input.type === 'frame') return { ...input, id, children: children ?? [] } as AnyNode;
  return { ...input, id } as AnyNode;
}

/**
 * Op that restores a node at location `loc` after it was taken out (inverse of remove/detach). Orphan slot content
 * (the slot name no longer exists on the master) has no address: it is restored with the whole instance `slots` map.
 */
function reinsertOp(loc: Location): DocOp {
  const node = host.structuredClone(loc.node) as unknown as Record<string, unknown>;
  if (loc.slot) {
    if (loc.slot.address) return { op: 'insert', parentId: loc.slot.address, node, index: loc.index };
    return { op: 'update', id: loc.slot.instance.id, patch: { slots: host.structuredClone(loc.slot.instance.slots) } };
  }
  return { op: 'insert', parentId: loc.parent ? loc.parent.id : loc.page.id, node, index: loc.index };
}

const COMPONENT_HINT =
  "setComponent(id, {props:[{name:'title', type:'text', default:'Title', binds:[{nodeId, prop:'content'}]}], slots:[{name:'body', nodeId:<descendant frame>}]}); null drops master status (its instances are detached)";
const RESET_HINT = "resetOverride('<instanceId>/<masterNodeId>', ['content']) or resetOverride(instanceId) for the root override; without props = all properties of that key";
const OVERRIDE_HINT = 'override = node properties (e.g. content, fills, color); type/id/children/component cannot be overridden';

const TOKENS_HINT =
  'setTokens({"colors.text-primary": "#1A1A1A", "spacing.2": 8}) or typed {"colors.bg": {type:"color", value:"#FFFFFF", modes:{dark:"#000000"}}}; names: [a-z0-9-] segments separated by dots; flat values: a number or non-empty string; null removes a token';
const RENAME_HINT = "renameToken('colors.primary', 'colors.brand'): the old name must exist, the new name must be unused; names: [a-z0-9-] segments separated by dots";

function requireTokenName(what: string, v: unknown): string {
  if (typeof v !== 'string' || !TokenName.safeParse(v).success) {
    throw new LakarError('SCHEMA_INVALID', `renameToken: ${what} must be a token name ([a-z0-9-] segments separated by dots, max 64), not ${JSON.stringify(v) ?? 'undefined'}`, { hint: RENAME_HINT });
  }
  return v;
}

const KEYFRAMES_HINT =
  'setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}}]}, old:null}): name [a-z0-9-] (max 64), steps 1..100 with ascending offsets 0..1; null removes a definition';
const KEYFRAME_RENAME_HINT = "renameKeyframe('rise', 'enter'): the old name must exist, the new name must be unused; keyframes names match [a-z0-9-]";

function requireKeyframeName(op: OpKind, what: string, v: unknown): string {
  if (typeof v !== 'string' || !KeyframeName.safeParse(v).success) {
    throw new LakarError('SCHEMA_INVALID', `${op}: ${what} must be a keyframes name [a-z0-9-] (max 64), not ${JSON.stringify(v) ?? 'undefined'}`, { hint: op === 'renameKeyframe' ? KEYFRAME_RENAME_HINT : KEYFRAMES_HINT });
  }
  return v;
}

type KeyframePatchEntry = { name: string } & ({ kind: 'delete' } | { kind: 'def'; def: KeyframesDef });

/** Validates the whole keyframes patch before the table is touched; one bad entry → the whole op is refused. */
function parseKeyframePatch(map: unknown): KeyframePatchEntry[] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setKeyframes: the argument must be an object {name: definition|null}, not ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: KEYFRAMES_HINT });
  }
  const problems: string[] = [];
  const out: KeyframePatchEntry[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!KeyframeName.safeParse(name).success) problems.push(`invalid keyframes name: ${JSON.stringify(name)}`);
    if (value === null) out.push({ name, kind: 'delete' });
    else {
      const d = KeyframesDef.safeParse(value);
      if (d.success) out.push({ name, kind: 'def', def: d.data });
      else problems.push(zodToLakarError(d.error, name).message);
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setKeyframes: ${problems.join('; ')}`, { hint: KEYFRAMES_HINT });
  return out;
}

const ICONS_HINT = "setIcons({'logo-coffee': {viewBox:[0,0,24,24], paths:[{d:'M4 4h16v16H4z', fill:'currentColor'}]}, old: null}); null removes an icon";

/** Validates the whole icon patch before the document is touched; one bad entry → the whole op is refused. */
function parseIconPatch(map: unknown): [string, CustomIcon | null][] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setIcons: the argument must be an object {name: icon|null}, not ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: ICONS_HINT });
  }
  const problems: string[] = [];
  const out: [string, CustomIcon | null][] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!CustomIconName.safeParse(name).success) problems.push(`invalid icon name: ${JSON.stringify(name)}`);
    if (value === null) out.push([name, null]);
    else {
      const r = CustomIcon.safeParse(value);
      if (r.success) out.push([name, r.data]);
      else problems.push(zodToLakarError(r.error, name).message);
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setIcons: ${problems.join('; ')}`, { hint: ICONS_HINT });
  return out;
}

const FONTS_HINT = "setFonts({'Site Sans': {license:'check', faces:[{assetId:'<sha256>', format:'woff2', weight:400, style:'normal'}]}, Old: null}); null removes a font";

/** Validates the whole font patch; one bad entry → the whole op is refused. Names are matched ignoring case. */
function parseFontPatch(map: unknown): [string, DocumentFont | null][] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setFonts: the argument must be an object {family: font|null}, not ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: FONTS_HINT });
  }
  const problems: string[] = [];
  const out: [string, DocumentFont | null][] = [];
  for (const [name, value] of Object.entries(map)) {
    if (value === null) {
      out.push([name, null]);
      continue;
    }
    const r = DocumentFonts.safeParse({ [name]: value });
    if (r.success) out.push([Object.keys(r.data)[0]!, Object.values(r.data)[0]!]);
    else problems.push(zodToLakarError(r.error, name).message);
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setFonts: ${problems.join('; ')}`, { hint: FONTS_HINT });
  return out;
}

const keyframeUseLabel = (u: ReturnType<typeof findKeyframeUses>[number]): string => `${u.nodeId ?? 'node'} (${u.path.join('.')})`;

/** Replaces every `{$token: from}` ref inside a JSON value (in place); returns the number of refs replaced. */
function renameRefs(value: unknown, from: string, to: string): number {
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + renameRefs(v, from, to), 0);
  if (!isPlainObject(value)) return 0;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '$token') {
    if (value.$token !== from) return 0;
    value.$token = to;
    return 1;
  }
  let n = 0;
  for (const k of keys) n += renameRefs(value[k], from, to);
  return n;
}

const CODE_PROTOTYPE_HINT =
  'code prototype: {id, pageId, name, x, y, width, height, html | url, sourceId?}; html = one self-contained HTML document (CSS and JS inside), url = http(s) address of a running application';
const CODE_PROTOTYPE_PATCH_KEYS = ['name', 'x', 'y', 'width', 'height', 'html', 'url', 'sourceId'] as const;

/** Replaces the code prototype list; an empty list removes the key. */
function setCodePrototypes(w: Doc, list: CodePrototype[]): void {
  if (list.length) w.codePrototypes = list;
  else delete w.codePrototypes;
}

function codePrototypeAt(w: Doc, opName: OpKind, id: unknown): { list: CodePrototype[]; i: number } {
  const list = w.codePrototypes ?? [];
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) throw new LakarError('NOT_FOUND', `${opName}: prototype ${JSON.stringify(id) ?? 'undefined'} does not exist`, { hint: 'use an id from read_prototype without arguments' });
  return { list, i };
}

const TOKEN_MODES_HINT = 'setTokenModes(["light","dark"]): mode names [a-z0-9-] (max 32), at least one, no duplicates, first element = default; null removes tokenModes';
const FLOWS_HINT =
  'setFlows([{id:"Ab12Cd34", name:"Onboarding", startBoardId:"Ef56Gh78"}]): the full list (not a patch); unique 8 character ids, startBoardId must be an existing board ID; null removes flows';

/** One validated `setTokens` entry: remove, flat value, or full typed definition. */
type TokenPatchEntry = { name: string } & ({ kind: 'delete' } | { kind: 'flat'; value: string | number } | { kind: 'def'; def: TokenDefT });

/**
 * Validates the whole token map before anything changes; one bad entry → the whole map is refused. A flat value for
 * an existing token (that is not a new token of this transaction, `pending`) must be valid for that token's type.
 */
function parseTokenPatch(map: unknown, existing: Readonly<Record<string, TokenDefT>>, pending: ReadonlySet<string>): TokenPatchEntry[] {
  if (!isPlainObject(map)) {
    throw new LakarError('SCHEMA_INVALID', `setTokens: the argument must be an object {name: value}, not ${Array.isArray(map) ? 'array' : JSON.stringify(map) ?? 'undefined'}`, { hint: TOKENS_HINT });
  }
  const problems: string[] = [];
  const out: TokenPatchEntry[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!TokenName.safeParse(name).success) problems.push(`invalid token name: ${JSON.stringify(name)}`);
    if (value === null) out.push({ name, kind: 'delete' });
    else if (isPlainObject(value)) {
      const d = TokenDef.safeParse(value);
      if (d.success) out.push({ name, kind: 'def', def: d.data });
      else problems.push(zodToLakarError(d.error, name).message);
    } else {
      const v = TokenValue.safeParse(value);
      if (!v.success) {
        problems.push(`${name}: the value must be a number, a non-empty string, or {type, value, modes?}, not ${JSON.stringify(value) ?? 'undefined'}`);
        continue;
      }
      const old = Object.hasOwn(existing, name) && !pending.has(name) ? existing[name] : undefined;
      if (old && !isTokenValueOf(old.type, v.data)) problems.push(`${name}: value ${JSON.stringify(v.data)} is not valid for a token of type ${old.type}`);
      else out.push({ name, kind: 'flat', value: v.data });
    }
  }
  if (problems.length) throw new LakarError('SCHEMA_INVALID', `setTokens: ${problems.join('; ')}`, { hint: TOKENS_HINT });
  return out;
}

/**
 * CSS variable key of a token (copy of the @lakar/render `cssVarName` rule without the `--` prefix): dot → `-`, so
 * `a.b` and `a-b` are both `--a-b`. Core does not depend on render; the two rules must stay the same.
 */
export const tokenCssKey = (name: string): string => name.replace(/\./g, '-');

/**
 * Refuses a commit that CREATES a CSS variable collision (spec-collab-backlog-gaps): a token name not present in
 * `before` that maps to the same CSS variable as another token in `after` → CONFLICT. Old collisions already
 * in the document (made before this guard) do not fail other commits; old input stays valid (AD-4).
 */
export function assertNoCssVarCollision(before: Readonly<Record<string, unknown>> | undefined, after: Readonly<Record<string, unknown>> | undefined): void {
  if (!after) return;
  const byKey = new Map<string, string[]>();
  for (const name of Object.keys(after)) {
    const key = tokenCssKey(name);
    const group = byKey.get(key);
    if (group) group.push(name);
    else byKey.set(key, [name]);
  }
  for (const [key, names] of byKey) {
    if (names.length < 2) continue;
    const fresh = names.find((n) => !before || !Object.hasOwn(before, n));
    if (fresh === undefined) continue;
    const other = names.find((n) => n !== fresh)!;
    throw new LakarError('CONFLICT', `token ${fresh} collides with token ${other}: both become the CSS variable --${key}`, {
      hint: 'dots and hyphens both become "-" in CSS variables; pick another name, or rename/remove the old token first',
    });
  }
}

/**
 * Copy-on-write transaction (AD-4): all ops work on `structuredClone(doc)`.
 * `commit` returns the new document (rev +1) + history entry; `rollback` drops the working copy.
 * The original document is never mutated.
 */
export function beginTransaction(doc: Doc, opts: TransactionOptions): Transaction {
  let work: Doc | undefined = host.structuredClone(doc);
  const ids = IdAllocator.forDocument(doc, opts.random);
  /** New node IDs in creation order; filtered to those that still exist at commit. */
  const createdIds: string[] = [];
  const ops = new Map<OpKind, number>();
  /** Inverse per successful op, in apply order (AD-8); reversed at commit. */
  const inverses: DocOp[][] = [];
  /** New tokens from flat values in this transaction: their type is inferred at commit (AD-11, like the migration). */
  const pendingFlat = new Set<string>();
  /** Successful update patches, in call order; not inverses/internal ones (constraint cascades are not included). */
  const updates: RecordedUpdate[] = [];
  const now = opts.now ?? (() => new Date());

  /** Records the raw patch of an update op that passed and was applied; `undefined` keys are not writes. */
  const recordUpdate = (id: string, patch: unknown): void => {
    if (!isPlainObject(patch)) return;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) clean[k] = host.structuredClone(v);
    if (Object.keys(clean).length) updates.push({ id, patch: clean });
  };

  const live = (): Doc => {
    if (!work) throw new Error('transaction is closed (commit/rollback)');
    return work;
  };
  /**
   * Runs an op: computes and records its inverse only on success (an op that throws leaves no trace).
   * `undo` is called by the op after validation, with the ops that cancel its effect.
   */
  const op = <T>(kind: OpKind, fn: (w: Doc, undo: (inv: DocOp) => void) => T): T => {
    const inv: DocOp[] = [];
    const result = fn(live(), (o) => inv.push(o));
    ops.set(kind, (ops.get(kind) ?? 0) + 1);
    inverses.push(inv);
    return result;
  };
  /** Runs `f`, which mutates more than one place; failing halfway → the working copy is restored (atomic op). */
  const withRollback = <T>(f: () => T): T => {
    const snap = host.structuredClone(live());
    try {
      return f();
    } catch (e) {
      work = snap;
      throw e;
    }
  };

  /**
   * Detaches instance `iid` (AD-12) in place: replaced by a frozen copy of its expansion (new IDs, slot content kept).
   * Returns the new root ID (`null` = hidden root, instance removed) and the inverses in undo apply order.
   */
  const detachOne = (w: Doc, opName: OpKind, iid: string): { id: string | null; inv: DocOp[] } => {
    const loc = mustLocate(w, opName, iid, 'instance');
    if (loc.node.type !== 'instance') {
      throw new LakarError('SCHEMA_INVALID', `${opName}: ${loc.node.type} node ${iid} is not an instance`, { hint: 'detach is only for instance nodes' });
    }
    const inst = loc.node;
    const back = reinsertOp(loc);
    const expanded = expandInstanceAt(w, iid);
    if (!expanded) {
      loc.siblings.splice(loc.index, 1);
      if (loc.slot) pruneSlots(loc.slot.instance, loc.slot.name);
      return { id: null, inv: [back] };
    }
    const built = detachedNode(w, expanded, inst, () => ids.next());
    const parsed = ChildNode.safeParse(built.node);
    if (!parsed.success) throw zodToLakarError(parsed.error, `${opName} instance ${iid}`);
    const restore = remapAfterDetach(w, iid, built.map);
    loc.siblings[loc.index] = parsed.data;
    createdIds.push(...built.fresh);
    return { id: parsed.data.id, inv: [{ op: 'remove', id: parsed.data.id }, back, ...restore] };
  };

  /** Detaches all stored instances of `masters` outside `exclude`; inverses per step (apply order). */
  const detachAll = (w: Doc, opName: OpKind, masters: ReadonlySet<string>, exclude?: ReadonlySet<string>): DocOp[][] =>
    instancesOf(w, masters, exclude).map((iid) => detachOne(w, opName, iid).inv);

  /** Records the inverses of the detach steps (the last step is undone first). */
  const undoSteps = (steps: DocOp[][], undo: (inv: DocOp) => void) => {
    for (const s of [...steps].reverse()) s.forEach(undo);
  };

  /**
   * Prepares override `patch` at `address` (instance ID = root, or composite) of instance `inst` without
   * mutating: validates the effective node (`NodeInput`), then returns the applier (which looks the instance up again) and its inverse.
   */
  const prepareOverride = (w: Doc, opName: OpKind, inst: InstanceNode, address: string, patch: Record<string, unknown>) => {
    for (const key of Object.keys(patch)) {
      if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key) || key === 'component') {
        throw new LakarError('SCHEMA_INVALID', `${opName}: property ${key} inside instance ${address} cannot be overridden`, { hint: OVERRIDE_HINT });
      }
      if (!OVERRIDABLE_PROPS.includes(key)) {
        throw new LakarError('SCHEMA_INVALID', `${opName}: property ${key} is unknown for overrides`, { hint: OVERRIDE_HINT });
      }
    }
    const hit = expandedNodeAt(w, address);
    if (!hit) {
      throw new LakarError('NOT_FOUND', `${opName}: ${address} does not exist inside the instance`, {
        hint: 'address = <instanceId>/<masterNodeId>[/…] from get()/find() or the selection; nodes hidden by a boolean prop cannot be addressed',
      });
    }
    const parent = hit.parent ?? (address === inst.id ? (locate(w, inst.id)?.parent ?? null) : null);
    const norm = implicitAbsolute(parent as AnyNode | null, patch) as Record<string, unknown>;
    mergePatch(opName, hit.node as unknown as AnyNode, norm);
    const key = address === inst.id ? inst.componentId : address.slice(inst.id.length + 1);
    const old = inst.overrides?.[key] ?? {};
    const restore: Record<string, unknown> = {};
    const fresh: string[] = [];
    for (const [p, v] of Object.entries(norm)) {
      if (v === undefined) continue;
      if (!Object.hasOwn(old, p)) fresh.push(p);
      else if (!sameValue(old[p], v)) restore[p] = host.structuredClone(old[p]);
    }
    const inv: DocOp[] = [];
    if (Object.keys(restore).length) inv.push({ op: 'update', id: address, patch: restore });
    if (fresh.length) inv.push({ op: 'resetOverride', id: address, props: fresh });
    const apply = () => {
      const target = locate(live(), inst.id)!.node as InstanceNode;
      const entry: Record<string, unknown> = { ...(target.overrides?.[key] ?? {}) };
      for (const [p, v] of Object.entries(norm)) if (v !== undefined) entry[p] = v;
      target.overrides = { ...(target.overrides ?? {}), [key]: entry };
    };
    return { apply, inv };
  };

  /**
   * Prepares a breakpoint override at address `<breakpointBoard>/<baseLayer>` without mutating: validates against the
   * effective node of the cascade, then writes only into that breakpoint board's own map (not base/wider).
   */
  const prepareBreakpointOverride = (w: Doc, opName: OpKind, board: BoardNode, address: string, patch: Record<string, unknown>) => {
    for (const key of Object.keys(patch)) {
      if (Object.hasOwn(FORBIDDEN_PATCH_KEYS, key) || key === 'component') {
        throw new LakarError('SCHEMA_INVALID', `${opName}: property ${key} on breakpoint layer ${address} cannot be overridden`, { hint: OVERRIDE_HINT });
      }
      if (!OVERRIDABLE_PROPS.includes(key)) {
        throw new LakarError('SCHEMA_INVALID', `${opName}: property ${key} is unknown for overrides`, { hint: OVERRIDE_HINT });
      }
    }
    const hit = expandedDocumentNodeAt(w, address);
    if (!hit) {
      throw new LakarError('NOT_FOUND', `${opName}: breakpoint layer ${address} does not exist`, {
        hint: 'address = <breakpointBoardId>/<baseLayerId> from the selection/inspect; a layer removed from the base cannot be addressed',
      });
    }
    const norm = implicitAbsolute(hit.parent as AnyNode | null, patch) as Record<string, unknown>;
    mergePatch(opName, hit.node as unknown as AnyNode, norm);
    const key = address.slice(board.id.length + 1);
    const old = board.breakpoint?.overrides?.[key] ?? {};
    const restore: Record<string, unknown> = {};
    const fresh: string[] = [];
    for (const [prop, value] of Object.entries(norm)) {
      if (value === undefined) continue;
      if (!Object.hasOwn(old, prop)) fresh.push(prop);
      else if (!sameValue(old[prop], value)) restore[prop] = host.structuredClone(old[prop]);
    }
    const inv: DocOp[] = [];
    if (Object.keys(restore).length) inv.push({ op: 'update', id: address, patch: restore });
    if (fresh.length) inv.push({ op: 'resetOverride', id: address, props: fresh });
    const apply = () => {
      const target = locate(live(), board.id)!.node as BoardNode;
      const meta = { ...(target.breakpoint ?? { baseId: board.breakpoint!.baseId }) };
      const entry: Record<string, unknown> = { ...(meta.overrides?.[key] ?? {}) };
      for (const [prop, value] of Object.entries(norm)) if (value !== undefined) entry[prop] = value;
      meta.overrides = { ...(meta.overrides ?? {}), [key]: entry };
      target.breakpoint = meta;
    };
    return { apply, inv };
  };

  /** Breakpoint override keys that belong to the subtree of effective address `key` (fallback: the key itself, for orphans). */
  const breakpointSubtreeKeys = (w: Doc, board: BoardNode, key: string): Set<string> => {
    const hit = expandedDocumentNodeAt(w, `${board.id}/${key}`);
    if (!hit) return new Set([key]);
    const prefix = `${board.id}/`;
    const out = new Set<string>([key]);
    const walk = (n: { id: string; type: string; children?: readonly unknown[] }) => {
      if (n.type !== 'frame') return;
      for (const c of n.children as { id: string; type: string; children?: readonly unknown[] }[]) {
        if (c.id.startsWith(prefix)) out.add(c.id.slice(prefix.length));
        walk(c);
      }
    };
    walk(hit.node as never);
    return out;
  };

  return {
    get open() {
      return work !== undefined;
    },

    view() {
      return live();
    },

    add(parentId, raw) {
      return op('add', (w, undo) => {
        if (isComposite(parentId)) {
          if (breakpointRoot(w, parentId)) refuseBreakpointStructure('add');
          // Instance slot content (AD-12): parent = "<instanceId>/<frameSlot>".
          const t = slotTarget(w, 'add', parentId);
          const input = parseInput('add', implicitAbsolute(t.frame, raw));
          if (input.type === 'board') throw new LakarError('SCHEMA_INVALID', 'a board may only be a page child', { hint: 'use add(null, {type:"board",...})' });
          const id = ids.next();
          slotList(t).push(buildNode(input, id, undefined) as ChildNode);
          createdIds.push(id);
          undo({ op: 'remove', id });
          return id;
        }
        const pid = parentId === null ? null : requireId('add', 'parentId', parentId);
        // Page ID (viewer: new board on the active page); a page is not a node, so it is looked up separately.
        const page = pid === null ? w.pages[0]! : w.pages.find((p) => p.id === pid);
        const toPage = pid === null || page !== undefined;
        // The parent is looked up without throwing first (x/y normalization); the old error order stays (schema → parent).
        const input = parseInput('add', toPage ? implicitPageAbsolute(raw) : implicitAbsolute(locate(w, pid!)?.node, raw));
        let target: Container | null = null;
        if (toPage) {
          // A non-board node directly on a page = free node (v20, Figma parity): page coordinates.
          if (input.type !== 'board') assertPageRoot(pid === null ? 'add(null, …)' : 'add(pageId, …)', input as Record<string, unknown>);
        } else {
          const parent = mustLocate(w, 'add', pid, 'parent');
          if (input.type === 'board') {
            throw new LakarError('SCHEMA_INVALID', 'a board may only be a page child', { hint: 'use add(null, {type:"board",...})' });
          }
          if (parent.node.type === 'board' && parent.node.breakpoint !== undefined) refuseBreakpointStructure('add');
          if (!isContainer(parent.node)) {
            throw new LakarError('SCHEMA_INVALID', `${parent.node.type} node ${pid} cannot have children`, {
              hint: 'only boards and frames can have children; add to a board or frame',
            });
          }
          target = parent.node;
        }
        const id = ids.next();
        const node = buildNode(input, id, undefined);
        if (target === null) page!.children.push(node as PageChild);
        else target.children.push(node as ChildNode);
        createdIds.push(id);
        undo({ op: 'remove', id });
        return id;
      });
    },

    update(id, patch) {
      op('update', (w, undo) => {
        if (isComposite(id)) {
          const bp = breakpointRoot(w, id);
          if (bp) {
            if (!isPlainObject(patch)) mergePatch('update', bp, patch);
            const prep = prepareBreakpointOverride(w, 'update', bp, id, patch as Record<string, unknown>);
            prep.apply();
            prep.inv.forEach(undo);
            recordUpdate(id, patch);
            return;
          }
          // Composite address (AD-12) → override on the outermost instance (first segment).
          const iid = id.split('/')[0]!;
          const loc = mustLocate(w, 'update', iid, 'instance');
          if (loc.node.type !== 'instance') throw new LakarError('NOT_FOUND', `update: ${id} does not exist inside an instance (${iid} is not an instance)`, { hint: CONTENT_HINT });
          if (!isPlainObject(patch)) mergePatch('update', loc.node, patch);
          const prep = prepareOverride(w, 'update', loc.node, id, patch as Record<string, unknown>);
          prep.apply();
          prep.inv.forEach(undo);
          recordUpdate(id, patch);
          return;
        }
        const loc = mustLocate(w, 'update', requireId('update', 'id', id));
        let own: unknown = patch;
        let over: ReturnType<typeof prepareOverride> | undefined;
        if (loc.node.type === 'instance' && isPlainObject(patch)) {
          // Non-instance keys on an instance = root override (componentId key), e.g. fills from the Design panel. So are its
          // motion and state looks: an override can also remove what the master has.
          const mine: Record<string, unknown> = {};
          const rest: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(patch)) ((INSTANCE_KEYS.includes(k) && k !== 'animations' && k !== 'stateStyles') || Object.hasOwn(FORBIDDEN_PATCH_KEYS, k) ? mine : rest)[k] = v;
          if (Object.keys(rest).length) {
            over = prepareOverride(w, 'update', loc.node, loc.node.id, rest);
            own = mine;
          }
        }
        const input = mergePatch('update', loc.node, implicitAbsolute(loc.parent, own));
        // Variant carry (spec-override-engine): switching `variant` or the anchor `componentId` within one set
        // translates old overrides by name path. An explicit overrides patch still wins (escape hatch).
        if (loc.node.type === 'instance' && isPlainObject(patch)) {
          const before = loc.node;
          const after = input as InstanceNode;
          const componentChanged = Object.hasOwn(patch, 'componentId') && after.componentId !== before.componentId;
          const variantChanged = Object.hasOwn(patch, 'variant') && !sameValue(after.variant, before.variant);
          if ((componentChanged || variantChanged) && patch.overrides === undefined) {
            const carried = carryOverridesForVariant(w, before, { componentId: after.componentId, variant: after.variant });
            if (carried) {
              if (Object.keys(carried.overrides).length) (input as { overrides?: unknown }).overrides = carried.overrides;
              else delete (input as { overrides?: unknown }).overrides;
            }
          }
        }
        const vanishing = loc.node.type !== 'board' && loc.node.type !== 'instance' && loc.node.component !== undefined && (input as { component?: unknown }).component === undefined;
        const apply = (steps: DocOp[][]) => {
          const at = steps.length ? mustLocate(live(), 'update', loc.node.id) : loc;
          const next = buildNode(input, at.node.id, 'children' in at.node ? at.node.children : undefined);
          const revert = revertPatch(at.node, next);
          at.siblings[at.index] = next;
          over?.apply();
          over?.inv.forEach(undo);
          if (revert) undo({ op: 'update', id: next.id, patch: revert });
          // Constraint propagation (v14): resizing a numeric width/height → absolute children with constraints adjust
          // (recursively for stretch/scale). Their inverses are registered AFTER the parent inverse: undo normalizes
          // the parent size first (its constraints run again in reverse), then child positions are restored exactly.
          const bw = numOr((at.node as Dims).width);
          const bh = numOr((at.node as Dims).height);
          const aw = numOr((next as Dims).width);
          const ah = numOr((next as Dims).height);
          const dw = aw !== undefined && bw !== undefined ? aw - bw : 0;
          const dh = ah !== undefined && bh !== undefined ? ah - bh : 0;
          if ((dw || dh) && 'children' in next && next.children.length) {
            const cinv: DocOp[] = [];
            cascadeConstraints(next.children, dw, dh, bw, bh, cinv);
            cinv.forEach(undo);
          }
          undoSteps(steps, undo);
        };
        // Dropping master status with patch component:null → its instances are detached first (AD-12).
        if (vanishing) withRollback(() => apply(detachAll(live(), 'update', new Set([loc.node.id]))));
        else apply([]);
        recordUpdate(id, patch);
      });
    },

    replace(id, raw) {
      op('replace', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('replace');
        const loc = mustLocate(w, 'replace', requireId('replace', 'id', id));
        if (isPlainObject(raw) && (Object.hasOwn(raw, 'id') || Object.hasOwn(raw, 'children'))) {
          throw new LakarError('SCHEMA_INVALID', 'replace: the replacement node must not carry id or children', {
            hint: 'ID and position are kept automatically; children are kept when the new type is frame/board',
          });
        }
        // Free node (v20): the replacement stays absolute on the page; the old x/y are used when it has none.
        const freeRoot = !loc.parent && !loc.slot && loc.node.type !== 'board';
        const carried = freeRoot && isPlainObject(raw) && raw.type !== 'board' ? { x: (loc.node as { x?: unknown }).x, y: (loc.node as { y?: unknown }).y, ...implicitPageAbsolute(raw) as Record<string, unknown> } : raw;
        const input = parseInput('replace', freeRoot ? carried : implicitAbsolute(loc.parent, raw));
        if (freeRoot && input.type !== 'board') assertPageRoot('replace', input as Record<string, unknown>);
        const old = loc.node;
        if (old.type === 'board' && input.type !== 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: board ${old.id} can only be replaced with a board, not ${input.type}`, {
            hint: 'a board can only be replaced by a board; to change board properties use update, or replace with {type:"board",...}',
          });
        }
        if (old.type !== 'board' && input.type === 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: ${old.type} ${old.id} cannot become a board`, {
            hint: 'a board may only be a page child; create a new board with add(null, {type:"board",...})',
          });
        }
        const children = 'children' in old ? old.children : [];
        if (children.length > 0 && input.type !== 'frame' && input.type !== 'board') {
          throw new LakarError('SCHEMA_INVALID', `replace: ${old.type} ${old.id} has ${children.length} children; type ${input.type} cannot have children`, {
            hint: 'move or remove the children first, or replace with type frame so the children are kept',
          });
        }
        const back: DocOp = { op: 'replace', id: old.id, node: host.structuredClone(propsOf(old)) };
        const vanishing = old.type !== 'board' && old.type !== 'instance' && old.component !== undefined && (input as { component?: unknown }).component === undefined;
        if (!vanishing) {
          loc.siblings[loc.index] = buildNode(input, old.id, children);
          undo(back);
          return;
        }
        // A replacement without component = the master is lost → its instances are detached first in the same op (AD-12).
        withRollback(() => {
          const steps = detachAll(live(), 'replace', new Set([old.id]));
          const at = mustLocate(live(), 'replace', old.id);
          at.siblings[at.index] = buildNode(input, old.id, 'children' in at.node ? at.node.children : []);
          undo(back);
          undoSteps(steps, undo);
        });
      });
    },

    move(id, parentId, index) {
      op('move', (w, undo) => {
        if (breakpointRoot(w, id) || breakpointRoot(w, parentId)) refuseBreakpointStructure('move');
        const loc = mustLocate(w, 'move', requireId('move', 'id', id));
        const node = loc.node;
        let dest: AnyNode[];
        let slot: ReturnType<typeof slotTarget> | undefined;
        const toPage = parentId === null ? loc.page : node.type !== 'board' && !isComposite(parentId) ? w.pages.find((p) => p.id === parentId) : undefined;
        if (toPage) {
          // Board: order within its page. Other nodes → free node (v20) on that page (null = the node's current page);
          // the caller sends an update of position/x/y in page coordinates in the same transaction.
          dest = toPage.children;
        } else if (isComposite(parentId!)) {
          // Into an instance slot (AD-12); a new slot list is only created when the op passes validation.
          slot = slotTarget(w, 'move', parentId);
          if (node.type === 'board') throw new LakarError('SCHEMA_INVALID', 'move: a board may only be a page child', { hint: 'to change board order use move(boardId, null, index)' });
          if (slot.instance.id === node.id || slot.loc.ancestors.some((a) => a.id === node.id)) {
            throw new LakarError('SCHEMA_INVALID', `move: ${node.id} cannot be moved into a slot inside itself (${parentId})`, { hint: 'pick a slot outside the subtree of the moved node' });
          }
          dest = slot.instance.slots?.[slot.name] ?? [];
        } else {
          const pid = requireId('move', 'parentId', parentId);
          const target = mustLocate(w, 'move', pid, 'parent');
          if (node.type === 'board') {
            throw new LakarError('SCHEMA_INVALID', 'move: a board may only be a page child', {
              hint: 'to change board order use move(boardId, null, index)',
            });
          }
          if (pid === node.id || target.ancestors.some((a) => a.id === node.id)) {
            throw new LakarError('SCHEMA_INVALID', `move: ${node.id} cannot be moved into itself or its descendants (${pid})`, {
              hint: 'pick a parent outside the subtree of the moved node',
            });
          }
          if (target.node.type === 'board' && target.node.breakpoint !== undefined) refuseBreakpointStructure('move');
          if (!isContainer(target.node)) {
            throw new LakarError('SCHEMA_INVALID', `move: ${target.node.type} node ${pid} cannot have children`, {
              hint: 'only boards and frames can have children; move to a board or frame',
            });
          }
          dest = target.node.children;
        }
        const max = dest.length - (dest === loc.siblings ? 1 : 0);
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > max)) {
          throw new LakarError('SCHEMA_INVALID', `move: index must be an integer 0..${max}, not ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = final position among the target parent children; omit index to put it at the end',
          });
        }
        // Origin in an orphan slot (no address): the inverse restores the whole instance slots map.
        const orphanBack = loc.slot && !loc.slot.address ? reinsertOp(loc) : undefined;
        loc.siblings.splice(loc.index, 1);
        if (slot && dest.length === 0 && slot.instance.slots?.[slot.name] === undefined) dest = slotList(slot);
        const at = index ?? dest.length;
        dest.splice(at, 0, node);
        if (loc.slot) pruneSlots(loc.slot.instance, loc.slot.name);
        // Moving to the same position (same container and final index) produces no inverse.
        if (dest === loc.siblings && at === loc.index) return;
        if (orphanBack) {
          undo({ op: 'remove', id: node.id });
          undo(orphanBack);
        } else undo({ op: 'move', id: node.id, parentId: rootAddress(loc), index: loc.index });
      });
    },

    duplicate(id, patch) {
      return op('duplicate', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('duplicate');
        const loc = mustLocate(w, 'duplicate', requireId('duplicate', 'id', id));
        // One copy door (spec-paste-id-uniqueness): new IDs for the whole subtree including instance slot content;
        // copied master binds/slots point at the copied nodes; a variant whose combination is taken leaves the set.
        const { node: copy, map, fresh } = remapIdsDeep(loc.node, ids, { doc: w });
        // Patch on top of the copy (slot content with new IDs is included, unless the patch carries its own slots); error
        // messages still name the source ID.
        const root =
          patch === undefined
            ? copy
            : buildNode(mergePatch('duplicate', { ...copy, id: loc.node.id } as AnyNode, implicitAbsolute(loc.parent, patch)), copy.id, 'children' in copy ? copy.children : undefined);
        // `component` in the patch may point at source nodes: map it to the copy too (idempotent for the copy).
        remapComponentIds(root, map);
        loc.siblings.splice(loc.index + 1, 0, root);
        createdIds.push(...fresh);
        undo({ op: 'remove', id: root.id });
        return root.id;
      });
    },

    remove(id) {
      op('remove', (w, undo) => {
        if (breakpointRoot(w, id)) refuseBreakpointStructure('remove');
        const loc = mustLocate(w, 'remove', requireId('remove', 'id', id));
        if (loc.node.type === 'board' && breakpointBoards(w, loc.node.id).length) {
          throw new LakarError('CONFLICT', `remove: base board ${loc.node.id} is still referenced by a breakpoint`, {
            hint: 'remove the breakpoint boards that reference it first (may be in the same transaction), or change their baseId',
          });
        }
        const masters = mastersIn(loc.node);
        const removeAt = (at: Location) => {
          // Board: parent = its page ID (may not be the first page); slot content: slot address.
          const back = reinsertOp(at);
          at.siblings.splice(at.index, 1);
          if (at.slot) pruneSlots(at.slot.instance, at.slot.name);
          undo(back);
        };
        if (!masters.size) return removeAt(loc);
        // A master is removed too → its instances outside this subtree are detached first, in the same op (AD-12).
        const inside = new Set(subtree(loc.node).map((n) => n.id));
        withRollback(() => {
          const steps = detachAll(live(), 'remove', masters, inside);
          removeAt(mustLocate(live(), 'remove', loc.node.id));
          undoSteps(steps, undo);
        });
      });
    },

    insert(parentId, raw, index) {
      return op('insert', (w, undo) => {
        if (breakpointRoot(w, parentId)) refuseBreakpointStructure('insert');
        const slot = isComposite(parentId) ? slotTarget(w, 'insert', parentId) : undefined;
        const pid = parentId === null || slot ? null : requireId('insert', 'parentId', parentId);
        if (!isPlainObject(raw)) {
          throw new LakarError('SCHEMA_INVALID', `insert: node must be a stored node object, not ${Array.isArray(raw) ? 'array' : JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'insert takes a whole node with id and children (e.g. from the inverse of remove)',
          });
        }
        const page = slot ? undefined : pid === null ? w.pages[0]! : w.pages.find((p) => p.id === pid);
        let dest: AnyNode[];
        let node: AnyNode;
        if (slot) {
          if (raw.type === 'board') throw new LakarError('SCHEMA_INVALID', 'a board may only be a page child', { hint: 'insert(pageId | null, board)' });
          const parsed = ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          dest = slot.instance.slots?.[slot.name] ?? [];
          node = parsed.data;
        } else if (page) {
          // Board, or free node (v20) which must be absolute in page coordinates.
          const parsed = raw.type === 'board' ? BoardNode.safeParse(raw) : ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          if (raw.type !== 'board') assertPageRoot('insert(pageId, …)', parsed.data as Record<string, unknown>);
          dest = page.children;
          node = parsed.data;
        } else {
          const parent = mustLocate(w, 'insert', pid!, 'parent');
          if (raw.type === 'board') throw new LakarError('SCHEMA_INVALID', 'a board may only be a page child', { hint: 'insert(pageId | null, board)' });
          if (parent.node.type === 'board' && parent.node.breakpoint !== undefined) refuseBreakpointStructure('insert');
          if (!isContainer(parent.node)) {
            throw new LakarError('SCHEMA_INVALID', `${parent.node.type} node ${pid} cannot have children`, {
              hint: 'only boards and frames can have children; insert into a board or frame',
            });
          }
          const parsed = ChildNode.safeParse(raw);
          if (!parsed.success) throw zodToLakarError(parsed.error, 'insert');
          dest = parent.node.children;
          node = parsed.data;
        }
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > dest.length)) {
          throw new LakarError('SCHEMA_INVALID', `insert: index must be an integer 0..${dest.length}, not ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = position among the target parent children; omit index to put it at the end',
          });
        }
        const fresh = subtree(node).map((n) => n.id);
        const taken = new Set(collectIds(w));
        const seen = new Set<string>();
        for (const nid of fresh) {
          if (taken.has(nid) || seen.has(nid)) {
            throw new LakarError('CONFLICT', `insert: ID ${nid} is already used in the document`, {
              hint: 'a node with this ID already exists (e.g. an undo already applied); reload the document',
            });
          }
          seen.add(nid);
        }
        if (slot && dest.length === 0) dest = slotList(slot);
        dest.splice(index ?? dest.length, 0, node);
        for (const nid of fresh) ids.reserve(nid);
        createdIds.push(...fresh);
        undo({ op: 'remove', id: node.id });
        return node.id;
      });
    },

    setTokens(map) {
      op('setTokens', (w, undo) => {
        const tokens = { ...(w.tokens ?? {}) };
        const entries = parseTokenPatch(map, tokens, pendingFlat);
        const prev = { ...tokens };
        for (const e of entries) {
          if (e.kind === 'delete') {
            delete tokens[e.name];
            pendingFlat.delete(e.name);
          } else if (e.kind === 'def') {
            tokens[e.name] = e.def;
            pendingFlat.delete(e.name);
          } else if (Object.hasOwn(tokens, e.name) && !pendingFlat.has(e.name)) {
            tokens[e.name] = { ...tokens[e.name]!, value: e.value } as TokenDefT;
          } else {
            // Temporary type from the value; replaced by the type inferred from use at commit.
            tokens[e.name] = { type: tokenTypeOfValue(e.value), value: e.value } as TokenDefT;
            pendingFlat.add(e.name);
          }
        }
        w.tokens = tokens;
        // Inverses only for tokens that really change (setting the same value / removing a missing token → no inverse).
        const revert: Record<string, unknown> = {};
        for (const e of entries) {
          if (sameValue(prev[e.name], tokens[e.name])) continue;
          revert[e.name] = Object.hasOwn(prev, e.name) ? host.structuredClone(prev[e.name]) : null;
        }
        if (Object.keys(revert).length) undo({ op: 'setTokens', tokens: revert });
      });
    },

    setKeyframes(map) {
      op('setKeyframes', (w, undo) => {
        const entries = parseKeyframePatch(map);
        const current = { ...(w.keyframes ?? {}) };
        const next = { ...current };
        for (const e of entries) {
          if (e.kind === 'delete') delete next[e.name];
          else next[e.name] = e.def;
        }
        if (Object.keys(next).length > KEYFRAMES_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setKeyframes: the result has ${Object.keys(next).length} definitions; the maximum is ${KEYFRAMES_MAX} per document`, { hint: KEYFRAMES_HINT });
        }
        // A delete that is still referenced is refused before the table changes; the hint names at most the first 5 users.
        const deleted = new Set(entries.filter((e) => e.kind === 'delete' && Object.hasOwn(current, e.name)).map((e) => e.name));
        if (deleted.size) {
          const uses = findKeyframeUses(w).filter((u) => deleted.has(u.name));
          if (uses.length) {
            const names = [...new Set(uses.map((u) => u.name))].join(', ');
            throw new LakarError('CONFLICT', `setKeyframes: keyframes ${names} are still referenced by animations`, {
              hint: `used by: ${uses.slice(0, 5).map(keyframeUseLabel).join('; ')}${uses.length > 5 ? '; …' : ''}. Remove or replace keyframesRef on those nodes first`,
            });
          }
        }
        const revert: Record<string, unknown> = {};
        for (const e of entries) {
          if (sameValue(current[e.name], next[e.name])) continue;
          revert[e.name] = Object.hasOwn(current, e.name) ? host.structuredClone(current[e.name]) : null;
        }
        if (!Object.keys(revert).length) return;
        w.keyframes = next;
        undo({ op: 'setKeyframes', keyframes: revert });
      });
    },

    setIcons(map) {
      op('setIcons', (w, undo) => {
        const entries = parseIconPatch(map);
        const current = w.icons ?? {};
        const next: Record<string, CustomIcon> = { ...current };
        for (const [name, icon] of entries) {
          if (icon === null) delete next[name];
          else next[name] = icon;
        }
        if (Object.keys(next).length > CUSTOM_ICONS_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setIcons: the result has ${Object.keys(next).length} icons; the maximum is ${CUSTOM_ICONS_MAX} per document`, { hint: 'remove unused icons first' });
        }
        const gone = new Set(entries.filter(([name, icon]) => icon === null && Object.hasOwn(current, name)).map(([name]) => name));
        if (gone.size) {
          const uses = findCustomIconUses(w).filter((u) => gone.has(u.name));
          if (uses.length) {
            const nodes = [...new Set(uses.map((u) => u.nodeId ?? 'node'))];
            throw new LakarError('CONFLICT', `setIcons: icon ${[...new Set(uses.map((u) => u.name))].join(', ')} is still in use`, {
              hint: `used by nodes: ${nodes.slice(0, 5).join(', ')}${nodes.length > 5 ? ', …' : ''}. Replace or remove those icon nodes first`,
            });
          }
        }
        const revert: Record<string, unknown> = {};
        for (const [name] of entries) {
          if (sameValue(current[name], next[name])) continue;
          revert[name] = Object.hasOwn(current, name) ? host.structuredClone(current[name]) : null;
        }
        if (!Object.keys(revert).length) return;
        if (Object.keys(next).length) w.icons = next;
        else delete w.icons;
        undo({ op: 'setIcons', icons: revert });
      });
    },

    setFonts(map) {
      op('setFonts', (w, undo) => {
        const entries = parseFontPatch(map);
        const current = w.fonts ?? {};
        const next: Record<string, DocumentFont> = { ...current };
        for (const [name, font] of entries) {
          if (font === null) delete next[name];
          else next[name] = font;
        }
        if (Object.keys(next).length > DOCUMENT_FONTS_MAX) {
          throw new LakarError('SCHEMA_INVALID', `setFonts: the result has ${Object.keys(next).length} families; the maximum is ${DOCUMENT_FONTS_MAX} per document`, { hint: 'remove unused fonts first' });
        }
        const revert: Record<string, unknown> = {};
        for (const [name] of entries) {
          if (sameValue(current[name], next[name])) continue;
          revert[name] = Object.hasOwn(current, name) ? host.structuredClone(current[name]) : null;
        }
        if (!Object.keys(revert).length) return;
        if (Object.keys(next).length) w.fonts = next;
        else delete w.fonts;
        undo({ op: 'setFonts', fonts: revert });
      });
    },

    renameKeyframe(fromRaw, toRaw) {
      op('renameKeyframe', (w, undo) => {
        const from = requireKeyframeName('renameKeyframe', 'from', fromRaw);
        const to = requireKeyframeName('renameKeyframe', 'to', toRaw);
        const table = w.keyframes ?? {};
        if (!Object.hasOwn(table, from)) {
          throw new LakarError('KEYFRAME_UNKNOWN', `renameKeyframe: keyframes ${from} does not exist`, { hint: KEYFRAME_RENAME_HINT });
        }
        if (from === to) return;
        if (Object.hasOwn(table, to)) {
          throw new LakarError('CONFLICT', `renameKeyframe: name ${to} is already used by other keyframes`, {
            hint: 'pick a new unused name, or remove those keyframes first with setKeyframes({name: null})',
          });
        }
        // Key position is kept; all stored/slot/override references move in the same op.
        w.keyframes = Object.fromEntries(Object.entries(table).map(([k, v]) => [k === from ? to : k, v]));
        renameKeyframeRefs(w.pages, from, to);
        undo({ op: 'renameKeyframe', from: to, to: from });
      });
    },

    setTokenModes(modes) {
      op('setTokenModes', (w, undo) => {
        const revert: DocOp = { op: 'setTokenModes', modes: w.tokenModes ? [...w.tokenModes] : null };
        if (modes === null) {
          if (w.tokenModes !== undefined) undo(revert);
          delete w.tokenModes;
          return;
        }
        const r = TokenModes.safeParse(modes);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setTokenModes').message, { hint: TOKEN_MODES_HINT });
        if (!sameValue(w.tokenModes, r.data)) undo(revert);
        w.tokenModes = r.data;
      });
    },

    setInteractions(id, raw) {
      op('setInteractions', (w, undo) => {
        const r = raw === null ? { success: true as const, data: null } : Interaction.array().safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setInteractions').message, { hint: 'setInteractions(id, interactions|null): interactions holds Interaction objects {id, trigger, action, transition?}; null removes the key' });
        const value = r.data;
        const patch = { interactions: value };
        if (isComposite(id)) {
          const bp = breakpointRoot(w, id);
          if (bp) {
            const prep = prepareBreakpointOverride(w, 'setInteractions', bp, id, patch);
            prep.apply();
            prep.inv.forEach(undo);
            recordUpdate(id, patch);
            return;
          }
          const iid = id.split('/')[0]!;
          const loc = mustLocate(w, 'setInteractions', iid, 'instance');
          if (loc.node.type !== 'instance') throw new LakarError('NOT_FOUND', `setInteractions: ${id} does not exist inside an instance (${iid} is not an instance)`, { hint: CONTENT_HINT });
          const prep = prepareOverride(w, 'setInteractions', loc.node, id, patch);
          prep.apply();
          prep.inv.forEach(undo);
          recordUpdate(id, patch);
          return;
        }
        const loc = mustLocate(w, 'setInteractions', requireId('setInteractions', 'id', id));
        // For instances, interactions are the instance's own property (not a root override), same as update.
        const input = mergePatch('setInteractions', loc.node, patch);
        const next = buildNode(input, loc.node.id, 'children' in loc.node ? loc.node.children : undefined);
        const revert = revertPatch(loc.node, next);
        loc.siblings[loc.index] = next;
        if (revert) undo({ op: 'update', id: next.id, patch: revert });
        recordUpdate(id, patch);
      });
    },

    setFlows(raw) {
      op('setFlows', (w, undo) => {
        const revert: DocOp = { op: 'setFlows', flows: w.flows ? (host.structuredClone(w.flows) as unknown as Record<string, unknown>[]) : null };
        if (raw === null) {
          if (w.flows !== undefined) undo(revert);
          delete w.flows;
          return;
        }
        const r = Flow.array().safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'setFlows').message, { hint: FLOWS_HINT });
        const flows = r.data;
        const seen = new Set<string>();
        for (const f of flows) {
          if (seen.has(f.id)) {
            throw new LakarError('SCHEMA_INVALID', `setFlows: flow id ${f.id} is used more than once`, { hint: FLOWS_HINT });
          }
          seen.add(f.id);
        }
        const boards = new Set(w.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id)));
        const dangling = flows.find((f) => !boards.has(f.startBoardId));
        if (dangling) {
          throw new LakarError('SCHEMA_INVALID', `setFlows: startBoardId ${dangling.startBoardId} of flow ${dangling.id} is not a board of the document`, {
            hint: 'startBoardId must be an existing board ID; a new board of the same request can be used after its add op',
          });
        }
        if (!sameValue(w.flows, flows)) undo(revert);
        w.flows = flows;
      });
    },

    renameToken(fromRaw, toRaw) {
      op('renameToken', (w, undo) => {
        const from = requireTokenName('from', fromRaw);
        const to = requireTokenName('to', toRaw);
        const tokens = w.tokens ?? {};
        if (!Object.hasOwn(tokens, from)) {
          const s = suggestTokens(from, Object.keys(tokens));
          throw new LakarError('TOKEN_UNKNOWN', `renameToken: token ${from} does not exist${s.length ? ` (maybe: ${s.join(', ')})` : ''}`, { hint: RENAME_HINT });
        }
        if (from === to) return;
        if (Object.hasOwn(tokens, to)) {
          throw new LakarError('CONFLICT', `renameToken: name ${to} is already used by another token`, {
            hint: 'pick a new unused name, or remove that token first with setTokens({name: null})',
          });
        }
        // Key position is kept (Theme panel order and export stay).
        w.tokens = Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k === from ? to : k, v]));
        renameRefs(w.pages, from, to);
        if (pendingFlat.delete(from)) pendingFlat.add(to);
        undo({ op: 'renameToken', from: to, to: from });
      });
    },

    setComponent(id, raw) {
      op('setComponent', (w, undo) => {
        const loc = mustLocate(w, 'setComponent', requireId('setComponent', 'id', id));
        const node = loc.node;
        if (node.type === 'board' || node.type === 'instance') {
          throw new LakarError('SCHEMA_INVALID', `setComponent: ${node.type} ${node.id} cannot become a master`, {
            hint: 'master = a regular child node (frame, text, rect, ellipse, path, icon); detach an instance first to make it a master',
          });
        }
        const old = node.component;
        if (raw === null) {
          if (old === undefined) return;
          // Dropping master status → its instances are detached first in the same op (AD-12).
          withRollback(() => {
            const steps = detachAll(live(), 'setComponent', new Set([node.id]));
            const at = mustLocate(live(), 'setComponent', node.id).node as ChildNode & { component?: unknown };
            delete at.component;
            undo({ op: 'setComponent', id: node.id, component: host.structuredClone(old) as unknown as Record<string, unknown> });
            undoSteps(steps, undo);
          });
          return;
        }
        // Masters must not be nested or live in slot content (componentIssues); refused at the op so a snippet can catch it.
        const outer = loc.ancestors.find((a) => a.type !== 'board' && a.type !== 'instance' && a.component !== undefined);
        const innerMaster = [...mastersIn(node)].find((m) => m !== node.id);
        const where = loc.slot || loc.ancestors.some((a) => a.type === 'instance') ? 'is inside instance slot content' : outer ? `is inside master ${outer.id}` : innerMaster ? `contains master ${innerMaster}` : undefined;
        if (old === undefined && where) {
          throw new LakarError('SCHEMA_INVALID', `setComponent: ${node.type} ${node.id} ${where}; masters must not be nested`, {
            hint: 'use an instance of another component inside the master (add(parent, {type:"instance", …})), or move the node out of the master/slot first',
          });
        }
        const parsed = ComponentDef.safeParse(raw);
        if (!parsed.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(parsed.error, 'setComponent').message, { hint: COMPONENT_HINT });
        const def = parsed.data;
        const inside = new Map(subtree(node).map((n) => [n.id, n] as const));
        const problems: string[] = [];
        for (const p of def.props) for (const b of p.binds) if (!inside.has(b.nodeId)) problems.push(`prop ${p.name}: bind ${b.nodeId} is not a node inside master ${node.id}`);
        for (const s of def.slots) {
          const target = inside.get(s.nodeId);
          if (!target || s.nodeId === node.id || target.type !== 'frame') problems.push(`slot ${s.name}: ${s.nodeId} must be a descendant frame of master ${node.id}`);
        }
        if (problems.length) throw new LakarError('SCHEMA_INVALID', `setComponent: ${problems.join('; ')}`, { hint: COMPONENT_HINT });
        if (sameValue(old, def)) return;
        (node as ChildNode & { component?: unknown }).component = def;
        undo({ op: 'setComponent', id: node.id, component: old === undefined ? null : (host.structuredClone(old) as unknown as Record<string, unknown>) });
      });
    },

    resetOverride(address, props, scope) {
      op('resetOverride', (w, undo) => {
        if (typeof address !== 'string' || !(ID_PATTERN.test(address) || isComposite(address))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: the address must be an instance ID or a composite address "<instanceId>/<masterNodeId>", not ${JSON.stringify(address) ?? 'undefined'}`, { hint: RESET_HINT });
        }
        if (props !== undefined && (!Array.isArray(props) || props.length === 0 || props.some((p) => typeof p !== 'string' || !p))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: props must be a non-empty array of property names, not ${JSON.stringify(props) ?? 'undefined'}`, { hint: RESET_HINT });
        }
        if (scope !== undefined && (typeof scope !== 'string' || !RESET_OVERRIDE_SCOPES.includes(scope as ResetOverrideScope))) {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: scope must be 'self', 'subtree', or 'owner', not ${JSON.stringify(scope)}`, { hint: RESET_HINT });
        }
        const bp = breakpointRoot(w, address);
        if (bp) {
          const key = address.slice(bp.id.length + 1);
          const old = bp.breakpoint?.overrides;
          if (!old) return;
          const resetScope = (scope ?? 'self') as ResetOverrideScope;
          const keys = resetScope === 'owner' ? new Set(Object.keys(old)) : resetScope === 'subtree' ? breakpointSubtreeKeys(w, bp, key) : new Set([key]);
          const overrides = { ...old };
          let changed = false;
          for (const k of keys) {
            const entry = overrides[k];
            if (!entry) continue;
            const next = { ...entry };
            for (const prop of (props as string[] | undefined) ?? Object.keys(entry)) delete next[prop];
            if (Object.keys(next).length === Object.keys(entry).length) continue;
            changed = true;
            if (Object.keys(next).length) overrides[k] = next;
            else delete overrides[k];
          }
          if (!changed) return;
          const beforeMeta = host.structuredClone(bp.breakpoint);
          const target = locate(live(), bp.id)!.node as BoardNode;
          const meta = { ...(target.breakpoint ?? { baseId: bp.breakpoint!.baseId }) };
          if (Object.keys(overrides).length) meta.overrides = overrides;
          else delete meta.overrides;
          target.breakpoint = meta;
          undo({ op: 'update', id: bp.id, patch: { breakpoint: beforeMeta } });
          return;
        }
        const iid = address.split('/')[0]!;
        const loc = mustLocate(w, 'resetOverride', iid, 'instance');
        if (loc.node.type !== 'instance') {
          throw new LakarError('SCHEMA_INVALID', `resetOverride: ${loc.node.type} node ${iid} is not an instance`, { hint: RESET_HINT });
        }
        const inst = loc.node;
        const key = address === iid ? inst.componentId : address.slice(iid.length + 1);
        const old = inst.overrides;
        if (!old) return;
        const resetScope = (scope ?? 'self') as ResetOverrideScope;
        const keys =
          resetScope === 'owner'
            ? new Set(Object.keys(old))
            : resetScope === 'subtree'
              ? overrideSubtreeResetKeys(w, inst, key)
              : new Set([key]);
        const overrides = { ...old };
        let changed = false;
        for (const k of keys) {
          const entry = overrides[k];
          if (!entry) continue;
          const next = { ...entry };
          for (const p of (props as string[] | undefined) ?? Object.keys(entry)) delete next[p];
          if (Object.keys(next).length === Object.keys(entry).length) continue;
          changed = true;
          if (Object.keys(next).length) overrides[k] = next;
          else delete overrides[k];
        }
        if (!changed) return;
        if (Object.keys(overrides).length) inst.overrides = overrides;
        else delete inst.overrides;
        // The old map in full: it can always be applied, also for orphan keys or stale values.
        undo({ op: 'update', id: iid, patch: { overrides: host.structuredClone(old) } });
      });
    },

    detach(id) {
      return op('detach', (_w, undo) => {
        const iid = requireId('detach', 'id', id);
        const r = withRollback(() => detachOne(live(), 'detach', iid));
        r.inv.forEach(undo);
        return r.id;
      });
    },

    setComments(raw) {
      op('setComments', (w, undo) => {
        const revert: DocOp = { op: 'setComments', comments: w.comments ? host.structuredClone(w.comments) : null };
        if (raw === null) {
          // An inverse only when the field existed before: idempotent for a doc without comments.
          if (w.comments !== undefined) undo(revert);
          delete w.comments;
          return;
        }
        if (!Array.isArray(raw)) {
          throw new LakarError('SCHEMA_INVALID', `setComments: comments must be a CommentThread array or null, not ${JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'setComments takes an array of whole CommentThreads ({id, pageId, nodeId?, x, y, status, messages[]}) or null',
          });
        }
        const next: CommentThread[] = [];
        raw.forEach((t, i) => {
          const r = CommentThread.safeParse(t);
          if (!r.success) throw new LakarError('SCHEMA_INVALID', `setComments comments[${i}]: ${zodToLakarError(r.error, 'CommentThread').message}`, {
            hint: 'setComments takes an array of whole CommentThreads ({id, pageId, nodeId?, x, y, status, messages[]}) or null',
          });
          next.push(r.data);
        });
        if (!sameValue(w.comments ?? null, next.length ? next : null)) undo(revert);
        if (next.length === 0) delete w.comments;
        else w.comments = next;
      });
    },

    insertPage(raw, index) {
      return op('insertPage', (w, undo) => {
        if (!isPlainObject(raw)) {
          throw new LakarError('SCHEMA_INVALID', `insertPage: page must be an object {id, name, children}, not ${Array.isArray(raw) ? 'array' : JSON.stringify(raw) ?? 'undefined'}`, {
            hint: 'insertPage takes a whole stored page (e.g. from the inverse of removePage)',
          });
        }
        const parsed = Page.safeParse(raw);
        if (!parsed.success) throw zodToLakarError(parsed.error, 'insertPage');
        const page = parsed.data;
        if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > w.pages.length)) {
          throw new LakarError('SCHEMA_INVALID', `insertPage: index must be an integer 0..${w.pages.length}, not ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = position in the pages list; omit index to put it at the end',
          });
        }
        // The page ID + all node IDs inside it must be unique (the payload carries its own IDs).
        const fresh = [page.id, ...page.children.flatMap((b) => subtree(b).map((n) => n.id))];
        const taken = new Set(collectIds(w));
        const seen = new Set<string>();
        for (const nid of fresh) {
          if (taken.has(nid) || seen.has(nid)) {
            throw new LakarError('CONFLICT', `insertPage: ID ${nid} is already used in the document`, {
              hint: 'a page with this ID already exists (e.g. an undo already applied); reload the document',
            });
          }
          seen.add(nid);
        }
        w.pages.splice(index ?? w.pages.length, 0, page);
        for (const nid of fresh) ids.reserve(nid);
        undo({ op: 'removePage', id: page.id });
        return page.id;
      });
    },

    removePage(id) {
      op('removePage', (w, undo) => {
        const pid = requireId('removePage', 'id', id);
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `removePage: page ${pid} does not exist`, { hint: 'use a page id from list_pages' });
        }
        if (w.pages.length <= 1) {
          throw new LakarError('SCHEMA_INVALID', 'removePage: cannot remove the last page of the document', { hint: 'a document needs at least one page' });
        }
        const page = w.pages.splice(i, 1)[0]!;
        // Comment threads of this page are removed too: `pageId` is required by the CommentThread schema,
        // so they must not dangle on a page that no longer exists. The inverse restores
        // the whole comment list (setComments replays before insertPage; the two are independent).
        if (w.comments?.some((t) => t.pageId === pid)) {
          undo({ op: 'setComments', comments: host.structuredClone(w.comments) });
          const kept = w.comments.filter((t) => t.pageId !== pid);
          if (kept.length) w.comments = kept;
          else delete w.comments;
        }
        // The inverse stores the page content + position (undo restores it whole in the same place).
        undo({ op: 'insertPage', page: host.structuredClone(page), index: i });
        // Code prototypes of this page are removed too; they are restored after the page exists again.
        const gone = (w.codePrototypes ?? []).filter((p) => p.pageId === pid);
        if (gone.length) {
          setCodePrototypes(w, w.codePrototypes!.filter((p) => p.pageId !== pid));
          for (const p of gone) undo({ op: 'addCodePrototype', prototype: { ...p } });
        }
      });
    },

    addCodePrototype(raw) {
      return op('addCodePrototype', (w, undo) => {
        const r = CodePrototype.safeParse(raw);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'addCodePrototype').message, { hint: CODE_PROTOTYPE_HINT });
        const list = w.codePrototypes ?? [];
        if (list.length >= CODE_PROTOTYPES_MAX) {
          throw new LakarError('SCHEMA_INVALID', `addCodePrototype: the document already has ${list.length} prototypes (max ${CODE_PROTOTYPES_MAX})`, { hint: 'remove unused prototypes first' });
        }
        if (!w.pages.some((p) => p.id === r.data.pageId)) {
          throw new LakarError('SCHEMA_INVALID', `addCodePrototype: page ${r.data.pageId} does not exist`, { hint: 'use a page id from list_pages' });
        }
        if (collectIds(w).includes(r.data.id)) {
          throw new LakarError('CONFLICT', `addCodePrototype: ID ${r.data.id} is already used in the document`, { hint: 'a prototype with this ID already exists; reload the document' });
        }
        ids.reserve(r.data.id);
        setCodePrototypes(w, [...list, r.data]);
        undo({ op: 'removeCodePrototype', id: r.data.id });
        return r.data.id;
      });
    },

    updateCodePrototype(id, patch) {
      op('updateCodePrototype', (w, undo) => {
        const { list, i } = codePrototypeAt(w, 'updateCodePrototype', id);
        if (!isPlainObject(patch) || Object.keys(patch).some((k) => !(CODE_PROTOTYPE_PATCH_KEYS as readonly string[]).includes(k))) {
          throw new LakarError('SCHEMA_INVALID', `updateCodePrototype: patch must be an object with ${CODE_PROTOTYPE_PATCH_KEYS.join('/')}`, { hint: CODE_PROTOTYPE_HINT });
        }
        const old = list[i]!;
        const merged: Record<string, unknown> = { ...old, ...patch };
        for (const k of ['html', 'url', 'sourceId']) if (merged[k] === null) delete merged[k];
        const r = CodePrototype.safeParse(merged);
        if (!r.success) throw new LakarError('SCHEMA_INVALID', zodToLakarError(r.error, 'updateCodePrototype').message, { hint: CODE_PROTOTYPE_HINT });
        const revert: Record<string, unknown> = {};
        for (const k of CODE_PROTOTYPE_PATCH_KEYS) if (old[k] !== r.data[k]) revert[k] = old[k] ?? null;
        if (!Object.keys(revert).length) return;
        undo({ op: 'updateCodePrototype', id: old.id, patch: revert });
        setCodePrototypes(w, list.with(i, r.data));
      });
    },

    removeCodePrototype(id) {
      op('removeCodePrototype', (w, undo) => {
        const { list, i } = codePrototypeAt(w, 'removeCodePrototype', id);
        undo({ op: 'addCodePrototype', prototype: { ...list[i]! } });
        setCodePrototypes(w, list.filter((_, j) => j !== i));
      });
    },

    setPageBackground(id, background) {
      op('setPageBackground', (w, undo) => {
        const pid = requireId('setPageBackground', 'id', id);
        if (background !== null && (typeof background !== 'string' || !/^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/.test(background))) {
          throw new LakarError('SCHEMA_INVALID', `setPageBackground: background must be hex #RRGGBB/#RRGGBBAA or null, not ${JSON.stringify(background) ?? 'undefined'}`, {
            hint: 'setPageBackground takes {id, background}; null restores the default background',
          });
        }
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) throw new LakarError('SCHEMA_INVALID', `setPageBackground: page ${pid} does not exist`, { hint: 'use a page id from list_pages' });
        const prev = (w.pages[i] as { background?: string }).background ?? null;
        if (prev === background) return;
        undo({ op: 'setPageBackground', id: pid, background: prev });
        const { background: _old, ...rest } = w.pages[i] as typeof w.pages[number] & { background?: string };
        w.pages[i] = (background === null ? rest : { ...rest, background }) as typeof w.pages[number];
      });
    },

    renamePage(id, name) {
      op('renamePage', (w, undo) => {
        const pid = requireId('renamePage', 'id', id);
        if (typeof name !== 'string' || name.trim() === '') {
          throw new LakarError('SCHEMA_INVALID', `renamePage: name must be a non-empty string, not ${JSON.stringify(name) ?? 'undefined'}`, {
            hint: 'renamePage takes {id, name}; id = a page ID from list_pages',
          });
        }
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `renamePage: page ${pid} does not exist`, { hint: 'use a page id from list_pages' });
        }
        const prev = w.pages[i]!.name;
        if (prev === name) return;
        undo({ op: 'renamePage', id: pid, name: prev });
        w.pages[i] = { ...w.pages[i]!, name };
      });
    },

    movePage(id, index) {
      op('movePage', (w, undo) => {
        const pid = requireId('movePage', 'id', id);
        const i = w.pages.findIndex((p) => p.id === pid);
        if (i < 0) {
          throw new LakarError('SCHEMA_INVALID', `movePage: page ${pid} does not exist`, { hint: 'use a page id from list_pages' });
        }
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= w.pages.length) {
          throw new LakarError('SCHEMA_INVALID', `movePage: index must be an integer 0..${w.pages.length - 1}, not ${JSON.stringify(index) ?? 'undefined'}`, {
            hint: 'index = target position in the pages list (0 = leftmost)',
          });
        }
        if (i === index) return;
        undo({ op: 'movePage', id: pid, index: i });
        const page = w.pages.splice(i, 1)[0]!;
        w.pages.splice(index, 0, page);
      });
    },

    commit(description) {
      const w = live();
      work = undefined;
      if (ops.size === 0) return { doc, entry: null, created: [], inverse: [], updates: [] };
      const inverse = inverses.reverse().flat();
      // AD-11: a new token from a flat value gets its type from how it is used (other slot refs are detached), like the migration.
      const fresh = [...pendingFlat].filter((n) => Object.hasOwn(w.tokens ?? {}, n));
      if (fresh.length) {
        const flat = Object.fromEntries(fresh.map((n) => [n, w.tokens![n]!.value]));
        const inferred = inferTokens(flat, w.pages);
        w.tokens = { ...w.tokens, ...(inferred.tokens as Record<string, TokenDefT>) };
        if (inferred.detached > 0) {
          // A ref detached by inference may be in a node the ops did not touch: restore it first (AD-8).
          const pre = indexNodes(w);
          const post = indexNodes({ ...w, pages: inferred.pages as Doc['pages'] });
          const restore: DocOp[] = [];
          for (const [nid, hit] of post) {
            const old = pre.get(nid);
            const revert = old && revertPatch(old.node, hit.node);
            if (revert) restore.push({ op: 'update', id: nid, patch: revert });
          }
          inverse.unshift(...restore);
        }
        w.pages = inferred.pages as Doc['pages'];
      }
      // A new token name that maps to the same CSS variable as another token → CONFLICT (at commit).
      assertNoCssVarCollision(doc.tokens, w.tokens);
      // AD-16: an unknown token ref → TOKEN_UNKNOWN, a wrong token type → SCHEMA_INVALID, both at
      // commit. The transaction is already closed; the original document is untouched (the working copy is dropped).
      resolveDocument(w);
      w.rev = doc.rev + 1;
      const opsSummary = [...ops].map(([kind, n]) => `${kind}×${n}`).join(', ');
      const entry: HistoryEntry = { rev: w.rev, sessionId: opts.sessionId, description, opsSummary, at: now().toISOString() };
      const index = indexNodes(w);
      const created: CreatedEntry[] = [];
      for (const cid of createdIds) {
        const hit = index.get(cid);
        if (hit) created.push({ id: cid, name: hit.node.name, path: hit.path });
      }
      return { doc: w, entry, created, inverse, updates };
    },

    rollback() {
      work = undefined;
    },
  };
}

export type TransactOptions = TransactionOptions & { description: string };

/**
 * Runs `body` inside one transaction. The body throws → full rollback and the error is rethrown
 * (original document intact, no history entry). The body finishes → commit; a commit failure (e.g. TOKEN_UNKNOWN)
 * is thrown too. The body must not commit/rollback itself.
 */
export async function transact<T>(doc: Doc, opts: TransactOptions, body: (tx: Transaction) => T | Promise<T>): Promise<{ value: T } & CommitResult> {
  const { description, ...txOpts } = opts;
  const tx = beginTransaction(doc, txOpts);
  let value: T;
  try {
    value = await body(tx);
  } catch (e) {
    if (tx.open) tx.rollback();
    throw e;
  }
  if (!tx.open) throw new Error('transact: the body must not commit/rollback itself');
  return { value, ...tx.commit(description) };
}
