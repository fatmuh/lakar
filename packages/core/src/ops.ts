// JSON ops of the viewer ops route (AD-7): validates the shape of each op, then runs it through the same `Transaction` as
// the `execute` API, so node/patch/token content is validated with the same messages and codes. Ops are addressed by
// ID; a node made by an earlier op in the same list is addressed with `"@<ref>"`. No IO.
import { LakarError, OPS_MAX, OP_REF_PATTERN, type DocOp, type DocOpKind, type ResetOverrideScope } from '@lakar/schema';
import { isPlainObject } from './object.js';
import type { Transaction } from './transaction.js';

const OP_KEYS: Record<DocOpKind, { required: readonly string[]; optional: readonly string[] }> = {
  add: { required: ['parentId', 'node'], optional: ['ref'] },
  update: { required: ['id', 'patch'], optional: [] },
  replace: { required: ['id', 'node'], optional: [] },
  move: { required: ['id', 'parentId'], optional: ['index'] },
  duplicate: { required: ['id'], optional: ['patch', 'ref'] },
  remove: { required: ['id'], optional: [] },
  insert: { required: ['parentId', 'node'], optional: ['index'] },
  setTokens: { required: ['tokens'], optional: [] },
  setTokenModes: { required: ['modes'], optional: [] },
  setFlows: { required: ['flows'], optional: [] },
  setInteractions: { required: ['id', 'interactions'], optional: [] },
  renameToken: { required: ['from', 'to'], optional: [] },
  setKeyframes: { required: ['keyframes'], optional: [] },
  setIcons: { required: ['icons'], optional: [] },
  setFonts: { required: ['fonts'], optional: [] },
  renameKeyframe: { required: ['from', 'to'], optional: [] },
  setComponent: { required: ['id', 'component'], optional: [] },
  resetOverride: { required: ['id'], optional: ['props', 'scope'] },
  detach: { required: ['id'], optional: ['ref'] },
  // Document-level ops (not nodes): used by the sync client for comment/page mutations.
  setComments: { required: ['comments'], optional: [] },
  insertPage: { required: ['page'], optional: ['index'] },
  removePage: { required: ['id'], optional: [] },
  renamePage: { required: ['id', 'name'], optional: [] },
  setPageBackground: { required: ['id', 'background'], optional: [] },
  movePage: { required: ['id', 'index'], optional: [] },
  addCodePrototype: { required: ['prototype'], optional: [] },
  updateCodePrototype: { required: ['id', 'patch'], optional: [] },
  removeCodePrototype: { required: ['id'], optional: [] },
};

const OPS_HINT =
  'send {ops:[{op:"update", id, patch}, {op:"add", parentId, node, ref?}, {op:"move", id, parentId, index?}, …]}; op: ' +
  Object.keys(OP_KEYS).join(' | ') +
  '; new nodes of the same request are addressed as "@<ref>"';

const show = (v: unknown): string => (Array.isArray(v) ? 'array' : (JSON.stringify(v) ?? 'undefined'));

/** Wraps the error of op `i` with the prefix `ops[i] ` (code, hint, retryable unchanged). */
function atOp(i: number, e: unknown): unknown {
  if (!(e instanceof LakarError)) return e;
  return new LakarError(e.code, `ops[${i}] ${e.message}`, { hint: e.hint, retryable: e.retryable });
}

/** Validated op shape (strict keys); node/patch content is validated by `Transaction`. */
function checkShape(raw: unknown): DocOp {
  if (!isPlainObject(raw)) throw new LakarError('SCHEMA_INVALID', `an op must be an object {op, …}, not ${show(raw)}`, { hint: OPS_HINT });
  const kind = raw.op;
  if (typeof kind !== 'string' || !Object.hasOwn(OP_KEYS, kind)) {
    throw new LakarError('SCHEMA_INVALID', `unknown op: ${show(kind)}`, { hint: OPS_HINT });
  }
  const spec = OP_KEYS[kind as DocOpKind];
  const extra = Object.keys(raw).filter((k) => k !== 'op' && !spec.required.includes(k) && !spec.optional.includes(k));
  if (extra.length) throw new LakarError('SCHEMA_INVALID', `${kind}: unknown key ${extra.join(', ')}`, { hint: OPS_HINT });
  const missing = spec.required.filter((k) => !Object.hasOwn(raw, k));
  if (missing.length) throw new LakarError('SCHEMA_INVALID', `${kind}: required key ${missing.join(', ')} is missing`, { hint: OPS_HINT });
  if (raw.ref !== undefined && (typeof raw.ref !== 'string' || !OP_REF_PATTERN.test(raw.ref))) {
    throw new LakarError('SCHEMA_INVALID', `${kind}: ref must match ${OP_REF_PATTERN.source}, not ${show(raw.ref)}`, { hint: OPS_HINT });
  }
  return raw as DocOp;
}

export type ApplyOpsResult = {
  /** Local ref → ID of the created node (how the client learns the new ID per op). */
  refs: Record<string, string>;
};

/**
 * Runs `ops` in order on `tx`. The error of the first failing op is thrown with prefix `ops[i] `; the caller
 * (usually `transact`) rolls back the whole transaction. Does not commit.
 */
export function applyOps(tx: Transaction, ops: unknown): ApplyOpsResult {
  if (!Array.isArray(ops)) throw new LakarError('SCHEMA_INVALID', `ops must be an array, not ${show(ops)}`, { hint: OPS_HINT });
  if (ops.length === 0) throw new LakarError('SCHEMA_INVALID', 'ops is empty', { hint: OPS_HINT });
  if (ops.length > OPS_MAX) throw new LakarError('SCHEMA_INVALID', `ops at most ${OPS_MAX} per request, got ${ops.length}`, { hint: 'split into several requests' });
  // No prototype: refs like "__proto__" or "constructor" stay ordinary keys.
  const refs: Record<string, string> = Object.create(null) as Record<string, string>;
  /** `"@ref"` → ID; otherwise the value as is (validated by the core op). */
  const addr = (v: unknown): unknown => {
    if (typeof v !== 'string' || !v.startsWith('@')) return v;
    // `"@ref/…"` = composite address inside an instance made by an earlier op (e.g. "@card/Tttttt01").
    const slash = v.indexOf('/');
    const name = slash < 0 ? v.slice(1) : v.slice(1, slash);
    if (!Object.hasOwn(refs, name)) {
      throw new LakarError('SCHEMA_INVALID', `unknown ref ${v}`, { hint: 'a ref is used after the add/duplicate/detach op with that ref in this ops list' });
    }
    return slash < 0 ? refs[name] : `${refs[name]}${v.slice(slash)}`;
  };
  ops.forEach((raw, i) => {
    try {
      const o = checkShape(raw);
      if ((o.op === 'add' || o.op === 'duplicate' || o.op === 'detach') && o.ref !== undefined && Object.hasOwn(refs, o.ref)) {
        throw new LakarError('SCHEMA_INVALID', `${o.op}: ref ${JSON.stringify(o.ref)} is already used`, { hint: 'use a unique ref per request' });
      }
      let id: string | undefined;
      switch (o.op) {
        case 'add':
          id = tx.add(addr(o.parentId) as string | null, o.node);
          break;
        case 'update':
          tx.update(addr(o.id) as string, o.patch);
          break;
        case 'replace':
          tx.replace(addr(o.id) as string, o.node);
          break;
        case 'move':
          tx.move(addr(o.id) as string, addr(o.parentId) as string | null, o.index);
          break;
        case 'duplicate':
          id = tx.duplicate(addr(o.id) as string, o.patch);
          break;
        case 'remove':
          tx.remove(addr(o.id) as string);
          break;
        case 'insert':
          id = tx.insert(addr(o.parentId) as string | null, o.node, o.index);
          break;
        case 'setTokens':
          tx.setTokens(o.tokens);
          break;
        case 'setTokenModes':
          tx.setTokenModes(o.modes);
          break;
        case 'setFlows':
          tx.setFlows(o.flows);
          break;
        case 'setInteractions':
          tx.setInteractions(addr(o.id) as string, o.interactions);
          break;
        case 'renameToken':
          tx.renameToken(o.from, o.to);
          break;
        case 'setKeyframes':
          tx.setKeyframes(o.keyframes);
          break;
        case 'setIcons':
          tx.setIcons(o.icons);
          break;
        case 'setFonts':
          tx.setFonts(o.fonts);
          break;
        case 'renameKeyframe':
          tx.renameKeyframe(o.from, o.to);
          break;
        case 'setComponent':
          tx.setComponent(addr(o.id) as string, o.component);
          break;
        case 'resetOverride':
          tx.resetOverride(addr(o.id) as string, o.props, o.scope);
          break;
        case 'detach':
          id = tx.detach(addr(o.id) as string) ?? undefined;
          break;
        case 'setComments':
          tx.setComments(o.comments);
          break;
        case 'insertPage':
          tx.insertPage(o.page, o.index);
          break;
        case 'removePage':
          tx.removePage(addr(o.id) as string);
          break;
        case 'renamePage':
          tx.renamePage(addr(o.id) as string, o.name);
          break;
        case 'setPageBackground':
          tx.setPageBackground(addr(o.id) as string, o.background);
          break;
        case 'movePage':
          tx.movePage(addr(o.id) as string, o.index);
          break;
        case 'addCodePrototype':
          tx.addCodePrototype(o.prototype);
          break;
        case 'updateCodePrototype':
          tx.updateCodePrototype(o.id, o.patch);
          break;
        case 'removeCodePrototype':
          tx.removeCodePrototype(o.id);
          break;
      }
      if ((o.op === 'add' || o.op === 'duplicate' || o.op === 'detach') && o.ref !== undefined && id !== undefined) refs[o.ref] = id;
    } catch (e) {
      throw atOp(i, e);
    }
  });
  return { refs };
}

/**
 * Wraps `tx` in a `Transaction` facade that records each call as an equivalent `DocOp`
 * (for the sync client: an `execute` snippet runs on a local replica, its ops are sent to the server and
 * applied there again with a deterministic seed). IDs minted in this transaction are returned to
 * the caller, recorded as `ref`, and written as `"@<ref>"` in the `id`/`parentId` field of later ops,
 * exactly the `addr` mechanism of `applyOps`.
 *
 * Documented limit (same as the ops route): references to minted IDs inside the `node`/`patch`/
 * `component` payload (e.g. `componentId`, `binds[].nodeId`) and inner node IDs minted by `duplicate`/`detach`/
 * expansion cannot be addressed as `"@<ref>"`; such ops fail with `SCHEMA_INVALID` on replay.
 */
export function recordOps(tx: Transaction): { tx: Transaction; ops: DocOp[]; localRefs: Record<string, string> } {
  const ops: DocOp[] = [];
  /** Op ref (`r1`, …) → local preview ID; used by the daemon to map feedback to the final room IDs. */
  const localRefs: Record<string, string> = Object.create(null) as Record<string, string>;
  /** Minted ID (return value of add/duplicate/detach) → local ref name. */
  const minted = new Map<string, string>();
  let n = 0;
  /** Address `v` that starts with a minted ID → `"@<ref>"` (composite segments `/…` are kept). */
  const remap = <T>(v: T): T => {
    if (typeof v !== 'string') return v;
    const slash = v.indexOf('/');
    const head = slash < 0 ? v : v.slice(0, slash);
    const ref = minted.get(head);
    return (ref === undefined ? v : `@${ref}${slash < 0 ? '' : v.slice(slash)}`) as T;
  };
  /** Registers the result ID of a minting op; `undefined`/`null` (e.g. detach removed the root) → no ref. */
  const ref = (id: string | null | undefined): string | undefined => {
    if (id === null || id === undefined) return undefined;
    const r = `r${++n}`;
    minted.set(id, r);
    localRefs[r] = id;
    return r;
  };
  const opt = <K extends string, V>(key: K, v: V | undefined): Record<K, V> => (v === undefined ? {} : { [key]: v }) as Record<K, V>;
  const rec: Transaction = {
    add(parentId, node) {
      const id = tx.add(parentId, node);
      ops.push({ op: 'add', parentId: remap(parentId), node: node as Record<string, unknown>, ...opt('ref', ref(id)) });
      return id;
    },
    update(id, patch) {
      tx.update(id, patch);
      ops.push({ op: 'update', id: remap(id), patch: patch as Record<string, unknown> });
    },
    replace(id, node) {
      tx.replace(id, node);
      ops.push({ op: 'replace', id: remap(id), node: node as Record<string, unknown> });
    },
    move(id, parentId, index) {
      tx.move(id, parentId, index);
      ops.push({ op: 'move', id: remap(id), parentId: remap(parentId), ...opt('index', index) });
    },
    duplicate(id, patch) {
      const nid = tx.duplicate(id, patch);
      ops.push({ op: 'duplicate', id: remap(id), ...opt('patch', patch as Record<string, unknown> | undefined), ...opt('ref', ref(nid)) });
      return nid;
    },
    remove(id) {
      tx.remove(id);
      ops.push({ op: 'remove', id: remap(id) });
    },
    insert(parentId, node, index) {
      const id = tx.insert(parentId, node, index);
      ops.push({ op: 'insert', parentId: remap(parentId), node: node as Record<string, unknown>, ...opt('index', index) });
      return id;
    },
    setTokens(map) {
      tx.setTokens(map);
      ops.push({ op: 'setTokens', tokens: map as Record<string, unknown> });
    },
    setTokenModes(modes) {
      tx.setTokenModes(modes);
      ops.push({ op: 'setTokenModes', modes: modes as string[] | null });
    },
    renameToken(from, to) {
      tx.renameToken(from, to);
      ops.push({ op: 'renameToken', from: String(from), to: String(to) });
    },
    setKeyframes(map) {
      tx.setKeyframes(map);
      ops.push({ op: 'setKeyframes', keyframes: map as Record<string, unknown> });
    },
    setIcons(map) {
      tx.setIcons(map);
      ops.push({ op: 'setIcons', icons: map as Record<string, unknown> });
    },
    setFonts(map) {
      tx.setFonts(map);
      ops.push({ op: 'setFonts', fonts: map as Record<string, unknown> });
    },
    renameKeyframe(from, to) {
      tx.renameKeyframe(from, to);
      ops.push({ op: 'renameKeyframe', from: String(from), to: String(to) });
    },
    setComponent(id, component) {
      tx.setComponent(id, component);
      ops.push({ op: 'setComponent', id: remap(id), component: component as Record<string, unknown> | null });
    },
    resetOverride(address, props, scope) {
      tx.resetOverride(address, props, scope);
      ops.push({ op: 'resetOverride', id: remap(address), ...opt('props', props as string[] | undefined), ...opt('scope', scope as ResetOverrideScope | undefined) });
    },
    detach(id) {
      const nid = tx.detach(id);
      ops.push({ op: 'detach', id: remap(id), ...opt('ref', ref(nid)) });
      return nid;
    },
    setComments(comments) {
      tx.setComments(comments);
      ops.push({ op: 'setComments', comments: comments as Record<string, unknown>[] | null });
    },
    setFlows(flows) {
      tx.setFlows(flows);
      ops.push({ op: 'setFlows', flows: flows as Record<string, unknown>[] | null });
    },
    setInteractions(id, interactions) {
      tx.setInteractions(id, interactions);
      ops.push({ op: 'setInteractions', id: remap(id), interactions: interactions as Record<string, unknown>[] | null });
    },
    insertPage(page, index) {
      const id = tx.insertPage(page, index);
      ops.push({ op: 'insertPage', page: page as Record<string, unknown>, ...opt('index', index) });
      return id;
    },
    removePage(id) {
      tx.removePage(id);
      ops.push({ op: 'removePage', id });
    },
    renamePage(id, name) {
      tx.renamePage(id, name);
      ops.push({ op: 'renamePage', id: remap(String(id)), name: String(name) });
    },
    setPageBackground(id, background) {
      tx.setPageBackground(id, background);
      ops.push({ op: 'setPageBackground', id: remap(String(id)), background: background as string | null });
    },
    movePage(id, index) {
      tx.movePage(id, index);
      ops.push({ op: 'movePage', id: remap(String(id)), index: index as number });
    },
    addCodePrototype(prototype) {
      const id = tx.addCodePrototype(prototype);
      ops.push({ op: 'addCodePrototype', prototype: prototype as Record<string, unknown> });
      return id;
    },
    updateCodePrototype(id, patch) {
      tx.updateCodePrototype(id, patch);
      ops.push({ op: 'updateCodePrototype', id: String(id), patch: patch as Record<string, unknown> });
    },
    removeCodePrototype(id) {
      tx.removeCodePrototype(id);
      ops.push({ op: 'removeCodePrototype', id: String(id) });
    },
    view: () => tx.view(),
    commit: (description) => tx.commit(description),
    rollback: () => tx.rollback(),
    get open() {
      return tx.open;
    },
  };
  return { tx: rec, ops, localRefs };
}
