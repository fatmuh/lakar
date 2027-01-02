// Interactive states (v27) in the renderer: which rules each mode gets, and what Lakar's Chromium makes of them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KeyframesDef, ResolvedBoardNode } from '@lakar/schema';
import { ANIMATION_PRESETS } from '@lakar/schema';
import { compileAnimationCss, vectorToSvg } from '../src/index.js';
import { boardDoc, browserInstalled, frame, freshPage, path, rect, start, stop } from './harness.js';

type Loose = Record<string, any>;
type Mode = 'canvas' | 'present' | 'static' | 'measure';
const TABS = { id: 'tabs', name: 'Tabs', states: ['A', 'B', 'C'] };
const MENU = { id: 'menu', name: 'Menu', states: ['Closed', 'Open'] };
const make = (children: Loose[], switches: Loose[] = [TABS, MENU]) => {
  const { doc, boardId } = boardDoc(children, { width: 400, height: 300 });
  const node = doc.pages[0]!.children[0] as unknown as ResolvedBoardNode;
  (node as Loose).switches = switches;
  return { doc, boardId, node };
};
const keyframes = { lift: { steps: [{ offset: 1, props: { translate: [0, -8], opacity: 0.9 } }] }, glow: { steps: [{ offset: 1, props: { brightness: 2 } }] } } as unknown as Record<string, KeyframesDef>;
const compile = (children: Loose[], mode: Mode = 'present') => compileAnimationCss(make(children).node as never, { keyframes, presets: ANIMATION_PRESETS, mode });
const look = (states: string[], o: Loose, sw = 'tabs') => ({ switch: sw, states, ...o });
const MODES: Mode[] = ['canvas', 'present', 'static', 'measure'];

describe('compiled CSS of state looks', () => {
  it('nothing for boards without switches, or for looks no state of the board can show', () => {
    const board = make([rect({ id: 'Layer001', stateStyles: [look(['B'], { hidden: true })] })], []).node;
    delete (board as Loose).switches;
    for (const mode of MODES) expect(compileAnimationCss(board as never, { keyframes, presets: ANIMATION_PRESETS, mode }).css, mode).toBe('');
    for (const mode of MODES) expect(compile([rect({ id: 'Layer001', stateStyles: [look(['B'], { hidden: true }, 'gone'), look(['Z'], { hidden: true })] })], mode).css, mode).toBe('');
  });

  it('values in every mode; transitions, fades and click-through only while playing', () => {
    const n = rect({ id: 'Layer001', stateStyles: [look(['B', 'C'], { props: { opacity: 0, translate: [10, 0] } }), look(['A'], { hidden: true })] });
    for (const mode of MODES) {
      const { css } = compile([n], mode);
      expect(css, mode).toContain(':is([data-lakar-sw~="tabs:1"],[data-lakar-sw~="tabs:2"]) [data-lakar-id="Layer001"]{');
      expect(css, mode).toContain('opacity:0!important;translate:10px 0px!important');
      expect(css, mode).toContain('[data-lakar-sw~="tabs:0"] [data-lakar-id="Layer001"]{display:none!important');
      for (const only of ['transition:', '@starting-style', 'pointer-events:none']) expect(css.includes(only), `${mode} ${only}`).toBe(mode === 'present');
    }
  });

  it('hover rules come after the state rules', () => {
    const { css } = compile([rect({ id: 'Layer001', animations: [{ keyframesRef: 'lift', trigger: 'hover', revert: true, durationMs: 80 }], stateStyles: [look(['B'], { props: { opacity: 0.5 } })] })]);
    expect(css.indexOf(':hover')).toBeGreaterThan(css.indexOf('[data-lakar-sw~="tabs:1"] [data-lakar-id="Layer001"]'));
  });
});

describe('SVG export', () => {
  const line = (id: string, o: Loose) => path('M0 0H10V10Z', [0, 0, 10, 10], { id, width: 10, height: 10, fills: [{ type: 'solid', color: id === 'Path0001' ? '#AA0000' : '#00AA00' }], ...o });
  it('leaves out what the shown states hide, and applies their values', () => {
    const root = frame({ id: 'Frame001', width: 20, height: 20, layout: 'none' }, [line('Path0001', { position: 'absolute', x: 0, y: 0, stateStyles: [look(['B'], { hidden: true })] }), line('Path0002', { position: 'absolute', x: 0, y: 0, stateStyles: [look(['A'], { hidden: true }), look(['B'], { props: { opacity: 0.25 } })] })]);
    const svg = (shown: Record<string, string>) => vectorToSvg(root as never, { switches: shown }).svg;
    expect([svg({ tabs: 'A' }).includes('#AA0000'), svg({ tabs: 'A' }).includes('#00AA00')]).toEqual([true, false]);
    expect([svg({ tabs: 'B' }).includes('#AA0000'), svg({ tabs: 'B' }).includes('#00AA00')]).toEqual([false, true]);
    expect(svg({ tabs: 'B' })).toContain('0.25');
  });
});

describe.skipIf(!browserInstalled)('state looks in Chromium', () => {
  beforeAll(start, 60_000);
  afterAll(stop);

  /** Mount a board, set the switches through the real driver, and read computed styles. */
  async function stage<T>(children: Loose[], mode: Mode, steps: [string, string][], read: string, o: { shown?: Record<string, string>; settle?: number } = {}): Promise<T> {
    const { doc, boardId } = make(children);
    const page = await freshPage();
    try {
      return (await page.evaluate(
        `(async ([doc, boardId, keyframes, mode, shown, steps, settle, read]) => {
          const m = await import('/render/index.js');
          doc.keyframes = keyframes;
          const el = m.mountBoard(doc, boardId, document.getElementById('root'), { animationMode: mode, ...(shown ? { switchStates: shown } : {}) });
          const board = doc.pages[0].children[0];
          const driver = m.startSwitches(el, board.switches);
          const $ = (id) => el.querySelector('[data-lakar-id="' + id + '"]');
          const css = (id, p) => getComputedStyle($(id)).getPropertyValue(p);
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          await wait(50);
          for (const [id, state] of steps) driver.set(id, state);
          await wait(settle);
          return (new Function('$', 'css', 'el', 'driver', 'wait', 'return (async () => ' + read + ')()'))($, css, el, driver, wait);
        })(${JSON.stringify([doc, boardId, keyframes, mode, o.shown ?? null, steps, o.settle ?? 20, read])})`,
      )) as T;
    } finally {
      await page.close();
    }
  }
  const panels = [frame({ id: 'Panels01', width: 100, height: 'hug', layout: 'column' }, [rect({ id: 'Panel00A', width: 100, height: 40, stateStyles: [look(['B', 'C'], { hidden: true })] }), rect({ id: 'Panel00B', width: 100, height: 60, stateStyles: [look(['A', 'C'], { hidden: true })] })])];
  const shape = `[css('Panel00A','display') !== 'none', css('Panel00B','display') !== 'none', $('Panels01').offsetHeight]`;

  it.each(MODES)('%s: only the panel of the initial state takes space; asked for another state, that one', async (mode) => {
    expect(await stage(panels, mode, [], shape)).toEqual([true, false, 40]);
    expect(await stage(panels, mode, [], shape, { shown: { tabs: 'B' } })).toEqual([false, true, 60]);
  });

  it('two looks at once: both apply, and the later entry wins the same value, whatever the order of the clicks', async () => {
    const n = [rect({ id: 'Layer001', width: 10, height: 10, blur: 4, stateStyles: [look(['B'], { props: { translate: [5, 0], opacity: 0.2, brightness: 2 }, durationMs: 0 }), look(['Open'], { props: { opacity: 0.6, contrast: 3, rotate: 20 }, durationMs: 0 }, 'menu')] })];
    const read = `[css('Layer001','translate'), css('Layer001','opacity'), css('Layer001','rotate'), css('Layer001','filter')]`;
    const both = ['5px', '0.6', '20deg', 'blur(2px) brightness(2) contrast(3)'];
    expect(await stage(n, 'present', [['tabs', 'B'], ['menu', 'Open']], read)).toEqual(both);
    expect(await stage(n, 'present', [['menu', 'Open'], ['tabs', 'B']], read)).toEqual(both);
    expect(await stage(n, 'static', [['menu', 'Open'], ['tabs', 'B']], read)).toEqual(both);
    expect(await stage(n, 'present', [['tabs', 'B']], read)).toEqual(['5px', '0.2', 'none', 'blur(2px) brightness(2) contrast(1)']);
  });

  it('moves over the time of the look it arrives at, and on the way back over the one it leaves', async () => {
    const n = [rect({ id: 'Layer001', width: 10, height: 10, stateStyles: [look(['B'], { props: { translate: [100, 0] }, durationMs: 400, easing: 'linear' }), look(['C'], { props: { translate: [200, 0] }, durationMs: 1000, delayMs: 30, easing: 'easeIn' })] })];
    const read = `(() => { const t = $('Layer001').getAnimations().map((a) => { const e = a.effect.getTiming(); return [a.transitionProperty, e.duration, e.delay, e.easing]; }); return t; })()`;
    expect(await stage(n, 'present', [['tabs', 'B']], read)).toEqual([['translate', 400, 0, 'linear']]);
    expect(await stage(n, 'present', [['tabs', 'C']], read)).toEqual([['translate', 1000, 30, 'cubic-bezier(0.42, 0, 1, 1)']]);
    expect(await stage(n, 'present', [], `(async () => { driver.set('tabs', 'B'); await wait(600); driver.set('tabs', 'A'); await wait(20); return ${read}; })()`)).toEqual([['translate', 400, 0, 'linear']]);
    expect(await stage(n, 'canvas', [['tabs', 'B']], read)).toEqual([]);
  });

  it('a new panel fades in after a change, but not when the board is mounted', async () => {
    const running = `$('Panel00B').getAnimations().map((a) => a.transitionProperty)`;
    expect(await stage(panels, 'present', [['tabs', 'B']], running)).toEqual(['opacity']);
    expect(await stage(panels, 'present', [], running, { shown: { tabs: 'B' } })).toEqual([]);
    const at0 = [{ ...panels[0]!, children: (panels[0]!.children as Loose[]).map((c) => ({ ...c, stateStyles: c.stateStyles.map((s: Loose) => ({ ...s, durationMs: 0 })) })) }];
    expect(await stage(at0, 'present', [['tabs', 'B']], running)).toEqual([]);
  });

  it('a layer that is see-through lets clicks reach what is below it', async () => {
    const layer = (id: string, o: Loose = {}) => rect({ id, position: 'absolute', x: 0, y: 0, width: 50, height: 50, ...o });
    const n = [layer('Below001'), layer('Above001', { stateStyles: [look(['B'], { props: { opacity: 0 }, durationMs: 0 }), look(['C'], { props: { opacity: 0.1 }, durationMs: 0 })] })];
    const hit = `document.elementFromPoint(10, 10).dataset.lakarId`;
    expect(await stage(n, 'present', [], hit)).toBe('Above001');
    expect(await stage(n, 'present', [['tabs', 'B']], hit)).toBe('Below001');
    expect(await stage(n, 'present', [['tabs', 'C']], hit)).toBe('Above001');
  });
});
