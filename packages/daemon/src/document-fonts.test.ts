// Document fonts (v26) end to end in lakard: the screenshot uses the file from the asset store, a missing file says so,
// and exported code comes with its font files. The test font's letters are exactly weight / 10 px wide at 100px.
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA_VERSION, type DocumentFonts, type LakarDocument } from '@lakar/schema';
import { buildServer, loadConfig, startDaemon, type RunningDaemon } from './index.js';
import { writeFontAsset } from './assets.js';
import { FontRegistry } from './fonts.js';
import { pubspecSnippet, woffToSfnt, writeFlutterBundle } from './flutter-bundle.js';
import { decodePng } from './png.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson } from '../../../tests/support/http.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const WEIGHT_FONT = new URL('../../render/test/fixtures/weight-font.woff2', import.meta.url);
const MISSING = 'f'.repeat(64);

let tmp: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'lakar-document-fonts-'));
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const textDoc = (family: string, fonts: DocumentFonts, weight = 400): LakarDocument =>
  ({
    schemaVersion: SCHEMA_VERSION,
    id: 'Doc00001',
    rev: 1,
    tokens: {},
    fonts,
    pages: [
      {
        id: 'Page0001',
        name: 'Page',
        children: [
          {
            type: 'board',
            id: 'Board001',
            name: 'Home',
            x: 0,
            y: 0,
            width: 400,
            height: 200,
            screen: 'landing',
            fills: [{ type: 'solid', color: '#FFFFFF' }],
            children: [{ type: 'text', id: 'Text0001', name: 'Title', content: 'aaa', family, weight, size: 100, color: '#000000', position: 'absolute', x: 0, y: 0 }],
          },
        ],
      },
    ],
  }) as unknown as LakarDocument;

const site = (assetId: string, weight: number | [number, number] = [200, 800]): DocumentFonts => ({ 'Site Sans': { license: 'check', source: 'example.com', faces: [{ assetId, format: 'woff2', weight, style: 'normal' }] } });

async function dataDirWith(docs: Record<string, LakarDocument>): Promise<string> {
  const dir = await mkdtemp(join(tmp, 'data-'));
  await mkdir(join(dir, 'docs'), { recursive: true });
  for (const [slug, doc] of Object.entries(docs)) await writeFile(join(dir, 'docs', `${slug}.lakar.json`), JSON.stringify(doc));
  return dir;
}

describe.skipIf(!chromiumInstalled(browsersPath))('screenshot with document fonts', () => {
  let d: RunningDaemon;
  beforeAll(async () => {
    const dir = await dataDirWith({});
    const { sha } = await writeFontAsset(dir, await readFile(WEIGHT_FONT));
    for (const [slug, doc] of Object.entries({ custom: textDoc('Site Sans', site(sha), 510), gone: textDoc('Site Sans', site(MISSING)) })) {
      await writeFile(join(dir, 'docs', `${slug}.lakar.json`), JSON.stringify(doc));
    }
    d = await startDaemon({ ...baseConfig, port: 0, dataDir: dir, browsersPath });
    await d.warmed;
  }, 60_000);
  afterAll(() => d?.close());

  const shot = async (slug: string) => {
    const s = (await postJson(d.url, '/sessions', {})).body.data.sessionId as string;
    const open = await postJson(d.url, '/docs/open', { slug }, s);
    expect(open.status, JSON.stringify(open.body.error)).toBe(200);
    return postJson(d.url, '/screenshot', { boardId: 'Board001' }, s);
  };

  it('draws the exact weight of a variable font', async () => {
    const r = await shot('custom');
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const img = decodePng(Buffer.from(r.body.data.png, 'base64'));
    const dark = (x: number, y: number) => img.pixels[(y * img.width + x) * img.channels]! < 128;
    // Three letters of 51 px: the third box starts at 102 and is 46 px wide (150 + 310 units).
    const row = Array.from({ length: img.width }, (_, x) => dark(x, 60)).lastIndexOf(true);
    expect(row).toBeGreaterThan(145);
    expect(row).toBeLessThan(151);
  });

  it('a font file that is gone: FONT_MISSING that names the font and what to do', async () => {
    const r = await shot('gone');
    expect(r.status).not.toBe(200);
    expect(r.body.error).toMatchObject({ code: 'FONT_MISSING', retryable: false, message: expect.stringContaining('The font file for "Site Sans" is missing') });
    expect(r.body.error!.hint).toContain('setFonts({"Site Sans": null})');
  });
});

describe('exported code with document fonts', () => {
  const noRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never;
  async function exportCode(doc: LakarDocument, dir: string, body: object) {
    await writeFile(join(dir, 'docs', 'site.lakar.json'), JSON.stringify(doc));
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: dir }, render: noRender });
    const post = (url: string, payload: object, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload, headers });
    const s = (await post('/sessions', {})).json().data.sessionId as string;
    await post('/docs/open', { slug: 'site' }, { 'x-lakar-session': s });
    const r = await post('/viewer/export-code', body, { 'x-lakar-session': s });
    await app.close();
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as { files: { path: string; contents: string }[]; warnings: { code: string; message: string }[]; bundle?: { dir: string; fonts: { family: string; path: string }[] } };
  }

  it('React: fonts.css and its files in the export folder, with a licence warning', async () => {
    const dir = await dataDirWith({});
    const bytes = await readFile(WEIGHT_FONT);
    const { sha } = await writeFontAsset(dir, bytes);
    const r = await exportCode(textDoc('Site Sans', site(sha)), dir, { target: 'react-css' });
    const css = r.files.find((f) => f.path === 'fonts.css')!.contents;
    const rel = /url\("\.\/(fonts\/[^"]+)"\)/.exec(css)![1]!;
    expect(r.bundle!.fonts).toEqual([{ family: 'Site Sans', weight: [200, 800], style: 'normal', path: join(r.bundle!.dir, rel) }]);
    expect(await readFile(r.bundle!.fonts[0]!.path)).toEqual(bytes);
    expect(r.warnings.map((w) => w.code)).toEqual(['font-license']);
  });

  it('React: a missing font file is a warning, not an error; without document fonts there is no bundle', async () => {
    const dir = await dataDirWith({});
    const r = await exportCode(textDoc('Site Sans', site(MISSING)), dir, { target: 'react-tailwind' });
    expect(r.bundle!.fonts).toEqual([]);
    expect(r.warnings.map((w) => w.code)).toEqual(['font-license', 'font-file-missing']);
    const plain = await exportCode(textDoc('Inter', {}), dir, { target: 'react-tailwind' });
    expect(plain.bundle).toBeUndefined();
    expect(plain.files.map((f) => f.path)).not.toContain('fonts.css');
  });

  it('Flutter: a font name cannot change pubspec.yaml, and a table that unpacks to more than it says is refused', () => {
    const font = (family: string) => pubspecSnippet([{ family, weight: 400, style: 'normal', path: '/x/a.ttf' }], undefined);
    expect(font('DM Sans')).toContain('- family: DM Sans\n');
    expect(font('Foo: Bar #1')).toContain('- family: "Foo: Bar #1"\n');
    expect(font('null')).toContain('- family: "null"\n');
    const packed = deflateSync(Buffer.alloc(1_000_000));
    const woff = Buffer.concat([Buffer.alloc(64), packed]);
    woff.write('wOFF', 0, 'latin1');
    woff.writeUInt16BE(1, 12);
    woff.write('glyf', 44, 'latin1');
    woff.writeUInt32BE(64, 48);
    woff.writeUInt32BE(packed.length, 52);
    woff.writeUInt32BE(packed.length + 1, 56);
    expect(() => woffToSfnt(woff)).toThrow();
    woff.writeUInt32BE(4_000_000_000, 56);
    expect(() => woffToSfnt(woff)).toThrow('too large');
  });

  it('Flutter: TTF and WOFF are bundled with the weight of the file, WOFF2 and missing files are reported', async () => {
    const dir = await dataDirWith({});
    const registry = FontRegistry.load();
    const inter = registry.entry('Inter')!;
    const woff = await readFile(join(inter.dir, `${inter.id}-latin-400-normal.woff`));
    const ttf = woffToSfnt(woff);
    const [w1, w2, t] = [await writeFontAsset(dir, woff), await writeFontAsset(dir, await readFile(WEIGHT_FONT)), await writeFontAsset(dir, ttf)];
    const face = (assetId: string, format: 'woff' | 'woff2' | 'truetype', weight: number | [number, number] = 400) => ({ license: 'check' as const, faces: [{ assetId, format, weight, style: 'normal' as const }] });
    const documentFonts: DocumentFonts = { Woffy: face(w1.sha, 'woff'), Two: face(w2.sha, 'woff2'), Plain: face(t.sha, 'truetype', [100, 900]), Lost: face(MISSING, 'truetype') };
    const ask = (family: string, weight: number) => ({ family, weight, style: 'normal' as const, text: 'Hi there' });
    const { bundle, warnings } = await writeFlutterBundle({ dataDir: dir, registry, slug: 's', id: 'Board001', rev: 1, fonts: [ask('Woffy', 400), ask('Woffy', 700), ask('Two', 400), ask('Plain', 510), ask('Lost', 400), ask('Inter', 400)], assets: [], documentFonts });
    expect(bundle.fonts.map((f) => [f.family, f.weight, f.path.split('/').pop()])).toEqual([
      ['Woffy', 400, `woffy-400-normal-${w1.sha.slice(0, 8)}.ttf`],
      ['Plain', 500, `plain-variable-100-900-normal-${t.sha.slice(0, 8)}.ttf`],
      ['Inter', 400, 'inter-400-normal.ttf'],
    ]);
    expect(await readFile(bundle.fonts[0]!.path)).toEqual(ttf);
    expect(warnings.map((w) => [w.code, /Two|Lost/.exec(w.message)?.[0]])).toEqual([['font-not-bundled', 'Two'], ['font-not-bundled', 'Lost']]);
  });
});
