// Import from URL reads what clicks do (plan-import-clicks, acceptance): pages with controls are imported as Playable, then
// the page and the board are clicked with a real mouse in the same places, and the same words have to show in the same
// places after every click. Needs the built viewer.
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { browserInstalled, browsersPath, freshPage, start, stop } from '../packages/render/test/harness.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import * as pages from './support/clicks-pages.ts';
import { postJson } from './support/http.ts';

const viewerDir = fileURLToPath(new URL('../packages/viewer/dist', import.meta.url));
const SITE = 'https://site.example.test';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

type Node = { id: string; type: string; name: string; children?: Node[]; interactions?: { action: Record<string, unknown> }[]; stateStyles?: Record<string, unknown>[] } & Record<string, unknown>;
type Board = Node & { switches?: { id: string; name: string; states: string[]; loop?: boolean; autoMs?: number }[] };
type Report = { motion?: unknown; controls?: { working: number; links: number; skipped: { name: string; reason: string; count: number }[] } };
const all = (n: Node): Node[] => [n, ...(n.children ?? []).flatMap(all)];
const actions = (n: Node) => all(n).flatMap((x) => (x.interactions ?? []).map((i) => i.action));

describe.skipIf(!browserInstalled || !existsSync(join(viewerDir, 'index.html')))('Import from URL: what clicks do', () => {
  let d: RunningDaemon;
  let tmp: string;
  let site: Page;
  let view: Page;
  const asked: string[] = [];
  beforeAll(async () => {
    await start();
    tmp = await mkdtemp(join(tmpdir(), 'lakar-import-clicks-'));
    await cp(viewerDir, join(tmp, 'viewer'), { recursive: true });
    await bundleEntry('page', join(tmp, 'viewer'));
    d = await startDaemon(
      { ...loadConfig({}), port: 0, dataDir: join(tmp, 'data'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'on', unsplashKeyFile: '/nonexistent/a', pexelsKeyFile: '/nonexistent/b' },
      {
        pageFetch: async (url) => ({ html: pages[new URL(url).pathname.slice(1) as 'TABS'], finalUrl: url, status: 200, contentType: 'text/html', title: 'Controls', bytes: 1 }),
        resourceFetch: async (url) => {
          asked.push(url);
          if (!new URL(url).pathname.endsWith('.png')) throw new Error('blocked');
          return { body: PNG, contentType: 'image/png', finalUrl: url, status: 200 };
        },
      },
    );
    site = await freshPage();
    view = await freshPage();
    await site.setViewportSize({ width: 1000, height: 800 });
    await view.setViewportSize({ width: 1200, height: 2600 });
  }, 90_000);
  afterAll(async () => {
    await site?.close();
    await view?.close();
    await d?.close();
    await stop();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  async function importPage(name: keyof typeof pages, body: Record<string, unknown> = { motion: 'playable' }): Promise<{ board: Board; boards: Board[]; report: Report; slug: string }> {
    const slug = `${name.toLowerCase()}-${Object.values(body).join('-') || 'plain'}`;
    await postJson(d.url, '/viewer/docs', { name: slug });
    const r = await postJson(d.url, `/viewer/docs/${slug}/import-url`, { url: `${SITE}/${name}`, width: 1000, height: 800, ...body });
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const doc = JSON.parse(await readFile(join(tmp, 'data', 'docs', `${slug}.lakar.json`), 'utf8')) as { pages: { children: Board[] }[] };
    const boards = doc.pages[0]!.children;
    return { board: boards.find((b) => b.id === (r.body.data.playableBoardId ?? r.body.data.boardId))!, boards, report: r.body.data.report, slug };
  }

  /** Words that can be seen now and where they are, from the top left of the page or the board. */
  const words = (page: Page, host?: string) =>
    page.evaluate((h) => {
      const outer = h ? document.querySelector(h)! : undefined;
      const root = outer?.shadowRoot!.querySelector('.root') ?? document.body;
      const base = outer ? outer.getBoundingClientRect() : { left: -scrollX, top: -scrollY };
      // Present makes a tall board fit the window.
      const k = outer ? outer.getBoundingClientRect().width / 1000 : 1;
      const scrolled = outer ? outer.shadowRoot!.querySelector('.root')!.scrollTop : 0;
      const out: { text: string; x: number; y: number }[] = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode() as Text | null; t; t = walk.nextNode() as Text | null) {
        const text = t.data.replace(/\s+/g, ' ').trim();
        if (!text || /^(SCRIPT|STYLE)$/.test(t.parentElement!.tagName) || !t.parentElement!.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(t);
        const r = range.getBoundingClientRect();
        let [l, top, right, bottom] = [r.left, r.top, r.right, r.bottom];
        for (let e: Element | null = t.parentElement; e && e !== root; e = e.parentElement) {
          if (!/hidden|auto|scroll|clip/.test(getComputedStyle(e).overflow)) continue;
          const b = e.getBoundingClientRect();
          [l, top, right, bottom] = [Math.max(l, b.left), Math.max(top, b.top), Math.min(right, b.right), Math.min(bottom, b.bottom)];
        }
        if ((right - l) * (bottom - top) < r.width * r.height * 0.5) continue;
        out.push({ text, x: Math.round((r.left - base.left) / k), y: Math.round(((r.top + r.bottom) / 2 - base.top) / k + scrolled) });
      }
      return out.sort((a, b) => a.text.localeCompare(b.text) || a.y - b.y || a.x - b.x);
    }, host);
  const HOST = '.present-host';
  const same = (a: { text: string; x: number; y: number }[], b: { text: string; x: number; y: number }[]) => a.length === b.length && a.every((w, i) => w.text === b[i]!.text && Math.abs(w.x - b[i]!.x) <= 3 && Math.abs(w.y - b[i]!.y) <= 3);

  async function open(name: keyof typeof pages, slug: string, board: string): Promise<void> {
    await site.goto('about:blank');
    await site.route('**/*', (r) => (r.request().url() === `${SITE}/${name}` ? r.fulfill({ contentType: 'text/html', body: pages[name] as string }) : r.abort()));
    await site.goto(`${SITE}/${name}`);
    await view.goto('about:blank');
    await view.goto(`${d.url}/app/#/p/${slug}`);
    await view.locator(`${HOST} [data-lakar-id]`).first().waitFor({ timeout: 30_000 });
    // A new file begins with a board of its own.
    await view.keyboard.press('ArrowRight');
    await view.locator(`${HOST} [data-lakar-id="${board}"]`).waitFor({ timeout: 30_000 });
    await view.waitForTimeout(300);
  }
  /** Clicks the page and the board in the same place; both have to show the same words in the same places afterwards. */
  async function both(selector: string, step: string): Promise<void> {
    await site.locator(selector).first().scrollIntoViewIfNeeded();
    const r = (await site.locator(selector).first().boundingBox())!;
    const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
    const at = (await view.locator(HOST).boundingBox())!;
    await site.mouse.click(x, y);
    const k = at.width / 1000;
    await view.mouse.click(at.x + x * k, at.y + (y + (await site.evaluate(() => scrollY))) * k);
    await alike(step);
  }
  async function alike(step: string): Promise<void> {
    const until = Date.now() + 5000;
    for (;;) {
      const [a, b] = [await words(site), await words(view, HOST)];
      if (same(a, b)) {
        // Still the same once everything has come to rest.
        await view.waitForTimeout(150);
        if (same(await words(site), await words(view, HOST))) return;
      }
      if (Date.now() > until) return expect(b, step).toEqual(a);
      await view.waitForTimeout(100);
    }
  }

  const play = async (name: keyof typeof pages, steps: readonly string[]) => {
    const got = await importPage(name);
    await open(name, got.slug, got.board.id);
    await alike('before any click');
    for (const [i, s] of steps.entries()) await both(s, `${name}: click ${i + 1}, ${s}`);
    return got;
  };

  it('a carousel: arrows and dots, there and back', async () => {
    const { board, report } = await play('CAROUSEL', ['#next', '#next', '#next', '#prev', '.dot:nth-of-type(3)', '.dot:nth-of-type(5)', '#prev', '#prev', '#prev']);
    expect(board.switches).toMatchObject([{ name: 'Stories', states: ['Slide 1', 'Slide 2', 'Slide 3'] }]);
    expect(report.controls).toMatchObject({ working: 5, skipped: [] });
  }, 90_000);

  it('a carousel that comes round and goes on by itself', async () => {
    const { board, report } = await importPage('LOOPING');
    expect(board.switches).toMatchObject([{ name: 'Stories', loop: true, states: ['Slide 1', 'Slide 2', 'Slide 3'] }]);
    expect(Math.abs(board.switches![0]!.autoMs! - 4000)).toBeLessThan(500);
    expect(report.controls!.working).toBe(2);
  }, 90_000);

  it('a carousel that scrolls', async () => {
    await play('SCROLLER', ['.next', '.next', '.next', '.prev', '.prev', '.prev']);
  }, 90_000);

  it('more positions than a switch keeps', async () => {
    const { board } = await importPage('LONG');
    expect(board.switches![0]!.states).toHaveLength(12);
  }, 90_000);

  it('tabs, with content that comes late', async () => {
    const { board } = await play('TABS', ['.tab:nth-child(2)', '.tab:nth-child(3)', '.tab:nth-child(1)', '.tab:nth-child(3)', '.tab:nth-child(2)']);
    expect(board.switches).toMatchObject([{ name: 'Plans', states: ['Monthly', 'Yearly', 'Lifetime'] }]);
  }, 90_000);

  it('questions, also as <details>', async () => {
    const { board } = await play('ACCORDION', ['.item:nth-child(1) button', '.item:nth-child(2) button', 'summary', '.item:nth-child(1) button', 'summary', '.item:nth-child(2) button']);
    expect(board.switches).toHaveLength(3);
    expect(board.height).toBe('hug');
  }, 90_000);

  it('menus that close each other', async () => {
    await play('MENU', ['.drop:nth-child(2) button', '.drop:nth-child(3) button', '.drop:nth-child(3) button', '.drop:nth-child(2) button', '.drop:nth-child(2) button']);
  }, 90_000);

  it('slides that fade, with a counter', async () => {
    const { board } = await play('FADING', ['.arrow-right', '.arrow-right', '.arrow-left', '.arrow-right', '.arrow-right', '.arrow-right', '.arrow-left']);
    expect(board.switches).toMatchObject([{ name: 'Quotes', loop: true }]);
    expect(board.switches![0]!.states).toHaveLength(4);
  }, 90_000);

  it('answers that roll open, one at a time', async () => {
    await play('ROLLED', ['.q:nth-child(2) button', '.q:nth-child(3) button', '.q:nth-child(3) button', '.q:nth-child(1) button', '.q:nth-child(1) button', '.q:nth-child(2) button']);
  }, 90_000);

  it('a menu that was there but not to be seen, and a button that changes its words', async () => {
    await play('UNSEEN', ['#t', '#t', '#t', '#t', '#m', '#m']);
  }, 90_000);

  it('content that a script makes; too much of it is left out', async () => {
    const { report } = await play('ADDED', ['#more', '#more', '#more']);
    expect(report.controls!.skipped).toMatchObject([{ name: 'Show everything', reason: 'what it opens is too large' }]);
  }, 90_000);

  it('a dialog opens where its button is, and its button closes it', async () => {
    const { board, slug } = await importPage('DIALOG');
    expect(board.switches).toMatchObject([{ name: 'See how it works', states: ['Closed', 'Open'] }]);
    await open('DIALOG', slug, board.id);
    const k = (await view.locator(HOST).boundingBox())!.width / 1000;
    const shows = async (text: string) => (await words(view, HOST)).find((w) => w.text === text);
    const press = async (w: { x: number; y: number }) => {
      const at = (await view.locator(HOST).boundingBox())!;
      await view.mouse.click(at.x + (w.x + 3) * k, at.y + w.y * k);
    };
    expect(await shows('How it works')).toBeUndefined();
    const button = (await shows('See how it works'))!;
    await press(button);
    await expect.poll(() => shows('How it works')).toBeTruthy();
    const title = (await shows('How it works'))!;
    expect(Math.abs(title.y - button.y)).toBeLessThan(450);
    await press((await shows('×'))!);
    await expect.poll(() => shows('How it works')).toBeUndefined();
  }, 90_000);

  it('links go to their place on the board or open their page; what leads nowhere does nothing', async () => {
    const { board, report } = await importPage('LINKS');
    const place = all(board).find((n) => all(n).some((x) => x.content === 'Prices') && n.type === 'frame' && !all(n).some((x) => x.content === 'Top'))!;
    expect(actions(board)).toEqual([
      { kind: 'scrollTo', nodeId: place.id },
      { kind: 'openLink', url: 'https://example.com/docs?x=1' },
      { kind: 'openLink', url: `${SITE}/about` },
    ]);
    expect(report.controls!.links).toBe(3);
  }, 90_000);

  it('never touches what could do something outside the page, and says so', async () => {
    asked.length = 0;
    const { board, report } = await importPage('DANGER');
    expect(asked.filter((u) => u.includes('/hit/'))).toEqual([]);
    expect(board.switches).toMatchObject([{ name: 'Show hint' }]);
    expect(report.controls!.skipped.map((s) => s.name)).toEqual(expect.arrayContaining(['Buy now', 'Delete account', 'Teilen', 'カートに入れる', 'Sign in', 'OK', 'Widen', 'Open']));
    // None of them was tried and found wanting: they were not clicked at all.
    expect(report.controls!.skipped.filter((s) => !/so it was not clicked$|sign someone out/.test(s.reason))).toEqual([]);
  }, 90_000);

  it('asks nothing of the site while controls are tried, and leaves out what needs it', async () => {
    asked.length = 0;
    const { board, report } = await importPage('ASKS');
    // What the page names itself may come; whatever a click makes up may not.
    expect(asked.filter((u) => !/\/(a\.png|lazy\.png\?v=2)$/.test(u))).toEqual([]);
    const why = Object.fromEntries(report.controls!.skipped.map((s) => [s.name, s.reason]));
    expect(why).toMatchObject({ Year: 'it loads its content from the site', Overview: 'it loads its content from the site', Numbers: 'it loads its content from the site' });
    // The statistics of another site are not missed: the answer is empty, not an error.
    // Neither is one whose `fetch` answers with nothing at all.
    expect(board.switches!.map((s) => s.name)).toEqual(expect.arrayContaining(['Hint', 'Notes']));
  }, 90_000);

  it('the part that brings the most goes when all of them are too much', async () => {
    const { board, report } = await importPage('MANY');
    expect(board.switches!.map((s) => s.name).sort()).toEqual(['Part A', 'Part B', 'Part D', 'Part E']);
    expect(report.controls!.skipped).toEqual([{ name: 'Part C', reason: 'all controls together open more than one import can hold', count: 1 }]);
  }, 90_000);

  it('says so when there are more controls than are tried', async () => {
    const { board, report } = await importPage('CROWD');
    expect(board.switches!.length).toBeGreaterThan(20);
    expect(report.controls!.skipped.at(-1)).toMatchObject({ reason: 'more controls than Lakar tries on one page' });
  }, 90_000);

  it('every click begins at the address of the page, and links are read from there', async () => {
    const { board, report } = await importPage('ADDRESS');
    expect(board.switches!.map((s) => s.name)).toEqual(['Overview', 'Hint']);
    expect(JSON.stringify(board)).not.toContain('Wrong address');
    expect(actions(board).filter((a) => a.kind !== 'setSwitch')).toEqual([{ kind: 'openLink', url: `${SITE}/more` }, { kind: 'openLink', url: `${SITE}/ADDRESS?page=2` }, { kind: 'scrollTo', nodeId: all(board).find((n) => n.content === 'The end')!.id }]);
    expect(report.controls!.skipped).toEqual([]);
  }, 90_000);

  it('two carousels that go on by themselves, each at its own pace', async () => {
    const { board } = await importPage('TWO');
    expect(board.switches!.map((s) => s.states.length)).toEqual([3, 3]);
    const beat = board.switches!.map((s) => s.autoMs!);
    expect(Math.abs(beat[0]! - 3000)).toBeLessThan(400);
    expect(Math.abs(beat[1]! - 5000)).toBeLessThan(600);
    // Only what belongs to a carousel changes with it.
    for (const s of board.switches!) {
      const rows = new Set(all(board).filter((n) => n.stateStyles?.some((l) => l.switch === s.id)).flatMap((n) => all(n).flatMap((x) => (typeof x.content === 'string' ? (/Row (\d)/.exec(x.content)?.[1] ?? []) : []))));
      expect(rows.size, s.name).toBe(1);
    }
  }, 90_000);

  it('the focus that a script gives a button is no state of its own', async () => {
    const { board } = await importPage('FOCUSED');
    expect(board.switches).toMatchObject([{ name: 'Versions', states: ['Closed', 'Open'] }]);
  }, 90_000);

  it('a carousel far down a page whose menu follows the scroll position', async () => {
    const { board, report } = await importPage('FAR');
    expect(board.switches).toMatchObject([{ name: 'Stories', states: ['Slide 1', 'Slide 2', 'Slide 3'], loop: true, autoMs: expect.any(Number) }]);
    expect(report.controls).toMatchObject({ working: 2, skipped: [] });
  }, 90_000);

  it('a long carousel that goes on by itself is cut, not dropped', async () => {
    const { board } = await importPage('LONGAUTO');
    expect(board.switches).toHaveLength(1);
    expect(board.switches![0]!.states).toHaveLength(12);
  }, 90_000);

  it('what opens below something that cannot be closed again is where it belongs', async () => {
    const { board, report } = await play('STAYS', ['#once', '#more', '#other', '#more', '#more', '#other']);
    expect(board.switches).toHaveLength(3);
    expect(report.controls!.working).toBe(3);
  }, 90_000);

  it('links that are the words of a list, a title or a paragraph', async () => {
    const { board, report } = await importPage('TEXTLINKS');
    const of = (text: string) => all(board).filter((n) => n.content === text).flatMap((n) => (n.interactions ?? []).map((i) => i.action));
    expect(of('First page')).toEqual([{ kind: 'openLink', url: `${SITE}/first` }]);
    expect(of('Docs')).toEqual([{ kind: 'openLink', url: `${SITE}/docs?x=1` }]);
    expect(of('To the end')).toEqual([{ kind: 'scrollTo', nodeId: all(board).find((n) => n.content === 'The end')!.id }]);
    expect(actions(board)).toHaveLength(3);
    expect(JSON.stringify(board)).not.toMatch(/access_token|192\.168|me:pw|logout|unsubscribe/);
    const why = Object.fromEntries(report.controls!.skipped.map((s) => [s.name, s.reason]));
    expect(why).toMatchObject({ Leave: expect.any(String), News: expect.any(String), Check: expect.any(String), 'our terms': 'it is a link inside a longer text' });
    expect(report.controls!.links).toBe(3);
  }, 90_000);

  it('a button and a link inside a part that is replaced work in the copy too, and count once', async () => {
    const { board, report } = await play('COPIES', ['#swap', '#in', '#in', '#swap', '#in']);
    expect(board.switches).toHaveLength(2);
    expect(report.controls).toMatchObject({ working: 2, links: 1 });
    expect(actions(board).filter((a) => a.kind === 'openLink').length).toBe(2);
  }, 90_000);

  it('goes on after a click that leaves the page, asks a question or fails', async () => {
    const { board, report } = await importPage('BREAKS');
    expect(board.switches).toMatchObject([{ name: 'Hint' }]);
    expect(report.controls!.skipped.map((s) => s.name).sort()).toEqual(['Details', 'Numbers', 'Overview', 'Tour']);
  }, 90_000);

  it('keeps the page as it was read when a click empties it or never ends', async () => {
    for (const name of ['EMPTIES', 'HANGS'] as const) {
      const { board, report } = await importPage(name);
      expect(JSON.stringify(board), name).toContain(name === 'EMPTIES' ? 'Line 11' : 'Before');
      expect(board.switches, name).toBeUndefined();
      expect(report.controls!.skipped, name).toHaveLength(1);
    }
  }, 120_000);

  it('a hostile page stays inside the limits', async () => {
    const t = Date.now();
    const { board, report } = await importPage('HOSTILE');
    expect(Date.now() - t).toBeLessThan(100_000);
    expect(all(board).length).toBeGreaterThan(1000);
    expect(report.controls!.skipped.reduce((a, s) => a + s.count, 0)).toBeGreaterThan(0);
  }, 130_000);

  it('a page without controls gives the same document, and the still version never has any', async () => {
    const plain = await importPage('PLAIN');
    expect(plain.report.controls).toBeUndefined();
    expect(JSON.stringify(plain.board)).not.toMatch(/switches|stateStyles|interactions/);
    const still = await importPage('TABS', {});
    expect(still.report.controls).toBeUndefined();
    expect(JSON.stringify(still.boards)).not.toMatch(/switches|stateStyles|interactions/);
    const { boards, board } = await importPage('TABS', { motion: 'both' });
    const other = boards.at(-1) === board ? boards.at(-2)! : boards.at(-1)!;
    expect(JSON.stringify(other)).not.toMatch(/switches|stateStyles|interactions|Ninety a year/);
    expect(board.switches).toHaveLength(1);
  }, 120_000);

  it('all of it on one page', async () => {
    await play('TOGETHER', ['#next', '.tab:nth-child(2)', '.item:nth-child(1) button', '.drop:nth-child(2) button', '.drop:nth-child(2) button', '#next', '.item:nth-child(2) button', '.tab:nth-child(1)', 'summary', '.item:nth-child(1) button']);
  }, 90_000);

  it('says so when the scripts of the site did not run', async () => {
    const quiet = await startDaemon(
      { ...loadConfig({}), port: 0, dataDir: join(tmp, 'quiet'), viewerDir: join(tmp, 'viewer'), browsersPath, importScripts: 'off', unsplashKeyFile: '/nonexistent/a', pexelsKeyFile: '/nonexistent/b' },
      { pageFetch: async (url) => ({ html: pages.TABS as string, finalUrl: url, status: 200, contentType: 'text/html', title: 'Controls', bytes: 1 }), resourceFetch: async () => { throw new Error('blocked'); } },
    );
    try {
      await postJson(quiet.url, '/viewer/docs', { name: 'quiet' });
      const r = await postJson(quiet.url, '/viewer/docs/quiet/import-url', { url: `${SITE}/TABS`, width: 1000, height: 800, motion: 'playable' });
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      expect(r.body.data.report.controls).toMatchObject({ working: 0, skipped: [{ name: '3 controls', reason: 'it needs the scripts of the site, which did not run during this import', count: 3 }] });
    } finally {
      await quiet.close();
    }
  }, 60_000);
});
