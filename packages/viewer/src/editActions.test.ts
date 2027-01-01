import { describe, expect, it } from 'vitest';
import type { Box, GeoNode } from './gesture.js';
import { actionState, enterChildId, planTidyUp, nudgeNodes, nudgeOps, normalizeEditedText, parentIdOf, planAction, resizeOps, rotateOps, selectAllIds, selectInverseIds, selectSimilarIds, selectionAfter, shortcutAction, siblingIdOf, swapFillOps, textEditPlan, textStyleOps, topMost, viewShortcut } from './editActions.js';
import { hitPath, indexGeo, marqueeSelect } from './gesture.js';

const node = (id: string, box: Box, opts: Partial<GeoNode> = {}): GeoNode => ({
  id,
  type: 'rect',
  name: id,
  box,
  parentId: undefined,
  absolute: false,
  x: 0,
  y: 0,
  layout: undefined,
  children: [],
  ...opts,
});
const tree = (n: GeoNode): GeoNode => {
  for (const c of n.children) {
    c.parentId = n.id;
    tree(c);
  }
  return n;
};

/**
 * Board B1 (100,100) column: A and C absolute, Row R (flow, R1..R3), absolute `none` frame F (F1, F2). Board B2 (600,100).
 */
function scene(): GeoNode[] {
  const b1 = tree(
    node('B1', { x: 100, y: 100, w: 400, h: 300 }, {
      type: 'board',
      absolute: true,
      x: 100,
      y: 100,
      layout: 'column',
      children: [
        node('A', { x: 120, y: 130, w: 50, h: 40 }, { absolute: true, x: 20, y: 30 }),
        node('C', { x: 200, y: 150, w: 60, h: 20 }, { absolute: true, x: 100, y: 50 }),
        node('R', { x: 100, y: 200, w: 400, h: 100 }, {
          type: 'frame',
          layout: 'row',
          children: [node('R1', { x: 100, y: 200, w: 100, h: 100 }), node('R2', { x: 200, y: 200, w: 100, h: 100 }), node('R3', { x: 300, y: 200, w: 100, h: 100 })],
        }),
        node('F', { x: 300, y: 300, w: 100, h: 80 }, {
          type: 'frame',
          layout: 'none',
          absolute: true,
          x: 200,
          y: 200,
          children: [node('F1', { x: 310, y: 310, w: 20, h: 20 }, { absolute: true, x: 10, y: 10 }), node('F2', { x: 350, y: 340, w: 30, h: 30 }, { absolute: true, x: 50, y: 40 })],
        }),
      ],
    }),
  );
  const b2 = node('B2', { x: 600, y: 100, w: 200, h: 200 }, { type: 'board', absolute: true, x: 600, y: 100, layout: 'column' });
  return [b1, b2];
}

describe('topMost', () => {
  it('drops members whose ancestor is selected and ids that do not exist', () => {
    const idx = indexGeo(scene());
    expect(topMost(idx, ['F1', 'F', 'zz', 'A', 'A']).map((n) => n.id)).toEqual(['F', 'A']);
  });
});

describe('group', () => {
  it('absolute nodes: absolute frame at the bounding box, children relative to it, frame at the topmost member\'s z position', () => {
    const p = planAction('group', scene(), ['C', 'A']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'add', parentId: 'B1', node: { type: 'frame', name: 'Group', layout: 'none', width: 140, height: 40, position: 'absolute', x: 20, y: 30 }, ref: 'group' },
      { op: 'move', id: 'A', parentId: '@group' },
      { op: 'update', id: 'A', patch: { position: 'absolute', x: 0, y: 0 } },
      { op: 'move', id: 'C', parentId: '@group' },
      { op: 'update', id: 'C', patch: { position: 'absolute', x: 80, y: 20 } },
      { op: 'move', id: '@group', parentId: 'B1', index: 0 },
    ]);
    expect(p && 'ops' in p && p.select).toEqual({ refs: ['group'] });
    expect(p && 'ops' in p && p.label).toBe('Group 2 layers');
  });
  it('flow children: flow frame (without x/y) at the first member\'s index', () => {
    const p = planAction('group', scene(), ['R3', 'R2']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'add', parentId: 'R', node: { type: 'frame', name: 'Group', layout: 'none', width: 200, height: 100 }, ref: 'group' },
      { op: 'move', id: 'R2', parentId: '@group' },
      { op: 'update', id: 'R2', patch: { position: 'absolute', x: 0, y: 0 } },
      { op: 'move', id: 'R3', parentId: '@group' },
      { op: 'update', id: 'R3', patch: { position: 'absolute', x: 100, y: 0 } },
      { op: 'move', id: '@group', parentId: 'R', index: 1 },
    ]);
  });
  it('different boards or parents → message', () => {
    expect(planAction('group', scene(), ['B1'])).toEqual({ error: "Boards can't be grouped" });
    expect(planAction('group', scene(), ['A', 'F1'])).toEqual({ error: 'Select layers in the same parent to group' });
    expect(planAction('group', scene(), [])).toBeUndefined();
  });
});

describe('ungroup', () => {
  it('absolute frame: children move to the parent at the frame\'s index with positions kept, frame removed', () => {
    const p = planAction('ungroup', scene(), ['F']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'move', id: 'F1', parentId: 'B1', index: 3 },
      { op: 'update', id: 'F1', patch: { position: 'absolute', x: 210, y: 210 } },
      { op: 'move', id: 'F2', parentId: 'B1', index: 4 },
      { op: 'update', id: 'F2', patch: { position: 'absolute', x: 250, y: 240 } },
      { op: 'remove', id: 'F' },
    ]);
    expect(p && 'ops' in p && p.select).toEqual({ ids: ['F1', 'F2'] });
  });
  it('flow frame in a flow parent: flow children stay flow', () => {
    const p = planAction('ungroup', scene(), ['R']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'move', id: 'R1', parentId: 'B1', index: 2 },
      { op: 'move', id: 'R2', parentId: 'B1', index: 3 },
      { op: 'move', id: 'R3', parentId: 'B1', index: 4 },
      { op: 'remove', id: 'R' },
    ]);
  });
  it('two frames in the same parent processed from the largest index; not a frame → undefined', () => {
    const p = planAction('ungroup', scene(), ['R', 'F']);
    const ops = p && 'ops' in p ? p.ops : [];
    expect(ops[0]).toEqual({ op: 'move', id: 'F1', parentId: 'B1', index: 3 });
    expect(ops.at(-1)).toEqual({ op: 'remove', id: 'R' });
    expect(planAction('ungroup', scene(), ['A', 'B1'])).toBeUndefined();
  });
});

describe('duplicate and delete', () => {
  it('absolute +10, board to the right + 40, flow without patch, selection = the copies', () => {
    const p = planAction('duplicate', scene(), ['A', 'B2', 'R1']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'duplicate', id: 'A', patch: { x: 30, y: 40 }, ref: 'dup0' },
      { op: 'duplicate', id: 'B2', patch: { x: 840 }, ref: 'dup1' },
      { op: 'duplicate', id: 'R1', ref: 'dup2' },
    ]);
    expect(p && 'ops' in p && p.select).toEqual({ refs: ['dup0', 'dup1', 'dup2'] });
  });
  it('removes only top nodes, one plan, selection cleared', () => {
    const p = planAction('delete', scene(), ['F1', 'F', 'A']);
    expect(p && 'ops' in p && p.ops).toEqual([
      { op: 'remove', id: 'F' },
      { op: 'remove', id: 'A' },
    ]);
    expect(p && 'ops' in p && p.select).toEqual({ ids: [] });
    expect(p && 'ops' in p && p.label).toBe('Delete 2 layers');
  });
});

describe('z order', () => {
  it('bring forward one and two adjacent members', () => {
    expect(planAction('forward', scene(), ['A'])).toMatchObject({ ops: [{ op: 'move', id: 'A', parentId: 'B1', index: 1 }], label: 'Bring forward A' });
    expect(planAction('forward', scene(), ['A', 'C'])).toMatchObject({
      ops: [
        { op: 'move', id: 'C', parentId: 'B1', index: 2 },
        { op: 'move', id: 'A', parentId: 'B1', index: 1 },
      ],
    });
  });
  it('frontmost → undefined; board send backward → parentId null', () => {
    expect(planAction('forward', scene(), ['F'])).toBeUndefined();
    expect(planAction('backward', scene(), ['A'])).toBeUndefined();
    expect(planAction('backward', scene(), ['B2'])).toMatchObject({ ops: [{ op: 'move', id: 'B2', parentId: null, index: 0 }] });
  });
});

describe('align and distribute', () => {
  it('align left to the bounding box; already aligned nodes get no op', () => {
    expect(planAction('align-left', scene(), ['A', 'C'])).toMatchObject({ ops: [{ op: 'update', id: 'C', patch: { x: 20 } }], label: 'Align left 2 layers' });
    expect(planAction('align-top', scene(), ['A', 'C'])).toMatchObject({ ops: [{ op: 'update', id: 'C', patch: { y: 30 } }] });
    expect(planAction('align-center', scene(), ['A', 'C'])).toMatchObject({
      ops: [
        { op: 'update', id: 'A', patch: { x: 65 } },
        { op: 'update', id: 'C', patch: { x: 60 } },
      ],
    });
  });
  it('flow nodes do not move; one absolute node → against the parent', () => {
    expect(planAction('align-bottom', scene(), ['R1', 'A'])).toMatchObject({ ops: [{ op: 'update', id: 'A', patch: { y: 160 } }] });
    expect(planAction('align-right', scene(), ['F1'])).toMatchObject({ ops: [{ op: 'update', id: 'F1', patch: { x: 80 } }] });
    expect(planAction('align-middle', scene(), ['B1'])).toBeUndefined();
  });
  it('distribute horizontal: ends fixed, equal spacing', () => {
    expect(planAction('distribute-h', scene(), ['F', 'A', 'C'])).toMatchObject({ ops: [{ op: 'update', id: 'C', patch: { x: 105 } }], label: 'Distribute horizontally 3 layers' });
    expect(planAction('distribute-v', scene(), ['A', 'C'])).toBeUndefined();
  });
  it('boards are aligned too (page x)', () => {
    expect(planAction('align-top', scene(), ['B1', 'B2'])).toBeUndefined();
    expect(planAction('align-left', scene(), ['B1', 'B2'])).toMatchObject({ ops: [{ op: 'update', id: 'B2', patch: { x: 100 } }] });
  });
});

describe('actionState', () => {
  it('the menu follows the selection structure', () => {
    const s = actionState(scene(), ['A', 'C']);
    expect(s).toMatchObject({ group: true, ungroup: false, duplicate: true, delete: true, forward: true, backward: false, 'align-left': true, 'distribute-h': false });
    expect(actionState(scene(), ['F'])).toMatchObject({ ungroup: true, group: true, 'align-left': true });
    expect(actionState(scene(), ['B1'])).toMatchObject({ group: false, ungroup: false, 'align-left': false, forward: true });
    expect(actionState(scene(), [])).toMatchObject({ group: false, duplicate: false, delete: false, forward: false });
    expect(actionState(scene(), ['R1', 'R2'])).toMatchObject({ group: true, 'align-left': false });
  });
});

describe('copy-png', () => {
  it('active for exactly one stored node (a board is allowed); inactive for empty, multi selection, or composite address', () => {
    expect(actionState(scene(), ['A'])['copy-png']).toBe(true);
    expect(actionState(scene(), ['B1'])['copy-png']).toBe(true);
    expect(actionState(scene(), [])['copy-png']).toBe(false);
    expect(actionState(scene(), ['A', 'C'])['copy-png']).toBe(false);
    expect(actionState(componentScene(), ['I/T'])['copy-png']).toBe(false);
    // Not a document op: the plan is always undefined (Viewer exports the PNG + writes the clipboard itself).
    expect(planAction('copy-png', scene(), ['A'])).toBeUndefined();
    expect(planAction('copy-png', scene(), ['B1'])).toBeUndefined();
  });
  it('Ctrl/⌘+Shift+C → copy-png; Ctrl/⌘+C → copy internal, Ctrl/⌘+X → cut', () => {
    const k = (key: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
      shortcutAction({ key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k('C', { ctrlKey: true, shiftKey: true })).toEqual({ action: 'copy-png' });
    expect(k('c', { metaKey: true, shiftKey: true })).toEqual({ action: 'copy-png' });
    expect(k('c', { ctrlKey: true })).toEqual({ copy: true });
    expect(k('x', { metaKey: true })).toEqual({ cut: true });
    // copyProps needs code (physical key), this helper fills empty code — tested in the block below.
    expect(k('x', { ctrlKey: true, shiftKey: true })).toBeUndefined();
  });
  it('Ctrl/⌘+Shift+V/R paste over/to replace; Ctrl/⌘+Alt+C/V properties; ⇧X swap fill', () => {
    const k = (key: string, code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
      shortcutAction({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k('v', 'KeyV', { ctrlKey: true, shiftKey: true })).toEqual({ pasteOver: true });
    expect(k('r', 'KeyR', { metaKey: true, shiftKey: true })).toEqual({ pasteReplace: true });
    expect(k('v', 'KeyV', { metaKey: true, altKey: true })).toEqual({ pasteProps: true });
    expect(k('c', 'KeyC', { ctrlKey: true, altKey: true })).toEqual({ copyProps: true });
    expect(k('x', 'KeyX', { shiftKey: true })).toEqual({ swapFill: true });
    // Alt+Shift+X: the Alt block wins first → not swapFill.
    expect(k('x', 'KeyX', { altKey: true, shiftKey: true })).toBeUndefined();
    // Ctrl+Shift+V while typing is still an intent — Viewer's typingTarget guard filters it.
  });
});

describe('nudge, select all, text', () => {
  it('nudge only absolute nodes', () => {
    expect(nudgeOps([{ id: 'A', name: 'A', absolute: true, x: 20, y: 30 }, { id: 'R1', name: 'R1', absolute: false, x: 0, y: 0 }], 10, -1)).toEqual({
      ops: [{ op: 'update', id: 'A', patch: { x: 30, y: 29 } }],
      label: 'Nudge A',
    });
    expect(nudgeOps([{ id: 'R1', name: 'R1', absolute: false, x: 0, y: 0 }], 1, 0)).toBeUndefined();
  });
  it('Ctrl+A uses the primary selection\'s scope', () => {
    expect(selectAllIds(scene(), [])).toEqual(['B1', 'B2']);
    expect(selectAllIds(scene(), ['B1'])).toEqual(['A', 'C', 'R', 'F']);
    expect(selectAllIds(scene(), ['B2'])).toEqual(['B2']);
    expect(selectAllIds(scene(), ['A', 'F1'])).toEqual(['F1', 'F2']);
  });
  it('text edit: same/empty cancels, label cut to 200', () => {
    expect(textEditPlan('t', 'T', 'Hi', 'Hi')).toBeUndefined();
    expect(textEditPlan('t', 'T', 'Hi', '  \n')).toBeUndefined();
    expect(textEditPlan('t', 'T', 'Hi', 'Hi\nthere')).toEqual({ ops: [{ op: 'update', id: 't', patch: { content: 'Hi\nthere' } }], label: 'Edit text T' });
    // Automatic names (default "Text"/name = old content) follow the new content; manual names are kept.
    expect(textEditPlan('t', 'Text', 'Text', 'Sign up\nnow')!.ops).toEqual([
      {
        op: 'update',
        id: 't',
        patch: { content: 'Sign up\nnow', name: 'Sign up' },
      },
    ]);
    expect(textEditPlan('t', 'Hi', 'Hi', 'Hello')!.ops).toEqual([{ op: 'update', id: 't', patch: { content: 'Hello', name: 'Hello' } }]);
    expect(textEditPlan('t', 'x'.repeat(300), 'a', 'b')!.label.length).toBe(200);
  });
  it('innerText normalization', () => {
    expect(normalizeEditedText('a\r\nb\n', true)).toBe('a\nb');
    expect(normalizeEditedText('a\n', false)).toBe('a\n');
  });
});

describe('review fixes', () => {
  it('an empty frame cannot be ungrouped (not a silent delete)', () => {
    const s = scene();
    s[0]!.children.push(node('E', { x: 100, y: 100, w: 10, h: 10 }, { type: 'frame', layout: 'none', absolute: true, parentId: 'B1' }));
    expect(planAction('ungroup', s, ['E'])).toBeUndefined();
    expect(actionState(s, ['E']).ungroup).toBe(false);
  });
  it('mixed absolute + flow group: flow frame, all members absolute relative to the bounding box', () => {
    const p = planAction('group', scene(), ['A', 'R']);
    const ops = p && 'ops' in p ? p.ops : [];
    expect(ops[0]).toEqual({ op: 'add', parentId: 'B1', node: { type: 'frame', name: 'Group', layout: 'none', width: 400, height: 170 }, ref: 'group' });
    expect(ops).toContainEqual({ op: 'update', id: 'A', patch: { position: 'absolute', x: 20, y: 0 } });
    expect(ops).toContainEqual({ op: 'update', id: 'R', patch: { position: 'absolute', x: 0, y: 70 } });
    expect(ops.at(-1)).toEqual({ op: 'move', id: '@group', parentId: 'B1', index: 0 });
  });
  it('duplicate rounds fractional x/y', () => {
    const s = scene();
    s[0]!.children[0]!.x = 20.4;
    expect(planAction('duplicate', s, ['A'])).toMatchObject({ ops: [{ op: 'duplicate', id: 'A', patch: { x: 30, y: 40 } }] });
  });
  it('shortcutAction maps keys to actions', () => {
    const k = (key: string, o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => shortcutAction({ key, code: o.code ?? '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k('Delete')).toEqual({ action: 'delete' });
    expect(k('Backspace')).toEqual({ action: 'delete' });
    expect(k('Delete', { shiftKey: true })).toBeUndefined();
    expect(k('g', { ctrlKey: true })).toEqual({ action: 'group' });
    expect(k('G', { metaKey: true, shiftKey: true })).toEqual({ action: 'ungroup' });
    expect(k('d', { ctrlKey: true })).toEqual({ action: 'duplicate' });
    expect(k('d', { ctrlKey: true, shiftKey: true })).toBeUndefined();
    expect(k(']', { ctrlKey: true, code: 'BracketRight' })).toEqual({ action: 'forward' });
    expect(k('[', { ctrlKey: true, code: 'BracketLeft' })).toEqual({ action: 'backward' });
    expect(k('å', { altKey: true, code: 'KeyA' })).toEqual({ action: 'align-left' });
    expect(k('h', { altKey: true, code: 'KeyH' })).toEqual({ action: 'align-center' });
    expect(k('H', { altKey: true, shiftKey: true, code: 'KeyH' })).toEqual({ action: 'distribute-h' });
    expect(k('V', { altKey: true, shiftKey: true, code: 'KeyV' })).toEqual({ action: 'distribute-v' });
    expect(k('A', { altKey: true, shiftKey: true, code: 'KeyA' })).toEqual({ action: 'unlayout' });
    expect(k('a', { ctrlKey: true })).toEqual({ selectAll: true });
    expect(k('ArrowRight')).toEqual({ nudge: [1, 0] });
    expect(k('ArrowUp', { shiftKey: true })).toEqual({ nudge: [0, -10] });
    expect(k('ArrowUp', { ctrlKey: true })).toBeUndefined();
    expect(k('x')).toBeUndefined();
  });
  it('selectionAfter: ids directly, refs mapped from the response, without select → unchanged', () => {
    expect(selectionAfter({ ops: [], label: 'x', select: { refs: ['group', 'missing'] } }, { group: 'G1' })).toEqual(['G1']);
    expect(selectionAfter({ ops: [], label: 'x', select: { ids: [] } }, {})).toEqual([]);
    expect(selectionAfter({ ops: [], label: 'x' }, {})).toBeUndefined();
  });
  it('nudgeNodes: x/y from the stored document, without x → 0, not in the document → geometry', () => {
    const stored: Record<string, Record<string, unknown>> = { A: { x: 25, y: 35 }, F1: {} };
    const nodes = nudgeNodes(scene(), ['A', 'F1', 'C', 'R1'], (id) => stored[id]);
    expect(nodes).toEqual([
      { id: 'A', name: 'A', absolute: true, x: 25, y: 35 },
      { id: 'F1', name: 'F1', absolute: true, x: 0, y: 0 },
      { id: 'C', name: 'C', absolute: true, x: 100, y: 50 },
      { id: 'R1', name: 'R1', absolute: false, x: 0, y: 0 },
    ]);
  });
});

/** Component scene: Row R holds instance I (composite contents I/T, I/B) and master M (child M1); ordinary frame F. */
function componentScene(): GeoNode[] {
  return [
    tree(
      node('B1', { x: 0, y: 0, w: 400, h: 400 }, {
        type: 'board',
        absolute: true,
        layout: 'column',
        children: [
          node('R', { x: 0, y: 0, w: 400, h: 100 }, {
            type: 'frame',
            layout: 'row',
            children: [
              node('I', { x: 0, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'instance', children: [node('I/T', { x: 0, y: 0, w: 50, h: 20 }, { type: 'text' }), node('I/B', { x: 0, y: 20, w: 100, h: 80 }, { type: 'frame', layout: 'column' })] }),
              node('M', { x: 100, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'column', component: 'master', children: [node('M1', { x: 100, y: 0, w: 50, h: 50 })] }),
              node('F', { x: 200, y: 0, w: 100, h: 100 }, { type: 'frame', layout: 'none', children: [node('F1', { x: 210, y: 10, w: 20, h: 20 }, { absolute: true, x: 10, y: 10 })] }),
            ],
          }),
        ],
      }),
    ),
  ];
}

describe('component actions (epic komponen story 4)', () => {
  it('create component: one node → setComponent; two nodes / instance → group + name + setComponent(@group)', () => {
    const s = componentScene();
    expect(planAction('create-component', s, ['F'])).toEqual({
      ops: [{ op: 'setComponent', id: 'F', component: { props: [], slots: [] } }],
      label: 'Create component F',
      select: { ids: ['F'] },
    });
    const multi = planAction('create-component', s, ['F', 'I']);
    expect(multi && 'ops' in multi && multi.ops.slice(-2)).toEqual([
      { op: 'update', id: '@group', patch: { name: 'Component' } },
      { op: 'setComponent', id: '@group', component: { props: [], slots: [] } },
    ]);
    expect(multi && 'ops' in multi && multi.ops[0]).toMatchObject({ op: 'add', parentId: 'R', ref: 'group' });
    expect(multi && 'select' in multi && multi.select).toEqual({ refs: ['group'] });
    const fromInstance = planAction('create-component', s, ['I']);
    expect(fromInstance && 'label' in fromInstance && fromInstance.label).toBe('Create component from I');
  });

  it('create component rejected: board, instance contents, master, inside a master, different parents', () => {
    const s = componentScene();
    expect(planAction('create-component', s, ['B1'])).toEqual({ error: "Boards can't become components" });
    expect(planAction('create-component', s, ['I/T'])).toEqual({ error: "Layers inside an instance can't become components" });
    expect(planAction('create-component', s, ['M'])).toEqual({ error: 'This layer is already a component' });
    expect(planAction('create-component', s, ['M1'])).toEqual({ error: "Layers inside a component can't become components" });
    expect(planAction('create-component', s, ['F1', 'I'])).toEqual({ error: 'Select layers in the same parent to create a component' });
    expect(planAction('create-component', s, ['M', 'F'])).toEqual({ error: 'This layer is already a component' });
    expect(planAction('create-component', s, [])).toBeUndefined();
  });

  it('detach: one ref op per selected instance; no instance → no plan', () => {
    const s = componentScene();
    expect(planAction('detach', s, ['I', 'F'])).toEqual({ ops: [{ op: 'detach', id: 'I', ref: 'det0' }], label: 'Detach I', select: { refs: ['det0'] } });
    expect(planAction('detach', s, ['F'])).toBeUndefined();
    expect(planAction('detach', s, ['I/T'])).toBeUndefined();
  });

  it('instance contents: structural actions without a plan and disabled; ungroup instance disabled; update based ones stay', () => {
    const s = componentScene();
    for (const a of ['group', 'ungroup', 'duplicate', 'delete', 'forward', 'backward'] as const) expect(planAction(a, s, ['I/T'])).toBeUndefined();
    const st = actionState(s, ['I/T']);
    expect([st.group, st.ungroup, st.duplicate, st.delete, st.forward, st.backward, st['create-component'], st.detach]).toEqual([false, false, false, false, false, false, false, false]);
    expect(planAction('ungroup', s, ['I'])).toBeUndefined();
    const inst = actionState(s, ['I']);
    expect([inst.ungroup, inst.duplicate, inst.delete, inst.detach, inst['create-component']]).toEqual([false, true, true, true, true]);
    expect(actionState(s, ['M'])['create-component']).toBe(false);
  });

  it('shortcuts Ctrl/⌘+Alt+K and Ctrl/⌘+Alt+B', () => {
    const k = (code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key: code.slice(3).toLowerCase(), code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(shortcutAction(k('KeyK', { ctrlKey: true, altKey: true }))).toEqual({ action: 'create-component' });
    expect(shortcutAction(k('KeyK', { metaKey: true, altKey: true }))).toEqual({ action: 'create-component' });
    expect(shortcutAction(k('KeyB', { ctrlKey: true, altKey: true }))).toEqual({ action: 'detach' });
    expect(shortcutAction(k('KeyK', { ctrlKey: true, altKey: true, shiftKey: true }))).toEqual({ gotoMain: true });
  });
});

/** Figma-parity shortcuts (spec-canvas-shortcuts): selection/rotate/text style intents, new actions, and view keys. */
describe('Figma parity shortcuts (spec-canvas-shortcuts)', () => {
  const k = (key: string, o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
    shortcutAction({ key, code: o.code ?? '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
  const v = (key: string, o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
    viewShortcut({ key, code: o.code ?? '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });

  it('selection: inverse, enter/parent, sibling', () => {
    expect(k('A', { ctrlKey: true, shiftKey: true, code: 'KeyA' })).toEqual({ selectInverse: true });
    expect(k('Enter')).toEqual({ enter: true });
    expect(k('Enter', { shiftKey: true })).toEqual({ parent: true });
    expect(k('\\')).toEqual({ parent: true });
    expect(k('Tab')).toEqual({ sibling: 1 });
    expect(k('Tab', { shiftKey: true })).toEqual({ sibling: -1 });
  });

  it('z to the end: bare ]/[ and Ctrl/⌘+Shift+]/[', () => {
    expect(k(']')).toEqual({ action: 'front' });
    expect(k('[')).toEqual({ action: 'back' });
    expect(k(']', { ctrlKey: true, shiftKey: true, code: 'BracketRight' })).toEqual({ action: 'front' });
    expect(k('[', { metaKey: true, shiftKey: true, code: 'BracketLeft' })).toEqual({ action: 'back' });
    expect(k(']', { ctrlKey: true, code: 'BracketRight' })).toEqual({ action: 'forward' });
    expect(k('[', { ctrlKey: true, code: 'BracketLeft' })).toEqual({ action: 'backward' });
  });

  it('frame selection, auto layout, fit content, rename, master, variant', () => {
    expect(k('g', { ctrlKey: true, altKey: true, code: 'KeyG' })).toEqual({ action: 'wrap-frame' });
    expect(k('A', { shiftKey: true, code: 'KeyA' })).toEqual({ action: 'auto-layout' });
    expect(k('r', { ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyR' })).toEqual({ action: 'fit-content' });
    expect(k('r', { ctrlKey: true })).toEqual({ rename: true });
    expect(k('k', { ctrlKey: true, altKey: true, shiftKey: true, code: 'KeyK' })).toEqual({ gotoMain: true });
    expect(k('q', { code: 'KeyQ' })).toEqual({ multiVariant: true });
  });

  it('rotate Ctrl/⌘+Alt+arrows (Shift 15°) and text style', () => {
    expect(k('ArrowUp', { ctrlKey: true, altKey: true, code: 'ArrowUp' })).toEqual({ rotate: 1 });
    expect(k('ArrowDown', { metaKey: true, altKey: true, shiftKey: true, code: 'ArrowDown' })).toEqual({ rotate: -15 });
    expect(k('b', { ctrlKey: true })).toEqual({ textStyle: 'bold' });
    expect(k('i', { ctrlKey: true })).toEqual({ textStyle: 'italic' });
    expect(k('u', { metaKey: true })).toEqual({ textStyle: 'underline' });
    expect(k('>', { ctrlKey: true, shiftKey: true, code: 'Period' })).toEqual({ textStyle: 'size+' });
    expect(k('<', { ctrlKey: true, altKey: true, code: 'Comma' })).toEqual({ textStyle: 'weight-' });
    expect(k(',', { altKey: true, code: 'Comma' })).toEqual({ textStyle: 'spacing-' });
    expect(k('>', { altKey: true, shiftKey: true, code: 'Period' })).toEqual({ textStyle: 'leading+' });
    expect(k('l', { ctrlKey: true, altKey: true, code: 'KeyL' })).toEqual({ textStyle: 'align-left' });
    expect(k('r', { metaKey: true, altKey: true, code: 'KeyR' })).toEqual({ textStyle: 'align-right' });
  });

  it('resize Alt+arrow 1px (Shift 10px)', () => {
    expect(k('ArrowRight', { altKey: true })).toEqual({ resize: [1, 0] });
    expect(k('ArrowLeft', { altKey: true })).toEqual({ resize: [-1, 0] });
    expect(k('ArrowDown', { altKey: true, shiftKey: true })).toEqual({ resize: [0, 10] });
    expect(k('ArrowUp', { altKey: true })).toEqual({ resize: [0, -1] });
    // Without Alt it still nudges; Alt+Shift+A is still unlayout.
    expect(k('ArrowRight', { altKey: false })).toEqual({ nudge: [1, 0] });
    expect(k('A', { altKey: true, shiftKey: true, code: 'KeyA' })).toEqual({ action: 'unlayout' });
  });

  it('view keys: tabs, proto, comments, cursors, outline, panels, present, F6', () => {
    expect(v('E', { shiftKey: true, code: 'KeyE' })).toEqual({ view: 'toggle-proto' });
    expect(v('1', { altKey: true, code: 'Digit1' })).toEqual({ view: 'tab', tab: 0 });
    expect(v('3', { altKey: true, code: 'Digit3' })).toEqual({ view: 'tab', tab: 2 });
    expect(v('4', { altKey: true, code: 'Digit4' })).toBeUndefined();
    expect(v('C', { shiftKey: true, code: 'KeyC' })).toEqual({ view: 'comments' });
    expect(v('O', { shiftKey: true, code: 'KeyO' })).toEqual({ view: 'outline' });
    expect(v('I', { shiftKey: true, code: 'KeyI' })).toEqual({ view: 'tab', tab: 1 });
    expect(v('\\', { ctrlKey: true, altKey: true, code: 'Backslash' })).toEqual({ view: 'cursors' });
    expect(v('O', { ctrlKey: true, shiftKey: true, code: 'KeyO' })).toEqual({ view: 'outline' });
    expect(v('?', { ctrlKey: true, shiftKey: true, code: 'Slash' })).toEqual({ view: 'shortcuts' });
    expect(v(' ', { shiftKey: true, code: 'Space' })).toEqual({ view: 'present' });
    expect(v('Enter', { ctrlKey: true, altKey: true })).toEqual({ view: 'present' });
    expect(v('F6')).toEqual({ view: 'focus-cycle' });
    expect(v('a')).toBeUndefined();
  });
});

describe('navigation selection (Figma parity)', () => {
  it('selectInverseIds: complement of the selection in the selectAll scope', () => {
    const s = scene();
    expect(selectInverseIds(s, ['A'])).toEqual(['C', 'R', 'F']);
    expect(selectInverseIds(s, [])).toEqual(['B1', 'B2']);
    expect(selectInverseIds(s, ['R2'])).toEqual(['R1', 'R3']);
  });
  it('enterChildId: container → first child; leaf/not a container → undefined', () => {
    const s = scene();
    expect(enterChildId(s, ['R'])).toBe('R1');
    expect(enterChildId(s, ['B1'])).toBe('A');
    expect(enterChildId(s, ['F'])).toBe('F1');
    expect(enterChildId(s, ['A'])).toBeUndefined();
    expect(enterChildId(s, ['A', 'C'])).toBeUndefined();
  });
  it('parentIdOf: parent of the primary node; top → undefined', () => {
    const s = scene();
    expect(parentIdOf(s, ['R2'])).toBe('R');
    expect(parentIdOf(s, ['A', 'R2'])).toBe('R');
    expect(parentIdOf(s, ['B1'])).toBeUndefined();
  });
  it('siblingIdOf: sibling before/after the primary; at the end → undefined', () => {
    const s = scene();
    expect(siblingIdOf(s, ['R2'], 1)).toBe('R3');
    expect(siblingIdOf(s, ['R2'], -1)).toBe('R1');
    expect(siblingIdOf(s, ['R3'], 1)).toBeUndefined();
    expect(siblingIdOf(s, ['A'], 1)).toBe('C');
    expect(siblingIdOf(s, ['B1'], 1)).toBe('B2');
  });
});

describe('new action plans (Figma parity)', () => {
  it('front/back: members to the z end of each parent; already at the end → no plan', () => {
    const s = scene();
    expect(planAction('front', s, ['A'])).toMatchObject({ ops: [{ op: 'move', id: 'A', parentId: 'B1', index: 3 }] });
    expect(planAction('back', s, ['F'])).toMatchObject({ ops: [{ op: 'move', id: 'F', parentId: 'B1', index: 0 }] });
    expect(planAction('front', s, ['A', 'C'])).toMatchObject({ ops: [{ op: 'move', id: 'A', index: 2 }, { op: 'move', id: 'C', index: 3 }] });
    expect(planAction('front', s, ['F'])).toBeUndefined();
    expect(planAction('back', s, ['A'])).toBeUndefined();
  });
  it('wrap-frame: group mechanics with the name Frame', () => {
    const p = planAction('wrap-frame', scene(), ['C', 'A']);
    expect(p && 'ops' in p && p.ops[0]).toMatchObject({ op: 'add', parentId: 'B1', node: { type: 'frame', name: 'Frame', layout: 'none' } });
    expect(p && 'ops' in p && p.label).toBe('Frame selection 2 layers');
  });
  it('auto-layout: one frame → layout row; multi → wrapped in a row frame, children become flow', () => {
    const s = scene();
    expect(planAction('auto-layout', s, ['F'])).toEqual({ ops: [{ op: 'update', id: 'F', patch: { layout: 'row' } }], label: 'Add auto layout to F' });
    const multi = planAction('auto-layout', s, ['A', 'C']);
    expect(multi && 'ops' in multi && multi.ops[0]).toMatchObject({ op: 'add', parentId: 'B1', node: { type: 'frame', name: 'Auto layout', layout: 'row' } });
    expect(multi && 'ops' in multi && multi.ops[1]).toEqual({ op: 'move', id: 'A', parentId: '@group' });
    expect(multi && 'ops' in multi && multi.ops[2]).toEqual({ op: 'update', id: 'A', patch: { position: null, x: null, y: null } });
    expect(planAction('auto-layout', s, ['R'])).toBeUndefined();
  });
  it('unlayout: row/column/grid frame → layout none; not auto layout → no plan', () => {
    const s = scene();
    expect(planAction('unlayout', s, ['R'])).toMatchObject({ ops: [{ op: 'update', id: 'R', patch: { layout: 'none' } }] });
    expect(planAction('unlayout', s, ['F'])).toBeUndefined();
    expect(planAction('unlayout', s, ['A'])).toBeUndefined();
  });
  it('fit-content: absolute frame tightened to the union of its children; children shift along', () => {
    const s = scene();
    expect(planAction('fit-content', s, ['F'])).toEqual({
      ops: [
        { op: 'update', id: 'F1', patch: { x: 0, y: 0 } },
        { op: 'update', id: 'F2', patch: { x: 40, y: 30 } },
        { op: 'update', id: 'F', patch: { x: 210, y: 210, width: 70, height: 60 } },
      ],
      label: 'Resize to fit F',
    });
    expect(planAction('fit-content', s, ['A'])).toBeUndefined();
  });
});

describe('resizeOps (Figma parity Alt+arrow)', () => {
  it('numeric width/height ±Δ min 1; non number/board/composite skipped', () => {
    const n = (id: string, o: Partial<{ width: number; height: number }>) => ({ id, name: id, type: 'rect', ...o });
    expect(resizeOps([n('A', { width: 100, height: 50 })], 10, 0)).toEqual({ ops: [{ op: 'update', id: 'A', patch: { width: 110 } }], label: 'Resize A' });
    expect(resizeOps([n('A', { width: 5, height: 50 })], -10, 0)).toMatchObject({ ops: [{ op: 'update', id: 'A', patch: { width: 1 } }] });
    expect(resizeOps([n('A', { width: 100, height: 50 })], 0, -1)).toMatchObject({ ops: [{ op: 'update', id: 'A', patch: { height: 49 } }] });
    // hug/fill (not numbers) and boards → no plan.
    expect(resizeOps([n('A', {}), { id: 'B', name: 'B', type: 'board', width: 400 }], 1, 0)).toBeUndefined();
  });
});

describe('rotateOps / textStyleOps (Figma parity)', () => {
  it('rotateOps: rotation += deg; boards/composite addresses skipped, no members → undefined', () => {
    expect(rotateOps([{ id: 'A', name: 'A', type: 'rect', rotation: 15 }], 15)).toEqual({ ops: [{ op: 'update', id: 'A', patch: { rotation: 30 } }], label: 'Rotate A' });
    expect(rotateOps([{ id: 'A', name: 'A', type: 'rect' }], -1)).toMatchObject({ ops: [{ op: 'update', id: 'A', patch: { rotation: -1 } }] });
    expect(rotateOps([{ id: 'B1', name: 'B1', type: 'board' }, { id: 'I/T', name: 'T', type: 'text' }], 1)).toBeUndefined();
  });
  it('textStyleOps: toggle bold/italic/underline, size steps up/down the scale, weight ±100', () => {
    const t = (o: Partial<{ weight: number; style: string; decoration: string; size: number; lineHeight: number; letterSpacing: number }>) => ({ id: 't', name: 'T', type: 'text', ...o });
    expect(textStyleOps([t({ weight: 700 })], 'bold')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { weight: 400 } }] });
    expect(textStyleOps([t({})], 'bold')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { weight: 700 } }] });
    expect(textStyleOps([t({ style: 'italic' })], 'italic')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { style: 'normal' } }] });
    expect(textStyleOps([t({})], 'underline')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { decoration: 'underline' } }] });
    expect(textStyleOps([t({})], 'align-left')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { align: 'left' } }] });
    expect(textStyleOps([t({})], 'align-right')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { align: 'right' } }] });
    expect(textStyleOps([t({ size: 16 })], 'size+')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { size: 18 } }] });
    expect(textStyleOps([t({ size: 16 })], 'size-')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { size: 14 } }] });
    expect(textStyleOps([t({ weight: 400 })], 'weight+')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { weight: 500 } }] });
    expect(textStyleOps([t({ weight: 100 })], 'weight-')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { weight: 100 } }] });
    expect(textStyleOps([t({ letterSpacing: 0 })], 'spacing+')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { letterSpacing: 0.5 } }] });
    expect(textStyleOps([t({ lineHeight: 20 })], 'leading+')).toMatchObject({ ops: [{ op: 'update', id: 't', patch: { lineHeight: 24 } }] });
    // Not text → no plan; tokens (non numeric size) skipped.
    expect(textStyleOps([{ id: 'r', name: 'R', type: 'rect' }], 'bold')).toBeUndefined();
    expect(textStyleOps([t({})], 'size+')).toBeUndefined();
  });
  it('swapFillOps: swaps the first fill color with the stroke; non color pairs skipped', () => {
    const node = { id: 'r', name: 'R', type: 'rect', fills: [{ type: 'color', color: '#f00' }], stroke: { color: '#0f0', width: 2 } };
    expect(swapFillOps([node])).toEqual({
      ops: [{ op: 'update', id: 'r', patch: { fills: [{ type: 'color', color: '#0f0' }], stroke: { color: '#f00', width: 2 } } }],
      label: 'Swap fill and stroke on R',
    });
    // Only the first color fill is swapped; other fills (gradient) intact.
    const mixed = { id: 'm', name: 'M', type: 'rect', fills: [{ type: 'gradient', stops: [] }, { type: 'color', color: '#00f' }], stroke: { color: '#fff' } };
    expect(swapFillOps([mixed])).toMatchObject({ ops: [{ op: 'update', id: 'm', patch: { fills: [{ type: 'gradient', stops: [] }, { type: 'color', color: '#fff' }], stroke: { color: '#00f' } } }] });
    // Without fills / without stroke.color / board / composite address → skipped; all skipped → undefined.
    expect(swapFillOps([
      { id: 'a', name: 'A', type: 'rect', stroke: { color: '#000' } },
      { id: 'b', name: 'B', type: 'rect', fills: [{ type: 'gradient', stops: [] }], stroke: { color: '#000' } },
      { id: 'c', name: 'C', type: 'rect', fills: [{ type: 'color', color: '#000' }] },
      { id: 'd', name: 'D', type: 'board', fills: [{ type: 'color', color: '#000' }], stroke: { color: '#fff' } },
      { id: 'I/e', name: 'E', type: 'rect', fills: [{ type: 'color', color: '#000' }], stroke: { color: '#fff' } },
    ])).toBeUndefined();
    // Multi node: one combined label.
    expect(swapFillOps([node, { id: 'r2', name: 'R2', type: 'ellipse', fills: [{ type: 'color', color: '#111' }], stroke: { color: '#222' } }])).toMatchObject({ label: 'Swap fill and stroke on 2 layers' });
  });
});

describe('alias shortcut Figma (macOS)', () => {
  const ev = (
    code: string,
    o: Partial<{
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
    }> = {},
  ) => ({
    key: '',
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...o,
  });
  it('⌥⌘] / ⌥⌘[ = to front / to back (Ctrl+Alt on Windows too)', () => {
    expect(shortcutAction(ev('BracketRight', { metaKey: true, altKey: true }))).toEqual({ action: 'front' });
    expect(shortcutAction(ev('BracketLeft', { metaKey: true, altKey: true }))).toEqual({ action: 'back' });
    expect(shortcutAction(ev('BracketRight', { ctrlKey: true, altKey: true }))).toEqual({ action: 'front' });
  });
  it('⌃⌥H / ⌃⌥V = distribute on macOS; on Windows Ctrl+Alt+V stays paste properties', () => {
    expect(
      shortcutAction(ev('KeyH', { ctrlKey: true, altKey: true }), {
        mac: true,
      }),
    ).toEqual({ action: 'distribute-h' });
    expect(
      shortcutAction(ev('KeyV', { ctrlKey: true, altKey: true }), {
        mac: true,
      }),
    ).toEqual({ action: 'distribute-v' });
    expect(
      shortcutAction(ev('KeyV', { ctrlKey: true, altKey: true }), {
        mac: false,
      }),
    ).toEqual({ pasteProps: true });
    expect(
      shortcutAction(ev('KeyV', { metaKey: true, altKey: true }), {
        mac: true,
      }),
    ).toEqual({ pasteProps: true });
  });
});

describe('Group / Frame / Auto layout on the canvas (v20 free nodes, Figma parity)', () => {
  /** Three free rects on the page in a horizontal row with gaps 20 and 30 (document order deliberately shuffled). */
  const freeScene = (): GeoNode[] => [
    node('P', { x: 1130, y: 200, w: 40, h: 40 }, { absolute: true, x: 1130, y: 200 }),
    node('N', { x: 1000, y: 210, w: 50, h: 20 }, { absolute: true, x: 1000, y: 210 }),
    node('O', { x: 1070, y: 205, w: 30, h: 30 }, { absolute: true, x: 1070, y: 205 }),
  ];

  it('Shift+A on free shapes → free auto layout frame on the page: row direction, average gap, position order, hug', () => {
    const p = planAction('auto-layout', freeScene(), ['P', 'N', 'O'], 'Page0001');
    expect(p && 'ops' in p && p.ops).toEqual([
      {
        op: 'add',
        parentId: 'Page0001',
        node: {
          type: 'frame',
          name: 'Auto layout',
          layout: 'row',
          gap: 25,
          position: 'absolute',
          x: 1000,
          y: 200,
        },
        ref: 'group',
      },
      { op: 'move', id: 'N', parentId: '@group' },
      { op: 'update', id: 'N', patch: { position: null, x: null, y: null } },
      { op: 'move', id: 'O', parentId: '@group' },
      { op: 'update', id: 'O', patch: { position: null, x: null, y: null } },
      { op: 'move', id: 'P', parentId: '@group' },
      { op: 'update', id: 'P', patch: { position: null, x: null, y: null } },
      { op: 'move', id: '@group', parentId: 'Page0001', index: 0 },
    ]);
    expect(p && 'select' in p && p.select).toEqual({ refs: ['group'] });
  });

  it('vertical arrangement → column; one shape → wrapped without gap', () => {
    const v = [node('T', { x: 0, y: 0, w: 100, h: 20 }, { absolute: true }), node('U', { x: 0, y: 36, w: 100, h: 20 }, { absolute: true, y: 36 })];
    const p = planAction('auto-layout', v, ['U', 'T']);
    expect(p && 'ops' in p && p.ops[0]).toEqual({
      op: 'add',
      parentId: null,
      node: {
        type: 'frame',
        name: 'Auto layout',
        layout: 'column',
        gap: 16,
        position: 'absolute',
        x: 0,
        y: 0,
      },
      ref: 'group',
    });
    expect(p && 'ops' in p && (p.ops[1] as { id: string }).id).toBe('T');
    const one = planAction('auto-layout', v, ['T'], 'Pg');
    expect(one && 'ops' in one && one.ops[0]).toEqual({
      op: 'add',
      parentId: 'Pg',
      node: {
        type: 'frame',
        name: 'Auto layout',
        layout: 'row',
        position: 'absolute',
        x: 0,
        y: 0,
      },
      ref: 'group',
    });
  });

  it('Group of free shapes → free frame of union size, children absolute relative to it; page+board mix rejected', () => {
    const p = planAction('group', freeScene(), ['N', 'O'], 'Pg');
    expect(p && 'ops' in p && p.ops[0]).toEqual({
      op: 'add',
      parentId: 'Pg',
      node: {
        type: 'frame',
        name: 'Group',
        layout: 'none',
        width: 100,
        height: 30,
        position: 'absolute',
        x: 1000,
        y: 205,
      },
      ref: 'group',
    });
    expect(p && 'ops' in p && p.ops).toContainEqual({
      op: 'update',
      id: 'N',
      patch: { position: 'absolute', x: 0, y: 5 },
    });
    const mixed = [...scene(), ...freeScene()];
    expect(planAction('group', mixed, ['A', 'N'], 'Pg')).toEqual({
      error: 'Select layers in the same parent to group',
    });
  });
});

describe('duplicate renumbers default names (Figma parity)', () => {
  it('"Frame 1" → "Frame 2" (and so on); manual names stay', async () => {
    const { layerNamer } = await import('./layerNames.js');
    const n = (id: string, name: string): GeoNode => ({
      id,
      type: 'frame',
      name,
      box: { x: 0, y: 0, w: 10, h: 10 },
      parentId: 'B',
      absolute: true,
      x: 0,
      y: 0,
      layout: 'none',
      children: [],
    });
    const board: GeoNode = {
      id: 'B',
      type: 'board',
      name: 'B',
      box: { x: 0, y: 0, w: 100, h: 100 },
      parentId: undefined,
      absolute: true,
      x: 0,
      y: 0,
      layout: 'column',
      children: [n('F1', 'Frame 1'), n('H', 'Hero')],
    };
    board.children.forEach((c) => ((c as { parentId?: string }).parentId = 'B'));
    const doc = {
      pages: [
        {
          children: [{ name: 'B', children: [{ name: 'Frame 1' }, { name: 'Hero' }] }],
        },
      ],
    };
    const plan = planAction('duplicate', [board], ['F1', 'H'], undefined, layerNamer(doc));
    if (!plan || !('ops' in plan)) throw new Error('no plan');
    expect(plan.ops.map((o) => (o as { patch?: { name?: string } }).patch?.name)).toEqual(['Frame 2', undefined]);
  });
});
describe('status layer (hide/lock/flip, v20)', () => {
  it('hide/lock: enable all if any is not, disable if all are', () => {
    const s = scene();
    expect(planAction('hide', s, ['A', 'C'])).toMatchObject({ ops: [{ op: 'update', id: 'A', patch: { hidden: true } }, { op: 'update', id: 'C', patch: { hidden: true } }], label: expect.stringMatching(/^Hide/) });
    s[0]!.children[0]!.locked = true;
    expect(planAction('lock', s, ['A', 'C'])).toMatchObject({ ops: [{ patch: { locked: true } }, { patch: { locked: true } }] });
    s[0]!.children[1]!.locked = true;
    expect(planAction('lock', s, ['A', 'C'])).toMatchObject({ ops: [{ patch: { locked: null } }, { patch: { locked: null } }], label: expect.stringMatching(/^Unlock/) });
  });
  it('flip mirrors each member on its own', () => {
    const s = scene();
    s[0]!.children[0]!.flipX = true;
    expect(planAction('flip-h', s, ['A', 'C'])).toMatchObject({ ops: [{ id: 'A', patch: { flipX: null } }, { id: 'C', patch: { flipX: true } }] });
    expect(planAction('flip-v', s, ['C'])).toMatchObject({ ops: [{ id: 'C', patch: { flipY: true } }] });
  });
  it('boards have no layer state; shortcuts map ⇧⌘H/⇧⌘L/⇧H/⇧V', () => {
    expect(actionState(scene(), ['B1'])).toMatchObject({ hide: false, lock: false, 'flip-h': false });
    expect(actionState(scene(), ['A'])).toMatchObject({ hide: true, lock: true, 'flip-h': true, 'flip-v': true });
    expect(planAction('hide', scene(), ['B1'])).toBeUndefined();
    const k = (code: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) => shortcutAction({ key: code.slice(3).toLowerCase(), code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });
    expect(k('KeyH', { metaKey: true, shiftKey: true })).toEqual({ action: 'hide' });
    expect(k('KeyL', { ctrlKey: true, shiftKey: true })).toEqual({ action: 'lock' });
    expect(k('KeyH', { shiftKey: true })).toEqual({ action: 'flip-h' });
    expect(k('KeyV', { shiftKey: true })).toEqual({ action: 'flip-v' });
  });
  it('hit-test and marquee skip hidden/locked layers', () => {
    const s = scene();
    expect(hitPath(s, { x: 130, y: 140 }).map((n) => n.id)).toEqual(['B1', 'A']);
    s[0]!.children[0]!.locked = true;
    expect(hitPath(s, { x: 130, y: 140 }).map((n) => n.id)).toEqual(['B1']);
    s[0]!.children[1]!.hidden = true;
    expect(marqueeSelect(s[0]!.children, { x: 110, y: 120, w: 200, h: 60 })).not.toContain('C');
  });
});

describe('select matching layers (⌥⌘A)', () => {
  it('selects nodes with the same signature, skipping locked/hidden ones and boards', () => {
    const s = scene();
    const sig = (id: string) => (id === 'B1' || id === 'B2' ? 'board' : id === 'A' || id === 'C' || id === 'F1' ? 'red-rect' : 'other');
    expect(selectSimilarIds(s, ['A'], sig).sort()).toEqual(['A', 'C', 'F1']);
    s[0]!.children[1]!.locked = true;
    expect(selectSimilarIds(s, ['A'], sig).sort()).toEqual(['A', 'F1']);
    expect(selectSimilarIds(s, ['B1'], sig)).toEqual(['B1', 'B2']);
    expect(shortcutAction({ key: 'a', code: 'KeyA', ctrlKey: false, metaKey: true, altKey: true, shiftKey: false })).toEqual({ selectSimilar: true });
  });
});

describe('tidy up (⌃⌥T)', () => {
  const abs = (id: string, x: number, y: number, w = 20, h = 20) => node(id, { x, y, w, h }, { absolute: true, x, y, parentId: 'P' });
  it('one row: average gap, tops aligned', () => {
    const idx = indexGeo([abs('a', 0, 0), abs('b', 30, 4), abs('c', 80, -2)]);
    // gaps 10 and 30 → 20; the row starts at y = -2 (topmost); c is already in place.
    expect(planTidyUp(idx, ['a', 'b', 'c'])).toMatchObject({
      ops: [
        { id: 'a', patch: { y: -2 } },
        { id: 'b', patch: { x: 40, y: -2 } },
      ],
      label: 'Tidy up 3 layers',
    });
  });
  it('two rows become a grid with aligned columns; different parents → does not apply', () => {
    const idx = indexGeo([abs('a', 0, 0), abs('b', 25, 0), abs('c', 2, 40), abs('d', 30, 38)]);
    const plan = planTidyUp(idx, ['a', 'b', 'c', 'd']);
    expect(plan && 'ops' in plan ? plan.ops : []).toEqual([
      // gaps within a row 5 and 8 → 7 (rounded); gap between rows 18.
      { op: 'update', id: 'b', patch: { x: 27 } },
      { op: 'update', id: 'c', patch: { x: 0, y: 38 } },
      { op: 'update', id: 'd', patch: { x: 27 } },
    ]);
    expect(planTidyUp(indexGeo([abs('a', 0, 0), { ...abs('b', 40, 0), parentId: 'Q' }]), ['a', 'b'])).toBeUndefined();
    expect(shortcutAction({ key: 't', code: 'KeyT', ctrlKey: true, metaKey: false, altKey: true, shiftKey: false })).toEqual({ action: 'tidy-up' });
  });
});

describe('new section (⇧S)', () => {
  it('unique name and shortcut', async () => {
    const { nextSectionName } = await import('./editActions.js');
    expect(nextSectionName([])).toBe('Section');
    expect(nextSectionName(['Section', undefined, 'Section 2'])).toBe('Section 3');
    expect(shortcutAction({ key: 'S', code: 'KeyS', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true })).toEqual({ newSection: true });
  });
});
