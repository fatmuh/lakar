// Play on the canvas in the real viewer (plan-import-exact-motion, acceptance): load, hover, scroll, and cursor motion run
// on a board taller than the frame, and Esc brings back the exact editing state. Needs the built viewer.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { browserInstalled, freshPage, start, stop } from '../packages/render/test/harness.ts';
import { postJson } from './support/http.ts';

const viewerDir = fileURLToPath(new URL('../packages/viewer/dist', import.meta.url));
const SLOW = { timeout: 8000 };
const kf = (from: object, to: object) => ({ steps: [{ offset: 0, props: from }, { offset: 1, props: to }] });
const box = (id: string, y: number, animation: object) => ({ type: 'rect', id, name: id, position: 'absolute', x: 40, y, width: 120, height: 120, fills: [{ type: 'solid', color: '#3B82F6' }], animations: [animation] });
const board = {
  type: 'board', id: 'Board001', name: 'Landing', x: 2000, y: 0, width: 600, height: 3000, screen: 'landing',
  children: [
    box('Load0001', 40, { keyframesRef: 'fade', durationMs: 200 }),
    box('Hover001', 200, { keyframesRef: 'lift', trigger: 'hover', revert: true, durationMs: 100 }),
    box('Point001', 400, { keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'x', area: 'board' } }),
    // Pushed out of the box that cuts it off: nothing of it is on screen until it starts.
    { type: 'frame', id: 'Cut00001', name: 'Cut', position: 'absolute', x: 240, y: 40, width: 120, height: 60, clip: true, layout: 'none', children: [{ ...box('Reveal01', 0, { keyframesRef: 'rise', trigger: 'inView', durationMs: 200, fillMode: 'both' }), x: 0, height: 60 }] },
    box('Down0001', 400, { keyframesRef: 'slide', trigger: 'pointer', pointer: { axis: 'y', area: 'board' } }),
    box('Scroll01', 600, { keyframesRef: 'slide', trigger: 'scroll', scroll: { source: 'page', range: [0, 1000] } }),
  ],
};
const keyframes = { rise: kf({ translate: [0, 90] }, { translate: [0, 0] }), fade: kf({ opacity: 0 }, { opacity: 1 }), lift: kf({ translate: [0, 0] }, { translate: [0, -20] }), slide: kf({ translate: [-100, 0] }, { translate: [100, 0] }) };

describe.skipIf(!browserInstalled || !existsSync(join(viewerDir, 'index.html')))('Play on the canvas in the real viewer', () => {
  let d: RunningDaemon;
  let tmp: string;
  let page: Page;
  beforeAll(async () => {
    await start();
    tmp = await mkdtemp(join(tmpdir(), 'lakar-board-play-'));
    const base = loadConfig({});
    d = await startDaemon({ ...base, port: 0, dataDir: join(tmp, 'data'), viewerDir, unsplashKeyFile: '/nonexistent/a', pexelsKeyFile: '/nonexistent/b' });
    await postJson(d.url, '/viewer/docs', { name: 'play' });
    const doc = JSON.parse(await readFile(join(tmp, 'data', 'docs', 'play.lakar.json'), 'utf8'));
    const ops = [{ op: 'setKeyframes', keyframes }, { op: 'insert', parentId: doc.pages[0].id, index: 0, node: board }];
    const saved = await postJson(d.url, '/viewer/docs/play/ops', { ops });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    page = await freshPage();
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto(`${d.url}/app/#/d/play`);
  }, 90_000);
  afterAll(async () => {
    await page?.close();
    await d?.close();
    await stop();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  const layer = (id: string) => page.locator(`[data-live-board="Board001"] [data-lakar-id="${id}"]`);
  const css = (id: string, prop: string) => layer(id).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p as string), prop);
  const x = async (id: string) => Number.parseFloat(await css(id, 'translate'));
  const markup = () => page.locator('[data-live-board="Board001"]').evaluate((el) => `${el.getAttribute('style')} ${el.shadowRoot!.innerHTML}`);
  const rev = async () => JSON.parse(await readFile(join(tmp, 'data', 'docs', 'play.lakar.json'), 'utf8')).rev as number;

  it('runs all four kinds of motion, then Esc restores the board', async () => {
    await layer('Load0001').waitFor({ timeout: 30_000 });
    const before = await markup();
    const revision = await rev();
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => css('Load0001', 'opacity'), SLOW).toBe('1');

    const hover = (await layer('Hover001').boundingBox())!;
    await page.mouse.move(hover.x + hover.width / 2, hover.y + hover.height / 2);
    await expect.poll(() => css('Hover001', 'translate'), SLOW).toBe('0px -20px');
    const frame = (await page.locator('[data-board="Board001"]').boundingBox())!;
    await page.mouse.move(frame.x + frame.width * 0.75, hover.y + hover.height / 2);
    await expect.poll(() => css('Hover001', 'translate'), SLOW).toMatch(/^(none|0px( 0px)?)$/);
    await expect.poll(() => x('Point001'), SLOW).toBeCloseTo(50, -1);

    await expect.poll(() => css('Reveal01', 'translate'), SLOW).toMatch(/^(none|0px( 0px)?)$/);
    // The board is much longer than its frame; the pointer counts within the frame.
    await page.mouse.move(frame.x + frame.width * 0.5, frame.y + frame.height * 0.75);
    await expect.poll(() => x('Down0001'), SLOW).toBeCloseTo(50, -1);

    expect(await x('Scroll01')).toBeCloseTo(-100, 0);
    await page.locator('[data-live-board="Board001"]').evaluate((el) => el.shadowRoot!.querySelector('.root')!.scrollTo(0, 500));
    await expect.poll(() => x('Scroll01'), SLOW).toBeCloseTo(0, 0);

    await page.keyboard.press('Escape');
    await expect.poll(markup, SLOW).toBe(before);
    expect(await rev()).toBe(revision);
  }, 60_000);
});
