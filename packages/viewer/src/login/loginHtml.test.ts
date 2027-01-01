// Shell contract of the login bundle (AD-C10): the literal `<!--LAKAR_LOGIN_BOOTSTRAP-->` placeholder in `<head>`, no
// inline script (CSP `script-src 'self'`), and — if `dist-login/` is built — every asset under `/oauth/ui/`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const viewerDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLACEHOLDER = '<!--LAKAR_LOGIN_BOOTSTRAP-->';

const head = (html: string) => html.slice(html.indexOf('<head>'), html.indexOf('</head>'));
/** A `<script>` tag without `src` = inline script. */
const inlineScripts = (html: string) => [...html.matchAll(/<script\b([^>]*)>/g)].filter((m) => !/\bsrc=/.test(m[1]!));
const refs = (html: string) => [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);

describe('login.html (source)', () => {
  const html = readFileSync(join(viewerDir, 'login.html'), 'utf8');
  it('placeholder in <head>, no inline script, one module entry', () => {
    expect(head(html)).toContain(PLACEHOLDER);
    expect(html.split(PLACEHOLDER)).toHaveLength(2);
    expect(inlineScripts(html)).toEqual([]);
    expect(html).toContain('<script type="module" src="/src/login/main.tsx"></script>');
    for (const r of refs(html).filter((r) => !r.startsWith('/src/'))) expect(r.startsWith('/oauth/ui/'), r).toBe(true);
  });
});

const built = join(viewerDir, 'dist-login', 'index.html');
describe.skipIf(!existsSync(built))('dist-login/index.html (build output)', () => {
  it('placeholder in <head>, no inline script, assets under /oauth/ui/', () => {
    const html = readFileSync(built, 'utf8');
    expect(head(html)).toContain(PLACEHOLDER);
    expect(inlineScripts(html)).toEqual([]);
    const r = refs(html);
    expect(r.length).toBeGreaterThan(0);
    for (const ref of r) expect(ref.startsWith('/oauth/ui/'), ref).toBe(true);
    expect(existsSync(join(viewerDir, 'dist-login', 'login.html'))).toBe(false);
  });

  it('JS bundle without the daemon/SSE client; font CSS under /oauth/ui/assets/', () => {
    const assets = join(viewerDir, 'dist-login', 'assets');
    const files = readdirSync(assets);
    for (const f of files.filter((f) => f.endsWith('.js'))) {
      const js = readFileSync(join(assets, f), 'utf8');
      expect(js, f).not.toContain('/viewer/events');
      expect(js, f).not.toContain('x-lakar-origin');
    }
    expect(files.some((f) => f.endsWith('.woff2'))).toBe(true);
    for (const f of files.filter((f) => f.endsWith('.css'))) {
      const css = readFileSync(join(assets, f), 'utf8');
      for (const m of css.matchAll(/url\((['"]?)(\/[^)'"]+)\1\)/g)) expect(m[2]!.startsWith('/oauth/ui/'), m[2]).toBe(true);
    }
  });
});
