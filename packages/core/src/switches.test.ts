// Interactive states (v27) through the ops: writing and undoing them, old files, and where `scrollTo` points after a copy.
import { describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, analyzePrototypeFlows, type LakarDocument } from '@lakar/schema';
import { applyOps, beginTransaction, createDocument, migrateDocument, parseDocument } from './index.js';

type Raw = Record<string, any>;
const TABS = { id: 'tabs', name: 'Tabs', states: ['Overview', 'Pricing'] };
const HIDE = [{ switch: 'tabs', states: ['Pricing'], hidden: true }];
const click = (action: Raw) => [{ id: 'Inter001', trigger: 'click', action }];

/** A board with a button that scrolls to a section and one that moves a switch. */
function build() {
  const tx = beginTransaction(createDocument(), { sessionId: 's' });
  const board = tx.add(null, { type: 'board', name: 'Page', x: 0, y: 0, width: 400, height: 800, screen: 'app', switches: [TABS] });
  const far = tx.add(board, { type: 'frame', name: 'Far', width: 100, height: 100, stateStyles: HIDE });
  const button = tx.add(board, { type: 'frame', name: 'Button', width: 100, height: 40 });
  tx.setInteractions(button, click({ kind: 'scrollTo', nodeId: far }));
  return { doc: tx.commit('build').doc, board, far, button };
}
const boards = (doc: LakarDocument) => doc.pages[0]!.children as Raw[];
const edit = (doc: LakarDocument, f: (tx: ReturnType<typeof beginTransaction>) => void) => {
  const tx = beginTransaction(doc, { sessionId: 's' });
  f(tx);
  return tx.commit('edit');
};

describe('switches in ops', () => {
  it('update writes and removes them; undo brings back what was there', () => {
    const { doc, board, far } = build();
    const r = edit(doc, (tx) => {
      tx.update(board, { switches: null });
      tx.update(far, { stateStyles: [{ switch: 'tabs', states: ['Pricing'], props: { opacity: 0.5 } }] });
    });
    expect(boards(r.doc)[0]!.switches).toBeUndefined();
    expect(boards(r.doc)[0]!.children[0].stateStyles[0].props).toEqual({ opacity: 0.5 });
    expect(edit(r.doc, (tx) => void applyOps(tx, r.inverse)).doc.pages).toEqual(doc.pages);
  });

  it('wrong values are refused and name the problem', () => {
    const { doc, board, far } = build();
    const fails = (f: (tx: ReturnType<typeof beginTransaction>) => void) => {
      try {
        edit(doc, f);
      } catch (e) {
        return `${(e as { code: string }).code} ${(e as Error).message}`;
      }
      return '';
    };
    expect(fails((tx) => tx.update(board, { switches: [TABS, TABS] }))).toMatch(/^SCHEMA_INVALID .*more than once/);
    expect(fails((tx) => tx.update(far, { stateStyles: [{ switch: 'tabs', states: ['Pricing'] }] }))).toMatch(/^SCHEMA_INVALID .*needs props or hidden:true/);
    expect(fails((tx) => tx.setInteractions(far, click({ kind: 'setSwitch', switchId: 'tabs' })))).toMatch(/^SCHEMA_INVALID .*either to/);
  });

  it('state looks on an instance are an override, so they can also be taken away', () => {
    const { doc, board, far } = build();
    const r = edit(doc, (tx) => {
      tx.setComponent(far, { props: [], slots: [] });
      const inst = tx.add(board, { type: 'instance', name: 'Copy', componentId: far });
      tx.update(inst, { stateStyles: null });
    });
    const inst = boards(r.doc)[0]!.children.at(-1);
    expect(inst.stateStyles).toBeUndefined();
    expect(Object.values(inst.overrides as Raw)).toEqual([{ stateStyles: null }]);
  });
});

describe('old files', () => {
  it('a v26 file opens and is v27 from then on, with nothing else changed; a newer one is refused', () => {
    const old = { ...build().doc, schemaVersion: 26 } as Raw;
    delete old.pages[0].children[0].switches;
    const before = structuredClone(old);
    expect(parseDocument(old)).toEqual({ ...before, schemaVersion: SCHEMA_VERSION });
    expect(old).toEqual(before);
    expect(() => migrateDocument({ ...old, schemaVersion: SCHEMA_VERSION + 1 })).toThrow(expect.objectContaining({ code: 'VERSION_MISMATCH' }));
  });
});

describe('copies', () => {
  it('a duplicated board has its own switches, and its scrollTo points at its own layer', () => {
    const { doc, board, far } = build();
    const r = edit(doc, (tx) => void tx.duplicate(board));
    const [first, copy] = boards(r.doc);
    expect(copy!.switches).toEqual([TABS]);
    expect(copy!.children[0].stateStyles).toEqual(HIDE);
    expect(copy!.children[1].interactions[0].action).toEqual({ kind: 'scrollTo', nodeId: copy!.children[0].id });
    expect(copy!.children[0].id).not.toBe(far);
    expect(first!.children[1].interactions[0].action.nodeId).toBe(far);
  });

  it('copying only the button keeps its target', () => {
    const { doc, button, far } = build();
    const r = edit(doc, (tx) => void tx.duplicate(button));
    expect(boards(r.doc)[0]!.children.slice(1).map((c: Raw) => c.interactions[0].action.nodeId)).toEqual([far, far]);
  });

  it('a target named in the overrides of a copied instance or breakpoint board follows too', () => {
    const { doc, board, far, button } = build();
    const made = edit(doc, (tx) => {
      tx.setComponent(button, { props: [], slots: [] });
      const inst = tx.add(board, { type: 'instance', name: 'Copy', componentId: button });
      tx.update(inst, { overrides: { [button]: { interactions: click({ kind: 'scrollTo', nodeId: far }) } } });
    });
    const r = edit(made.doc, (tx) => void tx.duplicate(board));
    const copy = boards(r.doc)[1]!;
    const action = (Object.values(copy.children.at(-1).overrides as Raw)[0] as Raw).interactions[0].action;
    expect(action).toEqual({ kind: 'scrollTo', nodeId: copy.children[0].id });
  });

  /** A page with a far layer, a component whose buttons scroll to its own layer, its root and the far layer, and an instance. */
  const withInstance = (overrides?: (ids: Raw) => Raw) => {
    const { doc, board, far } = build();
    const ids: Raw = { board, far };
    const made = edit(doc, (tx) => {
      ids.master = tx.add(board, { type: 'frame', name: 'Card', width: 100, height: 100 });
      ids.inner = tx.add(ids.master, { type: 'frame', name: 'Inner', width: 10, height: 10 });
      const go = (name: string, nodeId: string) => tx.add(ids.master, { type: 'frame', name, width: 10, height: 10, interactions: click({ kind: 'scrollTo', nodeId }) });
      ids.toInner = go('To inner', ids.inner);
      ids.toRoot = go('To root', ids.master);
      ids.toFar = go('To far', far);
      tx.setComponent(ids.master, { props: [], slots: [] });
      ids.inst = tx.add(board, { type: 'instance', name: 'Card copy', componentId: ids.master, ...(overrides ? { overrides: overrides(ids) } : {}) });
    });
    return { doc: made.doc, ids };
  };
  const targets = (inst: Raw) => Object.fromEntries(Object.entries((inst.overrides ?? {}) as Raw).map(([k, v]) => [k, v.interactions[0].action.nodeId]));

  it('the instance of a copied board keeps its component: what scrolls inside it stays, what scrolls to the board follows', () => {
    const { doc, ids } = withInstance(({ inner, toFar, toRoot, far, master }) => ({ [toFar]: { interactions: click({ kind: 'scrollTo', nodeId: inner }) }, [toRoot]: { interactions: click({ kind: 'scrollTo', nodeId: far }) }, [inner]: { interactions: click({ kind: 'scrollTo', nodeId: master }) } }));
    const r = edit(doc, (tx) => void tx.duplicate(ids.board));
    const copy = boards(r.doc)[1]!;
    const inst = copy.children.at(-1);
    expect(inst.componentId).toBe(ids.master);
    expect(targets(inst)).toEqual({ [ids.toFar]: ids.inner, [ids.toRoot]: copy.children[0].id, [ids.inner]: ids.master });
    expect(boards(r.doc)[0]).toEqual(boards(doc)[0]);
  });

  it('a scrollTo that comes from the component and leaves the instance becomes an override with the copied layer', () => {
    const { doc, ids } = withInstance();
    const r = edit(doc, (tx) => void tx.duplicate(ids.board));
    const copy = boards(r.doc)[1]!;
    expect(targets(copy.children.at(-1))).toEqual({ [ids.toFar]: copy.children[0].id });
    expect(analyzePrototypeFlows(r.doc).missingTargets).toEqual([]);
    expect(edit(r.doc, (tx) => void applyOps(tx, r.inverse)).doc.pages).toEqual(doc.pages);
    // Copying only the instance leaves it on the same board: nothing to change.
    const alone = edit(doc, (tx) => void tx.duplicate(ids.inst));
    expect(boards(alone.doc)[0]!.children.at(-1).overrides).toBeUndefined();
  });

  it('the same through a nested instance', () => {
    const { doc, ids } = withInstance();
    let outer = '';
    let nested = '';
    const made = edit(doc, (tx) => {
      const other = tx.add(null, { type: 'board', name: 'Parts', x: 900, y: 0, width: 400, height: 400, screen: 'app' });
      outer = tx.add(other, { type: 'frame', name: 'Outer', width: 100, height: 100 });
      nested = tx.add(outer, { type: 'instance', name: 'Nested', componentId: ids.master });
      tx.setComponent(outer, { props: [], slots: [] });
      tx.add(ids.board, { type: 'instance', name: 'Outer copy', componentId: outer });
    });
    const r = edit(made.doc, (tx) => void tx.duplicate(ids.board));
    const copy = boards(r.doc).find((b) => b.id !== ids.board && b.name.startsWith('Page'))!;
    expect(targets(copy.children.at(-1))).toEqual({ [`${nested}/${ids.toFar}`]: copy.children[0].id });
  });

  it('detaching an instance keeps a scrollTo to the root of the component inside it', () => {
    const { doc, ids } = withInstance();
    const r = edit(doc, (tx) => void tx.detach(ids.inst));
    const plain = boards(r.doc)[0]!.children.at(-1);
    expect(plain.children.slice(1).map((c: Raw) => c.interactions[0].action.nodeId)).toEqual([plain.children[0].id, plain.id, ids.far]);
  });

  it('detaching an instance turns its scrollTo into the new layer; undo turns it back', () => {
    const { doc, board } = build();
    const made = edit(doc, (tx) => {
      const master = tx.add(board, { type: 'frame', name: 'Card', width: 100, height: 100 });
      const inner = tx.add(master, { type: 'frame', name: 'Inner', width: 10, height: 10 });
      tx.add(master, { type: 'frame', name: 'Go', width: 10, height: 10, interactions: click({ kind: 'scrollTo', nodeId: inner }) });
      tx.setComponent(master, { props: [], slots: [] });
      tx.add(board, { type: 'instance', name: 'Card copy', componentId: master });
    });
    const inst = boards(made.doc)[0]!.children.at(-1).id as string;
    const r = edit(made.doc, (tx) => void tx.detach(inst));
    const plain = boards(r.doc)[0]!.children.at(-1);
    expect(plain.children[1].interactions[0].action.nodeId).toBe(plain.children[0].id);
    expect(edit(r.doc, (tx) => void applyOps(tx, r.inverse)).doc.pages).toEqual(made.doc.pages);
  });
});
