// Interactive states (v27): what is refused, which state is next, and how looks follow instances and breakpoint boards.
import { describe, expect, it } from 'vitest';
import { LakarDocument, SCHEMA_VERSION, activeStateStyles, analyzePrototypeFlows, copyRoots, expandBreakpoints, expandInstances, resolveDocument, scrollTarget, switchNext, switchStart } from './index.js';

type Loose = Record<string, any>;
const TABS = { id: 'tabs', name: 'Tabs', states: ['Overview', 'Pricing'] };
const rect = (id: string, o: Loose = {}): Loose => ({ type: 'rect', id, name: id, width: 10, height: 10, ...o });
const board = (o: Loose = {}, children: Loose[] = []): Loose => ({ type: 'board', id: 'Board001', name: 'Board', x: 0, y: 0, width: 400, height: 300, screen: 'app', ...o, children });
const docOf = (...boards: Loose[]): Loose => ({ schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: boards }] });
const check = (o: Loose, children: Loose[] = []) => LakarDocument.safeParse(docOf(board(o, children)));
const problem = (r: ReturnType<typeof check>) => (r.success ? '' : r.error.issues.map((i) => i.message).join('; '));
const look = (o: Loose) => check({ switches: [TABS] }, [rect('Layer001', { stateStyles: [o] })]);
const click = (action: Loose) => check({ switches: [TABS] }, [rect('Layer001', { interactions: [{ id: 'Inter001', trigger: 'click', action }] })]);

describe('switches: what a document may hold', () => {
  it('accepts switches, looks and the two actions', () => {
    expect(problem(check({ switches: [TABS, { id: 'a-b_1', name: 'Auto', states: ['1', '2'], initial: '2', loop: true, autoMs: 500 }] }))).toBe('');
    expect(problem(look({ switch: 'tabs', states: ['Pricing'], props: { opacity: 0, translate: [4, 0] }, durationMs: 0, delayMs: 50, easing: 'easeInOut' }))).toBe('');
    expect(problem(look({ switch: 'tabs', states: ['Pricing'], hidden: true }))).toBe('');
    expect(problem(look({ switch: 'elsewhere', states: ['Whatever'], hidden: true })), 'a switch the board does not have is ignored').toBe('');
    for (const a of [{ kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' }, { kind: 'setSwitch', switchId: 'tabs', step: 'previous' }, { kind: 'scrollTo', nodeId: 'Layer001' }]) expect(problem(click(a))).toBe('');
  });

  it.each([
    ['the same id twice', { switches: [TABS, TABS] }, /"tabs" is used more than once/],
    ['the same state twice', { switches: [{ ...TABS, states: ['A', 'B', 'A'] }] }, /"A" is listed more than once/],
    ['one state', { switches: [{ ...TABS, states: ['A'] }] }, /at least 2 states/],
    ['an initial that is not a state', { switches: [{ ...TABS, initial: 'Reviews' }] }, /"Reviews" is not one of its states \(Overview, Pricing\)/],
    ['an id with a space', { switches: [{ ...TABS, id: 'my tabs' }] }, /switch id/],
    ['a wait under half a second', { switches: [{ ...TABS, autoMs: 499 }] }, /500/],
    ['a key that is not known', { switches: [{ ...TABS, css: 'x' }] }, /css/],
    ['looks on the board itself', { stateStyles: [{ switch: 'tabs', states: ['Overview'], hidden: true }] }, /stateStyles/],
  ])('refuses %s', (_name, o, message) => expect(problem(check(o))).toMatch(message));

  it('refuses a look that changes nothing, free CSS, and an action that says both or neither', () => {
    expect(problem(look({ switch: 'tabs', states: ['Pricing'] }))).toMatch(/needs props or hidden:true/);
    expect(problem(look({ switch: 'tabs', states: [], hidden: true }))).toMatch(/at least one state/);
    expect(look({ switch: 'tabs', states: ['Pricing'], props: { css: 'color:red' } }).success).toBe(false);
    expect(look({ switch: 'tabs', states: ['Pricing'], props: { fill: 'url(x)' } }).success).toBe(false);
    for (const a of [{ kind: 'setSwitch', switchId: 'tabs' }, { kind: 'setSwitch', switchId: 'tabs', to: 'Pricing', step: 'next' }, { kind: 'setSwitch', switchId: 'tabs', step: 'up' }, { kind: 'scrollTo' }]) expect(click(a).success, JSON.stringify(a)).toBe(false);
  });
});

describe('switches: which state is next', () => {
  const three = { id: 's', states: ['a', 'b', 'c'] };
  it.each([
    ['next', three, 'a', { step: 'next' }, 'b'],
    ['next at the end stays', three, 'c', { step: 'next' }, 'c'],
    ['previous at the start stays', three, 'a', { step: 'previous' }, 'a'],
    ['next at the end of a loop', { ...three, loop: true }, 'c', { step: 'next' }, 'a'],
    ['previous at the start of a loop', { ...three, loop: true }, 'a', { step: 'previous' }, 'c'],
    ['a jump', three, 'a', { to: 'c' }, 'c'],
    ['a jump to an unknown state', three, 'b', { to: 'z' }, 'b'],
  ] as const)('%s', (_name, sw, from, move, to) => expect(switchNext(sw, from, move)).toBe(to));

  it('two states with a loop toggle', () => {
    const sw = { id: 'm', states: ['Closed', 'Open'], loop: true };
    const open = switchNext(sw, 'Closed', { step: 'next' });
    expect([open, switchNext(sw, open, { step: 'next' })]).toEqual(['Open', 'Closed']);
  });

  it('starts at initial, or at the first state', () => {
    expect(switchStart({ switches: [TABS, { ...TABS, id: 'x', initial: 'Pricing' }] })).toEqual({ tabs: 'Overview', x: 'Pricing' });
    expect(switchStart({})).toEqual({});
  });
});

describe('switches: what shows', () => {
  const hide = (state: string, sw = 'tabs') => [{ switch: sw, states: [state], hidden: true as const }];
  it('entries apply in order; a name like a built-in property is not a state', () => {
    const list = [{ switch: 'tabs', states: ['Pricing'] }, { switch: 'constructor', states: ['x'] }, { switch: 'tabs', states: ['Overview', 'Pricing'] }];
    expect(activeStateStyles(list, { tabs: 'Pricing' })).toEqual([list[0], list[2]]);
  });

  it('an instance carries the looks of its master, its own list replaces the root’s, and overrides reach inside', () => {
    const inner = hide('Overview');
    const master = { ...rect('Master01', { stateStyles: hide('Pricing') }), type: 'frame', component: { props: [], slots: [] }, children: [rect('Inner001', { stateStyles: inner }), rect('Inner002', { stateStyles: inner })] };
    const inst = (id: string, o: Loose = {}) => ({ type: 'instance', id, name: id, componentId: 'Master01', ...o });
    const doc = LakarDocument.parse(docOf(board({ id: 'Board001' }, [master]), board({ id: 'Board002', x: 500, switches: [TABS] }, [inst('Inst0001'), inst('Inst0002', { stateStyles: hide('Overview'), overrides: { Inner002: { stateStyles: null } } })])));
    const [, second] = expandInstances(doc).pages[0]!.children as Loose[];
    expect(second!.children[0]).toMatchObject({ id: 'Inst0001', stateStyles: hide('Pricing'), children: [{ id: 'Inst0001/Inner001', stateStyles: inner }, { stateStyles: inner }] });
    expect(second!.children[1].stateStyles).toEqual(hide('Overview'));
    expect(second!.children[1].children[1].stateStyles).toBeUndefined();
  });

  it('a breakpoint board has the switches of its base', () => {
    const narrow = board({ id: 'Board002', x: 500, width: 200, breakpoint: { baseId: 'Board001' } });
    const doc = LakarDocument.parse(docOf(board({ switches: [TABS] }, [rect('Panel001', { stateStyles: hide('Pricing') })]), narrow));
    expect((expandBreakpoints(expandInstances(doc)).pages[0]!.children[1] as Loose).switches).toEqual([TABS]);
    expect(resolveDocument(doc).pages[0]!.children[1]).toMatchObject({ switches: [TABS], children: [{ id: 'Board002/Panel001', stateStyles: hide('Pricing') }] });
  });
});

describe('scrollTo and missing names', () => {
  it('means the closest copy of the layer', () => {
    const on = (...list: string[]) => (a: string) => list.includes(a);
    const none = () => false;
    expect(scrollTarget('Inst0001/Button01', 'Target01', on('Inst0001/Target01', 'Target01'), none)).toBe('Inst0001/Target01');
    expect(scrollTarget('Inst0001/Button01', 'Target01', on('Target01'), none)).toBe('Target01');
    expect(scrollTarget('Break001/Button01', 'Target01', on('Break001/Target01'), none)).toBe('Break001/Target01');
    expect(scrollTarget('Button01', 'Target01', on(), none)).toBeUndefined();
  });

  it('the root of a component or of a base board means the root of the copy', () => {
    const go = (id: string, nodeId: string) => rect(id, { interactions: [{ id: `I${id.slice(1)}`, trigger: 'click', action: { kind: 'scrollTo', nodeId } }] });
    const master = (id: string, children: Loose[], o: Loose = {}) => ({ ...rect(id), type: 'frame', component: { props: [], slots: [] }, children, ...o });
    const inst = (id: string, componentId: string, o: Loose = {}) => ({ type: 'instance', id, name: id, componentId, ...o });
    const kind = { name: 'kind', type: 'enum', options: ['plain', 'big'], default: 'plain', binds: [] };
    const doc = LakarDocument.parse(docOf(
      board({}, [go('ToBoard1', 'Board001'), inst('Inst0001', 'Outer001'), inst('Inst0002', 'Plain001', { variant: { kind: 'big' } })]),
      board({ id: 'Board002', x: 500, width: 200, breakpoint: { baseId: 'Board001' } }),
      board({ id: 'Board003', x: 900 }, [
        master('Inner001', [go('ToInner1', 'Inner001'), go('ToOuter1', 'Outer001')]),
        master('Outer001', [inst('Nested01', 'Inner001')]),
        master('Plain001', [], { component: { props: [kind], slots: [] }, variantOf: { set: 'Card', props: { kind: 'plain' } } }),
        master('Bigger01', [go('ToBig001', 'Bigger01')], { component: { props: [kind], slots: [] }, variantOf: { set: 'Card', props: { kind: 'big' } } }),
      ]),
    ));
    const all = new Map<string, Set<string>>();
    for (const b of resolveDocument(doc).pages[0]!.children as Loose[]) {
      const ids = new Set<string>();
      const walk = (n: Loose) => (ids.add(n.id), n.children?.forEach(walk));
      walk(b);
      all.set(b.id, ids);
    }
    const to = (from: string, nodeId: string, on = 'Board001') => scrollTarget(from, nodeId, (a) => all.get(on)!.has(a), copyRoots(doc));
    expect(to('Inst0001/Nested01/ToInner1', 'Inner001')).toBe('Inst0001/Nested01');
    expect(to('Inst0001/Nested01/ToOuter1', 'Outer001')).toBe('Inst0001');
    expect(to('Inst0002/ToBig001', 'Bigger01')).toBe('Inst0002');
    expect(to('ToBoard1', 'Board001')).toBe('Board001');
    expect(to('Board002/ToBoard1', 'Board001', 'Board002')).toBe('Board002');
    expect(to('Board002/Inst0001/Nested01/ToInner1', 'Inner001', 'Board002')).toBe('Board002/Inst0001/Nested01');
    expect(analyzePrototypeFlows(doc).missingTargets).toEqual([]);
  });

  it('listFlows names switches, states and layers that are not on the board', () => {
    const act = (id: string, action: Loose) => rect(id, { interactions: [{ id: `I${id.slice(1)}`, trigger: 'click', action }] });
    const doc = LakarDocument.parse(docOf(board({ switches: [TABS] }, [
      act('Layer001', { kind: 'setSwitch', switchId: 'tabs', to: 'Pricing' }),
      act('Layer002', { kind: 'setSwitch', switchId: 'gone', step: 'next' }),
      act('Layer003', { kind: 'setSwitch', switchId: 'tabs', to: 'Reviews' }),
      act('Layer004', { kind: 'scrollTo', nodeId: 'Layer001' }),
      act('Layer005', { kind: 'scrollTo', nodeId: 'Missing1' }),
    ])));
    const r = analyzePrototypeFlows(doc);
    expect(r.missingTargets.map((m) => [m.nodeId, m.kind, m.target])).toEqual([['Layer002', 'switch', 'gone'], ['Layer003', 'state', 'Reviews'], ['Layer005', 'scrollTo', 'Missing1']]);
    expect(r.dangling).toEqual([]);
  });
});
