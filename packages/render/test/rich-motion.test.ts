// v26 motion (plan-import-exact-motion): one block per row of the plan's I/O matrix. The first half checks the compiled
// CSS and the poster pose without a browser; the second half mounts boards in Lakar's Chromium and reads computed styles
// at fixed times, scroll positions, and pointer positions.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KeyframesDef, ResolvedBoardNode } from '@lakar/schema';
import { ANIMATION_PRESETS } from '@lakar/schema';
import { compileAnimationCss, evaluateAnimations, motionSpecs, resolveAnimation, restPose, usesRichMotion, vectorToSvg } from '../src/index.js';
import { boardDoc, browserInstalled, ellipse, frame, freshPage, icon, ICON_GLYPHS, path, pixels, rect, start, stop, text } from './harness.js';

type Loose = Record<string, any>;
/** A busy machine draws few frames; waiting longer changes nothing about what is checked. */
const SLOW = { timeout: 4000 };
type Steps = [number, Loose, unknown?][];
const kf = (steps: Steps): KeyframesDef => ({ steps: steps.map(([offset, props, easing]) => ({ offset, props, ...(easing ? { easing } : {}) })) }) as KeyframesDef;
const board = (children: Loose[], size = { width: 400, height: 300 }) => {
  const { doc, boardId } = boardDoc(children, size);
  return { doc, boardId, node: doc.pages[0]!.children[0] as unknown as ResolvedBoardNode };
};
const compile = (children: Loose[], keyframes: Record<string, KeyframesDef>, mode: 'canvas' | 'present' | 'static' = 'present', extra: Loose = {}) =>
  compileAnimationCss(board(children).node as never, { keyframes, presets: ANIMATION_PRESETS, mode, ...extra });
const poster = (animations: Loose[], keyframes: Record<string, KeyframesDef>, timeMs?: number) =>
  evaluateAnimations(animations.map((a) => resolveAnimation(a as never, keyframes, ANIMATION_PRESETS)!), timeMs);

describe('compiled CSS', () => {
  it('keeps the exact CSS of documents without v26 motion', () => {
    const keyframes = { rise: kf([[0, { opacity: 0, translate: [0, 24] }], [1, { opacity: 1, translate: [0, 0] }]]) };
    const a = compile([rect({ id: 'Legacy01', width: 10, height: 10, animations: [{ keyframesRef: 'rise', durationMs: 500 }, { presetId: 'pulse', trigger: 'hover' }] })], keyframes);
    expect(a.warnings).toEqual([]);
    expect(a.css).toMatchInlineSnapshot(`
      "@keyframes lakar-preset-pulse{0%{scale:1 1}50%{scale:1.06 1.06}100%{scale:1 1}}
      @keyframes lakar-kf-rise{0%{opacity:0;translate:0px 24px}100%{opacity:1;translate:0px 0px}}
      [data-lakar-id="Legacy01"]{--lk-Legacy01-1w2c2ez-0:running;--lk-Legacy01-1w2c2ez-1:paused;animation-name:lakar-kf-rise,lakar-preset-pulse;animation-duration:500ms,1600ms;animation-delay:0ms,0ms;animation-timing-function:cubic-bezier(0,0,0.58,1),cubic-bezier(0,0,0.58,1);animation-iteration-count:1,1;animation-direction:normal,normal;animation-fill-mode:both,both;animation-play-state:var(--lk-Legacy01-1w2c2ez-0),var(--lk-Legacy01-1w2c2ez-1)}
      [data-lakar-id="Legacy01"]:hover{--lk-Legacy01-1w2c2ez-1:running}
      @media (prefers-reduced-motion:reduce){[data-lakar-id]{animation-play-state:paused!important}}"
    `);
  });

  it('fill: a solid fill animates background-color; a picture is left alone with a warning', () => {
    const keyframes = { tint: kf([[0, { fill: '#FF0000' }], [1, { fill: '#0000FF' }]]) };
    const solid = compile([rect({ id: 'Fill0001', fills: [{ type: 'solid', color: '#FF0000' }], animations: [{ keyframesRef: 'tint' }] })], keyframes);
    expect(solid.css).toContain('0%{background-color:#FF0000}100%{background-color:#0000FF}');
    expect(solid.css).not.toContain('gradient');
    const gradient = compile([rect({ id: 'Fill0002', name: 'Hero', fills: [{ type: 'linear', angle: 0, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }] }], animations: [{ keyframesRef: 'tint' }] })], keyframes);
    expect(gradient.css).not.toContain('background-color');
    expect(gradient.warnings).toEqual([{ nodeId: 'Fill0002', message: 'Fill colour animation on Hero is ignored: its bottom fill is not a solid colour.' }]);
  });

  it('fill: paths use the inner fill layer; text and icons use color', () => {
    const keyframes = { tint: kf([[0, { fill: '#FF0000' }], [1, { fill: '#0000FF' }]]) };
    const a = compile([path('M0 0H10V10Z', [0, 0, 10, 10], { id: 'Fill0003', animations: [{ keyframesRef: 'tint' }] })], keyframes);
    expect(a.css).toContain('[data-lakar-id="Fill0003"]>[data-lakar-part="fill"]{animation-name:lakar-kf-tint-');
    expect(a.css).toMatch(/\[data-lakar-id="Fill0003"\]\{[^}]*animation-name:none;/);
    for (const n of [text('Hi', { id: 'Fill0004' }), icon('lucide', 'house', { id: 'Fill0004' })]) {
      expect(compile([{ ...n, animations: [{ keyframesRef: 'tint' }] }], keyframes).css).toContain('0%{color:#FF0000}100%{color:#0000FF}');
    }
  });

  it('filter: every step repeats the static blur', () => {
    const a = compile([rect({ id: 'Filter01', blur: 8, animations: [{ keyframesRef: 'bright' }] })], { bright: kf([[0.5, { brightness: 2 }]]) });
    expect(a.css).toContain('0%{filter:blur(4px) brightness(1)}50%{filter:blur(4px) brightness(2)}100%{filter:blur(4px) brightness(1)}');
  });

  it('shadows: the outer stroke stays in box-shadow', () => {
    const a = compile([rect({ id: 'Shadow01', stroke: { color: '#112233', width: 2, align: 'outside' }, animations: [{ keyframesRef: 'lift' }] })], {
      lift: kf([[0, { shadows: [] }], [1, { shadows: [{ x: 0, y: 8, blur: 16, color: '#00000040' }] }]]),
    });
    expect(a.css).toContain('0%{box-shadow:0 0 0 2px #112233}100%{box-shadow:0 0 0 2px #112233, 0px 8px 16px 0px #00000040}');
  });

  it('trim: writes a dash on the stroke, and nothing without a stroke', () => {
    const keyframes = { draw: kf([[0, { trim: [0, 0] }], [1, { trim: [0, 1] }]]) };
    const line = (props: Loose) => path('M0 0H100', [0, 0, 100, 10], { id: 'Trim0001', width: 200, height: 10, animations: [{ keyframesRef: 'draw' }], ...props });
    const a = compile([line({ stroke: { color: '#000000', width: 2, align: 'center' } })], keyframes);
    expect(a.css).toContain('>svg>[data-lakar-part="stroke"]{animation-name:lakar-kf-draw-');
    expect(a.css).toContain('stroke-dasharray:calc(200px + 1px) calc(400px + 2px)');
    expect(compile([line({})], keyframes).css).not.toContain('dasharray');
  });

  it('matrix and skew come after the static rotation', () => {
    const a = compile([rect({ id: 'Matrix01', rotation: 30, animations: [{ keyframesRef: 'bend' }] })], { bend: kf([[1, { skew: [10, 0], matrix: [1, 0, 0, 1, 20, 0] }]]) });
    expect(a.css).toContain('0%{transform:rotate(30deg) skew(0deg, 0deg) matrix(1, 0, 0, 1, 0, 0)}100%{transform:rotate(30deg) skew(10deg, 0deg) matrix(1, 0, 0, 1, 20, 0)}');
  });

  it('step easing: each segment has its own timing function', () => {
    const a = compile([rect({ id: 'Ease0001', animations: [{ keyframesRef: 'hop' }] })], { hop: kf([[0, { translate: [0, 0] }, 'easeIn'], [0.5, { translate: [0, -10] }, { steps: 4 }], [1, { translate: [0, 0] }]]) });
    expect(a.css).toContain('0%{translate:0px 0px;animation-timing-function:cubic-bezier(0.42,0,1,1)}50%{translate:0px -10px;animation-timing-function:steps(4)}100%{translate:0px 0px}');
  });

  it('hover with revert is a transition to the last step, not an animation', () => {
    const keyframes = { lift: kf([[0, { translate: [0, 0] }], [1, { translate: [0, -8], opacity: 0.5 }]]) };
    const n = rect({ id: 'Hover001', animations: [{ keyframesRef: 'lift', trigger: 'hover', revert: true, durationMs: 300 }] });
    const a = compile([n], keyframes);
    expect(a.css).toContain('[data-lakar-id="Hover001"]{transition:opacity 300ms cubic-bezier(0,0,0.58,1) 0ms,translate 300ms cubic-bezier(0,0,0.58,1) 0ms}');
    expect(a.css).toContain('[data-lakar-id="Hover001"]:hover{opacity:0.5!important;translate:0px -8px!important}');
    expect(a.css).not.toContain('animation-name');
    // A still image shows the layer at rest.
    expect(compile([n], keyframes, 'static').css).toBe('');
    expect(poster(n.animations as Loose[], keyframes)).toEqual({});
    // Without `revert` nothing changes.
    expect(compile([{ ...n, animations: [{ keyframesRef: 'lift', trigger: 'hover' }] }], keyframes).css).toMatch(/\[data-lakar-id="Hover001"\]:hover\{--lk-[^}]*:running\}/);
  });

  it('hoverUp: an ancestor triggers the layer, and the topmost one when the tree ends', () => {
    const keyframes = { lift: kf([[1, { scale: 1.2 }]]) };
    const tree = (up: number, revert: boolean) => [
      frame({ id: 'Card0001' }, [frame({ id: 'Inner001' }, [rect({ id: 'Icon0001', animations: [{ keyframesRef: 'lift', trigger: 'hover', hoverUp: up, ...(revert ? { revert: true } : {}) }] })])]),
    ];
    expect(compile(tree(2, true), keyframes).css).toContain('[data-lakar-id="Card0001"]:hover [data-lakar-id="Icon0001"]{scale:1.2 1.2!important}');
    expect(compile(tree(2, false), keyframes).css).toMatch(/\[data-lakar-id="Card0001"\]:hover \[data-lakar-id="Icon0001"\]\{--lk-[^}]*:running\}/);
    const b = board(tree(30, true));
    const css = compileAnimationCss(b.node as never, { keyframes, presets: ANIMATION_PRESETS, mode: 'present' }).css;
    expect(css).toContain(`[data-lakar-id="${b.boardId}"]:hover [data-lakar-id="Icon0001"]`);
  });

  it('scroll and pointer rest at progress 1 and 0.5, and become driver specs', () => {
    const keyframes = { move: kf([[0, { translate: [-10, 0] }], [1, { translate: [10, 0] }]]) };
    const n = rect({
      id: 'Drive001',
      animations: [
        { keyframesRef: 'move', trigger: 'hover', revert: true },
        { keyframesRef: 'move', trigger: 'scroll', scroll: { range: [0, 0.5], smoothMs: 200 } },
        { keyframesRef: 'move', trigger: 'scroll', scroll: { source: 'page' } },
        { keyframesRef: 'move', trigger: 'pointer', pointer: { axis: 'x' }, composition: 'add' },
      ],
    });
    for (const mode of ['present', 'static'] as const) {
      const { css } = compile([n], keyframes, mode, mode === 'static' ? { timeMs: 120 } : {});
      expect(css).toContain('animation-duration:1000ms,1000ms,1000ms;animation-delay:-1000ms,-1000ms,-500ms;animation-timing-function:linear,linear,linear');
      expect(css).toContain('animation-composition:replace,replace,add');
    }
    // The hover entry has no animation of its own, so positions start after it.
    expect(motionSpecs(board([n]).node as never, keyframes, ANIMATION_PRESETS)).toEqual([
      { id: 'Drive001', i: 0, type: 'scroll', source: 'view', range: [0, 0.5], smooth: 200 },
      { id: 'Drive001', i: 1, type: 'scroll', source: 'page', range: [0, 800], smooth: 0 },
      { id: 'Drive001', i: 2, type: 'pointer', axis: 'x', area: 'self', smooth: 0 },
    ]);
    expect(poster([(n.animations as Loose[])[1]!], keyframes)).toEqual({ translate: [10, 0] });
    expect(poster([(n.animations as Loose[])[3]!], keyframes)).toEqual({ translate: [0, 0] });
  });

  it('reduced motion holds v26 boards on a readable pose', () => {
    const keyframes = { show: kf([[0, { opacity: 0, blur: 8 }], [1, { opacity: 1, blur: 0 }]]) };
    const { css } = compile([rect({ id: 'Calm0001', animations: [{ keyframesRef: 'show', durationMs: 400, delayMs: 100 }] })], keyframes);
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{.*\[data-lakar-id="Calm0001"\]\{animation-delay:-400ms!important\}\}$/);
  });

  it('two animations of one layer never share a keyframes name on v26 boards', () => {
    const keyframes = { move: kf([[0, { translate: [-10, 0] }], [1, { translate: [10, 0] }]]) };
    const { css } = compile([rect({ id: 'Twice001', animations: [{ keyframesRef: 'move' }, { keyframesRef: 'move', trigger: 'scroll' }] })], keyframes);
    expect(css).toContain('animation-name:lakar-kf-move,lakar-kf-move-n2;');
    expect(css.match(/@keyframes/g)).toHaveLength(2);
  });

  it('knows which boards need v26 motion', () => {
    const keyframes = { old: kf([[1, { opacity: 0 }]]), rich: kf([[1, { blur: 4 }]]) };
    const on = (animations: Loose[]) => usesRichMotion(board([rect({ animations })]).node as never, keyframes, ANIMATION_PRESETS);
    expect(on([{ keyframesRef: 'old' }, { presetId: 'fade', trigger: 'inView' }])).toBe(false);
    expect(on([{ keyframesRef: 'rich' }])).toBe(true);
    expect(on([{ presetId: 'fade', origin: [0, 0] }])).toBe(true);
  });
});

describe('poster pose', () => {
  it('eases every segment with its own easing', () => {
    const keyframes = { two: kf([[0, { opacity: 0 }, { steps: 2 }], [0.5, { opacity: 1 }, 'linear'], [1, { opacity: 0 }]]) };
    const at = (t: number) => poster([{ keyframesRef: 'two', durationMs: 1000 }], keyframes, t).opacity;
    expect(at(200)).toBe(0);
    expect(at(300)).toBe(0.5);
    expect(at(750)).toBeCloseTo(0.5, 5);
  });

  it('interpolates the new properties', () => {
    const keyframes = {
      all: kf([
        [0, { fill: '#000000', skew: [0, 0], radius: 0, shadows: [], trim: [0, 0], clip: [0, 0, { pct: 1 }, 0], matrix: [1, 0, 0, 1, 0, 0], blur: 10 }],
        [1, { fill: '#FFFFFF', skew: [10, 20], radius: [10, 20, 30, 40], shadows: [{ x: 2, y: 4, blur: 8, color: '#000000' }], trim: [0, 1], clip: [0, 0, 0, 0], matrix: [2, 0, 0, 2, 10, 0], blur: 0 }],
      ]),
    };
    expect(poster([{ keyframesRef: 'all', durationMs: 100, easing: 'linear' }], keyframes, 50)).toEqual({
      fill: '#808080', skew: [5, 10], radius: [5, 10, 15, 20], shadows: [{ x: 1, y: 2, blur: 4, spread: 0, color: '#00000080' }], trim: [0, 0.5], clip: [0, 0, { pct: 0.5 }, 0], matrix: [1.5, 0, 0, 1.5, 5, 0], blur: 5,
    });
  });

  it('adds animations with composition "add"', () => {
    const keyframes = { x: kf([[1, { translate: [10, 0], rotate: 5 }]]), y: kf([[1, { translate: [0, 7], rotate: 10 }]]) };
    expect(poster([{ keyframesRef: 'x' }, { keyframesRef: 'y', composition: 'add' }], keyframes)).toEqual({ translate: [10, 7], rotate: 15 });
    expect(poster([{ keyframesRef: 'x' }, { keyframesRef: 'y' }], keyframes)).toEqual({ translate: [0, 7], rotate: 10 });
  });

  it('adds matrices, filters, and sizes too, starting from the layer itself', () => {
    const keyframes = {
      a: kf([[1, { matrix: [2, 0, 0, 2, 10, 0], blur: 3, brightness: 0.5, opacity: 0.25, width: 20 }]]),
      b: kf([[1, { matrix: [1, 0, 0, 1, 5, 1], blur: 4, brightness: 0.5, opacity: 0.25, width: 30, radius: 2 }]]),
    };
    const list = [{ keyframesRef: 'a' }, { keyframesRef: 'b', composition: 'add' }];
    const at = (l: Loose[], n: Loose) => evaluateAnimations(l.map((a) => resolveAnimation(a as never, keyframes, ANIMATION_PRESETS)!), undefined, restPose(n as never));
    expect(at(list, { radius: [1, 2, 3, 4] })).toEqual({ matrix: [2, 0, 0, 2, 20, 2], blur: 5, brightness: 0.25, opacity: 0.5, width: 50, radius: [3, 4, 5, 6] });
    expect(at([list[1]!], { width: 100, opacity: 0.5 })).toMatchObject({ width: 130, opacity: 0.75, radius: 2 });
  });

  it('a line drawn on hover is hidden at rest in PNG and SVG alike', () => {
    const keyframes = { draw: kf([[0, { trim: [0, 0] }], [1, { trim: [0, 1] }]]) };
    const line = path('M0 0H100', [0, 0, 100, 10], { id: 'Line0001', width: 100, height: 10, stroke: { color: '#FF0000', width: 2, align: 'center' }, animations: [{ keyframesRef: 'draw', trigger: 'hover', revert: true }] });
    expect(compile([line], keyframes, 'static').css).toContain('visibility:hidden');
    expect(vectorToSvg(line as never, { keyframes, presets: ANIMATION_PRESETS }).svg).not.toContain('stroke="#FF0000"');
  });

  it('SVG export bakes colour, visible stroke, and shear, and reports the rest', () => {
    const keyframes = { end: kf([[1, { fill: '#00FF00', strokeColor: '#FF0000', trim: [0, 0.5], skew: [45, 0], blur: 4 }]]) };
    const shape = path('M0 0H100', [0, 0, 100, 10], { id: 'Svg00001', width: 100, height: 10, x: 0, y: 0, fills: [{ type: 'solid', color: '#000000' }], stroke: { color: '#000000', width: 2, align: 'center' }, animations: [{ keyframesRef: 'end' }] });
    const { svg, dropped } = vectorToSvg(frame({ id: 'Svg00002', width: 120, height: 40, layout: 'none' }, [shape]) as never, { keyframes, presets: ANIMATION_PRESETS });
    expect(svg).toContain('fill="#00FF00"');
    expect(svg).toContain('stroke="#FF0000"');
    expect(svg).toContain('stroke-dasharray="50 202"');
    expect(svg).toContain('translate(50 5) matrix(1 0 1 1 0 0) translate(-50 -5)');
    expect(dropped).toContainEqual({ nodeId: 'Svg00001', prop: 'animations.blur' });
  });
});

describe.skipIf(!browserInstalled)('in Chromium', () => {
  let page: Awaited<ReturnType<typeof freshPage>>;
  beforeAll(async () => {
    await start();
    page = await freshPage();
  });
  afterAll(stop);

  /** Mount a board in `present` mode; with `drive`, also start the driver (inside a `height`-tall scroller if given). */
  const mount = async (children: Loose[], keyframes: Record<string, KeyframesDef>, o: { size?: { width: number; height: number }; drive?: boolean; height?: number; mode?: string } = {}) => {
    const { doc, boardId, node } = board(children, o.size);
    const specs = motionSpecs(node as never, keyframes, ANIMATION_PRESETS, { inView: true });
    await page.mouse.move(790, 590);
    await page.setViewportSize({ width: 800, height: 600 });
    await page.evaluate(`(async ([doc, boardId, presets, icons, specs, o]) => {
      const m = await import('/render/index.js');
      window.__stop?.();
      const root = document.getElementById('root');
      root.style.cssText = o.height ? 'position:relative;overflow-y:auto;width:' + doc.pages[0].children[0].width + 'px;height:' + o.height + 'px' : '';
      m.mountBoard(doc, boardId, root, { presets, icons, animationMode: o.mode ?? 'present' });
      window.scrollTo(0, 0);
      root.scrollTop = 0;
      window.__stop = o.drive ? m.startMotion(root, specs, { board: boardId, scroller: o.height ? root : undefined }) : undefined;
    })(${JSON.stringify([{ ...doc, keyframes }, boardId, ANIMATION_PRESETS, ICON_GLYPHS, specs, o])})`);
  };
  const css = (id: string, prop: string, inner = '') => page.evaluate(`getComputedStyle(document.querySelector('[data-lakar-id="${id}"]${inner}')).getPropertyValue('${prop}')`) as Promise<string>;
  /** Pause everything at `ms` after its start. */
  const seek = (ms: number) => page.evaluate(`document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ${ms}; })`);
  const wait = (ms: number) => page.waitForTimeout(ms);
  const shot = async () => page.screenshot({ type: 'png', scale: 'css' });

  it('fill changes smoothly on boxes, paths, text, and icons', async () => {
    const keyframes = { tint: kf([[0, { fill: '#FF0000' }], [1, { fill: '#0000FF' }]]) };
    const animations = [{ keyframesRef: 'tint', durationMs: 1000, easing: 'linear' }];
    const fills = [{ type: 'solid', color: '#FF0000' }];
    await mount(
      [
        rect({ id: 'CFill001', width: 50, height: 50, fills, animations }),
        path('M0 0H10V10H0Z', [0, 0, 10, 10], { id: 'CFill002', width: 50, height: 50, fills, animations }),
        ellipse({ id: 'CFill003', width: 50, height: 50, sweepDeg: 180, animations }),
        text('Hi', { id: 'CFill004', animations }),
        icon('lucide', 'house', { id: 'CFill005', animations }),
      ],
      keyframes,
    );
    await seek(500);
    const half = 'rgb(128, 0, 128)';
    expect(await css('CFill001', 'background-color')).toBe(half);
    expect(await css('CFill001', 'background-image')).toBe('none');
    expect(await css('CFill002', 'background-color', ' > [data-lakar-part="fill"]')).toBe(half);
    expect(await css('CFill003', 'background-color', ' > [data-lakar-part="fill"]')).toBe(half);
    expect(await css('CFill004', 'color')).toBe(half);
    expect(await css('CFill005', 'stroke', ' svg')).toBe(half);
  });

  it('brightness moves while the static blur stays', async () => {
    await mount([rect({ id: 'CFilt001', width: 50, height: 50, blur: 8, animations: [{ keyframesRef: 'b', durationMs: 1000, easing: 'linear' }] })], { b: kf([[0, { brightness: 1 }], [1, { brightness: 2 }]]) });
    await seek(500);
    expect(await css('CFilt001', 'filter')).toBe('blur(4px) brightness(1.5)');
  });

  it('shadows move while the outer stroke stays', async () => {
    await mount([rect({ id: 'CShad001', width: 50, height: 50, stroke: { color: '#112233', width: 2, align: 'outside' }, animations: [{ keyframesRef: 's', durationMs: 1000, easing: 'linear' }] })], {
      s: kf([[0, { shadows: [] }], [1, { shadows: [{ x: 0, y: 8, blur: 16, color: '#000000' }] }]]),
    });
    await seek(500);
    expect(await css('CShad001', 'box-shadow')).toBe('rgb(17, 34, 51) 0px 0px 0px 2px, rgba(0, 0, 0, 0.5) 0px 4px 8px 0px');
  });

  it('trim draws the stroke from its start at any size', async () => {
    const keyframes = { draw: kf([[0, { trim: [0, 0] }], [1, { trim: [0, 1] }]]) };
    const line = (id: string, props: Loose) => path('M0 5H100', [0, 0, 100, 10], { id, height: 10, stroke: { color: '#000000', width: 10, align: 'center' }, animations: [{ keyframesRef: 'draw', durationMs: 1000, easing: 'linear' }], ...props });
    await mount([line('CTrim001', { width: 200 }), frame({ width: 300, height: 10, layout: 'row' }, [line('CTrim002', { width: 'fill' })])], keyframes);
    const black = async (ms: number) => {
      await seek(ms);
      const p = await pixels(await shot(), [[95, 5], [105, 5], [195, 5], [145, 15], [155, 15], [295, 15]]);
      return p.map((c) => c[0] < 128);
    };
    expect(await black(0)).toEqual([false, false, false, false, false, false]);
    expect(await black(500)).toEqual([true, false, false, true, false, false]);
    expect(await black(1000)).toEqual([true, true, true, true, true, true]);
  });

  it('matrix is applied after the static rotation', async () => {
    await mount([rect({ id: 'CMatr001', width: 50, height: 50, rotation: 90, animations: [{ keyframesRef: 'm', durationMs: 1000, easing: 'linear' }] })], { m: kf([[0, { matrix: [1, 0, 0, 1, 0, 0] }], [1, { matrix: [1, 0, 0, 1, 20, 0] }]]) });
    await seek(500);
    const m = (await css('CMatr001', 'transform')).match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number);
    expect(m.map((v) => Math.round(v))).toEqual([0, 1, -1, 0, 0, 10]);
  });

  it('each segment follows its own easing', async () => {
    await mount([rect({ id: 'CEase001', width: 50, height: 50, animations: [{ keyframesRef: 'e', durationMs: 1000, easing: 'linear' }] })], { e: kf([[0, { opacity: 0 }, { steps: 1 }], [0.5, { opacity: 1 }], [1, { opacity: 0 }]]) });
    await seek(450);
    expect(await css('CEase001', 'opacity')).toBe('0');
    await seek(750);
    expect(Number(await css('CEase001', 'opacity'))).toBeCloseTo(0.5, 2);
  });

  it('hover goes in and comes back smoothly, can turn around midway, and survives a finished entrance', async () => {
    const keyframes = { lift: kf([[0, { translate: [0, 0] }], [1, { translate: [0, -40] }]]) };
    await mount(
      [rect({ id: 'CHove001', width: 200, height: 200, animations: [{ presetId: 'slide-up', durationMs: 50 }, { keyframesRef: 'lift', trigger: 'hover', revert: true, durationMs: 3000, easing: 'linear' }] })],
      keyframes,
    );
    await wait(150);
    const y = async () => Number.parseFloat((await css('CHove001', 'translate')).split(' ')[1] ?? '0');
    /** Move the running transition to `ms`, so the reading does not depend on how busy the machine is. */
    const at = async (ms: number) => {
      await page.evaluate(`document.getAnimations().filter((a) => a.transitionProperty === 'translate').forEach((a) => { a.pause(); a.currentTime = ${ms}; })`);
      return y();
    };
    const finish = () => page.evaluate(`document.getAnimations().forEach((a) => a.transitionProperty && a.finish())`);
    expect(await y()).toBe(0);
    await page.mouse.move(100, 100);
    expect(await at(1500)).toBeCloseTo(-20, 1);
    await page.mouse.move(600, 500);
    // Turning around starts from where it was, and takes the shortened way back.
    expect(await at(0)).toBeCloseTo(-20, 1);
    await finish();
    await expect.poll(y, SLOW).toBe(0);
    await page.mouse.move(100, 100);
    await finish();
    await expect.poll(y, SLOW).toBe(-40);
  });

  it('hover shadows blend with the static blur instead of jumping', async () => {
    const shadow = (y: number) => ({ x: 0, y, blur: 4, color: '#000000' });
    const keyframes = { glow: kf([[1, { shadows: [shadow(2), shadow(12)] }]]) };
    await mount([path('M0 0H50V50H0Z', [0, 0, 50, 50], { id: 'CGlow001', width: 50, height: 50, fills: [{ type: 'solid', color: '#FF0000' }], blur: 4, shadows: [shadow(2)], animations: [{ keyframesRef: 'glow', trigger: 'hover', revert: true, durationMs: 300, easing: 'linear' }] })], keyframes);
    await page.mouse.move(20, 20);
    await page.evaluate(`document.getAnimations().filter((a) => a.transitionProperty === 'filter').forEach((a) => { a.pause(); a.currentTime = 150; })`);
    // Halfway, the second shadow is halfway down: the two filter lists line up.
    expect(await css('CGlow001', 'filter')).toMatch(/drop-shadow\([^)]*\) 0px 6px/);
  });

  it('the same keyframes can follow the scroll and run on load without mixing', async () => {
    const keyframes = { fade: kf([[0, { opacity: 0 }], [1, { opacity: 1 }]]) };
    await mount([rect({ id: 'CTwin001', width: 50, height: 2000, animations: [{ keyframesRef: 'fade', durationMs: 60000 }, { keyframesRef: 'fade', trigger: 'scroll', scroll: { source: 'page', range: [0, 800] } }] })], keyframes, { size: { width: 400, height: 2000 }, drive: true, height: 500 });
    await page.evaluate(`document.getElementById('root').scrollTop = 400`);
    await expect.poll(async () => Number(await css('CTwin001', 'opacity')), SLOW).toBeCloseTo(0.5, 1);
    const times = (await page.evaluate(`document.querySelector('[data-lakar-id="CTwin001"]').getAnimations().map((a) => a.playState)`)) as string[];
    expect(times).toEqual(['running', 'paused']);
  });

  it('a hovered ancestor moves the layer', async () => {
    await mount([frame({ id: 'CCard001', width: 200, height: 200, padding: 20 }, [frame({ width: 60, height: 60 }, [rect({ id: 'CCard002', width: 20, height: 20, animations: [{ keyframesRef: 'g', trigger: 'hover', revert: true, hoverUp: 2, durationMs: 1 }] })])])], { g: kf([[1, { scale: 2 }]]) });
    expect(await css('CCard002', 'scale')).toBe('none');
    await page.mouse.move(180, 180);
    await expect.poll(() => css('CCard002', 'scale')).toBe('2');
  });

  const slide = { slide: kf([[0, { translate: [0, 0] }], [1, { translate: [100, 0] }]]) };
  const x = async (id: string) => Number.parseFloat(await css(id, 'translate'));
  const scrollTo = (v: number) => page.evaluate(`document.getElementById('root').scrollTop = ${v}`);

  it('scroll "view" follows the layer across the screen, at once or smoothly', async () => {
    const scroll = (extra: Loose) => [{ keyframesRef: 'slide', trigger: 'scroll', scroll: { range: [0, 0.5], ...extra } }];
    await mount(
      [frame({ id: 'CScro000', width: 400, height: 2000, layout: 'none' }, [rect({ id: 'CScro001', x: 0, y: 1000, width: 50, height: 100, animations: scroll({}) }), rect({ id: 'CScro002', x: 60, y: 1000, width: 50, height: 100, animations: scroll({ smoothMs: 400 }) })])],
      slide,
      { size: { width: 400, height: 2000 }, drive: true, height: 500 },
    );
    // 500 px of screen: the layer enters at 500 and is halfway through its 600 px trip at 800.
    expect([await x('CScro001'), await x('CScro002')]).toEqual([0, 0]);
    await scrollTo(650);
    await expect.poll(() => x('CScro001'), SLOW).toBeCloseTo(50, 1);
    await expect.poll(() => x('CScro002'), SLOW).toBeCloseTo(50, 0);
    await page.evaluate(`window.__seen = new Set(); (function f() { window.__seen.add(Math.round(parseFloat(getComputedStyle(document.querySelector('[data-lakar-id="CScro002"]')).translate))); window.__raf = requestAnimationFrame(f); })()`);
    await scrollTo(1000);
    await expect.poll(() => x('CScro002'), SLOW).toBe(100);
    // It passed through places in between instead of jumping.
    expect((await page.evaluate('cancelAnimationFrame(window.__raf), [...window.__seen].filter((v) => v > 55 && v < 95).length')) as number).toBeGreaterThan(0);
    expect(await x('CScro001')).toBe(100);
  });

  it('inView starts layers that wait outside a clipping parent, and layers taller than the window', async () => {
    const keyframes = { up: kf([[0, { translate: [0, 60] }], [1, { translate: [0, 0] }]]), side: kf([[0, { translate: [900, 0] }], [1, { translate: [0, 0] }]]) };
    const animations = [{ keyframesRef: 'up', durationMs: 50, trigger: 'inView' }];
    await mount(
      [
        rect({ width: 100, height: 1400 }),
        rect({ id: 'Beside01', width: 100, height: 20, animations: [{ keyframesRef: 'side', durationMs: 50, trigger: 'inView' }] }),
        frame({ id: 'Mask0001', width: 100, height: 60, clip: true }, [rect({ id: 'Masked01', width: 100, height: 60, animations })]),
        rect({ id: 'Tall0001', width: 50, height: 5000, animations }),
      ],
      keyframes,
      { size: { width: 400, height: 6600 }, drive: true },
    );
    const begun = (id: string) => page.evaluate(`document.querySelector('[data-lakar-id="${id}"]').hasAttribute('data-lakar-inview')`);
    await wait(100);
    expect([await begun('Beside01'), await begun('Masked01'), await begun('Tall0001')]).toEqual([false, false, false]);
    await page.evaluate('window.scrollTo(0, 1200)');
    await expect.poll(() => begun('Beside01'), SLOW).toBe(true);
    await expect.poll(() => begun('Masked01'), SLOW).toBe(true);
    await expect.poll(() => begun('Tall0001'), SLOW).toBe(true);
  });

  it('scroll "page" follows the distance scrolled', async () => {
    await mount([rect({ id: 'CPage001', width: 50, height: 2000, animations: [{ keyframesRef: 'slide', trigger: 'scroll', scroll: { source: 'page', range: [0, 800] } }] })], slide, { size: { width: 400, height: 2000 }, drive: true, height: 500 });
    expect(await x('CPage001')).toBe(0);
    await scrollTo(200);
    await expect.poll(() => x('CPage001'), SLOW).toBeCloseTo(25, 1);
  });

  it('pointer x and y add up, and glide home when the pointer leaves', async () => {
    const keyframes = { x: kf([[0, { translate: [-50, 0] }], [1, { translate: [50, 0] }]]), y: kf([[0, { translate: [0, -50] }], [1, { translate: [0, 50] }]]) };
    await mount(
      [rect({ id: 'CPoin001', width: 40, height: 40, animations: [{ keyframesRef: 'x', trigger: 'pointer', pointer: { axis: 'x', area: 'board' } }, { keyframesRef: 'y', trigger: 'pointer', pointer: { axis: 'y', area: 'board' }, composition: 'add' }] })],
      keyframes,
      { drive: true },
    );
    expect(await css('CPoin001', 'translate')).toBe('0px');
    // Board 400×300: three quarters across, one third down.
    await page.mouse.move(300, 100);
    await expect.poll(async () => (await css('CPoin001', 'translate')).split(' ').map((v) => Math.round(Number.parseFloat(v))), SLOW).toEqual([25, -17]);
    await page.mouse.move(700, 500);
    await expect.poll(() => css('CPoin001', 'translate'), SLOW).toBe('0px');
  });

  it('width pushes its neighbours and starts from a hugging size', async () => {
    await mount([frame({ id: 'CSize000', width: 400, height: 40, layout: 'row' }, [frame({ id: 'CSize001', height: 40, layout: 'row', animations: [{ keyframesRef: 'w', durationMs: 1000, easing: 'linear' }] }, [rect({ width: 40, height: 40 })]), rect({ id: 'CSize002', width: 10, height: 40 })])], { w: kf([[1, { width: 240 }]]) });
    await seek(500);
    expect(await page.evaluate(`document.querySelector('[data-lakar-id="CSize002"]').getBoundingClientRect().left`)).toBeCloseTo(140, 0);
  });

  it('with reduced motion the board rests where it can be read', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mount([rect({ id: 'CCalm001', width: 50, height: 50, animations: [{ keyframesRef: 'in', durationMs: 5000 }] }), rect({ id: 'CCalm002', width: 50, height: 50, animations: [{ keyframesRef: 'slide', trigger: 'scroll' }] })], { in: kf([[0, { opacity: 0, blur: 9 }], [1, { opacity: 1, blur: 0 }]]), ...slide }, { drive: true });
    expect(await css('CCalm001', 'opacity')).toBe('1');
    expect(await x('CCalm002')).toBe(100);
    // Something that only shows on hover can still be revealed.
    await mount([rect({ id: 'CCalm003', width: 50, height: 50, animations: [{ keyframesRef: 'in', trigger: 'hover', durationMs: 5000 }] })], { in: kf([[0, { opacity: 0, blur: 9 }], [1, { opacity: 1, blur: 0 }]]) });
    expect(await css('CCalm003', 'opacity')).toBe('0');
    await page.mouse.move(20, 20);
    await expect.poll(() => css('CCalm003', 'opacity'), SLOW).toBe('1');
    await page.emulateMedia({ reducedMotion: null });
  });
});
