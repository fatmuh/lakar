// React code of a board with switches (v27): what is written. tests/states-export.test.ts runs it in a browser.
import { describe, expect, it } from 'vitest';
import { LakarDocument, SCHEMA_VERSION } from '@lakar/schema';
import { generateCode, type CodegenOptions, type CodeTarget } from './index.js';
import { scopeRules } from './scope.js';

type Loose = Record<string, any>;
const box = (id: string, o: Loose = {}): Loose => ({ type: 'rect', id, name: id, width: 10, height: 10, ...o });
const frame = (id: string, children: Loose[], o: Loose = {}): Loose => ({ type: 'frame', id, name: id, width: 50, height: 50, ...o, children });
const board = (id: string, children: Loose[], o: Loose = {}): Loose => ({ type: 'board', id, name: id, x: 0, y: 0, width: 400, height: 300, screen: 'app', ...o, children });
const inst = (id: string, o: Loose = {}): Loose => ({ type: 'instance', id, name: id, componentId: 'Master01', ...o });
const docWith = (o: Loose, ...boards: Loose[]) => LakarDocument.parse({ ...o, schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: boards }] });
const docOf = (...boards: Loose[]) => docWith({}, ...boards);
const switches = [{ id: 'tabs', name: 'Tabs', states: ['A', 'B'], initial: 'B' }];
const component = { props: [], slots: [] };
const look = (state: string, o: Loose) => [{ switch: 'tabs', states: [state], ...o }];
let n = 0;
const on = (action: Loose, trigger = 'click') => ({ interactions: [{ id: `Int${String(++n).padStart(5, '0')}`, trigger, action }] });
const to = (state: string, switchId = 'tabs') => ({ kind: 'setSwitch', switchId, to: state });

const run = (doc: LakarDocument, o: Partial<CodegenOptions> = {}) => {
  const r = generateCode(doc, { nodeId: 'Board001', target: 'react-css', ...o });
  const text = (end: string) => r.files.find((f) => f.path.endsWith(end))?.contents ?? '';
  return { ...r, paths: r.files.map((f) => f.path), main: r.files[0]!.contents, css: text('Board001.module.css'), codes: r.warnings.map((w) => w.code), text };
};

describe('React code of a board with switches', () => {
  const doc = docOf(board('Board001', [box('TabA0001', on(to('A'))), box('PanelA01', { stateStyles: look('B', { hidden: true }) }), box('PanelB01', { stateStyles: look('A', { hidden: true }) }), box('Plain001')], { switches }));

  it('carries the first states in the markup, every look in the CSS, and the clicks in one script call', () => {
    const r = run(doc);
    expect(r.paths).toEqual(['Board001.tsx', 'Board001.module.css', 'lakar-states.ts', 'tokens.css']);
    expect(r.main).toContain(`'use client';`);
    expect(r.main).toContain('ref={board} data-lakar-sw="tabs:1"');
    expect(r.main).toContain('{"id":"tabs","states":["A","B"],"initial":"B"}');
    expect(r.main).toContain('"TabA0001": {"kind":"setSwitch","switchId":"tabs","to":"A"}');
    expect(r.main).not.toContain('Plain001"');
    expect(r.css).toMatch(/^\.board001\[data-lakar-sw~="tabs:1"\] \[data-lakar-id="PanelA01"\]\{display:none!important/m);
    expect(r.css).toMatch(/^\.board001\[data-lakar-sw~="tabs:0"\] \[data-lakar-id="PanelB01"\]\{display:none!important/m);
    expect(r.warnings).toEqual([]);
  });

  it('is the same with and without components, and JavaScript gets no types', () => {
    expect(run(doc, { components: false }).files).toEqual(run(doc).files);
    for (const components of [true, false]) {
      const js = run(doc, { typescript: false, components, target: 'react-tailwind' });
      expect(js.paths).toEqual(['Board001.jsx', 'lakar-states.js', 'animations.css', 'tokens.css', 'theme.css']);
      expect(js.main).toContain('useRef(null)');
      expect(js.text('lakar-states.js')).not.toMatch(/: HTMLElement|^import /m);
    }
  });

  it('goes together with motion that needs its own script', () => {
    const r = run(docOf(board('Board001', [box('Seen0001', { animations: [{ presetId: 'fade', trigger: 'inView' }], stateStyles: look('A', { props: { opacity: 0.5 } }) })], { switches })));
    expect(r.paths).toEqual(['Board001.tsx', 'Board001.module.css', 'lakar-motion.ts', 'lakar-states.ts', 'tokens.css']);
    expect(r.main).toContain(`import { useEffect, useRef } from 'react';\nimport { startMotion } from './lakar-motion';\nimport { startStates } from './lakar-states';`);
    expect(r.main).toContain('{"id":"Seen0001","i":0,"type":"inView"}');
    expect(r.main.match(/useEffect\(\(\) => start/g)).toHaveLength(2);
  });

  it('a board without switches is written as if its looks and clicks were not there', () => {
    const plain = (more: boolean) => docOf(board('Board001', [box('LayerA01', more ? { ...on({ kind: 'openLink', url: 'https://example.com' }), stateStyles: look('B', { hidden: true }) } : {}), box('LayerB01', more ? on({ kind: 'scrollTo', nodeId: 'LayerA01' }) : {})]));
    for (const target of ['react-css', 'react-tailwind', 'flutter'] satisfies CodeTarget[]) expect(run(plain(true), { target })).toMatchObject({ files: run(plain(false), { target }).files, warnings: [] });
  });

  it('one layer without its board, and Flutter, still show the first states', () => {
    const one = run(doc, { nodeId: 'PanelA01' });
    expect(one.paths).toEqual(['PanelA01.tsx', 'PanelA01.module.css', 'tokens.css']);
    expect(one.codes).toEqual(['switch-not-exported']);
    expect(run(doc, { target: 'flutter' }).codes).toContain('switch-not-exported');
  });

  it('the ref is on the board, whatever the texts and names say', () => {
    const r = run(docOf(board('Board001', [box('TabA0001', on({ kind: 'openLink', url: 'https://example.com/ data-lakar-sw="' }))], { name: 'x data-lakar-sw="', switches })));
    expect(r.main.match(/ref=\{board\}/g)).toHaveLength(1);
    expect(r.main).toMatch(/^ {4}<div className=\{styles\.\w+\} data-lakar-id="Board001" ref=\{board\} data-lakar-sw="tabs:1">$/m);
  });

  it('the Tailwind header names animations.css when there is one', () => {
    for (const components of [true, false]) {
      expect(run(doc, { target: 'react-tailwind', components }).main).toMatch(/^\/\/ .* theme\.css \(imports tokens\.css\)\. Import animations\.css once in your app\.\n/);
      const r = run(docOf(board('Board001', [box('TabA0001', on(to('A')))], { switches })), { target: 'react-tailwind', components });
      expect(r.main.split('\n')[0]!.includes('animations.css')).toBe(r.paths.includes('animations.css'));
    }
  });

  it('a click that is not exported stops at its layer instead of running the action around it', () => {
    const r = run(docOf(board('Board001', [
      frame('Card0001', [box('Away0001', on({ kind: 'navigate', boardId: 'Board002' })), frame('Free0001', [box('Gone0001', on(to('C')))])], on(to('A'))),
      box('Alone001', on({ kind: 'back' })),
    ], { switches }), board('Board002', [], { x: 900 })));
    expect(r.main).toContain('"Away0001": {"kind":"none"}');
    expect(r.main).toContain('"Gone0001": {"kind":"none"}');
    expect(r.main).toContain('data-lakar-id="Away0001"');
    expect(r.main).not.toContain('Alone001"');
  });

  it('only clicks that can run are exported; the rest is said once', () => {
    const r = run(docOf(board('Board001', [
      box('NoSwitch', on(to('A', 'gone'))),
      box('NoState1', on(to('C'))),
      box('Script01', on({ kind: 'openLink', url: 'java\nscript:alert(1)' })),
      box('Link0001', on({ kind: 'openLink', url: 'https://example.com/a' }, 'tap')),
      box('Away0001', on({ kind: 'navigate', boardId: 'Board002' })),
      box('Key00001', { interactions: [{ id: 'IntKey01', trigger: 'key', key: 'a', action: to('A') }] }),
    ], { switches }), board('Board002', [], { x: 900 })));
    expect([...r.main.matchAll(/^ {4}"(\w+)": /gm)].map((m) => m[1])).toEqual(['Link0001']);
    expect(r.warnings).toEqual([{ code: 'interaction-not-exported', nodeId: 'Board001', message: '3 interactions of "Board001" are not in the exported code: only clicks that change a state, scroll to a layer or open a web link are.' }]);
  });
});

describe('components on a board with switches', () => {
  const master = (children: Loose[], o: Loose = {}) => board('Board002', [frame('Master01', children, { component, ...o })], { x: 900 });

  it('clicks and looks inside a component are written once and count for every instance', () => {
    const r = run(docOf(board('Board001', [inst('Inst0001'), inst('Inst0002')], { switches }), master([box('Inner001', { ...on(to('A')), stateStyles: look('A', { props: { opacity: 0.5 } }) })])));
    expect(r.main.match(/<Master01 \/>/g)).toHaveLength(2);
    expect(r.text('components/Master01.tsx')).toContain('data-lakar-id="Inner001"');
    expect(r.main).toContain('"Inner001": {"kind":"setSwitch"');
    expect(r.css.match(/~="tabs:0"\] \[data-lakar-id="Inner001"\]\{opacity:0\.5!important/g)).toHaveLength(1);
    expect(r.warnings).toEqual([]);
  });

  it('an instance with its own click or look is written inline, the others stay components', () => {
    const r = run(docOf(board('Board001', [inst('Inst0001'), inst('Inst0002', on(to('A'))), inst('Inst0003', { stateStyles: look('A', { props: { opacity: 0.2 } }) })], { switches }), master([box('Inner001')])));
    expect(r.main.match(/<Master01 /g)).toHaveLength(1);
    expect(r.main).toContain('"Inst0002": {"kind":"setSwitch"');
    expect(r.css).toContain('[data-lakar-id="Inst0003"]{opacity:0.2!important');
    expect(r.codes).toEqual(['instance-inlined', 'instance-inlined']);
  });

  it('the click of an instance wins over the one of its component, as in Play', () => {
    const r = run(docOf(board('Board001', [inst('Inst0001', on(to('B'))), inst('Inst0002'), inst('Inst0003', on({ kind: 'back' }))], { switches }), master([], on(to('A')))));
    expect(r.main).toContain('"Inst0001": {"kind":"setSwitch","switchId":"tabs","to":"B"}');
    expect(r.main).toContain('"Inst0003": {"kind":"none"}');
    expect(r.main).toContain('"Master01": {"kind":"setSwitch","switchId":"tabs","to":"A"}');
    expect(r.main.match(/<Master01 /g)).toHaveLength(1);
  });

  it('a layer a prop brings back keeps its click and its look', () => {
    const props = [{ name: 'isNew', type: 'boolean', default: false, binds: [{ nodeId: 'Badge001', prop: 'visible' }] }];
    const r = run(docOf(board('Board001', [inst('Inst0001'), inst('Inst0002', { props: { isNew: true } })], { switches }), master([box('Inner001'), box('Badge001', { ...on(to('A')), stateStyles: look('A', { props: { opacity: 0.5 } }) })], { component: { props, slots: [] } })));
    expect(r.main).toContain('<Master01 isNew={true} />');
    expect(r.main).toContain('"Badge001": {"kind":"setSwitch"');
    expect(r.css).toContain('[data-lakar-id="Badge001"]{opacity:0.5!important');
  });

  it('a scroll target inside a component is named in the component, one outside in the main file', () => {
    const r = run(docOf(board('Board001', [inst('Inst0001'), inst('Inst0002'), box('Foot0001')], { switches }), master([box('GoIn0001', on({ kind: 'scrollTo', nodeId: 'End00001' })), box('GoOut001', on({ kind: 'scrollTo', nodeId: 'Foot0001' })), box('End00001')])));
    expect(r.text('components/Master01.tsx').match(/data-lakar-anchor="End00001"/g)).toHaveLength(1);
    expect(r.main.match(/data-lakar-anchor="Foot0001"/g)).toHaveLength(1);
    expect(r.main.match(/<Master01 \/>/g)).toHaveLength(2);
  });
});

describe('rules stay with their board', () => {
  // Everything that writes rules: looks, a hover from a layer above, an entrance, a scroll timeline, and a component.
  const moving = docWith(
    { keyframes: { grow: { steps: [{ offset: 0, props: { scale: 1 } }, { offset: 1, props: { scale: 1.1 } }] } } },
    board('Board001', [
      frame('Hover001', [box('Child001', { animations: [{ keyframesRef: 'grow', trigger: 'hover', revert: true, hoverUp: 1 }], stateStyles: look('A', { props: { blur: 4, opacity: 0.5 } }) })]),
      box('Panel001', { stateStyles: [...look('A', { hidden: true }), { switch: 'menu', states: ['x', 'y'], props: { brightness: 2, blur: 3 } }], animations: [{ presetId: 'fade', trigger: 'inView' }] }),
      box('Scroll01', { animations: [{ keyframesRef: 'grow', trigger: 'scroll', scroll: { source: 'view' } }] }),
      inst('Inst0001'),
    ], { switches: [...switches, { id: 'menu', name: 'Menu', states: ['x', 'y', 'z'] }] }),
    board('Board002', [frame('Master01', [box('Inner001', { stateStyles: look('A', { props: { scale: 2 } }) })], { component })], { x: 900 }),
  );
  /** Every selector outside @keyframes and @property. */
  const selectors = (css: string): string[] => {
    const flat = css.replace(/@(keyframes|property)[^{]*\{(?:[^{}]|\{[^{}]*\})*\}/g, '').replace(/@[^{]*\{/g, '');
    return [...flat.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1]!.split(/,(?![^(]*\))/)).map((s) => s.replace(/^[\s}]+/, '').trim());
  };

  it('every selector of the CSS module has a class of its own, as Next.js wants it', () => {
    for (const components of [true, false]) {
      const r = run(moving, { components });
      const all = selectors(r.css);
      expect(all.length).toBeGreaterThan(20);
      for (const part of ['@starting-style', 'animation-timeline', ':hover ']) expect(r.css).toContain(part);
      expect(all.filter((s) => !/\.[a-z]\w*/i.test(s.replace(/"[^"]*"/g, '')))).toEqual([]);
    }
  });

  it('in Tailwind the rules carry the id of the board', () => {
    const css = run(moving, { target: 'react-tailwind' }).text('animations.css').replace(/^\/\*.*\*\/\n/, '');
    expect(selectors(css).filter((s) => !s.startsWith('[data-lakar-id="Board001"]'))).toEqual([]);
  });

  it('scopes lists, conditions and nested rules, and leaves keyframes alone', () => {
    const kept = '@keyframes a{0%{opacity:0}to{opacity:1}}\n@property --a{syntax:"<length>";inherits:false}\n';
    const scope = (css: string) => scopeRules(css, '.b', 'Root');
    expect(scope(kept)).toBe(kept);
    expect(scope('[data-lakar-id="a,{"],[x]:is([y],[z]){c:d}')).toBe('.b [data-lakar-id="a,{"],.b [x]:is([y],[z]){c:d}');
    expect(scope(':is([data-lakar-sw~="t:0"],[data-lakar-sw~="t:1"]) [x]{c:d}')).toBe('.b:is([data-lakar-sw~="t:0"],[data-lakar-sw~="t:1"]) [x]{c:d}');
    expect(scope('[data-lakar-id="Root"]:hover [x]{c:d}')).toBe('.b[data-lakar-id="Root"]:hover [x]{c:d}');
    expect(scope('@supports (a:b){@media (c){[data-lakar-id]::after{c:d}[x]{e:f}}}')).toBe('@supports (a:b){@media (c){.b [data-lakar-id]::after,.b[data-lakar-id]::after{c:d}.b [x]{e:f}}}');
  });
});

describe('a component shared by several boards', () => {
  const marks = [
    box('Tab00001', on(to('A'))),
    box('Line0001', { type: 'path', d: 'M0 0L10 10', viewBox: [0, 0, 10, 10], stroke: { color: '#000000', width: 1, align: 'center' }, stateStyles: [{ switch: 'menu', states: ['x'], props: { strokeColor: '#FF0000' } }] }),
    box('Dot00001', { stateStyles: look('A', { props: { opacity: 0.5 } }) }),
    box('Away0001', on({ kind: 'navigate', boardId: 'Board001' })),
    box('Jump0001', on({ kind: 'scrollTo', nodeId: 'Dot00001' })),
  ];
  const doc = docOf(
    board('Board001', [inst('Inst0001')], { switches }),
    board('Board002', [inst('Inst0002')], { x: 900, switches: [{ id: 'menu', name: 'Menu', states: ['w', 'x'] }] }),
    board('Board003', [inst('Inst0003'), box('Plain001', on(to('A')))], { x: 1800 }),
    board('Board004', [frame('Master01', marks, { component })], { x: 2700 }),
  );

  it('is written the same for each of them, so they can share a folder', () => {
    for (const target of ['react-css', 'react-tailwind'] as const) {
      const runs = ['Board001', 'Board002', 'Board003'].map((nodeId) => run(doc, { nodeId, target }));
      const parts = runs.map((r) => r.files.filter((f) => f.path.startsWith('components/')));
      const code = parts[0]![0]!.contents;
      runs.forEach((r, i) => {
        expect(parts[i]).toEqual(parts[0]);
        expect(r.main).toContain('<Master01 />');
        expect(r.codes).not.toContain('instance-inlined');
      });
      for (const id of ['Tab00001', 'Line0001', 'Dot00001', 'Away0001', 'Jump0001']) expect(code).toContain(`data-lakar-id="${id}"`);
      expect(code).toContain('data-lakar-part="stroke"');
      expect(code).toContain('data-lakar-anchor="Dot00001"');
    }
  });

  it('each board still has only its own looks, and one without switches gets no script', () => {
    const [one, two, three] = ['Board001', 'Board002', 'Board003'].map((nodeId) => {
      const r = run(doc, { nodeId });
      return { main: r.main, css: r.text(`${nodeId}.module.css`), paths: r.paths };
    });
    expect(one!.css).toContain('.board001[data-lakar-sw~="tabs:0"] [data-lakar-id="Dot00001"]');
    expect(one!.css).not.toContain('Line0001');
    expect(two!.css).toContain('.board002[data-lakar-sw~="menu:1"] [data-lakar-id="Line0001"]');
    expect(two!.css).not.toContain('Dot00001');
    expect(two!.main).toContain('"Tab00001": {"kind":"none"}');
    expect(`${three!.main}${three!.css}`).not.toMatch(/data-lakar|use client/);
    expect(three!.paths).not.toContain('lakar-states.ts');
  });
});

describe('breakpoints of a board with switches', () => {
  it('says so when a width has its own looks', () => {
    const make = (overrides: Loose) => docOf(board('Board001', [box('Panel001', { stateStyles: look('A', { hidden: true }) })], { switches }), board('Board002', [], { x: 900, width: 200, breakpoint: { baseId: 'Board001', overrides } }));
    expect(run(make({ Panel001: { width: 20 } })).codes).toEqual([]);
    const r = run(make({ Panel001: { stateStyles: look('A', { props: { opacity: 0.5 } }) } }));
    expect(r.warnings.map((w) => w.message)).toEqual(['Breakpoint "Board002" has its own state looks on Panel001; the exported code uses the looks of the base board at every width.']);
    const clicks = run(make({ Panel001: on(to('B')) }));
    expect(clicks.warnings.map((w) => w.message)).toEqual(['Breakpoint "Board002" has its own clicks on Panel001; the exported code uses the clicks of the base board at every width.']);
    const other = docOf(board('Board001', [box('Panel001')], { switches }), board('Board002', [], { x: 900, width: 200, switches: [{ ...switches[0], initial: 'A' }], breakpoint: { baseId: 'Board001', overrides: {} } }));
    expect(run(other).warnings.map((w) => w.message)).toEqual(['Breakpoint "Board002" has its own switches; the exported code uses the switches of the base board at every width.']);
    const whole = docOf(board('Board001', [box('Panel001')], { switches }), board('Board002', [], { x: 900, width: 200, ...on(to('A')), breakpoint: { baseId: 'Board001', overrides: {} } }));
    expect(run(whole).warnings.map((w) => w.message)).toEqual(['Breakpoint "Board002" has its own clicks on Board002; the exported code uses the clicks of the base board at every width.']);
    // The smaller board on its own has them.
    expect(run(make({}), { nodeId: 'Board002' }).main).toContain('data-lakar-sw="tabs:1"');
  });
});
