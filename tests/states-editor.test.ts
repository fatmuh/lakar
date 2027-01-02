// States made by a person in the real editor (plan-states-editor, acceptance): three panels become tabs and a row of cards a
// carousel with a mouse, no id typed anywhere; they are played on the canvas, and the same board exported as React does the
// same in a browser. Needs the built viewer.
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { browserInstalled, freshPage, start, stop } from '../packages/render/test/harness.ts';
import { postJson } from './support/http.ts';
import { openReact } from './support/react-page.ts';

const viewerDir = fileURLToPath(new URL('../packages/viewer/dist', import.meta.url));
const WORK = fileURLToPath(new URL('.states-export-editor', import.meta.url));
const SLOW = { timeout: 8000 };
const BUILD = `
const ids = {};
ids.b = add(null, {type:'board', name:'Shop', x:0, y:0, width:700, height:700, screen:'app', fills:fill('#FFFFFF')});
const page = add(ids.b, {type:'frame', name:'Page', layout:'column', gap:24, padding:24});
['Overview','Pricing','Questions'].forEach((t, i) => {
  ids['panel' + i] = add(page, {type:'frame', name:'Panel / ' + t, layout:'column', width:400, height:80, padding:16, fills:fill(['#DBE8FF','#D1FADF','#FEE4E2'][i])});
  add(ids['panel' + i], {type:'text', name:t, content:t + ' of the plan', family:'Inter', weight:500, size:16, lineHeight:24, color:'#101828'});
});
ids.cards = add(page, {type:'frame', name:'Cards', layout:'row', gap:16});
[200, 240, 160].forEach((w, i) => ids['card' + i] = add(ids.cards, {type:'frame', name:'Card ' + i, width:w, height:100, fills:fill(['#B2DDFF','#A6F4C5','#FECDCA'][i])}));
ids;`;

describe.skipIf(!browserInstalled || !existsSync(join(viewerDir, 'index.html')))('States made in the editor', () => {
  let d: RunningDaemon;
  let tmp: string;
  let page: Page;
  let ids: Record<string, string>;
  let session: string;
  type Any = Record<string, any>;
  const doc = async () => JSON.parse(await readFile(join(tmp, 'data', 'docs', 'shop.lakar.json'), 'utf8')) as Any;
  const nodes = async (): Promise<Any[]> => {
    const all = (n: Any): Any[] => [n, ...(n.children ?? []).flatMap(all)];
    return all((await doc()).pages[0].children[0]);
  };
  const named = async (name: string) => (await nodes()).find((n) => n.name === name)!;
  beforeAll(async () => {
    await start();
    tmp = await mkdtemp(join(tmpdir(), 'lakar-states-editor-'));
    d = await startDaemon({ ...loadConfig({}), port: 0, dataDir: join(tmp, 'data'), viewerDir, unsplashKeyFile: '/nonexistent/a', pexelsKeyFile: '/nonexistent/b' });
    session = (await postJson(d.url, '/sessions', {})).body.data.sessionId;
    await postJson(d.url, '/docs/open', { slug: 'shop' }, session);
    const built = await postJson(d.url, '/execute', { code: BUILD, description: 'build a page' }, session);
    expect(built.body.error).toBeUndefined();
    ids = built.body.data.value;
    page = await freshPage();
    page.setDefaultTimeout(8000);
    await page.setViewportSize({ width: 1500, height: 1000 });
    await page.goto(`${d.url}/app/#/d/shop`);
    await layer(ids.b!).waitFor({ timeout: 30_000 });
    await page.getByRole('tab', { name: 'Prototype' }).click();
  }, 90_000);
  afterAll(async () => {
    await page?.close();
    await d?.close();
    await stop();
    rmSync(WORK, { recursive: true, force: true });
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  const layer = (id: string) => page.locator(`[data-live-board="${ids.b}"] [data-lakar-id="${id}"]`);
  /** Near the bottom right corner, or `x` board pixels from the left. */
  const click = async (id: string, keys: string[] = [], x?: number) => {
    await layer(id).waitFor();
    // The canvas may mount the board again in between.
    await expect.poll(() => layer(id).boundingBox(), SLOW).not.toBeNull();
    const r = (await layer(id).boundingBox())!;
    const zoom = r.width / (await layer(id).evaluate((el) => (el as HTMLElement).offsetWidth));
    for (const k of keys) await page.keyboard.down(k);
    await page.mouse.click(x === undefined ? r.x + r.width - 6 : r.x + x * zoom, r.y + r.height - 6);
    for (const k of keys) await page.keyboard.up(k);
  };
  /** Ctrl+click picks the layer under the mouse, however deep; Shift adds it. */
  const select = async (first: string, ...more: string[]) => {
    await click(first, ['Control']);
    for (const id of more) await click(id, ['Control', 'Shift']);
  };
  const states = () => page.getByRole('region', { name: 'States' });
  const chip = (name: string) => states().getByRole('button', { name, exact: true });
  const shown = async (list: string[]) => Promise.all(list.map((id) => layer(id).isVisible()));
  const panels = () => [ids.panel0!, ids.panel1!, ids.panel2!];

  it('three panels become tabs, one undo takes them away again', async () => {
    const before = await doc();
    await select(...(panels() as [string, string, string]));
    await chip('Make tabs').click();
    await expect.poll(async () => (await nodes())[0]!.switches, SLOW).toMatchObject([{ name: 'Tabs', states: ['Overview', 'Pricing', 'Questions'] }]);
    await expect.poll(() => shown(panels()), SLOW).toEqual([true, false, false]);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await doc()).pages, SLOW).toEqual(before.pages);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => shown(panels()), SLOW).toEqual([true, false, false]);
    // The canvas is ahead of the file; the next test counts revisions.
    await expect.poll(async () => (await nodes())[0]!.switches?.length, SLOW).toBe(1);
  }, 60_000);

  it('a picked state shows on the canvas; Esc and Play end it, and nothing is saved', async () => {
    await select(ids.b!);
    const { rev } = await doc();
    await chip('Pricing').click();
    await expect.poll(() => shown(panels()), SLOW).toEqual([false, true, false]);
    await page.keyboard.press('Escape');
    await expect.poll(() => shown(panels()), SLOW).toEqual([true, false, false]);
    expect(await states().getByRole('status').count()).toBe(0);
    await chip('Questions').click();
    await expect.poll(() => shown(panels()), SLOW).toEqual([false, false, true]);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => layer(ids.b!).evaluate((el) => (el.getRootNode() as ShadowRoot).host.hasAttribute('data-lakar-scrolls')), SLOW).toBe(true);
    await expect.poll(() => shown(panels()), SLOW).toEqual([true, false, false]);
    await page.keyboard.press('Escape');
    expect((await doc()).rev).toBe(rev);
  }, 60_000);

  it('while another state is shown, layers can be selected but not moved, resized or grouped', async () => {
    await select(ids.b!);
    await chip('Pricing').click();
    await expect.poll(() => shown(panels()), SLOW).toEqual([false, true, false]);
    await select(ids.panel1!);
    await expect.poll(() => states().getByText('Panel / Pricing in “Pricing”').count(), SLOW).toBe(1);
    const before = await doc();
    const toast = page.getByText('Showing Pricing. Press Esc to move or resize layers.');
    const refused = async (attempt: () => Promise<void>) => {
      await attempt();
      await toast.waitFor();
      await page.locator('.toast-close').click();
      await toast.waitFor({ state: 'detached' });
    };
    const box = (await layer(ids.panel1!).boundingBox())!;
    await refused(async () => {
      await page.mouse.move(box.x + 30, box.y + box.height - 8);
      await page.mouse.down();
      await page.mouse.move(box.x + 90, box.y + 200, { steps: 4 });
      await page.mouse.up();
    });
    await refused(() => page.keyboard.press('ArrowRight'));
    await refused(() => page.keyboard.press('Control+g'));
    await page.keyboard.press('Escape');
    await expect.poll(() => shown(panels()), SLOW).toEqual([true, false, false]);
    expect((await doc()).pages).toEqual(before.pages);
  }, 60_000);

  it('a row of cards becomes a carousel, each card at its own place', async () => {
    // Between two cards, where the row itself is. Another state is shown; the slides are measured after it is gone.
    await click(ids.cards!, ['Control'], 208);
    await chip('Pricing').click();
    await expect.poll(() => shown(panels()), SLOW).toEqual([false, true, false]);
    await states().getByRole('button', { name: 'Add states' }).click();
    await page.locator('.menu-layer').getByText('Make carousel').click();
    await expect.poll(async () => (await named('Track'))?.stateStyles?.map((l: Any) => l.props.translate), SLOW).toEqual([[-216, 0], [-472, 0]]);
    const left = async (id: string) => (await layer(id).boundingBox())?.x ?? Number.NaN;
    await expect.poll(async () => Math.abs((await left(ids.card0!)) - (await left(ids.cards!))), SLOW).toBeLessThan(0.5);
  }, 60_000);

  const steps = async (on: { click: (name: string) => Promise<void>; visible: () => Promise<boolean[]>; offset: () => Promise<number> }) => {
    expect(await on.visible()).toEqual([true, false, false]);
    await on.click('Tab / Pricing');
    await expect.poll(on.visible, SLOW).toEqual([false, true, false]);
    await on.click('Tab / Questions');
    await expect.poll(on.visible, SLOW).toEqual([false, false, true]);
    await on.click('Button / Next');
    await expect.poll(on.offset, SLOW).toBe(-216);
    await on.click('Button / Next');
    await expect.poll(on.offset, SLOW).toBe(-472);
    await on.click('Button / Next');
    await expect.poll(on.offset, SLOW).toBe(0);
    await on.click('Button / Previous');
    await expect.poll(on.offset, SLOW).toBe(-472);
  };

  it('both work in Play', async () => {
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => layer(ids.b!).evaluate((el) => (el.getRootNode() as ShadowRoot).host.hasAttribute('data-lakar-scrolls')), SLOW).toBe(true);
    await steps({
      click: async (name) => click((await named(name)).id),
      visible: () => shown(panels()),
      offset: async () => layer((await named('Track')).id).evaluate((el) => Number.parseFloat(getComputedStyle(el).translate) || 0),
    });
    await page.keyboard.press('Escape');
  }, 60_000);

  it.each(['react-css', 'react-tailwind'] as const)('the exported %s code does the same', async (target) => {
    const code = (await postJson(d.url, '/viewer/export-code', { id: ids.b, target }, session)).body.data;
    expect(code.warnings).toEqual([]);
    const app = await openReact(code.files, join(WORK, target), { width: 900, server: true });
    try {
      const shownThere = (name: string) => app.getByText(name, { exact: true });
      const track = (await named('Track')).id;
      await steps({
        click: async (name) => app.locator(`[data-lakar-id="${(await named(name)).id}"]`).click(),
        visible: () => Promise.all(['Overview', 'Pricing', 'Questions'].map((t) => shownThere(`${t} of the plan`).isVisible())),
        offset: () => app.locator(`[data-lakar-id="${track}"]`).evaluate((el) => Number.parseFloat(getComputedStyle(el).translate) || 0),
      });
    } finally {
      await app.close();
    }
  }, 60_000);
});
