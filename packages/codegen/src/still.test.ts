// Exports without switches (v27: Flutter, a layer without its board): what the initial states show becomes ordinary layers.
// React code of a whole board keeps its switches: states.test.ts.
import { describe, expect, it } from 'vitest';
import { LakarDocument, SCHEMA_VERSION } from '@lakar/schema';
import { generateCode } from './index.js';
import { stillDocument } from './still.js';

type Loose = Record<string, any>;
const box = (id: string, o: Loose = {}): Loose => ({ type: 'rect', id, name: id, width: 10, height: 10, ...o });
const frame = (id: string, children: Loose[], o: Loose = {}): Loose => ({ type: 'frame', id, name: id, width: 50, height: 50, ...o, children });
const board = (id: string, children: Loose[], o: Loose = {}): Loose => ({ type: 'board', id, name: id, x: 0, y: 0, width: 400, height: 300, screen: 'app', ...o, children });
const docOf = (...boards: Loose[]) => LakarDocument.parse({ schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: boards }] });
const switches = [{ id: 'tabs', name: 'Tabs', states: ['A', 'B'], initial: 'B' }];
const look = (state: string, o: Loose) => [{ switch: 'tabs', states: [state], ...o }];
const layers = (doc: LakarDocument, at = 0) => (doc.pages[0]!.children[at] as Loose).children as Loose[];

describe('stillDocument', () => {
  it('returns a document without switches as it is', () => {
    const doc = docOf(board('Board001', [box('Layer001')]));
    expect(stillDocument(doc, 'Board001')).toEqual({ doc, warnings: [] });
    expect(stillDocument(doc, 'Board001').doc).toBe(doc);
  });

  it('writes the first look into the layers, drops the switches, and does not touch the input', () => {
    const doc = docOf(
      board('Board001', [
        box('Panel00A', { stateStyles: look('B', { hidden: true }) }),
        box('Panel00B', { stateStyles: look('A', { hidden: true }) }),
        box('Turned01', { rotation: 90, stateStyles: look('B', { props: { translate: [10, 0], opacity: 0.5, fill: '#112233', radius: 4, clip: [0, 0, 0, 0] } }) }),
      ], { switches }),
    );
    const before = JSON.stringify(doc);
    const r = stillDocument(doc, 'Board001');
    expect(layers(r.doc).map((n) => n.hidden)).toEqual([true, undefined, undefined]);
    // The move happens outside the layer's own rotation.
    expect(layers(r.doc)[2]).toMatchObject({ opacity: 0.5, radius: 4, fills: [{ type: 'solid', color: '#112233' }], transform: { matrix: [1, 0, 0, 1, 0, -10] } });
    expect(JSON.stringify(r.doc)).not.toMatch(/stateStyles|switches/);
    expect(JSON.stringify(doc)).toBe(before);
    expect(r.warnings.map((w) => [w.code, w.nodeId])).toEqual([['switch-not-exported', 'Board001'], ['switch-state-skipped', 'Turned01']]);
  });

  it('copies inside instances get an override where they differ from the component', () => {
    const master = frame('Master01', [box('Inner001', { stateStyles: look('B', { hidden: true }) })], { component: { props: [], slots: [] } });
    const doc = docOf(board('Board001', [{ type: 'instance', id: 'Inst0001', name: 'Copy', componentId: 'Master01' }], { switches }), board('Board002', [master], { x: 500 }));
    const r = stillDocument(doc, 'Board001').doc;
    expect(layers(r)[0]!.overrides).toEqual({ Inner001: { hidden: true } });
    expect(layers(r, 1)[0]!.children[0].hidden).toBeUndefined();
    // On a board without that switch nothing is hidden.
    expect(stillDocument(doc, 'Board002').warnings).toEqual([]);
    expect(JSON.stringify(stillDocument(doc, 'Board002').doc)).not.toContain('"hidden"');
  });

  it('an instance that takes the look of its component away stays visible', () => {
    const master = frame('Master01', [box('Inner001', { stateStyles: look('B', { hidden: true }) })], { component: { props: [], slots: [] } });
    const doc = docOf(board('Board001', [master, { type: 'instance', id: 'Inst0001', name: 'Copy', componentId: 'Master01', overrides: { Inner001: { stateStyles: null } } }], { switches }));
    const [m, i] = layers(stillDocument(doc, 'Board001').doc);
    expect(m!.children[0].hidden).toBe(true);
    expect(i!.overrides).toEqual({ Inner001: { hidden: null } });
  });

  it('a breakpoint board and its base are both shown in their first states', () => {
    const doc = docOf(board('Board001', [box('Panel00A', { stateStyles: look('B', { hidden: true }) })], { switches }), board('Board002', [], { x: 500, width: 200, breakpoint: { baseId: 'Board001' } }));
    for (const id of ['Board001', 'Board002']) expect(layers(stillDocument(doc, id).doc)[0]!.hidden).toBe(true);
  });
});

describe('generateCode with switches', () => {
  const doc = docOf(board('Board001', [frame('Group001', [box('PanelOne', { fills: [{ type: 'solid', color: '#AA0000' }], stateStyles: look('B', { hidden: true }) }), box('PanelTwo', { fills: [{ type: 'solid', color: '#00AA00' }], stateStyles: look('A', { hidden: true }) })])], { switches }));
  it.each([
    ['flutter', 'Board001'],
    ['react-css', 'Group001'],
    ['react-tailwind', 'Group001'],
  ] as const)('%s of %s: only the first panel shows, with a warning', (target, nodeId) => {
    const r = generateCode(doc, { nodeId, target });
    const code = r.files.filter((f) => !/token|theme/.test(f.path)).map((f) => f.contents).join('\n');
    expect((code.match(/display: none|visible: false|\[display:none\]/g) ?? []).length).toBe(1);
    expect(r.warnings.find((w) => w.code === 'switch-not-exported')!.message).toMatch(/"Board001" are not in this export/);
  });
});

it('flutter: a hidden panel in a column is left out, so it keeps no gap', () => {
  const doc = docOf(board('Board001', [box('PanelOne', { fills: [{ type: 'solid', color: '#AA0000' }], stateStyles: look('B', { hidden: true }) }), box('PanelTwo', { fills: [{ type: 'solid', color: '#00AA00' }], stateStyles: look('A', { hidden: true }) })], { switches }));
  const code = generateCode(doc, { nodeId: 'Board001', target: 'flutter' }).files[0]!.contents;
  expect(code).toContain('0xFF00AA00');
  expect(code).not.toContain('0xFFAA0000');
});

it('flutter: a breakpoint board shows the layers of its base', () => {
  const doc = docOf(board('Board001', [box('PanelOne', { fills: [{ type: 'solid', color: '#AA0000' }] })]), board('Board002', [], { x: 500, width: 200, breakpoint: { baseId: 'Board001' } }));
  expect(generateCode(doc, { nodeId: 'Board002', target: 'flutter' }).files[0]!.contents).toContain('0xFFAA0000');
});
