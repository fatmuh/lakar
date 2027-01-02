// States section of the editor (plan-states-editor): every edit of `stateModel.ts` and every starter of `stateStarters.ts`,
// applied by the real core: the result is a valid document, one undo brings the old one back, and no look or click is left
// that names something that is gone.
import { describe, expect, it } from 'vitest';
import { applyOps, transact } from '../packages/core/src/index.ts';
import { analyzePrototypeFlows, expandBreakpoints, expandInstances, SCHEMA_VERSION, SWITCH_STATES_MAX, SWITCHES_MAX, type DocOp, type LakarDocument, type StateStyle } from '../packages/schema/src/index.ts';
import * as model from '../packages/viewer/src/stateModel.ts';
import { starter, type StarterKind } from '../packages/viewer/src/stateStarters.ts';

type Raw = model.Raw;
const BOARD = 'Board001';
const frame = (id: string, more: object = {}): Raw => ({ type: 'frame', id, name: id, children: [], ...more }) as Raw;
const text = (id: string, content: string, more: object = {}): Raw => ({ type: 'text', id, name: content, content, family: 'Inter', weight: 500, size: 14, lineHeight: 20, color: '#101828', ...more }) as Raw;
const board = (children: Raw[], more: object = {}): Raw => ({ type: 'board', id: BOARD, name: 'Board', x: 0, y: 0, width: 800, height: 600, screen: 'app', children, ...more }) as Raw;
const docOf = (...boards: Raw[]): LakarDocument => ({ schemaVersion: SCHEMA_VERSION, id: 'Docc0001', rev: 0, pages: [{ id: 'Page0001', name: 'Page', children: boards }] }) as unknown as LakarDocument;
const TABS = { id: 'tabs', name: 'Tabs', states: ['1', '2', '3'] };
const go = (id: string, action: object) => ({ id, trigger: 'click', action });

/** Apply as one commit; also checks that its inverse restores the document. */
async function apply(doc: LakarDocument, ops: DocOp[]): Promise<LakarDocument> {
  const r = await transact(doc, { sessionId: 'test', description: 'x' }, (tx) => applyOps(tx, ops));
  const back = await transact(r.doc, { sessionId: 'test', description: 'undo' }, (tx) => applyOps(tx, r.inverse));
  expect({ ...back.doc, rev: 0 }).toEqual({ ...doc, rev: 0 });
  return r.doc;
}
const find = (doc: LakarDocument, id: string): Raw => {
  const expanded = id.includes('/') ? (expandBreakpoints(expandInstances(doc)) as unknown as LakarDocument) : doc;
  for (const p of expanded.pages) for (const b of p.children as unknown as Raw[]) for (const n of model.walkStored(b)) if (n.id === id) return n;
  throw new Error(`no ${id}`);
};
const ok = <T extends object>(r: T | model.Refused | undefined): T => {
  if (!r || model.refused(r)) throw new Error(r ? (r as model.Refused).error : 'nothing');
  return r as T;
};
const onBoard = (doc: LakarDocument) => find(doc, BOARD);
/** What a click names that is not there; the board with only the component has no switches, which is fine. */
const missing = (doc: LakarDocument) => analyzePrototypeFlows(doc).missingTargets.filter((t) => t.boardId !== 'Board003');

describe('switches of a board', () => {
  it('adds states with a good name, and refuses past the limit', async () => {
    let doc = docOf(board([]));
    doc = await apply(doc, ok(model.addSwitch(doc, onBoard(doc))).ops);
    doc = await apply(doc, ok(model.addSwitch(doc, onBoard(doc))).ops);
    expect(onBoard(doc).switches).toEqual([
      { id: 'states', name: 'States', states: ['1', '2'] },
      { id: 'states-2', name: 'States 2', states: ['1', '2'] },
    ]);
    const full = docOf(board([], { switches: Array.from({ length: SWITCHES_MAX }, (_, i) => ({ id: `s${i}`, name: `S${i}`, states: ['a', 'b'] })) }));
    expect(model.addSwitchProblem(full, onBoard(full))).toMatch(/up to 64/);
    expect(model.addSwitch(full, onBoard(full))).toEqual({ error: expect.stringMatching(/up to 64/) });
  });

  it('adds, moves and names states; what shows first stays the same state', async () => {
    let doc = docOf(board([], { switches: [TABS] }));
    const added = ok(model.addState(doc, onBoard(doc), 'tabs'));
    expect(added.state).toBe('4');
    doc = await apply(doc, added.ops);
    doc = await apply(doc, ok(model.moveState(doc, onBoard(doc), 'tabs', '1', 1)).ops);
    expect(onBoard(doc).switches).toEqual([{ ...TABS, states: ['2', '1', '3', '4'], initial: '1' }]);
    expect(model.moveState(doc, onBoard(doc), 'tabs', '4', 1)).toBeUndefined();
    doc = await apply(doc, ok(model.renameSwitch(doc, onBoard(doc), 'tabs', ' Plans ')).ops);
    expect(onBoard(doc).switches).toMatchObject([{ id: 'tabs', name: 'Plans' }]);
    expect(model.renameSwitch(doc, onBoard(doc), 'tabs', ' ')).toHaveProperty('error');
    const full = docOf(board([], { switches: [{ ...TABS, states: Array.from({ length: SWITCH_STATES_MAX }, (_, i) => `s${i}`) }] }));
    expect(model.addState(full, onBoard(full), 'tabs')).toHaveProperty('error');
  });

  it('sets and clears what it does by itself', async () => {
    let doc = docOf(board([], { switches: [TABS] }));
    doc = await apply(doc, model.patchSwitch(doc, onBoard(doc), 'tabs', { initial: '2', loop: true, autoMs: 4000 }, 'x').ops);
    expect(onBoard(doc).switches).toEqual([{ ...TABS, initial: '2', loop: true, autoMs: 4000 }]);
    doc = await apply(doc, model.patchSwitch(doc, onBoard(doc), 'tabs', { initial: '1', loop: false, autoMs: undefined }, 'x').ops);
    expect(onBoard(doc).switches).toEqual([TABS]);
  });
});

/** A board with looks and clicks everywhere a switch can be followed. */
const everywhere = (): LakarDocument => {
  const look = (states: string[], more: object = { hidden: true }) => ({ switch: 'tabs', states, ...more });
  const master = frame('Master01', {
    component: { props: [], slots: [] },
    interactions: [go('Inter003', { kind: 'setSwitch', switchId: 'tabs', to: '2' })],
    children: [frame('MasIn001', { width: 10, height: 10, stateStyles: [look(['2'])] })],
  });
  return docOf(
    board(
      [
        frame('Layer001', { stateStyles: [look(['1', '2']), look(['2'], { props: { opacity: 0.5 } }), { switch: 'other', states: ['2'], hidden: true }] }),
        frame('Layer002', { interactions: [go('Inter001', { kind: 'setSwitch', switchId: 'tabs', to: '2' }), go('Inter002', { kind: 'setSwitch', switchId: 'tabs', step: 'next' })] }),
        { type: 'instance', id: 'Insta001', name: 'I', componentId: 'Master01', overrides: { MasIn001: { stateStyles: [look(['2', '3'])] } } } as unknown as Raw,
        { type: 'instance', id: 'Insta002', name: 'J', componentId: 'Master01' } as unknown as Raw,
      ],
      { switches: [{ ...TABS, initial: '2' }], interactions: [go('Inter004', { kind: 'setSwitch', switchId: 'tabs', to: '2' })] },
    ),
    board([], { id: 'Board002', name: 'Small', width: 400, x: 900, breakpoint: { baseId: BOARD, overrides: { Layer001: { stateStyles: [look(['2'])] } } } }),
    board([master], { id: 'Board003', name: 'Components', x: 1800 }),
  );
};
const allNames = (doc: LakarDocument) => JSON.stringify(doc);

describe('renaming and removing follows everything', () => {
  it('a renamed state is renamed in looks, clicks, the first state, overrides, breakpoints and the component', async () => {
    const doc = everywhere();
    const built = ok(model.renameState(doc, onBoard(doc), 'tabs', '2', 'Pricing'));
    const next = await apply(doc, built.ops);
    expect(missing(next)).toEqual([]);
    expect(onBoard(next).switches).toEqual([{ ...TABS, states: ['1', 'Pricing', '3'], initial: 'Pricing' }]);
    expect((find(next, 'Layer001').stateStyles as StateStyle[]).map((l) => l.states)).toEqual([['1', 'Pricing'], ['Pricing'], ['2']]);
    expect(find(next, 'Layer002').interactions).toMatchObject([{ action: { to: 'Pricing' } }, { action: { step: 'next' } }]);
    expect(onBoard(next).interactions).toMatchObject([{ action: { to: 'Pricing' } }]);
    expect(find(next, 'Master01').interactions).toMatchObject([{ action: { to: 'Pricing' } }]);
    expect(find(next, 'Insta001/MasIn001').stateStyles).toMatchObject([{ states: ['Pricing', '3'] }]);
    expect(find(next, 'Insta002/MasIn001').stateStyles).toMatchObject([{ states: ['Pricing'] }]);
    expect(find(next, 'Board002/Layer001').stateStyles).toMatchObject([{ states: ['Pricing'] }]);
    // From the breakpoint it is the same switch.
    expect(ok(model.renameState(doc, find(doc, 'Board002'), 'tabs', '2', 'Pricing')).ops).toEqual(built.ops);
  });

  it('a component another board uses with the same states is left alone; this board overrides it', async () => {
    const base = everywhere();
    const doc = docOf(...(base.pages[0]!.children as unknown as Raw[]), board([{ type: 'instance', id: 'Insta009', name: 'K', componentId: 'Master01' } as unknown as Raw], { id: 'Board009', switches: [TABS], y: 900 }));
    const next = await apply(doc, ok(model.renameState(doc, onBoard(doc), 'tabs', '2', 'Pricing')).ops);
    expect(missing(next)).toEqual([]);
    expect(find(next, 'MasIn001').stateStyles).toMatchObject([{ states: ['2'] }]);
    expect(find(next, 'Insta009/MasIn001').stateStyles).toMatchObject([{ states: ['2'] }]);
    expect(find(next, 'Insta002/MasIn001').stateStyles).toMatchObject([{ states: ['Pricing'] }]);
  });

  it('refuses an empty name and a name that is taken', () => {
    const doc = everywhere();
    expect(model.renameState(doc, onBoard(doc), 'tabs', '2', ' ')).toHaveProperty('error');
    expect(model.renameState(doc, onBoard(doc), 'tabs', '2', ' 3 ')).toEqual({ error: 'There is already a state named “3”.' });
  });

  it('a removed state takes along what only named it', async () => {
    const doc = everywhere();
    const next = await apply(doc, ok(model.removeState(doc, onBoard(doc), 'tabs', '2')).ops);
    expect(missing(next)).toEqual([]);
    expect(onBoard(next).switches).toEqual([{ ...TABS, states: ['1', '3'] }]);
    expect(onBoard(next).interactions).toBeUndefined();
    expect((find(next, 'Layer001').stateStyles as StateStyle[]).map((l) => [l.switch, l.states])).toEqual([['tabs', ['1']], ['other', ['2']]]);
    expect(find(next, 'Layer002').interactions).toMatchObject([{ action: { step: 'next' } }]);
    expect(find(next, 'MasIn001').stateStyles).toBeUndefined();
    expect(find(next, 'Insta001/MasIn001').stateStyles).toMatchObject([{ states: ['3'] }]);
    expect(find(next, 'Board002/Layer001').stateStyles).toBeUndefined();
    expect(model.removeState(next, onBoard(next), 'tabs', '1')).toEqual({ error: 'There are always at least 2 states.' });
  });

  it('a removed switch leaves nothing behind', async () => {
    const doc = everywhere();
    const next = await apply(doc, ok(model.removeSwitch(doc, onBoard(doc), 'tabs')).ops);
    expect(onBoard(next).switches).toBeUndefined();
    expect(allNames(next)).not.toContain('"tabs"');
    expect(find(next, 'Layer001').stateStyles).toHaveLength(1);
  });
});

describe('the look of a layer in one state', () => {
  it('writes that state only, and keeps the others', () => {
    const list: StateStyle[] = [{ switch: 'tabs', states: ['1', '2'], props: { opacity: 0.5 }, durationMs: 100 }, { switch: 'other', states: ['x'], hidden: true }];
    expect(model.lookIn(list, 'tabs', '3')).toBeUndefined();
    const set = (stateStyles: StateStyle[], state: string, change: Parameters<typeof model.setLook>[5]) => {
      const doc = docOf(board([frame('L', { stateStyles })], { switches: [TABS] }));
      return model.setLook(doc, onBoard(doc), 'L', 'tabs', state, change, 'x');
    };
    const r = ok(set(list, '2', (l) => ({ ...l, hidden: true })));
    expect(r.ops).toEqual([
      { op: 'update', id: 'L', patch: { stateStyles: [{ switch: 'tabs', states: ['1'], props: { opacity: 0.5 }, durationMs: 100 }, { switch: 'tabs', states: ['2'], props: { opacity: 0.5 }, durationMs: 100, hidden: true }, list[1]] } },
    ]);
    // An emptied look goes away.
    expect(ok(set([{ switch: 'tabs', states: ['2'], hidden: true }], '2', ({ hidden: _h, ...l }) => l)).ops).toEqual([{ op: 'update', id: 'L', patch: { stateStyles: null } }]);
    // The state was renamed or removed while the edit waited.
    expect(set(list, 'Old name', (l) => ({ ...l, hidden: true }))).toEqual({ error: '“Old name” was renamed or removed, so the change was not saved.' });
  });

  it('on an instance and a breakpoint copy it is an override', async () => {
    let doc = everywhere();
    for (const id of ['Insta002/MasIn001', 'Insta002', 'Board002/Layer002']) {
      doc = await apply(doc, ok(model.setLook(doc, model.boardOf(doc, id)!, id, 'tabs', '3', () => ({ props: { opacity: 0 } }), 'x')).ops);
      expect(model.lookIn(model.looksAt(doc, id, find(doc, id)), 'tabs', '3')).toEqual({ props: { opacity: 0 } });
    }
    expect(JSON.stringify(find(doc, 'Master01'))).not.toContain('"opacity"');
    expect(find(doc, 'Layer002').stateStyles).toBeUndefined();
    expect(model.boardSwitches(doc, find(doc, 'Board002'))[0]!.id).toBe('tabs');
  });
});

describe('starters', () => {
  const boxes = (map: Record<string, [number, number, number, number]>) => (id: string) => (map[id] ? { x: map[id]![0], y: map[id]![1], w: map[id]![2], h: map[id]![3] } : undefined);
  let n = 0;
  const run = async (kind: StarterKind, doc: LakarDocument, selection: string[], map: Parameters<typeof boxes>[0] = {}) => {
    const plan = ok(ok(starter(kind, doc, selection)).plan({ box: boxes(map), id: () => `New${String(++n).padStart(5, '0')}` }));
    const next = await apply(doc, plan.ops);
    expect(missing(next)).toEqual([]);
    return { next, plan, sw: (onBoard(next).switches as { id: string; name: string; states: string[] }[]).at(-1)! };
  };
  const why = (kind: StarterKind, doc: LakarDocument, selection: string[]) => (starter(kind, doc, selection) as model.Refused).error;
  const panel = (id: string, more: object = {}) => frame(id, { width: 300, height: 200, layout: 'column', children: [text(`T${id.slice(1)}`, `About ${id}`)], ...more });
  const button = (id: string, label: string, more: object = {}) => frame(id, { layout: 'row', height: 32, children: [text(`T${id.slice(1)}`, label)], ...more });

  it('tabs from three panels: buttons, looks and clicks in one commit', async () => {
    const doc = docOf(board([panel('Panel001', { name: 'Panel / Overview' }), panel('Panel002', { position: undefined, hidden: true }), panel('Panel003', { name: 'Pricing' }), frame('Other001')]));
    const { next, plan, sw } = await run('tabs', doc, ['Panel003', 'Panel001', 'Panel002']);
    expect(sw).toEqual({ id: 'tabs', name: 'Tabs', states: ['Overview', 'Tab 2', 'Pricing'] });
    const wrapper = find(next, plan.select[0]!);
    expect(model.kidsOf(onBoard(next)).map((n) => n.id)).toEqual([wrapper.id, 'Other001']);
    const [row, panels] = model.kidsOf(wrapper) as [Raw, Raw];
    expect(model.kidsOf(row).map((b) => (b.interactions as { action: { to: string } }[])[0]!.action.to)).toEqual(sw.states);
    expect(model.kidsOf(panels).map((n) => n.id)).toEqual(['Panel001', 'Panel002', 'Panel003']);
    expect(find(next, 'Panel001').stateStyles).toEqual([{ switch: 'tabs', states: ['Tab 2', 'Pricing'], hidden: true }]);
    expect(find(next, 'Panel002').hidden).toBeUndefined();
  });

  it('tabs from panels that were drawn next to each other', async () => {
    const at = (x: number) => ({ position: 'absolute', x, y: 40 });
    const { next, plan } = await run('tabs', docOf(board([panel('Panel001', at(20)), panel('Panel002', at(340))])), ['Panel001', 'Panel002']);
    expect(find(next, plan.select[0]!)).toMatchObject({ position: 'absolute', x: 20, y: 40, layout: 'column' });
    expect(find(next, 'Panel002')).not.toHaveProperty('position');
    expect(find(next, 'Panel002')).not.toHaveProperty('x');
  });

  it('tabs from a row of buttons and a group: nothing is added, the look of the first button moves along', async () => {
    const fills = (color: string) => ({ fills: [{ type: 'solid', color }] });
    const doc = docOf(
      board([
        frame('Row00001', { layout: 'row', children: [button('Butto001', 'Monthly', fills('#101828')), button('Butto002', 'Yearly', fills('#FFFFFF')), button('Butto003', 'Yearly', fills('#FFFFFF'))] }),
        frame('Group001', { layout: 'none', width: 900, height: 200, children: [panel('Panel001', { position: 'absolute', x: 0, y: 0 }), panel('Panel002', { position: 'absolute', x: 300, y: 0 }), panel('Panel003', { position: 'absolute', x: 600, y: 0 })] }),
      ]),
    );
    const { next, plan, sw } = await run('tabs', doc, ['Group001', 'Row00001']);
    expect(plan.ops.every((o) => o.op === 'update')).toBe(true);
    expect(sw.states).toEqual(['Monthly', 'Yearly', 'Yearly 2']);
    expect(find(next, 'Butto001').stateStyles).toEqual([{ switch: 'tabs', states: ['Yearly', 'Yearly 2'], props: { fill: '#FFFFFF' }, durationMs: 150 }]);
    expect(find(next, 'Butto002').stateStyles).toEqual([{ switch: 'tabs', states: ['Yearly'], props: { fill: '#101828' }, durationMs: 150 }]);
    expect(find(next, 'Panel003')).toMatchObject({ x: 0, y: 0, stateStyles: [{ states: ['Monthly', 'Yearly'], hidden: true }] });
    const short = docOf(board([frame('Both0001', { layout: 'column', children: [frame('Row00001', { layout: 'row', children: [button('Butto001', 'A'), button('Butto002', 'B')] }), frame('Group001', { layout: 'column', children: [panel('Panel001')] })] })]));
    expect(why('tabs', short, ['Both0001'])).toMatch(/2 buttons but 1 panels/);
  });

  it('two panels that hold a few short texts are panels, not buttons and a group', async () => {
    const facts = (id: string) => frame(id, { layout: 'row', children: [text(`A${id.slice(1)}`, 'Price'), text(`B${id.slice(1)}`, '$10')] });
    const { next, plan } = await run('tabs', docOf(board([facts('Panel001'), facts('Panel002')])), ['Panel001', 'Panel002']);
    expect(plan.select).toHaveLength(1);
    expect(model.kidsOf(model.kidsOf(find(next, plan.select[0]!))[1]!).map((n) => n.id)).toEqual(['Panel001', 'Panel002']);
    expect(find(next, 'Aanel001')).not.toHaveProperty('interactions');
  });

  it('the button that looks different is the one that is on, also when it is not the first and its colors are tokens', async () => {
    const colored = (id: string, label: string, color: unknown, ink: unknown) => frame(id, { layout: 'row', height: 32, fills: [{ type: 'solid', color }], children: [text(`T${id.slice(1)}`, label, { color: ink })] });
    const [off, on, soft, white] = [{ $token: 'soft' }, { $token: 'ink' }, '#F2F4F7', '#FFFFFF'];
    const doc = docOf(
      board([
        frame('Row00001', { layout: 'row', children: [colored('Butto001', 'A', off, on), colored('Butto002', 'B', on, white), colored('Butto003', 'C', soft, '#101828')] }),
        frame('Group001', { layout: 'column', children: [panel('Panel001'), panel('Panel002'), panel('Panel003')] }),
      ]),
    );
    (doc as unknown as { tokens: object }).tokens = { ink: { type: 'color', value: '#101828' }, soft: { type: 'color', value: soft } };
    const { next } = await run('tabs', doc, ['Row00001', 'Group001']);
    const look = (states: string[], props: object) => [{ switch: 'tabs', states, props, durationMs: 150 }];
    expect(find(next, 'Butto002').stateStyles).toEqual(look(['A', 'C'], { fill: soft }));
    expect(find(next, 'Tutto002').stateStyles).toEqual(look(['A', 'C'], { color: '#101828' }));
    for (const [id, state] of [['Butto001', 'A'], ['Butto003', 'C']] as const) expect(find(next, id).stateStyles).toEqual(look([state], { fill: '#101828' }));
    expect(find(next, 'Tutto003').stateStyles).toEqual(look(['C'], { color: white }));
  });

  it('says what to select when the selection is wrong', () => {
    const doc = everywhere();
    expect(why('tabs', doc, [BOARD])).toMatch(/Select the panels/);
    expect(why('tabs', doc, ['Layer001'])).toMatch(/Select the panels/);
    expect(why('carousel', doc, ['Layer001'])).toMatch(/2 or more slides/);
    expect(why('openClose', doc, [])).toMatch(/Select the layer/);
    for (const kind of ['tabs', 'carousel', 'openClose'] as const) expect(why(kind, doc, ['Insta001/MasIn001'])).toMatch(/original layers/);
    const free = docOf(frame('Free0001', { position: 'absolute', x: 0, y: 0 }));
    expect(why('openClose', free, ['Free0001'])).toMatch(/on a board/);
  });

  it('a carousel from a row: window, track and new buttons, each slide at its own place', async () => {
    const slide = (id: string, width: number | string) => frame(id, { width, height: 120 });
    const doc = docOf(board([frame('Slides01', { layout: 'row', gap: 10, justify: 'center', children: [slide('Slide001', 200), slide('Slide002', 300), slide('Slide003', 'fill')] })]));
    const { next, plan, sw } = await run('carousel', doc, ['Slides01'], { Slides01: [0, 0, 720, 120], Slide001: [0, 0, 200, 120], Slide002: [210, 0, 300, 120], Slide003: [520, 0, 200, 120] });
    expect(sw).toEqual({ id: 'carousel', name: 'Carousel', states: ['1', '2', '3'], loop: true });
    const wrapper = find(next, plan.select[0]!);
    const [window, controls] = model.kidsOf(wrapper) as [Raw, Raw];
    expect(window).toMatchObject({ id: 'Slides01', clip: true, width: 300, layout: 'row' });
    expect(window).not.toHaveProperty('justify');
    const track = model.kidsOf(window)[0]!;
    expect(track).toMatchObject({ name: 'Track', layout: 'row', gap: 10 });
    expect((track.stateStyles as StateStyle[]).map((l) => l.props!.translate)).toEqual([[-210, 0], [-520, 0]]);
    expect(find(next, 'Slide003').width).toBe(200);
    expect(model.kidsOf(controls).map((b) => (b.interactions as { action: { step: string } }[])[0]!.action.step)).toEqual(['previous', 'next']);
  });

  it('a carousel keeps a frame that already cuts its slides off, its padding, and uses the arrows that are there', async () => {
    const slide = (id: string) => frame(id, { width: 300, height: 120 });
    const doc = docOf(board([frame('Slides01', { layout: 'row', clip: true, width: 340, padding: 20, children: [slide('Slide001'), slide('Slide002')] }), frame('Nav00001', { layout: 'row', children: [button('Arrow001', 'Back'), button('Arrow002', '→')] })]));
    const { next, plan } = await run('carousel', doc, ['Slides01'], { Slides01: [0, 0, 340, 160], Slide001: [20, 20, 300, 120], Slide002: [320, 20, 300, 120], Nav00001: [0, 176, 200, 32] });
    expect(plan.select).toEqual(['Slides01']);
    expect(find(next, 'Slides01')).toMatchObject({ width: 340, padding: 20 });
    expect(model.kidsOf(find(next, 'Slides01'))[0]).toMatchObject({ name: 'Window', clip: true });
    expect(find(next, 'Arrow001').interactions).toMatchObject([{ action: { step: 'previous' } }]);
    expect(find(next, 'Arrow002').interactions).toMatchObject([{ action: { step: 'next' } }]);
  });

  const nav = (id: string) => frame(id, { layout: 'row', children: [button(`P${id.slice(1)}`, 'Previous'), button(`X${id.slice(1)}`, 'Next')] });
  const row = (id: string) => frame(id, { layout: 'row', clip: true, width: 300, children: [1, 2].map((i) => frame(`${id.slice(0, 7)}${i}`, { width: 300, height: 120 })) });
  const steps = (doc: LakarDocument, id: string) => ((find(doc, id).interactions as { action: { step: string; switchId: string } }[] | undefined) ?? []).map((i) => `${i.action.switchId}:${i.action.step}`);

  it('each carousel of a section gets its own arrows, whichever is made first', async () => {
    const doc = docOf(board([row('SlidesA0'), nav('NavA0000'), row('SlidesB0'), nav('NavB0000')]));
    const at = { SlidesA0: [0, 0, 300, 120], SlidesA1: [0, 0, 300, 120], SlidesA2: [300, 0, 300, 120], NavA0000: [0, 136, 200, 32], SlidesB0: [0, 184, 300, 120], SlidesB1: [0, 184, 300, 120], SlidesB2: [300, 184, 300, 120], NavB0000: [0, 320, 200, 32] } as Parameters<typeof boxes>[0];
    for (const order of [['SlidesA0', 'SlidesB0'], ['SlidesB0', 'SlidesA0']]) {
      const one = await run('carousel', doc, [order[0]!], at);
      const { next } = await run('carousel', one.next, [order[1]!], at);
      const id = (slides: string) => (order[0] === slides ? 'carousel' : 'carousel-2');
      expect([steps(next, 'PavA0000'), steps(next, 'XavA0000')]).toEqual([[`${id('SlidesA0')}:previous`], [`${id('SlidesA0')}:next`]]);
      expect(steps(next, 'PavB0000')).toEqual([`${id('SlidesB0')}:previous`]);
    }
  });

  it('a carousel leaves arrows alone that do something already, are far away, or belong to another part of the page', async () => {
    const at = { SlidesA0: [0, 0, 300, 120], SlidesA1: [0, 0, 300, 120], SlidesA2: [300, 0, 300, 120] } as Parameters<typeof boxes>[0];
    const used = nav('NavA0000');
    for (const k of used.children as Raw[]) k.interactions = [go(`Int${k.id.slice(0, 5)}`, { kind: 'back' })];
    const cases: [Raw, [number, number, number, number]][] = [
      [used, [0, 136, 200, 32]],
      [nav('NavA0000'), [0, 400, 200, 32]],
      [frame('Form0001', { layout: 'column', children: [nav('NavA0000'), frame('Fields01', { height: 300 })] }), [0, 136, 300, 340]],
    ];
    for (const [other, box] of cases) {
      const { next, plan } = await run('carousel', docOf(board([row('SlidesA0'), other])), ['SlidesA0'], { ...at, [other.id]: box });
      expect(find(next, 'PavA0000').interactions).toEqual(other === used ? [go('IntPavA0', { kind: 'back' })] : undefined);
      expect(model.kidsOf(find(next, plan.select[0]!)).map((n) => n.name)).toEqual(['SlidesA0', 'Carousel buttons']);
    }
  });

  it('arrows in the row with the slides stay beside the window', async () => {
    const slide = (id: string) => frame(id, { width: 300, height: 120 });
    const doc = docOf(board([frame('Slides01', { layout: 'row', gap: 8, align: 'center', width: 900, children: [button('Arrow001', 'Previous', { width: 80 }), slide('Slide001'), slide('Slide002'), button('Arrow002', 'Next', { width: 80 })] })]));
    const at = { Slides01: [0, 0, 900, 120], Arrow001: [0, 44, 80, 32], Slide001: [88, 0, 300, 120], Slide002: [396, 0, 300, 120], Arrow002: [704, 44, 80, 32] } as Parameters<typeof boxes>[0];
    const { next, plan } = await run('carousel', doc, ['Slides01'], at);
    const kids = model.kidsOf(find(next, plan.select[0]!));
    expect(kids.map((n) => n.name)).toEqual(['Arrow001', 'Window', 'Arrow002']);
    expect(find(next, 'Slides01')).not.toHaveProperty('clip');
    expect(kids[1]).toMatchObject({ clip: true, width: 300 });
    expect(model.kidsOf(model.kidsOf(kids[1]!)[0]!).map((n) => n.id)).toEqual(['Slide001', 'Slide002']);
    expect([steps(next, 'Arrow001'), steps(next, 'Arrow002')]).toEqual([['carousel:previous'], ['carousel:next']]);
  });

  it('a carousel from slides stacked on each other lays them out in a row', async () => {
    const slide = (id: string) => frame(id, { width: 300, height: 120, position: 'absolute', x: 0, y: 0 });
    const doc = docOf(board([frame('Slides01', { layout: 'none', width: 300, height: 120, children: [slide('Slide001'), slide('Slide002')] })]));
    const { next } = await run('carousel', doc, ['Slides01'], { Slides01: [0, 0, 300, 120], Slide001: [0, 0, 300, 120], Slide002: [0, 0, 300, 120] });
    expect(find(next, 'Slide002')).toMatchObject({ x: 300, y: 0 });
    expect(find(next, 'Slides01')).toMatchObject({ width: 300, height: 120, clip: true });
  });

  it('open and close: with the button that is there, or a new one', async () => {
    const doc = docOf(board([panel('Panel001', { name: 'Answer' }), button('Butto001', 'Question')]));
    const both = await run('openClose', doc, ['Panel001', 'Butto001']);
    expect(both.sw).toEqual({ id: 'answer', name: 'Answer', states: ['Closed', 'Open'], loop: true });
    expect(find(both.next, 'Panel001').stateStyles).toEqual([{ switch: 'answer', states: ['Closed'], hidden: true }]);
    expect(find(both.next, 'Butto001').interactions).toMatchObject([{ action: { step: 'next' } }]);
    const one = await run('openClose', doc, ['Panel001']);
    expect(model.kidsOf(find(one.next, one.plan.select[0]!)).map((n) => n.name)).toEqual(['Button / Answer', 'Answer']);
  });
});
