// Lakar Capture with motion (plan-import-exact-playable): the real extension scripts run in a world of their own, as in
// Chrome, next to the page's. `chrome.*` is played by the test, which loads the page again when the extension asks for it.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOTION_CLOCK } from '../packages/codegen/src/capture-motion/clock.ts';
import { readCapture, type CaptureData } from '../packages/codegen/src/capture.ts';
import { loadConfig } from '../packages/daemon/src/index.ts';
import { importCapture } from '../packages/daemon/src/paste/capture.ts';
import { bundleEntry } from '../packages/viewer/scripts/extension-bundle.mjs';
import { chromiumInstalled } from './support/browser.ts';

const browsersPath = process.env.LAKAR_BROWSERS_PATH || loadConfig({}).browsersPath;
const PAGE = `<!doctype html><html><head><title>Motion</title><style>
  body{margin:0;height:2400px;font:16px/24px sans-serif;background:#fff}
  @keyframes up{from{opacity:0;transform:translateY(40px)}}
  @keyframes turn{to{transform:rotate(360deg)}}
  #css{width:200px;height:50px;background:#04c;animation:up .6s .2s cubic-bezier(.2,.8,.2,1) both}
  #loop{width:40px;height:40px;background:#0a5;animation:turn 2s linear infinite}
  #js{width:120px;height:40px;background:#c06}
  .card{width:220px;padding:20px;background:#eee}.icon{width:20px;height:20px;background:#333;transition:transform .25s ease-out .05s}
  .card:hover .icon{transform:translateX(12px)}
</style></head><body><div id="css"></div><div id="loop"></div><div id="js"></div><div class="card" id="card"><div class="icon"></div></div>
<script>const t0=performance.now();const el=document.getElementById('js');const step=()=>{const k=Math.min(1,(performance.now()-t0)/500);el.style.transform='translateX('+(1-k)*80+'px)';if(k<1)requestAnimationFrame(step)};step();</script>
</body></html>`;

/** The document never scrolls: `<main>` does, and its second part appears on the way. */
const INNER = `<!doctype html><html><head><title>Inner</title><style>html,body{height:100%;margin:0;overflow:hidden}main{height:100vh;overflow-y:auto}
  section{height:900px}#late{width:300px;height:80px;background:#04c;opacity:0;transform:translateY(40px);transition:opacity .5s,transform .5s}#late.in{opacity:1;transform:none}
</style></head><body><main><section></section><section><div id="late"></div></section></main>
<script>new IntersectionObserver((all)=>all.forEach((e)=>e.isIntersecting&&e.target.classList.add('in'))).observe(document.getElementById('late'))</script></body></html>`;

/** What a page says about its own controls; any click on it would change its title. */
const DECLARED = `<!doctype html><html><head><title>Declared</title><style>*{box-sizing:border-box}body{margin:0;font:16px/24px sans-serif;background:#fff}button{border:0;padding:8px 16px;background:#fff}
  .tab.on{background:#dbeafe}.panel{display:none;padding:16px;background:#dbeafe}.panel.on{display:flex}#menu{display:none;position:absolute;top:40px;left:300px;width:200px;height:90px;background:#eee}
</style></head><body>
<button id="open" aria-expanded="false" aria-controls="menu" style="margin-left:300px">Menu</button><div id="menu">In the menu</div>
<div role="tablist" aria-label="Plans"><button class="tab on" role="tab" aria-selected="true" aria-controls="p1">Month</button><button class="tab" role="tab" aria-selected="false" aria-controls="p2">Year</button><button class="tab" role="tab" aria-selected="false" aria-controls="p3">Made later</button></div>
<div class="panel on" id="p1">Nine</div><div class="panel" id="p2">Ninety</div><div class="panel" id="p3"></div>
<details name="q"><summary>First question</summary><p>First answer</p></details><details name="q" open><summary>Second question</summary><p>Second answer</p></details>
<button id="script">Only a script knows</button><a id="down" href="#end">Down</a><a href="/other">Other</a><p id="end" style="margin-top:900px">End</p>
<script>const seen=[];for(const t of ['click','pointerdown','toggle','focus'])addEventListener(t,(e)=>{if(e.isTrusted&&t!=='toggle'&&!e.target.closest?.('button,a,summary'))return;seen.push(t);document.title='touched '+seen},true);
addEventListener('load',()=>setTimeout(()=>{seen.length=0;document.title='Declared'},300))</script></body></html>`;

/** A panel that is a web component and hears of its attributes, and one with pictures nobody has seen yet. */
const PARTS = `<!doctype html><html><head><title>Parts</title><style>body{margin:0;font:16px/24px sans-serif}button{border:0;padding:8px 16px;background:#fff}[hidden]{display:none}#pics{padding:16px;background:#eee url(/never-bg.png)}</style></head><body>
<button aria-expanded="false" aria-controls="w">Widget</button><x-panel id="w" hidden>In the widget</x-panel>
<button aria-expanded="false" aria-controls="pics">Pictures</button><div id="pics" hidden><p>Three pictures</p><img src="/never.png" loading="lazy" width="40" height="40" alt=""><img src="/seen.png" width="40" height="40" alt=""></div>
<p><a href="/account/logout">Leave</a></p><p><a href="/docs?x=1&token=abc">Docs</a></p>
<script>window.heard=[];customElements.define('x-panel',class extends HTMLElement{static observedAttributes=['hidden','class','style','data-lakar-shown','data-lakar-dry'];attributeChangedCallback(n,a,b){if(document.readyState==='complete'){heard.push(n);document.title='heard '+heard}}})</script></body></html>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

type Found = { name: string; trigger: string; props: string; durationMs?: number; delayMs?: number; iterations?: unknown };
type Node = { name: string; children?: Node[]; animations?: ({ keyframesRef: string; trigger?: string } & Partial<Found>)[] };

describe.skipIf(!chromiumInstalled(browsersPath))('Lakar Capture with motion', () => {
  let tmp: string;
  let browser: Browser;
  const files: Record<string, string> = {};

  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'lakar-capture-motion-'));
    await Promise.all((['content', 'record', 'background'] as const).map((e) => bundleEntry(e, tmp)));
    for (const f of ['content', 'record', 'background']) files[f] = await readFile(join(tmp, `${f}.js`), 'utf8');
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath;
    const { chromium } = await import('playwright-core');
    browser = await chromium.launch({ headless: true });
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  /** Open the page with the extension and call its `run`. `reloads` = the browser lets the page be loaded again. */
  async function record(call: string | ((page: Page) => Promise<void>), reloads: boolean, body = PAGE) {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    const requests: string[] = [];
    await page.route('**/*', (r) => {
      const { pathname } = new URL(r.request().url());
      requests.push(pathname);
      return pathname.endsWith('.png') ? r.fulfill({ contentType: 'image/png', body: PNG }) : r.fulfill({ contentType: 'text/html', body });
    });
    const cdp = await context.newCDPSession(page);
    let html = '';
    let copied: () => void = () => undefined;
    const done = new Promise<void>((r) => (copied = r));
    const asked: string[] = [];
    const open = async () => {
      const { frameTree } = await cdp.send('Page.getFrameTree');
      const { executionContextId: contextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'extension' });
      const run = (expression: string) => cdp.send('Runtime.evaluate', { expression, contextId });
      await run(`globalThis.chrome ??= {}; chrome.runtime = { sendMessage: (m) => new Promise((r) => { const id = Math.random(); (globalThis.answers ??= {})[id] = r; lakarTest(JSON.stringify({ id, m })); }) };
        const set = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { if (t === 'text/html') lakarTest(JSON.stringify({ copied: v })); set.call(this, t, v); };`);
      await run(files.content!);
      return { run, contextId };
    };
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Runtime.addBinding', { name: 'lakarTest', executionContextName: 'extension' });
    let mode: string | undefined;
    cdp.on('Runtime.bindingCalled', (e) => {
      void (async () => {
        const got = JSON.parse(e.payload) as { copied?: string; id?: number; m?: { type: string; mode?: string } };
        if (got.copied !== undefined) {
          html = got.copied;
          return copied();
        }
        const m = got.m!;
        asked.push(m.type);
        let answer: unknown;
        if (m.type === 'reload' && reloads) {
          mode = m.mode;
          await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MOTION_CLOCK });
          await cdp.send('Page.addScriptToEvaluateOnNewDocument', { worldName: 'extension', source: files.record! });
          await page.reload();
          await open();
          return;
        }
        if (m.type === 'reload') answer = false;
        if (m.type === 'clock') {
          await page.evaluate(MOTION_CLOCK);
          answer = true;
        }
        if (m.type === 'resume') {
          answer = mode;
          mode = undefined;
        }
        await cdp.send('Runtime.evaluate', { expression: `answers[${got.id}](${JSON.stringify(answer)})`, contextId: e.executionContextId });
      })().catch(() => undefined);
    });
    await page.goto('http://motion.test/');
    await page.waitForTimeout(1500);
    const { run } = await open();
    await (typeof call === 'string' ? run(call) : call(page));
    // The extension may copy at any time (`clipboardWrite`); a page needs a gesture, which `evaluate` counts as.
    const gesture = setInterval(() => void page.evaluate(() => 0).catch(() => undefined), 500);
    let late: NodeJS.Timeout | undefined;
    await Promise.race([done, new Promise((_r, fail) => (late = setTimeout(() => fail(new Error('nothing was copied')), 75_000)))]).finally(() => {
      clearInterval(gesture);
      clearTimeout(late);
    });
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ y: scrollY, opacity: getComputedStyle(document.documentElement).opacity, running: document.getAnimations().filter((a) => a.playState === 'running').length, marked: document.querySelectorAll('[data-lakar-h],[data-lakar-shown],[data-lakar-dry]').length, title: document.title, html: document.body.innerHTML, clock: performance.now() }));
    const later = await page.evaluate(() => new Promise<number>((r) => setTimeout(() => r(performance.now()), 50)));
    await context.close();
    const payload = readCapture(html)!.payload;
    const data = JSON.parse(gunzipSync(Buffer.from(payload, 'base64')).toString('utf8')) as CaptureData;
    const imported = await importCapture(payload, { fonts: () => undefined });
    const found: Found[] = [];
    const walk = (n: Node) => {
      for (const a of n.animations ?? []) found.push({ name: n.name, trigger: a.trigger ?? 'load', props: Object.keys(imported.keyframes![a.keyframesRef]!.steps[0]!.props).join(), ...(a.durationMs ? { durationMs: a.durationMs } : {}), ...(a.delayMs ? { delayMs: a.delayMs } : {}), ...(a.iterations ? { iterations: a.iterations } : {}) });
      n.children?.forEach(walk);
    };
    walk(imported.node as unknown as Node);
    return { data, imported, found, asked, after, later, requests };
  }

  it('loads a whole page again and catches what it shows first, then gives the page back', async () => {
    const { data, imported, found, asked, after, later } = await record(`lakarRun('page', 'both')`, true);
    expect(asked).toContain('reload');
    expect(data).toMatchObject({ mode: 'page', motion: 'both' });
    expect(imported.still).toBeDefined();
    expect(found).toContainEqual(expect.objectContaining({ trigger: 'load', props: 'translate,opacity', durationMs: 600, delayMs: 200 }));
    // The tween of the page's own script lasts half a second.
    const tween = found.find((f) => f.trigger === 'load' && f.props === 'translate');
    expect(Math.abs(tween!.durationMs! - 500)).toBeLessThan(60);
    expect(found).toContainEqual(expect.objectContaining({ trigger: 'load', props: 'rotate', durationMs: 2000, iterations: 'infinite' }));
    expect(found).toContainEqual(expect.objectContaining({ trigger: 'hover', props: 'translate', durationMs: 250, delayMs: 50 }));
    expect(data.recording!.skipped.some((s) => s.name === 'opening')).toBe(false);
    expect(after).toMatchObject({ y: 0, opacity: '1', marked: 0 });
    expect(after.running).toBeGreaterThan(0);
    expect(later).toBeGreaterThan(after.clock);
  }, 100_000);

  it('a page that scrolls inside an element is played to its end too', async () => {
    const { data, found } = await record(`lakarRun('page', 'playable')`, true, INNER);
    expect(data).toMatchObject({ width: 800, height: 1800 });
    for (const props of ['translate', 'opacity']) expect(found).toContainEqual(expect.objectContaining({ name: 'late', trigger: 'inView', props, durationMs: 500 }));
  }, 100_000);

  it('Playable chosen in the bar: records from now on and says so when the page cannot be loaded again', async () => {
    const choose = async (page: Page) => {
      await page.keyboard.press('Tab');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ControlOrMeta+Enter');
    };
    const { data, found } = await record(choose, false);
    expect(data).toMatchObject({ mode: 'page', motion: 'playable' });
    expect(data.recording!.skipped).toContainEqual(expect.objectContaining({ name: 'opening' }));
    expect(found).toContainEqual(expect.objectContaining({ trigger: 'hover', durationMs: 250 }));
    expect(found).toContainEqual(expect.objectContaining({ props: 'rotate', iterations: 'infinite' }));
  }, 100_000);

  it('records hover and loops of one element without loading the page again', async () => {
    const { data, found, asked } = await record(`lakarRun(document.getElementById('card'), 'playable')`, true);
    expect(asked).not.toContain('reload');
    expect(data.mode).toBe('element');
    expect(found).toEqual([expect.objectContaining({ trigger: 'hover', props: 'translate', durationMs: 250, delayMs: 50 })]);
  }, 60_000);

  it('reads what the page says about its controls without clicking anything', async () => {
    const { data, imported, after } = await record(`lakarRun('page', 'playable')`, true, DECLARED);
    expect(after).toMatchObject({ title: 'Declared', marked: 0 });
    expect(after.html).toContain('<details name="q"><summary>First question</summary>');
    expect(after.html).toContain('<div class="panel" id="p2">Ninety</div>');
    expect(data.clicks!.skipped).toEqual([]);
    expect((imported.node as unknown as { switches: { name: string; states: string[] }[] }).switches.map((s) => [s.name, s.states])).toEqual([
      ['First question, Second question', ['Second question', 'Closed', 'First question']],
      ['Plans', ['Month', 'Year']],
      ['Menu', ['Closed', 'Open']],
    ]);
    const all: (Node & { text?: unknown; interactions?: { action: { kind: string; url?: string } }[] })[] = [];
    const walk = (n: Node) => (all.push(n), n.children?.forEach(walk));
    walk(imported.node as unknown as Node);
    for (const text of ['In the menu', 'Ninety', 'First answer', 'Second answer']) expect(JSON.stringify(all.at(0))).toContain(text);
    const actions = all.flatMap((n) => (n.interactions ?? []).map((i) => i.action));
    expect(actions.filter((a) => a.kind === 'setSwitch').length).toBeGreaterThanOrEqual(5);
    expect(actions.filter((a) => a.kind === 'scrollTo')).toHaveLength(1);
    expect(actions.find((a) => a.kind === 'openLink')?.url).toBe('http://motion.test/other');
  }, 100_000);

  it('leaves web components alone, loads nothing nobody has seen, and keeps no address that ends or opens an account', async () => {
    const { data, imported, after, requests } = await record(`lakarRun('page', 'playable')`, true, PARTS);
    expect(after).toMatchObject({ title: 'Parts', marked: 0 });
    expect(requests.filter((p) => p.includes('never'))).toEqual([]);
    expect(data.clicks!.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Widget', reason: 'custom' }), expect.objectContaining({ name: 'Leave', reason: 'ends' })]));
    expect((imported.node as unknown as { switches: { name: string }[] }).switches.map((s) => s.name)).toEqual(['Pictures']);
    expect(JSON.stringify(imported.node)).toContain('Three pictures');
    // The one the page had loaded is there.
    expect(data.clicks!.images).toHaveLength(1);
    expect(data.clicks!.links.map((l) => l.url)).toEqual(['http://motion.test/docs?x=1']);
  }, 100_000);

  it('a static capture says nothing about clicks', async () => {
    const { data } = await record(`lakarRun('page', 'static')`, true, DECLARED);
    expect(data.clicks).toBeUndefined();
  }, 60_000);

  it('Escape ends a recording: the page is given back at once and nothing is copied', async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: PAGE }));
    const cdp = await context.newCDPSession(page);
    await page.goto('http://motion.test/');
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId: contextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'extension' });
    const run = (expression: string, awaitPromise = false) => cdp.send('Runtime.evaluate', { expression, contextId, awaitPromise, returnByValue: true });
    await run(`globalThis.chrome ??= {}; globalThis.copies = 0; chrome.runtime = { sendMessage: async (m) => m.type === 'resume' ? undefined : false };
      const set = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { copies++; set.call(this, t, v); };`);
    await run(files.content!);
    await run(`void (globalThis.ended = lakarRun('page', 'playable'))`);
    await page.waitForTimeout(1500);
    expect((await run(`Promise.race([ended.then(() => 'done'), new Promise((r) => setTimeout(r, 20, 'running'))])`, true)).result.value).toBe('running');
    expect(await page.evaluate(() => scrollY + document.querySelectorAll('lakar-capture').length)).toBeGreaterThan(0);
    await page.keyboard.press('Escape');
    const start = Date.now();
    await run('ended', true);
    expect(Date.now() - start).toBeLessThan(3000);
    expect((await run('globalThis.lakarRecording === undefined && copies')).result.value).toBe(0);
    expect(await page.evaluate(() => ({ y: scrollY, opacity: getComputedStyle(document.documentElement).opacity, bar: !!document.querySelector('lakar-capture') }))).toEqual({ y: 0, opacity: '1', bar: false });
    await page.evaluate(() => void (document.body.innerHTML += '<a id="go" href="/next" style="position:fixed;top:0;left:0">Next</a>'));
    await page.click('#go');
    await page.waitForURL('**/next');
    await context.close();
  }, 60_000);

  it('only real fonts are copied, and files of other sites are asked for without cookies unless they are images', async () => {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await context.newPage();
    const body = `<!doctype html><style>@font-face{font-family:Trap;src:url(https://victim.test/api/me)}</style><p style="font-family:Trap,serif">Hello</p>`;
    await page.route('**/*', (r) => (r.request().url().startsWith('http://motion.test/') ? r.fulfill({ contentType: 'text/html', body }) : r.abort()));
    const cdp = await context.newCDPSession(page);
    await page.goto('http://motion.test/');
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId: contextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'extension' });
    const run = (expression: string, awaitPromise = false) => cdp.send('Runtime.evaluate', { expression, contextId, awaitPromise, returnByValue: true, userGesture: true });
    // The page's own fonts all failed to load, so the browser says nothing about this one.
    await run(`Object.defineProperty(document, 'fonts', { value: Object.assign([], { ready: Promise.resolve(), add() {}, delete() {} }) });
      globalThis.chrome ??= {}; globalThis.asked = []; globalThis.html = '';
      chrome.runtime = { sendMessage: async (m) => { asked.push(m); return m.type === 'image' ? { type: 'application/json', base64: btoa('{"secret":"cookie"}') } : undefined; } };
      const set = DataTransfer.prototype.setData; DataTransfer.prototype.setData = function (t, v) { if (t === 'text/html') html = v; set.call(this, t, v); };`);
    await run(files.content!);
    await run(`lakarRun('page', 'static')`, true);
    const got = (await run('({ html, asked: asked.filter((m) => m.type === "image") })')).result.value as { html: string; asked: unknown[] };
    await context.close();
    expect(got.asked).toEqual([{ type: 'image', url: 'https://victim.test/api/me', plain: true }]);
    const data = JSON.parse(gunzipSync(Buffer.from(readCapture(got.html)!.payload, 'base64')).toString('utf8')) as CaptureData;
    expect(data.fonts).toMatchObject({ files: [], failed: ['Trap'] });
  }, 60_000);

  it('the background loads the tab again and puts the clock, the recorder and the bar in it, in that order', async () => {
    const run = async (fail?: 'reload' | 'inject') => {
      const calls: string[] = [];
      let message: (m: unknown, s: unknown, a: (x: unknown) => void) => unknown = () => undefined;
      let updated: ((id: number, i: { status: string }) => void) | undefined;
      const none = { addListener: () => undefined };
      runInNewContext(files.background!, {
        setTimeout, clearTimeout, AbortSignal, fetch, btoa,
        chrome: {
          runtime: { onInstalled: none, onMessage: { addListener: (f: typeof message) => (message = f) } },
          action: { onClicked: none },
          permissions: { contains: async () => false },
          tabs: {
            onUpdated: { addListener: (f: typeof updated) => (updated = f), removeListener: () => (updated = undefined) },
            reload: async (id: number) => {
              calls.push('reload');
              if (fail === 'reload') throw new Error('no');
              setTimeout(() => updated?.(id, { status: 'loading' }), 5);
            },
          },
          scripting: {
            executeScript: async (o: { files: string[]; world?: string; injectImmediately?: boolean }) => {
              if (fail === 'inject' && o.injectImmediately) throw new Error('no');
              calls.push(`${o.files[0]}${o.world === 'MAIN' ? ' main' : ''}${o.injectImmediately ? ' now' : ''}`);
            },
          },
        },
      });
      const send = (m: unknown) => new Promise((r) => message(m, { tab: { id: 7 } }, r));
      const answer = await send({ type: 'reload', mode: 'both' });
      return { calls, answer, resume: [await send({ type: 'resume' }), await send({ type: 'resume' })], listening: updated !== undefined };
    };
    expect(await run()).toEqual({ calls: ['reload', 'clock.js main now', 'record.js now', 'content.js'], answer: true, resume: ['both', undefined], listening: false });
    expect(await run('reload')).toEqual({ calls: ['reload'], answer: false, resume: [undefined, undefined], listening: false });
    // The page was loaded again but could not be recorded from the start: the bar still comes back.
    expect(await run('inject')).toMatchObject({ calls: ['reload', 'content.js'], answer: true, resume: ['both', undefined] });
  });
});
