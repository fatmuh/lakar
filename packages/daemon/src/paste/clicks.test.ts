// What the controls of an imported page do (plan-import-clicks): from the capture to switches, looks and interactions.
// Without a browser to lay out states, a stack is trusted to make room. The whole way is in tests/import-clicks.test.ts.
import { gzipSync } from 'node:zlib';
import { createDocument, parseDocument } from '@lakar/core';
import { SWITCH_AUTO_MAX } from '@lakar/schema';
import { describe, expect, it } from 'vitest';
import type { CaptureClicks, CaptureData } from '@lakar/codegen/capture';
import { importCapture } from './capture.js';
import { parseClicks } from './clicks.js';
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
const read = (clicks: unknown, o?: Partial<CaptureData>) => importCapture(pack(clicks, o), { fonts: () => undefined });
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

  it('a capture without clicks, or with clicks that are not valid, gives the same page as before', async () => {
    const without = await read(undefined);
    expect(without.report.controls).toBeUndefined();
    const wrong: unknown[] = [
      null, 'x', {}, { ...CLICKS, switches: [{ ...CLICKS.switches[0], states: [CLICKS.switches[0]!.states[0]] }] },
      { ...CLICKS, controls: [{ on: '#k2', switch: 0, to: 1 }] },
      { ...CLICKS, controls: [{ on: 'k2', switch: 0, to: 1, step: 'next' }] },
      { ...CLICKS, switches: Array.from({ length: 500 }, () => CLICKS.switches[0]) },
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

  it('limits what can be asked for', () => {
    expect(parseClicks(CLICKS)).toBeDefined();
    expect(parseClicks({ ...CLICKS, links: Array.from({ length: 5000 }, () => ({ on: 'k1', url: 'https://a.test/' })) })).toBeUndefined();
    expect(parseClicks({ ...CLICKS, switches: [{ ...CLICKS.switches[0], states: [CLICKS.switches[0]!.states[0], { name: 'b', looks: [{ on: 'k3', move: [1e9, 0] }], adds: [] }] }] })).toBeUndefined();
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
