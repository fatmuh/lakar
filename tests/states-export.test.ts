// The React code of a board with switches in a browser (plan-states-editor): a server renders it, React takes it over, and
// clicks, timers, transitions and scrolling work like in Play. What is written: packages/codegen/src/states.test.ts.
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateCode, type CodegenOptions } from '../packages/codegen/src/index.ts';
import { STATES_RUNTIME_JS } from '../packages/codegen/src/states-runtime.ts';
import { LakarDocument, SCHEMA_VERSION } from '../packages/schema/src/index.ts';
import { browserInstalled, freshPage, start, stop } from '../packages/render/test/harness.ts';
import { openReact, type OpenOptions } from './support/react-page.ts';
// @ts-expect-error plain script without types
import { generatedStates } from '../scripts/gen-motion-runtime.mjs';

type Loose = Record<string, any>;
const WORK = fileURLToPath(new URL('.states-export', import.meta.url));
const SLOW = { timeout: 6000 };
const fill = (color: string) => ({ fills: [{ type: 'solid', color }] });
const frame = (id: string, o: Loose, children: Loose[] = []): Loose => ({ type: 'frame', id, name: id, width: 80, height: 30, ...fill('#DDDDDD'), ...o, children });
let n = 0;
const click = (action: Loose) => ({ interactions: [{ id: `Int${String(++n).padStart(5, '0')}`, trigger: 'click', action }] });
const set = (switchId: string, to: string) => click({ kind: 'setSwitch', switchId, to });
const step = (switchId: string, by = 'next') => click({ kind: 'setSwitch', switchId, step: by });
const looks = (id: string, by: Record<string, Loose>) => ({ stateStyles: Object.entries(by).map(([state, o]) => ({ switch: id, states: [state], ...o })) });

const board = (o: Loose = {}): Loose => ({
  type: 'board', id: 'Board001', name: 'Shop', x: 0, y: 0, width: 400, height: 2600, screen: 'app', fills: [{ type: 'solid', color: '#FFFFFF' }], ...o,
  switches: [
    { id: 'tabs', name: 'Tabs', states: ['One', 'Two'], initial: 'Two' },
    { id: 'menu', name: 'Menu', states: ['Closed', 'Open'], loop: true },
    { id: 'slide', name: 'Slides', states: ['1', '2', '3'] },
    { id: 'clock', name: 'Clock', states: ['a', 'b', 'c'], loop: true, autoMs: 700 },
  ],
  children: [
    frame('Row00001', { layout: 'row', width: 400, gap: 4 }, [
      frame('TabOne01', { ...set('tabs', 'One') }, [frame('Deep0001', { width: 20, height: 20, fills: [] })]),
      frame('TabTwo01', { ...set('tabs', 'Two'), ...looks('tabs', { Two: { props: { fill: '#0000FF' }, durationMs: 0 } }) }),
      frame('Nothing1', { ...set('gone', 'x') }),
    ]),
    frame('PanelOne', { ...looks('tabs', { Two: { hidden: true } }) }),
    frame('PanelTwo', { ...looks('tabs', { One: { hidden: true } }) }),
    frame('Track001', { ...looks('slide', { 2: { props: { translate: [-100, 0] }, durationMs: 800 }, 3: { props: { translate: [-200, 0] } } }) }),
    frame('Next0001', { ...step('slide') }),
    frame('Ticker01', { ...looks('clock', { b: { props: { opacity: 0.5 }, durationMs: 0 }, c: { props: { opacity: 0.25 }, durationMs: 0 } }) }),
    frame('ToFoot01', { ...click({ kind: 'scrollTo', nodeId: 'Foot0001' }) }),
    { type: 'instance', id: 'Inst0001', name: 'Card A', componentId: 'Card0001' },
    { type: 'instance', id: 'Inst0002', name: 'Card B', componentId: 'Card0001' },
    frame('Gap00001', { height: 400 }),
    frame('Foot0001', { width: 200 }),
  ],
});
const card = frame('Card0001', { layout: 'column', width: 200, height: 700, component: { props: [], slots: [] } }, [
  frame('MenuBtn1', { ...step('menu'), ...looks('menu', { Open: { props: { fill: '#00FF00', rotate: 10 }, durationMs: 0 } }) }),
  frame('ToEnd001', { ...click({ kind: 'scrollTo', nodeId: 'End00001' }) }),
  frame('Fill0001', { height: 600 }),
  frame('End00001', {}),
]);
const doc = (o: Loose = {}) =>
  LakarDocument.parse({ schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: [board(o), { type: 'board', id: 'Board002', name: 'Parts', x: 900, y: 0, width: 400, height: 800, screen: 'app', children: [card] }] }] });

describe('the states script in exported code', () => {
  it('is the same driver the canvas uses', () => {
    expect(readFileSync(fileURLToPath(new URL('../packages/codegen/src/states-runtime.ts', import.meta.url)), 'utf8'), 'run: node scripts/gen-motion-runtime.mjs').toBe(generatedStates());
    expect(generatedStates()).not.toMatch(/sourceMappingURL|\\nimport /);
  });
});

describe.skipIf(!browserInstalled)('exported states in Chromium', () => {
  beforeAll(start, 60_000);
  afterAll(async () => {
    await stop();
    rmSync(WORK, { recursive: true, force: true });
  });
  let run = 0;
  const open = (code: Partial<CodegenOptions> = {}, o: OpenOptions = {}) => {
    const r = generateCode(doc(), { nodeId: 'Board001', target: 'react-css', ...code });
    return openReact(r.files, join(WORK, String(++run)), { server: true, ...o });
  };
  const at = (page: Page, id: string, i = 0) => page.locator(`[data-lakar-id="${id}"], [data-lakar-anchor="${id}"]`).nth(i);
  const css = (page: Page, id: string, prop: string, i = 0) => at(page, id, i).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p as string), prop);
  const shown = (page: Page) => Promise.all(['PanelOne', 'PanelTwo'].map((id) => at(page, id).isVisible()));
  const words = async (page: Page, i = 0) => (await page.locator('[data-lakar-sw]').nth(i).getAttribute('data-lakar-sw'))!;

  it.each([
    ['CSS modules with components', { target: 'react-css' }],
    ['Tailwind with components', { target: 'react-tailwind' }],
    ['everything in one file, as JavaScript', { target: 'react-css', components: false, typescript: false }],
  ] as [string, Partial<CodegenOptions>][])('%s: tabs, steps, a timer and component copies', async (_name, options) => {
    const page = await open(options);
    try {
      const inline = options.components === false;
      const copy = (id: string, i: number) => (inline ? ([`Inst000${i + 1}/${id}`, 0] as const) : ([id, i] as const));
      expect(await page.evaluate(() => (globalThis as Loose).serverHtml)).toContain('data-lakar-sw="tabs:1 menu:0 slide:0 clock:0"');
      expect(await page.evaluate(() => (globalThis as Loose).hydrationErrors)).toEqual([]);
      expect(await shown(page)).toEqual([false, true]);
      expect(await css(page, 'TabTwo01', 'background-color')).toBe('rgb(0, 0, 255)');
      // A click deep inside a layer counts for that layer.
      await at(page, 'TabOne01').click({ position: { x: 5, y: 5 } });
      await expect.poll(() => shown(page), SLOW).toEqual([true, false]);
      await expect.poll(() => css(page, 'TabTwo01', 'background-color'), SLOW).toBe('rgb(221, 221, 221)');
      await at(page, 'TabTwo01').click();
      await expect.poll(() => shown(page), SLOW).toEqual([false, true]);

      // The way to the next slide takes its time; past the last one nothing happens.
      await at(page, 'Next0001').click();
      const half = Number.parseFloat(await css(page, 'Track001', 'translate')) || 0;
      expect(half).toBeGreaterThan(-100);
      await expect.poll(() => css(page, 'Track001', 'translate'), SLOW).toMatch(/^-100px/);
      await at(page, 'Next0001').click();
      await at(page, 'Next0001').click();
      await expect.poll(() => css(page, 'Track001', 'translate'), SLOW).toMatch(/^-200px/);

      // Each copy moves the switch, and both show it.
      for (const [by, color] of [[1, 'rgb(0, 255, 0)'], [0, 'rgb(221, 221, 221)']] as const) {
        await at(page, ...copy('MenuBtn1', by)).click();
        for (const i of [0, 1]) await expect.poll(() => css(page, copy('MenuBtn1', i)[0], 'background-color', copy('MenuBtn1', i)[1]), SLOW).toBe(color);
      }

      const seen = new Set<string>();
      await expect.poll(async () => seen.add(await css(page, 'Ticker01', 'opacity')).size, { timeout: 8000, interval: 100 }).toBe(3);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('scrolling goes to the layer, and inside a component to the one of the same copy', async () => {
    const page = await open();
    const top = () => page.evaluate(() => Math.round(scrollY));
    try {
      for (const i of [1, 0]) {
        await at(page, 'ToEnd001', i).click();
        const y = async () => Math.round(await at(page, 'End00001', i).evaluate((el) => el.getBoundingClientRect().top));
        await expect.poll(y, SLOW).toBe(0);
        expect(await top()).toBeGreaterThan(500);
      }
      await at(page, 'ToFoot01').click();
      await expect.poll(() => at(page, 'Foot0001').evaluate((el) => Math.round(el.getBoundingClientRect().top)), SLOW).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('the same board twice on one page: each has its own states, and leaving the page stops them', async () => {
    const jsx = '<Two />';
    const two = `import { useState } from 'react';\nimport Shop from './Shop';\nexport default function Two() {\n  const [on, setOn] = useState(true);\n  return <><button onClick={() => setOn(false)}>leave</button>{on && <Shop />}<Shop /></>;\n}\n`;
    const r = generateCode(doc(), { nodeId: 'Board001', target: 'react-css' });
    const page = await openReact([{ path: 'Two.tsx', contents: two }, ...r.files], join(WORK, 'two'), { jsx: jsx.replace('Two', 'App') });
    try {
      await at(page, 'TabOne01', 1).click();
      await expect.poll(() => words(page, 1), SLOW).toMatch(/^tabs:0 /);
      expect(await words(page, 0)).toMatch(/^tabs:1 /);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.getByRole('button', { name: 'leave' }).click();
      await at(page, 'TabTwo01').click();
      await expect.poll(() => words(page), SLOW).toMatch(/^tabs:1 /);
      await page.waitForTimeout(900);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('two boards in one folder: a shared component shows the states of the board around it', async () => {
    const make = (id: string, name: string, states: string[], x: number): Loose => ({ type: 'board', id, name, x, y: 0, width: 200, height: 100, screen: 'app', switches: [{ id: 'tabs', name: 'Tabs', states }], children: [{ type: 'instance', id: `Inst${id.slice(4)}`, name: 'Dot', componentId: 'Dot00001' }] });
    const shared = LakarDocument.parse({ schemaVersion: SCHEMA_VERSION, id: 'Doc00001', rev: 1, pages: [{ id: 'Page0001', name: 'Page', children: [
      make('Board001', 'First', ['On', 'Off'], 0),
      make('Board002', 'Second', ['Off', 'On'], 300),
      { type: 'board', id: 'Board003', name: 'Parts', x: 600, y: 0, width: 200, height: 100, screen: 'app', children: [frame('Dot00001', { component: { props: [], slots: [] } }, [frame('Inner001', { ...step('tabs'), ...looks('tabs', { On: { props: { fill: '#00FF00' }, durationMs: 0 } }) })])] },
    ] }] });
    const files = ['Board001', 'Board002'].flatMap((nodeId) => generateCode(shared, { nodeId, target: 'react-css' }).files);
    const both = `import First from './First';\nimport Second from './Second';\nexport default function Both() {\n  return <><First /><Second /></>;\n}\n`;
    const page = await openReact([{ path: 'Both.tsx', contents: both }, ...files], join(WORK, 'both'));
    const colors = () => Promise.all([0, 1].map((i) => css(page, 'Inner001', 'background-color', i)));
    try {
      await expect.poll(colors, SLOW).toEqual(['rgb(0, 255, 0)', 'rgb(221, 221, 221)']);
      await at(page, 'Inner001', 1).click();
      await expect.poll(colors, SLOW).toEqual(['rgb(0, 255, 0)', 'rgb(0, 255, 0)']);
      await at(page, 'Inner001', 0).click();
      await expect.poll(colors, SLOW).toEqual(['rgb(221, 221, 221)', 'rgb(0, 255, 0)']);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('the keyboard reaches every layer with an action, and the server markup stays as it was', async () => {
    const page = await open();
    try {
      expect(await page.evaluate(() => (globalThis as Loose).serverHtml)).not.toMatch(/role=|tabindex=/i);
      await expect.poll(() => at(page, 'TabOne01').getAttribute('role'), SLOW).toBe('button');
      expect(await css(page, 'TabOne01', 'cursor')).toBe('pointer');
      expect(await at(page, 'Ticker01').getAttribute('tabindex')).toBeNull();
      await at(page, 'TabOne01').focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => shown(page), SLOW).toEqual([true, false]);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      await expect.poll(() => shown(page), SLOW).toEqual([false, true]);
      expect(await page.evaluate(() => scrollY)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('the script on its own: a click without an action stops, <body> can be the scroller, and stopping takes everything away', async () => {
    const page = await freshPage();
    const BODY = `<div id="b" data-lakar-sw="t:0"><div data-lakar-id="Outer"><p data-lakar-id="Stop">stop</p><p id="in">inner</p></div><button data-lakar-id="Native">x</button><p data-lakar-id="Go" style="color: red;">go</p><div style="height:2000px"></div><p data-lakar-anchor="End">end</p><div style="height:2000px"></div></div>`;
    try {
      for (const own of [true, false]) {
        await page.emulateMedia({ reducedMotion: own ? 'reduce' : 'no-preference' });
        await page.setContent(`<!doctype html><style>html,body{margin:0}${own ? 'html{height:100%;overflow:hidden}body{height:100%;overflow:auto;scroll-behavior:smooth}' : 'body{overflow-y:auto}'}</style>${BODY}`);
        const before = await page.locator('#b').evaluate((el) => el.outerHTML);
        await page.addScriptTag({ type: 'module', content: `${STATES_RUNTIME_JS}
const set = { kind: 'setSwitch', switchId: 't', step: 'next' };
globalThis.stop = startStates(document.getElementById('b'), [{ id: 't', states: ['a', 'b', 'c'] }], { Outer: set, Stop: { kind: 'none' }, Native: set, Go: { kind: 'scrollTo', nodeId: 'End' } });` });
        await expect.poll(() => page.locator('[tabindex]').count(), SLOW).toBe(2);
        const word = () => page.locator('#b').getAttribute('data-lakar-sw');
        const tabs = () => page.locator('[tabindex]').evaluateAll((l) => l.map((el) => el.getAttribute('data-lakar-id')));
        expect(await tabs()).toEqual(['Outer', 'Go']);
        await at(page, 'Stop').click();
        expect(await word()).toContain('t:0');
        await page.locator('#in').click();
        expect(await word()).toMatch(/^t:1/);
        const top = () => page.evaluate(() => Math.round(document.querySelector('[data-lakar-anchor]')!.getBoundingClientRect().top));
        await at(page, 'Go').click();
        // With reduced motion it is there at once, also where the page asks for smooth scrolling.
        if (own) expect(await top()).toBe(0);
        await expect.poll(top, SLOW).toBe(0);
        expect(await page.evaluate(() => [document.body.scrollTop > 0, scrollY > 0])).toEqual([own, !own]);
        await page.evaluate(() => (globalThis as Loose).stop());
        expect((await page.locator('#b').evaluate((el) => el.outerHTML)).replace(/ data-lakar-sw="[^"]*"/, '')).toBe(before.replace(/ data-lakar-sw="[^"]*"/, ''));
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  it('with reduced motion the states change at once and the timer waits', async () => {
    const page = await open({}, { prepare: (p) => p.emulateMedia({ reducedMotion: 'reduce' }) });
    try {
      await at(page, 'Next0001').click();
      expect(await css(page, 'Track001', 'translate')).toMatch(/^-100px/);
      await page.waitForTimeout(1000);
      expect(await words(page)).toContain('clock:0');
      await at(page, 'ToFoot01').click();
      expect(await page.evaluate(() => scrollY)).toBeGreaterThan(1000);
    } finally {
      await page.close();
    }
  }, 60_000);
});
