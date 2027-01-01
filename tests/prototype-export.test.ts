// Prototype → `.tsx` export (spec-prototype-tsx-export): the resulting file is bundled with React and run in a real
// browser, then compared with the original prototype (image, interaction) and unmounted (nothing is left behind).
// No network. Skips cleanly when chromium-headless-shell is not installed.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Browser, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportPrototype } from '../packages/codegen/src/prototype/index.ts';
import { browserInstalled, comparePngs, currentPage, start, stop } from '../packages/render/test/harness.js';
import { buildPrototypeDocument } from '../packages/schema/src/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (name: string) => readFileSync(join(root, 'tests', 'fixtures', 'prototypes', `${name}.html`), 'utf8');
const requireViewer = createRequire(join(root, 'packages', 'viewer', 'package.json'));
/** Inside the repo so that `react` resolves. */
const WORK = join(root, 'packages', 'viewer', 'node_modules', '.prototype-export');

type Vite = { build(config: object): Promise<unknown> };
async function bundle(name: string, tsx: string): Promise<{ js: string; ssr: string }> {
  mkdirSync(WORK, { recursive: true });
  const dir = mkdtempSync(join(WORK, `${name}-`));
  writeFileSync(join(dir, 'Proto.tsx'), tsx);
  writeFileSync(
    join(dir, 'main.tsx'),
    `import { StrictMode, useState } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import Proto from './Proto';
function App() {
  const [shown, show] = useState(true);
  const [n, tick] = useState(0);
  Object.assign(window, { show, tick });
  return <div id="host" data-n={n}>{shown && <Proto />}</div>;
}
const host = document.getElementById('app');
const app = <StrictMode><App /></StrictMode>;
if (host.firstChild) hydrateRoot(host, app); else createRoot(host).render(app);`,
  );
  // Server render: the markup a framework such as Next.js sends before the script runs.
  const { default: Proto } = (await import(pathToFileURL(join(dir, 'Proto.tsx')).href)) as { default: unknown };
  const React = requireViewer('react') as { createElement(type: unknown, props?: object, ...children: unknown[]): unknown };
  const server = requireViewer('react-dom/server') as { renderToString(el: unknown): string };
  const ssr = server.renderToString(React.createElement('div', { id: 'host', 'data-n': 0 }, React.createElement(Proto)));
  const vite = (await import(pathToFileURL(requireViewer.resolve('vite')).href)) as Vite;
  // development mode: StrictMode mounts twice, as while the user works.
  const out = (await vite.build({
    root: dir,
    configFile: false,
    logLevel: 'error',
    mode: 'development',
    define: { 'process.env.NODE_ENV': '"development"' },
    build: { write: false, minify: false, lib: { entry: join(dir, 'main.tsx'), formats: ['iife'], name: 'App' } },
  })) as { output: { code: string }[] }[];
  return { js: out[0]!.output[0]!.code, ssr };
}

describe.skipIf(!browserInstalled)('prototype export in the browser', { timeout: 30_000 }, () => {
  let browser: Browser;
  const bundles = new Map<string, ReturnType<typeof bundle>>();
  beforeAll(async () => {
    await start();
    browser = currentPage().context().browser()!;
  });
  afterAll(async () => {
    await stop();
    rmSync(WORK, { recursive: true, force: true });
  });

  async function open(html: string, width = 1280): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://proto.test/');
    await page.waitForTimeout(900);
    return { page, errors };
  }
  const exported = async (name: string, width?: number, appCss = 'body{margin:0}', hydrate = false) => {
    const r = exportPrototype({ name, html: read(name) });
    const { js, ssr } = await (bundles.get(name) ?? bundles.set(name, bundle(name, r.file.contents)).get(name)!);
    return { ...(await open(`<!doctype html><meta charset="utf-8"><style>${appCss}</style><div id="app">${hydrate ? ssr : ''}</div><script>${js.replace(/<\/script/g, '<\\/script')}</script>`, width)), result: r };
  };
  /** A Tailwind app: its built-in reset and its own base styles. */
  const TAILWIND = `${readFileSync(fileURLToPath(import.meta.resolve('tailwindcss/preflight.css')), 'utf8').replace(/--theme\([^;]*\)/g, 'inherit')}
body{font:18px/2 monospace;color:red;letter-spacing:1px} h1,p{margin:30px;color:lime}`;

  it.each([
    ['landing', 1280, undefined],
    ['landing', 390, undefined],
    ['landing', 1280, TAILWIND],
    ['dashboard', 1280, undefined],
    ['dashboard', 1280, TAILWIND],
  ] as const)('%s width %i: image matches the prototype', async (name, width, appCss) => {
    const [a, b] = await Promise.all([open(buildPrototypeDocument(read(name)), width), exported(name, width, appCss)]);
    expect(b.errors).toEqual([]);
    if (process.env.LAKAR_PROTO_OUT) {
      await a.page.screenshot({ path: join(process.env.LAKAR_PROTO_OUT, `${name}-${width}${appCss ? '-tw' : ''}-a.png`) });
      await b.page.screenshot({ path: join(process.env.LAKAR_PROTO_OUT, `${name}-${width}${appCss ? '-tw' : ''}-b.png`) });
    }
    const [ref, out] = await Promise.all([a, b].map(({ page }) => page.screenshot({ animations: 'disabled' })));
    const diff = await comparePngs(out!, ref!, 8, 0);
    expect(diff.ratio ?? diff.reason).toBeLessThan(0.001);
    expect(await b.page.evaluate(() => document.documentElement.scrollHeight)).toBe(await a.page.evaluate(() => document.documentElement.scrollHeight));
  });

  it.each(['landing', 'dashboard'])('%s: hydration from the server render without differences', async (name) => {
    const { page, errors } = await exported(name, 1280, undefined, true);
    expect(errors).toEqual([]);
    if (name === 'landing') expect(await page.locator('.card').count()).toBe(3);
  });

  it('landing: interaction works, survives a re-render, and stops when unmounted', async () => {
    const { page, errors } = await exported('landing');
    // StrictMode: the script runs once.
    expect(await page.locator('.card').count()).toBe(3);
    await page.getByRole('button', { name: 'Add' }).click();
    await page.getByRole('button', { name: 'Add more' }).click();
    await page.getByRole('button', { name: 'Opening hours?' }).click();
    await page.locator('.card').nth(1).click();
    expect(await page.locator('#out').textContent()).toBe('Espresso');
    await page.evaluate(() => (window as unknown as { tick(n: number): void }).tick(1));
    expect(await page.locator('#count').textContent()).toBe('2');
    expect(await page.locator('.q.open').count()).toBe(1);
    await page.getByRole('button', { name: 'Send' }).click();
    expect(await page.locator('#out').textContent()).toBe('a@b.test');
    // The theme on <html> moves to the component root and does not touch the app's page.
    const bg = () => page.evaluate(() => getComputedStyle(document.querySelector('#host > div')!).backgroundColor);
    expect(await bg()).toBe('rgb(11, 16, 32)');
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    expect(await bg()).toBe('rgb(255, 255, 255)');
    expect(await page.evaluate(() => [document.documentElement.dataset.theme, document.body.className, document.querySelector<HTMLElement>('#host > div')!.dataset.loaded])).toEqual([undefined, '', 'yes']);
    await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }));
    await page.waitForTimeout(100);
    expect(parseFloat(await page.locator('#progress').evaluate((e) => (e as HTMLElement).style.width))).toBeGreaterThan(10);

    const counts = () => page.evaluate(() => { const w = window as unknown as Record<string, number>; return [w.__ticks, w.__scrolls]; });
    await page.evaluate(() => (window as unknown as { show(v: boolean): void }).show(false));
    await page.waitForTimeout(100);
    const before = await counts();
    await page.evaluate(() => window.dispatchEvent(new Event('scroll')));
    await page.waitForTimeout(200);
    expect(await counts()).toEqual(before);
    await page.evaluate(() => (window as unknown as { show(v: boolean): void }).show(true));
    await page.waitForTimeout(200);
    expect(await page.locator('.card').count()).toBe(3);
    expect((await counts())[0]).toBeGreaterThan(before[0]!);
    expect(errors).toEqual([]);
  });
});

it('a file without a script passes strict TypeScript', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join((mkdirSync(WORK, { recursive: true }), WORK), 'types-'));
  const r = exportPrototype({ name: 'dashboard', html: read('dashboard') });
  expect(r.file.contents).not.toContain('@ts-nocheck');
  writeFileSync(join(dir, r.file.path), r.file.contents);
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const out = await promisify(execFile)(process.execPath, [tsc, '--noEmit', '--strict', '--jsx', 'react-jsx', '--module', 'esnext', '--moduleResolution', 'bundler', '--target', 'es2022', '--ignoreConfig', join(dir, r.file.path)]).catch((e: { stdout: string }) => ({ stdout: e.stdout }));
  rmSync(dir, { recursive: true, force: true });
  expect(out.stdout).toBe('');
});
