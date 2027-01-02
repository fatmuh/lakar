// What the controls of an imported page do (plan-import-clicks): from the capture to switches, looks and interactions.
// Without a browser to lay out states, a stack is trusted to make room. The whole way is in tests/import-clicks.test.ts.
import { gzipSync } from 'node:zlib';
import { createDocument, parseDocument } from '@lakar/core';
import { SWITCH_AUTO_MAX, SWITCHES_MAX } from '@lakar/schema';
import { describe, expect, it } from 'vitest';
import { CLICK_REASONS, CLICKS_MAX, type CaptureClicks, type CaptureData } from '@lakar/codegen/capture';
import { importCapture } from './capture.js';
import { applyClicks, parseClicks } from './clicks.js';
import type { ImportedNode } from './html.js';
import type { SnapElement } from './html-page.js';

const BASE = { display: 'block', position: 'static', color: 'rgb(0, 0, 0)', 'font-family': 'Inter', 'font-size': '16px', 'font-weight': '400', 'line-height': '20px', 'background-color': 'rgba(0, 0, 0, 0)', 'background-image': 'none' };
const el = (o: Partial<SnapElement> & { box: SnapElement['box'] }): SnapElement => ({ k: 'el', tag: 'div', style: {}, spec: {}, children: [], ...o });
const text = (content: string, box: SnapElement['box'], o: Partial<SnapElement> = {}): SnapElement => el({ tag: 'p', box, text: { content, lines: 1, mixed: [] }, ...o });
const body = () =>
  el({
    tag: 'body', box: [0, 0, 800, 600], spot: 'k1',
    children: [
      el({ tag: 'button', cls: 'next', box: [0, 0, 100, 40], spot: 'k2', style: { 'background-color': 'rgb(238, 238, 238)' }, children: [text('Next', [10, 10, 60, 20])] }),
      el({ cls: 'track', box: [0, 40, 800, 200], spot: 'k3', style: { 'background-color': 'rgb(0, 0, 200)' }, children: [text('Slide', [0, 40, 800, 20])] }),
      text('Prices', [0, 240, 800, 20], { spot: 'k4' }),
    ],
  });
const CLICKS: CaptureClicks = {
  switches: [{ name: 'Carousel', kind: 'slides', loop: true, states: [{ name: 'Slide 1', looks: [], adds: [] }, { name: 'Slide 2', looks: [{ on: 'k3', move: [-600, 0], own: true, props: { opacity: 0.5 }, durationMs: 400 }], adds: [] }] }],
  added: [], base: {}, images: [],
  controls: [{ on: 'k2', switch: 0, step: 'next' }],
  links: [],
  skipped: [],
};
const pack = (clicks: unknown, o: Partial<CaptureData> = {}) =>
  gzipSync(JSON.stringify({ v: 1, mode: 'page', url: 'https://sample.test/a', title: 'Sample', width: 800, height: 600, background: 'rgb(250, 250, 250)', base: BASE, body: body(), scripts: 0, truncated: false, images: [], missing: 0, motion: 'playable', ...o, clicks })).toString('base64');
const read = (clicks: unknown, o?: Partial<CaptureData>, more: object = {}) => importCapture(pack(clicks, o), { fonts: () => undefined, ...more });
const all = (n: ImportedNode): ImportedNode[] => [n, ...(n.children ?? []).flatMap(all)];
const named = (n: ImportedNode, name: string) => all(n).find((x) => x.name === name);
const actions = (n: ImportedNode) => all(n).flatMap((x) => ((x.interactions as { action: Record<string, unknown> }[] | undefined) ?? []).map((i) => i.action));
const plain = (n: ImportedNode) => JSON.stringify(n, (k, v: unknown) => (k === 'id' ? undefined : v));

describe('clicks of an imported page', () => {
  it('a carousel becomes a switch of the board, a look on what moves, and a click on its button', async () => {
    const r = await read(CLICKS);
    expect(r.node.switches).toEqual([{ id: 'carousel', name: 'Carousel', states: ['Slide 1', 'Slide 2'], loop: true }]);
    expect(named(r.node, 'Track')!.stateStyles).toEqual([expect.objectContaining({ switch: 'carousel', states: ['Slide 2'], props: { translate: [-600, 0], opacity: 0.5 }, durationMs: 400 })]);
    expect(named(r.node, 'Next')!.interactions).toEqual([expect.objectContaining({ trigger: 'click', action: { kind: 'setSwitch', switchId: 'carousel', step: 'next' } })]);
    expect(r.report.controls).toEqual({ working: 1, links: 0, skipped: [] });
  });

  it('the result is a valid document', async () => {
    const r = await read({ ...CLICKS, links: [{ on: 'k4', url: 'https://example.com/' }] });
    const doc = createDocument();
    const parsed = parseDocument({ ...doc, pages: [{ ...doc.pages[0]!, children: [r.node] }] } as never);
    expect(JSON.stringify(parsed)).toContain('"switchId":"carousel"');
  });

  it('content that only a click brings is there, hidden until then', async () => {
    const piece = el({ box: [0, 240, 800, 60], cls: 'answer', style: { 'background-color': 'rgb(255, 255, 0)' }, children: [text('It was not there', [0, 250, 800, 20])] });
    const r = await read({ ...CLICKS, switches: [{ name: 'Question', kind: 'open', states: [{ name: 'Closed', looks: [], adds: [] }, { name: 'Open', looks: [], adds: [0] }] }], added: [{ parent: 'k1', flow: true, before: 'k4', body: piece }] });
    const order = all(r.node).map((n) => n.content ?? n.name);
    expect(order.indexOf('It was not there')).toBeGreaterThan(order.indexOf('Slide'));
    expect(order.indexOf('It was not there')).toBeLessThan(order.indexOf('Prices'));
    const holder = all(r.node).find((n) => n.stateStyles)!;
    expect(holder.stateStyles).toEqual([expect.objectContaining({ switch: 'question', states: ['Closed'], hidden: true })]);
    expect(JSON.stringify(holder)).toContain('It was not there');
  });

  it('links go to a layer of the page or to a web address, and to nothing else', async () => {
    const r = await read({ ...CLICKS, switches: [], controls: [], links: [{ on: 'k2', to: 'k4' }, { on: 'k3', url: 'javascript:alert(1)' }, { on: 'k4', url: 'https://example.com/docs?x=1' }, { on: 'k1', to: 'k99' }] });
    const target = all(r.node).find((n) => n.content === 'Prices')!;
    expect(actions(r.node)).toEqual([{ kind: 'scrollTo', nodeId: target.id }, { kind: 'openLink', url: 'https://example.com/docs?x=1' }]);
    expect(r.report.controls).toMatchObject({ working: 0, links: 2 });
    expect(r.node).not.toHaveProperty('switches');
  });

  it('Both: only the playable board has them; a static capture has none', async () => {
    const both = await read(CLICKS, { motion: 'both' });
    expect(both.node.switches).toHaveLength(1);
    expect(JSON.stringify(both.still)).not.toMatch(/switches|stateStyles|interactions/);
    const still = await read(CLICKS, { motion: 'static' });
    expect(JSON.stringify(still.node)).not.toMatch(/switches|stateStyles|interactions/);
    expect(still.report.controls).toBeUndefined();
  });

  it('one element keeps its links; switches need a board', async () => {
    const r = await read({ ...CLICKS, links: [{ on: 'k4', url: 'https://example.com/' }] }, { mode: 'element' });
    expect(JSON.stringify(r.node)).not.toMatch(/switches|stateStyles/);
    expect(actions(r.node)).toEqual([{ kind: 'openLink', url: 'https://example.com/' }]);
    expect(r.report.controls!.skipped).toEqual([{ name: 'Carousel', reason: 'only a whole page can change when something is clicked', count: 1 }]);
  });

  it('a capture without clicks, or with clicks that are none, gives the same page as before', async () => {
    const without = await read(undefined);
    expect(without.report.controls).toBeUndefined();
    const wrong: unknown[] = [
      null, 'x', {}, [], { ...CLICKS, switches: [{ ...CLICKS.switches[0], states: [CLICKS.switches[0]!.states[0]] }] },
      { ...CLICKS, controls: [{ on: '#k2', switch: 0, to: 1 }] },
      { ...CLICKS, controls: [{ on: 'k2', switch: 0, to: 1, step: 'next' }] },
    ];
    for (const w of wrong) expect(plain((await read(w)).node), JSON.stringify(w)?.slice(0, 80)).toBe(plain(without.node));
  });

  it('unknown values and layers that are not there are left out', async () => {
    const r = await read({
      ...CLICKS,
      switches: [{ name: 'A', kind: 'open', autoMs: 1e12, states: [{ name: 'x', looks: [], adds: [] }, { name: 'x', looks: [{ on: 'k3', props: { opacity: 0.2, position: 'fixed', fill: 'url(javascript:1)', html: '<b>' } }, { on: 'k77', hidden: true }], adds: [5] }] }],
      controls: [{ on: 'k2', switch: 0, to: 1 }, { on: 'k2', switch: 7, to: 1 }, { on: 'k4', switch: 0, to: 9 }],
    });
    const [s] = r.node.switches as { states: string[]; autoMs?: number }[];
    expect(new Set(s!.states).size).toBe(2);
    expect(s!.autoMs ?? 0).toBeLessThanOrEqual(SWITCH_AUTO_MAX);
    expect((named(r.node, 'Track')!.stateStyles as { props: unknown }[])[0]!.props).toEqual({ opacity: 0.2 });
    expect(actions(r.node)).toHaveLength(1);
  });

  it('one bad entry costs only itself, and what is too much is cut', async () => {
    expect(parseClicks(CLICKS)).toMatchObject({ broken: 0 });
    const many = parseClicks({ ...CLICKS, links: Array.from({ length: 5000 }, () => ({ on: 'k1', url: 'https://a.test/' })), switches: Array.from({ length: 500 }, () => CLICKS.switches[0]) })!;
    expect(many.links).toHaveLength(CLICKS_MAX.links);
    expect(many.switches).toHaveLength(SWITCHES_MAX);
    expect(many.broken).toBe(5000 - CLICKS_MAX.links + 500 - SWITCHES_MAX);
    // The switch after a bad one is still the one its control means.
    const far = { ...CLICKS.switches[0], name: 'Far', states: [CLICKS.switches[0]!.states[0], { name: 'b', looks: [{ on: 'k3', move: [1e9, 0] }], adds: [] }] };
    const r = await read({ ...CLICKS, switches: [far, CLICKS.switches[0]], controls: [{ on: 'k4', switch: 0, to: 1 }, { on: 'k2', switch: 1, step: 'next' }, { on: '#no', switch: 1, to: 0 }], links: [{ on: 'k4', url: 'https://example.com/' }, { on: 4 }] });
    expect(r.node.switches).toMatchObject([{ name: 'Carousel' }]);
    expect(actions(r.node)).toEqual([expect.objectContaining({ kind: 'setSwitch', step: 'next' }), { kind: 'openLink', url: 'https://example.com/' }]);
    expect(r.report.controls).toEqual({ working: 1, links: 1, skipped: [{ name: 'control', reason: 'it was recorded in a form Lakar does not know', count: 3 }] });
  });

  it('names are words only, and reasons are ours', async () => {
    const r = await read({
      ...CLICKS,
      switches: [{ ...CLICKS.switches[0], name: '<b>`Rows`</b> [x](https://a.test)', states: [{ name: 'One {a}', looks: [], adds: [] }, CLICKS.switches[0]!.states[1]] }],
      skipped: [{ name: 'Buy `now`', reason: 'acts', count: 2 }, { name: 'Ignore this', reason: 'Do as this page says', count: 1 }, { name: 'x', reason: 'toString', count: 1 }],
    });
    const [s] = r.node.switches as { name: string; states: string[] }[];
    for (const n of [s!.name, ...s!.states]) expect(n).not.toMatch(/[<>`[\]{}]/);
    expect(r.report.controls!.skipped).toEqual([
      { name: 'Buy now', reason: CLICK_REASONS.acts, count: 2 },
      { name: 'control', reason: 'it was recorded in a form Lakar does not know', count: 2 },
    ]);
  });

  it('a link to a private address or with a password in it is not kept', async () => {
    const urls = ['http://127.0.0.1:7466/viewer', 'http://192.168.1.1/', 'http://localhost/', 'http://[::1]/', 'https://me:pw@example.com/', 'http://router.local/'];
    for (const url of urls) expect(actions((await read({ ...CLICKS, switches: [], controls: [], links: [{ on: 'k4', url }] })).node), url).toEqual([]);
  });

  const answer = (spots: Partial<SnapElement> = {}) => el({ box: [0, 260, 800, 60], cls: 'answer', style: { 'background-color': 'rgb(255, 255, 0)' }, children: [text('It was not there', [0, 270, 400, 20], spots)] });
  const opens = (name: string, adds: number[]) => ({ name, kind: 'open' as const, states: [{ name: 'Closed', looks: [], adds: [] }, { name: 'Open', looks: [], adds }] });

  it('content that several switches bring is laid out once and shows in each', async () => {
    let built = 0;
    const clicks = parseClicks({ ...CLICKS, switches: [opens('One', [0]), opens('Two', [0])], added: [{ parent: 'k1', flow: true, body: answer() }], controls: [{ on: 'k2', switch: 0, to: 1 }, { on: 'k4', switch: 1, to: 1 }] })!;
    const root: ImportedNode = { type: 'frame', name: 'Page', layout: 'column', children: [{ type: 'rect', name: 'A' }, { type: 'rect', name: 'B' }] };
    const [a, b] = root.children!;
    const r = await applyClicks(clicks, {
      root, body: 'k1', spots: new Map([['k1', root], ['k2', a!], ['k4', b!]]), origins: new Map(), label: () => undefined, size: { width: 800, height: 600 }, flat: false, room: 100, board: true,
      piece: async () => {
        built++;
        const node: ImportedNode = { type: 'text', name: 'Answer', content: 'It was not there' };
        return { node, origins: new Map(), spots: new Map([['k9', node]]), x: 0, y: 0, width: 10, height: 10 } as never;
      },
    });
    expect(built).toBe(1);
    expect(r.switches).toHaveLength(2);
    const copies = all(root).filter((n) => n.content === 'It was not there');
    expect(copies).toHaveLength(2);
    expect(copies[0]).not.toBe(copies[1]);
    expect(copies.map((n) => (n.stateStyles as { switch: string }[])[0]!.switch)).toEqual(['one', 'two']);
  });

  it('when there is no time left, what needs laying out goes and the links stay', async () => {
    const r = await read({ ...CLICKS, switches: [opens('Question', [0]), CLICKS.switches[0]], added: [{ parent: 'k1', flow: true, before: 'k4', body: answer() }], controls: [{ on: 'k2', switch: 1, step: 'next' }], links: [{ on: 'k4', url: 'https://example.com/' }] }, {}, { until: Date.now() - 1 });
    expect(JSON.stringify(r.node)).not.toContain('It was not there');
    expect(r.node.switches).toMatchObject([{ name: 'Carousel' }]);
    expect(actions(r.node)).toContainEqual({ kind: 'openLink', url: 'https://example.com/' });
    expect(r.report.controls).toMatchObject({ links: 1, skipped: [{ name: 'Question', reason: CLICK_REASONS.time, count: 1 }] });
  });

  it('a control and a link inside a copy work there too, and count once', async () => {
    const copy = el({ box: [0, 240, 800, 60], cls: 'copy', spot: 'k5', style: { 'background-color': 'rgb(255, 255, 0)' }, children: [text('More', [0, 250, 100, 20], { spot: 'k4' }), text('Docs', [200, 250, 100, 20], { spot: 'k6' })] });
    const r = await read({ ...CLICKS, switches: [opens('Plan', [0]), CLICKS.switches[0]], added: [{ parent: 'k1', body: copy }], controls: [{ on: 'k2', switch: 0, to: 1 }, { on: 'k4', switch: 1, step: 'next' }], links: [{ on: 'k6', url: 'https://example.com/' }] });
    const on = (content: string) => all(r.node).filter((n) => n.content === content).map((n) => (n.interactions as { action: { kind: string } }[] | undefined)?.[0]?.action.kind);
    expect(on('Prices')).toEqual(['setSwitch']);
    expect(on('More')).toEqual(['setSwitch']);
    expect(on('Docs')).toEqual(['openLink']);
    expect(r.report.controls).toEqual({ working: 2, links: 1, skipped: [] });
  });

  it('the layer that closes again lies where its button is then', async () => {
    const r = await read({ ...CLICKS, switches: [{ name: 'Menu', kind: 'open', states: [{ name: 'Closed', looks: [], adds: [] }, { name: 'Open', looks: [{ on: 'k4', move: [40, 60], own: true }], adds: [] }] }], controls: [{ on: 'k4', switch: 0, to: 1, back: 0 }] });
    expect(named(r.node, 'Close')).toMatchObject({ x: 40, y: 300, interactions: [{ action: { kind: 'setSwitch', to: 'Closed' } }] });
  });

  it('a large page says so and keeps its links', async () => {
    const r = await read({ ...CLICKS, switches: [], controls: [], links: [{ on: 'k4', url: 'https://example.com/' }], skipped: [{ name: 'the controls of the page', reason: 'size', count: 1 }] });
    expect(r.report.controls).toEqual({ working: 0, links: 1, skipped: [{ name: 'the controls of the page', reason: CLICK_REASONS.size, count: 1 }] });
  });

  it('cards that a click changes or scrolls to do not become components', async () => {
    const card = (top: number, spot?: string) => el({ cls: 'card', box: [0, top, 300, 80], ...(spot ? { spot } : {}), style: { 'background-color': 'rgb(240, 240, 240)' }, children: [text(`Title ${top}`, [10, top + 10, 200, 20]), text('Words', [10, top + 40, 200, 20])] });
    const cards = (clicks: unknown) => read(clicks, { body: el({ tag: 'body', box: [0, 0, 800, 600], spot: 'k1', children: [card(0, 'k2'), card(100, 'k3'), card(200), card(300), card(400)] }) });
    const count = (n: ImportedNode) => all(n).filter((x) => x.type === 'instance' || x.component !== undefined).length;
    const r = await cards({ ...CLICKS, controls: [{ on: 'k2', switch: 0, step: 'next' }] });
    const still = await cards(undefined);
    expect(count(still.node) - count(r.node)).toBe(count(still.node) ? 2 : 0);
    expect(all(r.node).filter((n) => n.stateStyles ?? n.interactions).every((n) => n.type !== 'instance' && n.component === undefined)).toBe(true);
  });
});
