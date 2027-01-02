// Interactive states in the real viewer (plan-interactive-states, acceptance): a carousel, tabs, an accordion, a menu and a
// few odd layers are made through `execute`, then played with a real mouse on the canvas and in Present. Needs the built viewer.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startDaemon, type RunningDaemon } from '../packages/daemon/src/index.ts';
import { browserInstalled, freshPage, pixels, start, stop } from '../packages/render/test/harness.ts';
import { postJson } from './support/http.ts';

const viewerDir = fileURLToPath(new URL('../packages/viewer/dist', import.meta.url));
const SLOW = { timeout: 8000 };

/** Everything on one board, so one Play covers it. Returns the ids by name. */
const BUILD = `
const b = add(null, {type:'board', name:'States', x:2000, y:0, width:600, height:2200, screen:'app', fills:fill('#FFFFFF')});
update(b, {switches:[
  {id:'slides', name:'Slides', states:['1','2','3'], loop:true},
  {id:'ends', name:'No loop', states:['a','b']},
  {id:'tabs', name:'Tabs', states:['Overview','Pricing']},
  {id:'faq', name:'Question', states:['Closed','Open'], loop:true},
  {id:'menu', name:'Menu', states:['Closed','Open'], loop:true},
  {id:'dim', name:'Dim', states:['Off','On'], loop:true},
  {id:'clock', name:'Clock', states:['tick','tock'], loop:true, autoMs:1500},
]});
const ids = {b};
let n = 0;
const at = (name, x, y, w, h, color, o = {}, parent = b) => ids[name] = add(parent, {type:'frame', name, position:'absolute', x, y, width:w, height:h, fills:fill(color), ...o});
const on = (id, action, trigger = 'click') => setInteractions(id, [{id:'Click' + String(++n).padStart(3, '0'), trigger, action}]);
const go = (switchId, move) => ({kind:'setSwitch', switchId, ...move});
// Carousel: a track of three slides in a window.
const win = at('win', 20, 20, 200, 80, '#F6F7F9', {clip:true, layout:'row'});
const track = ids.track = add(win, {type:'frame', name:'track', layout:'row'});
['#DBE8FF','#D1FADF','#FEE4E2'].forEach((c, i) => add(track, {type:'rect', name:'slide ' + (i + 1), width:200, height:80, fills:fill(c)}));
update(track, {stateStyles:[{switch:'slides', states:['2'], props:{translate:[-200,0]}, durationMs:400}, {switch:'slides', states:['3'], props:{translate:[-400,0]}, durationMs:400}]});
on(at('next', 240, 20, 60, 30, '#1570EF'), go('slides', {step:'next'}));
on(at('back', 240, 60, 60, 30, '#1570EF'), go('slides', {step:'previous'}));
on(at('unknown', 310, 20, 30, 30, '#1570EF'), go('slides', {to:'9'}));
on(at('last', 310, 60, 30, 30, '#1570EF'), go('ends', {step:'next'}));
update(at('bar', 360, 20, 30, 30, '#98A2B3'), {stateStyles:[{switch:'ends', states:['b'], props:{width:60}, durationMs:0}]});
// Tabs: two panels in the same place.
on(at('tab1', 20, 120, 80, 30, '#EAECF0'), go('tabs', {to:'Overview'}));
on(at('tab2', 110, 120, 80, 30, '#EAECF0'), go('tabs', {to:'Pricing'}));
const panels = at('panels', 20, 160, 200, 60, '#FFFFFF', {layout:'column'});
['Overview','Pricing'].forEach((t, i) => update(ids['panel' + (i + 1)] = add(panels, {type:'rect', name:'panel ' + t, width:200, height:60, fills:fill(i ? '#F04438' : '#12B76A')}), {stateStyles:[{switch:'tabs', states:[i ? 'Overview' : 'Pricing'], hidden:true, durationMs:600}]}));
// Accordion: the answer pushes the next row down.
const faq = at('faq', 20, 240, 200, 200, '#FFFFFF', {layout:'column'});
on(ids.question = add(faq, {type:'rect', name:'question', width:200, height:40, fills:fill('#EAECF0')}), go('faq', {step:'next'}));
update(ids.answer = add(faq, {type:'rect', name:'answer', width:200, height:70, fills:fill('#B2DDFF')}), {stateStyles:[{switch:'faq', states:['Closed'], hidden:true}]});
ids.below = add(faq, {type:'rect', name:'below', width:200, height:40, fills:fill('#98A2B3')});
// Menu over the content, with a hover on its button.
on(at('menuButton', 300, 120, 80, 30, '#EAECF0'), go('menu', {step:'next'}));
setKeyframes({lift:{steps:[{offset:1, props:{translate:[0,-6]}}]}});
update(ids.menuButton, {animations:[{keyframesRef:'lift', trigger:'hover', revert:true, durationMs:80}], stateStyles:[{switch:'menu', states:['Open'], props:{fill:'#155EEF', opacity:0.9}, durationMs:80}]});
// A layer that is see-through once dimmed lets the click reach the one below it.
on(at('under', 300, 240, 80, 30, '#12B76A'), go('ends', {step:'previous'}));
on(at('over', 300, 240, 80, 30, '#F04438', {stateStyles:[{switch:'dim', states:['On'], props:{opacity:0}, durationMs:0}]}), go('dim', {to:'On'}));
// Two switches on one layer: both apply, and for the same value the later entry wins.
at('both', 300, 300, 40, 40, '#667085', {stateStyles:[{switch:'tabs', states:['Pricing'], props:{translate:[10,0], opacity:0.5}, durationMs:0}, {switch:'menu', states:['Open'], props:{opacity:0.8, rotate:45}, durationMs:0}]});
at('ticker', 400, 300, 40, 40, '#98A2B3', {stateStyles:[{switch:'clock', states:['tock'], props:{opacity:0.5}, durationMs:0}]});
at('list', 300, 155, 120, 70, '#FFFFFF', {stroke:{color:'#D0D5DD', width:1, align:'inside'}, stateStyles:[{switch:'menu', states:['Closed'], hidden:true}]});
['#AA0000','#00AA00'].forEach((c, i) => add(b, {type:'path', name:'mark ' + i, d:'M0 0H10V10Z', viewBox:[0,0,10,10], position:'absolute', x:400, y:360, width:20, height:20, fills:fill(c), stateStyles:[{switch:'tabs', states:[i ? 'Overview' : 'Pricing'], hidden:true}]}));
at('far', 20, 1500, 200, 100, '#FDE68A');
on(at('down', 440, 20, 60, 30, '#1570EF'), {kind:'scrollTo', nodeId:ids.far});
on(at('nowhere', 440, 60, 60, 30, '#1570EF'), {kind:'scrollTo', nodeId:'Missing1'});
ids;`;

/** A hug board with an accordion, and a board with layers that react to the pointer. */
const MORE = `
const ids = {};
const box = (name, parent, w, h, color, o = {}) => ids[name] = add(parent, {type:'frame', name, width:w, height:h, fills:fill(color), ...o});
const on = (id, n, action, trigger = 'click') => setInteractions(id, [{id:'Inter00' + n, trigger, action}]);
ids.hug = add(null, {type:'board', name:'Hug', x:0, y:0, width:400, height:'hug', screen:'app', fills:fill('#FFFFFF')});
update(ids.hug, {switches:[{id:'faq', name:'Question', states:['Closed','Open'], loop:true}, {id:'end', name:'End', states:['no','yes']}]});
const list = add(ids.hug, {type:'frame', name:'list', width:400, layout:'column'});
on(box('question', list, 400, 40, '#EAECF0'), 1, {kind:'setSwitch', switchId:'faq', step:'next'});
update(box('answer', list, 400, 300, '#B2DDFF'), {stateStyles:[{switch:'faq', states:['Closed'], hidden:true}]});
on(box('below', list, 400, 40, '#98A2B3'), 2, {kind:'setSwitch', switchId:'end', to:'yes'});
ids.hover = add(null, {type:'board', name:'Hover', x:600, y:0, width:400, height:200, screen:'app', fills:fill('#FFFFFF')});
update(ids.hover, {switches:[{id:'count', name:'Count', states:['0','1','2','3','4','5']}, {id:'card', name:'Card', states:['none','right']}]});
const place = (x) => ({position:'absolute', x, y:20, layout:'row'});
on(box('left', ids.hover, 100, 100, '#DBE8FF', place(20)), 3, {kind:'setSwitch', switchId:'count', step:'next'}, 'hover');
box('leftInner', ids.left, 50, 50, '#1570EF');
on(box('right', ids.hover, 100, 100, '#D1FADF', place(220)), 4, {kind:'setSwitch', switchId:'card', to:'right'}, 'hover');
ids;`;

describe.skipIf(!browserInstalled || !existsSync(join(viewerDir, 'index.html')))('Interactive states in the real viewer', () => {
  let d: RunningDaemon;
  let tmp: string;
  let page: Page;
  let ids: Record<string, string>;
  let more: Record<string, string>;
  let session: string;
  const file = async () => JSON.parse(await readFile(join(tmp, 'data', 'docs', 'states.lakar.json'), 'utf8')) as { rev: number };
  beforeAll(async () => {
    await start();
    tmp = await mkdtemp(join(tmpdir(), 'lakar-board-states-'));
    const base = loadConfig({});
    d = await startDaemon({ ...base, port: 0, dataDir: join(tmp, 'data'), viewerDir, unsplashKeyFile: '/nonexistent/a', pexelsKeyFile: '/nonexistent/b' });
    session = (await postJson(d.url, '/sessions', {})).body.data.sessionId;
    await postJson(d.url, '/docs/open', { slug: 'states' }, session);
    const built = await postJson(d.url, '/execute', { code: BUILD, description: 'build interactive states' }, session);
    expect(built.body.error).toBeUndefined();
    ids = built.body.data.value;
    const other = (await postJson(d.url, '/sessions', {})).body.data.sessionId;
    await postJson(d.url, '/docs/open', { slug: 'more' }, other);
    const rest = await postJson(d.url, '/execute', { code: MORE, description: 'build a hug board and hover cards' }, other);
    expect(rest.body.error).toBeUndefined();
    more = rest.body.data.value;
    page = await freshPage();
    await page.setViewportSize({ width: 1400, height: 1000 });
  }, 90_000);
  afterAll(async () => {
    await page?.close();
    await d?.close();
    await stop();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  /** Steps both players share; `host` is the element with the board's shadow root. */
  const player = (host: string) => {
    const layer = (name: string) => page.locator(`${host} [data-lakar-id="${ids[name]}"]`);
    const css = (name: string, prop: string) => layer(name).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p as string), prop);
    const x = async (name: string) => Number.parseFloat(await css(name, 'translate')) || 0;
    /** The states now, without the word for the one just left. */
    const states = async () => ((await layer('b').getAttribute('data-lakar-sw')) ?? '').split(' ').filter((w) => !w.startsWith('<'));
    const click = async (name: string) => {
      const r = (await layer(name).boundingBox())!;
      await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    };
    const scrollTop = () => page.locator(host).evaluate((el) => el.shadowRoot!.querySelector('.root')!.scrollTop);
    /** Marks the board element, so a new mount is noticed. */
    const mark = () => layer('b').evaluate((el) => void ((el as unknown as { marked: boolean }).marked = true));
    const marked = () => layer('b').evaluate((el) => (el as unknown as { marked?: boolean }).marked === true);
    /** Every value a property takes, frame by frame, from now until the returned function is called. */
    const watch = async (name: string, prop: string) => {
      await layer(name).evaluate((el, pr) => {
        const w = window as unknown as { seen: string[]; watching: boolean };
        w.seen = [];
        w.watching = true;
        const look = () => {
          if (getComputedStyle(el).display !== 'none') w.seen.push(getComputedStyle(el).getPropertyValue(pr as string));
          if (w.watching) requestAnimationFrame(look);
        };
        look();
      }, prop);
      return () => page.evaluate(() => {
        const w = window as unknown as { seen: string[]; watching: boolean };
        w.watching = false;
        return w.seen.map((v) => Number.parseFloat(v) || 0);
      });
    };
    return { layer, css, x, states, click, scrollTop, mark, marked, watch };
  };

  async function playEverything(host: string) {
    const p = player(host);
    await p.mark();
    // Carousel: one slide at a time with a transition on the way, around the end and back.
    const slid = await p.watch('track', 'translate');
    await p.click('next');
    await expect.poll(() => p.x('track'), SLOW).toBe(-200);
    const places = await slid();
    expect(places.some((v) => v < 0 && v > -200), `a place between two slides: ${places.join(' ')}`).toBe(true);
    await p.click('next');
    await expect.poll(() => p.x('track'), SLOW).toBe(-400);
    await p.click('unknown');
    expect(await p.states()).toContain('slides:2');
    await p.click('next');
    await expect.poll(() => p.x('track'), SLOW).toBe(0);
    await p.click('back');
    await expect.poll(() => p.x('track'), SLOW).toBe(-400);

    // Without a loop the last state stays.
    await p.click('last');
    await p.click('last');
    expect(await p.states()).toContain('ends:1');
    expect(await p.css('bar', 'width')).toBe('60px');

    // Tabs: only the active panel has a place, and it fades in.
    const place = (await p.layer('panel1').boundingBox())!;
    expect(await p.layer('panel2').isVisible()).toBe(false);
    const faded = await p.watch('panel2', 'opacity');
    await p.click('tab2');
    expect(await p.layer('panel1').isVisible()).toBe(false);
    await expect.poll(() => p.css('panel2', 'opacity'), SLOW).toBe('1');
    expect((await faded()).some((v) => v > 0 && v < 1)).toBe(true);
    expect((await p.layer('panel2').boundingBox())!.y).toBeCloseTo(place.y, 0);

    // Accordion: open, then closed again.
    const below = () => p.layer('below').evaluate((el) => (el as HTMLElement).offsetTop);
    const closed = await below();
    await p.click('question');
    await expect.poll(() => p.layer('answer').isVisible(), SLOW).toBe(true);
    expect(await below()).toBe(closed + 70);
    await p.click('question');
    await expect.poll(() => p.layer('answer').isVisible(), SLOW).toBe(false);
    expect(await below()).toBe(closed);

    // Menu: the button's hover and its state look work at the same time.
    await p.click('menuButton');
    await expect.poll(() => p.css('menuButton', 'translate'), SLOW).toBe('0px -6px');
    await expect.poll(() => p.css('menuButton', 'background-color'), SLOW).toBe('rgb(21, 94, 239)');
    expect(await p.layer('list').isVisible()).toBe(true);
    const far = (await p.layer('bar').boundingBox())!;
    await page.mouse.move(far.x + 5, far.y + 5);
    await expect.poll(() => p.css('menuButton', 'translate'), SLOW).toMatch(/^(none|0px( 0px)?)$/);
    expect(await p.css('menuButton', 'opacity')).toBe('0.9');

    // Two switches on one layer: Pricing and the open menu.
    expect([await p.css('both', 'translate'), await p.css('both', 'rotate'), await p.css('both', 'opacity')]).toEqual(['10px', '45deg', '0.8']);
    await p.click('menuButton');
    await expect.poll(() => p.css('both', 'opacity'), SLOW).toBe('0.5');

    // Fully transparent: the click goes to what is below.
    await p.click('over');
    expect(await p.states()).toContain('dim:1');
    await p.click('over');
    expect(await p.states()).toContain('ends:0');

    // The timed switch moves by itself.
    const tick = (await p.states()).includes('clock:0');
    await expect.poll(async () => (await p.states()).includes('clock:0'), SLOW).toBe(!tick);

    // Scrolling to a layer, smoothly; a layer that is not there does nothing.
    await p.click('nowhere');
    expect(await p.scrollTop()).toBe(0);
    await p.click('down');
    await expect.poll(() => p.scrollTop(), SLOW).toBeGreaterThan(0);
    await expect.poll(async () => Math.round((await p.layer('far').boundingBox())!.y - (await page.locator(host).boundingBox())!.y), SLOW).toBeLessThan(700);
    const top = await expect.poll(() => p.scrollTop(), { ...SLOW, interval: 200 }).toBeGreaterThan(1000).then(() => p.scrollTop());
    expect(top).toBeGreaterThan(1000);
    expect(await p.marked(), 'the board was mounted again').toBe(true);
    return p;
  }

  it('plays on the canvas; Restart starts over, Esc brings back the editing state, and nothing is written', async () => {
    await page.goto(`${d.url}/app/#/d/states`);
    const host = `[data-live-board="${ids.b}"]`;
    const p = player(host);
    await p.layer('b').waitFor({ timeout: 30_000 });
    const markup = () => page.locator(host).evaluate((el) => `${el.getAttribute('style')} ${el.shadowRoot!.innerHTML}`);
    const before = await markup();
    const { rev } = await file();
    expect(await p.layer('panel2').isVisible()).toBe(false);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => p.scrollTop(), SLOW).toBe(0);
    await expect.poll(() => page.locator(host).getAttribute('data-lakar-scrolls'), SLOW).not.toBeNull();
    await playEverything(host);

    await page.getByRole('button', { name: 'Restart', exact: true }).click();
    await expect.poll(() => p.states(), SLOW).toContain('slides:0');
    // It was still gliding to the far layer.
    await expect.poll(() => p.scrollTop(), SLOW).toBe(0);
    await page.waitForTimeout(200);
    expect(await p.scrollTop()).toBe(0);
    await p.click('next');
    await expect.poll(() => p.x('track'), SLOW).toBe(-200);

    await page.keyboard.press('Escape');
    await expect.poll(markup, SLOW).toBe(before);
    // The timed switch stopped with Play.
    await page.waitForTimeout(1700);
    expect(await markup()).toBe(before);
    expect((await file()).rev).toBe(rev);
  }, 90_000);

  it('plays the same in Present without mounting the board again', async () => {
    await page.goto('about:blank');
    await page.goto(`${d.url}/app/#/p/states`);
    const host = '.present-host';
    await player(host).layer('b').waitFor({ timeout: 30_000 });
    await playEverything(host);
  }, 90_000);

  /** Opens the accordion of the hug board in `host`: everything stays in sight and can be clicked. */
  async function openAccordion(host: string) {
    const layer = (name: string) => page.locator(`${host} [data-lakar-id="${more[name]}"]`);
    const height = () => page.locator(host).evaluate((el) => (el as HTMLElement).offsetHeight);
    const words = async () => (await layer('hug').getAttribute('data-lakar-sw'))!.split(' ');
    const click = async (name: string) => {
      const r = (await layer(name).boundingBox())!;
      await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    };
    await layer('hug').evaluate((el) => void ((el as unknown as { marked: boolean }).marked = true));
    expect(await height()).toBe(80);
    await click('question');
    await expect.poll(height, SLOW).toBe(380);
    await click('below');
    await expect.poll(words, SLOW).toContain('end:1');
    await click('question');
    await expect.poll(height, SLOW).toBe(80);
    expect(await layer('hug').evaluate((el) => (el as unknown as { marked?: boolean }).marked)).toBe(true);
  }

  it('a hug board grows with an opened accordion, on the canvas and in Present', async () => {
    await page.goto('about:blank');
    await page.goto(`${d.url}/app/#/d/more`);
    const host = `[data-live-board="${more.hug}"]`;
    await page.locator(`${host} [data-lakar-id="${more.hug}"]`).waitFor({ timeout: 30_000 });
    const size = () => page.locator(host).evaluate((el) => [el.getAttribute('style'), el.closest('[data-board]')!.getAttribute('style')]);
    await expect.poll(() => page.locator(host).evaluate((el) => (el as HTMLElement).offsetHeight), SLOW).toBe(80);
    const before = await size();
    await page.getByRole('group', { name: 'Hug playback' }).getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => page.locator(host).getAttribute('data-lakar-scrolls'), SLOW).not.toBeNull();
    await openAccordion(host);
    const question = (await page.locator(`${host} [data-lakar-id="${more.question}"]`).boundingBox())!;
    await page.mouse.click(question.x + 5, question.y + 5);
    await expect.poll(async () => (await size())[1], SLOW).not.toBe(before[1]);
    await page.keyboard.press('Escape');
    await expect.poll(size, SLOW).toEqual(before);

    await page.goto('about:blank');
    await page.goto(`${d.url}/app/#/p/more`);
    await page.locator(`.present-host [data-lakar-id="${more.hug}"]`).waitFor({ timeout: 30_000 });
    await expect.poll(() => page.locator('.present-host').evaluate((el) => (el as HTMLElement).offsetHeight), SLOW).toBe(80);
    await openAccordion('.present-host');
  }, 90_000);

  it('hover works on every layer of a board in Present, once per entry', async () => {
    await page.goto('about:blank');
    // Below the cards, so the way in does not cross one.
    await page.mouse.move(2, 990);
    await page.goto(`${d.url}/app/#/p/more`);
    await page.locator(`.present-host [data-lakar-id="${more.hug}"]`).waitFor({ timeout: 30_000 });
    await page.keyboard.press('ArrowRight');
    const board = page.locator(`.present-host [data-lakar-id="${more.hover}"]`);
    await board.waitFor(SLOW);
    const words = async () => (await board.getAttribute('data-lakar-sw'))!.split(' ').filter((w) => !w.startsWith('<')).join(' ');
    const r = (await board.boundingBox())!;
    /** Moves to a place in board pixels, in small steps like a hand does. */
    const to = (x: number, y: number) => page.mouse.move(r.x + (x / 400) * r.width, r.y + (y / 200) * r.height, { steps: 8 });
    await to(180, 180);
    expect(await words()).toBe('count:0 card:0');
    await to(100, 100);
    expect(await words()).toBe('count:1 card:0');
    await to(40, 40);
    await to(100, 100);
    expect(await words()).toBe('count:1 card:0');
    await to(180, 180);
    await to(270, 70);
    expect(await words()).toBe('count:1 card:1');
    await to(180, 180);
    await to(100, 100);
    expect(await words()).toBe('count:2 card:1');
  }, 60_000);

  it('with reduced motion the states change at once and the timed switch waits', async () => {
    const calm = await freshPage();
    try {
      await calm.emulateMedia({ reducedMotion: 'reduce' });
      await calm.setViewportSize({ width: 1400, height: 1000 });
      await calm.goto(`${d.url}/app/#/p/states`);
      const layer = (name: string) => calm.locator(`.present-host [data-lakar-id="${ids[name]}"]`);
      await layer('next').waitFor({ timeout: 30_000 });
      await layer('next').click();
      expect(await layer('track').evaluate((el) => getComputedStyle(el).translate)).toBe('-200px');
      await calm.waitForTimeout(1800);
      expect((await layer('b').getAttribute('data-lakar-sw'))!.split(' ')).toContain('clock:0');
      await layer('down').click();
      expect(await calm.locator('.present-host').evaluate((el) => el.shadowRoot!.querySelector('.root')!.scrollTop)).toBeGreaterThan(1000);
    } finally {
      await calm.close();
    }
  }, 60_000);

  it('a PNG, an SVG and the layout check show only the initial panel, and React code starts with it', async () => {
    const shot = await postJson(d.url, '/screenshot', { nodeId: ids.panels }, session);
    const png = Buffer.from(shot.body.data.png, 'base64');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([200, 60]);
    for (const at of await pixels(png, [[5, 5], [195, 55]])) expect(at).toEqual([18, 183, 106, 255]);
    const svg = (await postJson(d.url, '/viewer/export-svg', { id: ids.b }, session)).body.data.svg as string;
    expect([svg.includes('#AA0000'), svg.includes('#00AA00')]).toEqual([true, false]);
    const code = (await postJson(d.url, '/viewer/export-code', { id: ids.b, target: 'react-css' }, session)).body.data;
    const text = code.files.map((f: { contents: string }) => f.contents).join('\n');
    const at = Number(/data-lakar-sw="[^"]*\btabs:(\d)/.exec(text)![1]);
    expect(text).toContain(`[data-lakar-sw~="tabs:${at}"] [data-lakar-id="${ids.panel2}"]{display:none!important`);
    expect(code.warnings.map((w: { code: string }) => w.code)).not.toContain('switch-not-exported');
    const found = (await postJson(d.url, '/layout-check', { boardId: ids.b }, session)).body.data;
    expect(JSON.stringify(found.findings)).not.toMatch(/panel (Overview|Pricing)/);
  }, 60_000);
});
