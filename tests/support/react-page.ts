// Exported React files as an app would use them: Vite builds them (they have to be inside the repository to find React),
// the page is server-rendered, and the browser takes it over.
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Scanner } from '@tailwindcss/oxide';
import type { Page } from 'playwright-core';
import { compile } from 'tailwindcss';
import type { CodegenFile } from '../../packages/codegen/src/index.ts';
import { freshPage } from '../../packages/render/test/harness.ts';

export type OpenOptions = {
  /** Before the page gets its content. */
  prepare?: ((p: Page) => Promise<unknown>) | undefined;
  /** What the page shows; the exported component is `App`. */
  jsx?: string | undefined;
  /** Render the HTML first and hydrate it, as a server would. */
  server?: boolean | undefined;
  width?: number | undefined;
};

const TW_DIR = dirname(fileURLToPath(import.meta.resolve('tailwindcss/index.css')));

/** CSS of a Tailwind export: Tailwind with the exported theme, and the animation styles next to it. */
async function tailwindCss(files: readonly CodegenFile[]): Promise<string> {
  const text = (path: string) => files.find((f) => f.path === path)?.contents ?? '';
  const compiler = await compile('@import "tailwindcss";\n@import "./theme.css";\n', {
    base: TW_DIR,
    loadStylesheet: async (id) => (id === 'tailwindcss' ? { path: join(TW_DIR, 'index.css'), base: TW_DIR, content: await readFile(join(TW_DIR, 'index.css'), 'utf8') } : { path: id, base: TW_DIR, content: text(id.replace('./', '')) }),
  });
  const scanner = new Scanner({});
  const found = scanner.scanFiles(files.filter((f) => /\.[jt]sx$/.test(f.path)).map((f) => ({ content: f.contents, extension: 'tsx' })));
  return `${compiler.build(found)}\n${text('animations.css')}`;
}

/** Build the export in `dir` (removed by the caller) and open it. */
export async function openReact(files: readonly CodegenFile[], dir: string, o: OpenOptions = {}): Promise<Page> {
  for (const f of files) {
    mkdirSync(dirname(join(dir, f.path)), { recursive: true });
    writeFileSync(join(dir, f.path), f.contents);
  }
  const start = o.server
    ? `import { renderToString } from 'react-dom/server';\nimport { hydrateRoot } from 'react-dom/client';\nconst html = renderToString(page);\nObject.assign(globalThis, { serverHtml: html, hydrationErrors: [] });\nroot.innerHTML = html;\nhydrateRoot(root, page, { onRecoverableError: (e) => (globalThis as any).hydrationErrors.push(String(e)) });\n`
    : `import { createRoot } from 'react-dom/client';\ncreateRoot(root).render(page);\n`;
  writeFileSync(join(dir, 'main.tsx'), `import App from './${files[0]!.path.replace(/\.[jt]sx$/, '')}';\nimport './tokens.css';\nconst root = document.getElementById('root')!;\nconst page = <>${o.jsx ?? '<App />'}</>;\n${start}`);
  const viewer = createRequire(new URL('../../packages/viewer/package.json', import.meta.url));
  const { build } = (await import(pathToFileURL(join(dirname(viewer.resolve('vite/package.json')), 'dist/node/index.js')).href)) as { build: (o: unknown) => Promise<unknown> };
  const out = await build({
    root: dir,
    configFile: false,
    logLevel: 'error',
    oxc: { jsx: { runtime: 'automatic', development: false } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { write: false, minify: false, cssMinify: false, rollupOptions: { input: join(dir, 'main.tsx') } },
  });
  const chunks = (Array.isArray(out) ? out : [out]).flatMap((x) => (x as { output: { type: string; code?: string; source?: unknown; fileName: string }[] }).output);
  const js = chunks.filter((c) => c.type === 'chunk').map((c) => c.code).join('\n');
  const css = chunks.filter((c) => c.fileName.endsWith('.css')).map((c) => String(c.source)).join('\n');
  const tailwind = files.some((f) => f.path === 'theme.css') ? await tailwindCss(files) : '';
  const page = await freshPage();
  await page.setViewportSize({ width: o.width ?? 400, height: 600 });
  await o.prepare?.(page);
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0}</style><style>${css}</style><style>${tailwind}</style></head><body><div id="root"></div></body></html>`);
  await page.addScriptTag({ content: js, type: 'module' });
  await page.locator('#root > *').first().waitFor({ state: 'attached' });
  return page;
}
