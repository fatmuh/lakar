import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ChromiumRenderer, FontRegistry, IconCatalog, PACKAGE, PhotoService, RENDER_DIST_DIR, SafeNet, buildServer, loadConfig, startDaemon, type RunningDaemon } from './index.js';
import { API } from '@lakar/exec';
import { LakarError, SCHEMA_VERSION, findingLine } from '@lakar/schema';
import { countDarkPixels, decodePng, readPngSize } from './png.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson } from '../../../tests/support/http.ts';
import { testLog } from '../../../tests/support/log.ts';
import { startFakeProviders, type FakeProviders } from '../../../tests/support/photos.ts';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';

const TRACER = `const b=add(null,{type:'board',name:'Tracer',x:0,y:0,width:390,height:844,screen:'mobile'}); add(b,{type:'text',name:'Title',content:'Hello from Lakar',size:32})`;

// Tests never use a real Unsplash key: the default key file is redirected to a path that does not exist.
const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);
if (!browserInstalled) {
  console.warn(`[@lakar/daemon] SKIP Chromium tests: chromium-headless-shell is not installed at ${browsersPath}. Run: bash scripts/install-browser.sh`);
}

/** Synthetic sizes for the fake RenderPort (no Chromium): board sizes, no nodes. */
const fakeMeasure = async (doc: any, boardId: string) => {
  const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
  return { width: b.width, height: b.height, nodes: [], texts: [] };
};

type Res = { status: number; body: { ok: boolean; data?: any; error?: { code: string; message: string; hint: string; retryable: boolean; editId?: string } } };

let d: RunningDaemon;
let dataDir: string;
/** Local fake photo provider: the `photo` API example without network. */
let fakePhotos: FakeProviders;

/** Default history label for /execute in tests that do not test description (`description` key present → not filled in). */
const DESC = 'lakar daemon test step';
const withDesc = (path: string, body: unknown) =>
  path === '/execute' && body && typeof body === 'object' && 'code' in body && !('description' in body) ? { ...body, description: DESC } : body;

const call = (path: string, rawBody: unknown, session?: string): Promise<Res> => postJson(d.url, path, withDesc(path, rawBody), session);
const newSession = async () => (await call('/sessions', {})).body.data.sessionId as string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'lakar-daemon-test-'));
  fakePhotos = await startFakeProviders();
  const keyFile = join(dataDir, 'pexels-api-key');
  await writeFile(keyFile, 'TESTKEYdaemon0000000000\n');
  await chmod(keyFile, 0o600);
  // Fake Unsplash key (the `photo('unsplash:…')` examples in api.md/skill use the local fake provider, no network).
  const unsplashKeyFile = join(dataDir, 'unsplash-access-key');
  await writeFile(unsplashKeyFile, 'TESTKEYunsplash000000000\n');
  await chmod(unsplashKeyFile, 0o600);
  const photos = new PhotoService({ dataDir, keyFile, unsplashKeyFile, net: new SafeNet(fakePhotos.netOptions()) });
  d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath, pexelsKeyFile: keyFile, unsplashKeyFile }, { photos });
});
afterAll(async () => {
  await d?.close();
  await fakePhotos?.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe('@lakar/daemon', () => {
  it('exports the package name, binds only 127.0.0.1', () => {
    expect(PACKAGE).toBe('@lakar/daemon');
    expect(d.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const addr = d.app.server.address();
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1');
  });

  it('config: default port 7466, host default 127.0.0.1 (non-loopback only together with a token, AD-C3), invalid LAKAR_PORT rejected', () => {
    expect(loadConfig({}).port).toBe(7466);
    expect(loadConfig({ LAKAR_PORT: '0' }).port).toBe(0);
    expect(loadConfig({}).host).toBe('127.0.0.1');
    // Without LAKAR_WORKSPACE_TOKEN, LAKAR_HOST is still ignored (host locked, old behaviour); with a token it applies (AD-C3).
    expect(loadConfig({ LAKAR_HOST: '0.0.0.0' } as NodeJS.ProcessEnv).host).toBe('127.0.0.1');
    expect(loadConfig({ LAKAR_HOST: '0.0.0.0', LAKAR_WORKSPACE_TOKEN: 'x'.repeat(32) } as NodeJS.ProcessEnv).host).toBe('0.0.0.0');
    expect(() => loadConfig({ LAKAR_PORT: 'abc' })).toThrow(/LAKAR_PORT/);
  });

  it('import_scripts: auto by default, on/off from the environment, anything else refused', () => {
    expect(loadConfig({}).importScripts).toBeUndefined();
    expect(loadConfig({ LAKAR_IMPORT_SCRIPTS: 'on' } as NodeJS.ProcessEnv).importScripts).toBe('on');
    expect(loadConfig({ LAKAR_IMPORT_SCRIPTS: 'off' } as NodeJS.ProcessEnv).importScripts).toBe('off');
    expect(() => loadConfig({ LAKAR_IMPORT_SCRIPTS: 'yes' } as NodeJS.ProcessEnv)).toThrow(/LAKAR_IMPORT_SCRIPTS/);
  });

  it('render dist has no non-relative imports (loaded as is in Chromium)', async () => {
    const files = readdirSync(RENDER_DIST_DIR).filter((f) => f.endsWith('.js'));
    expect(files).toContain('index.js');
    for (const f of files) {
      const js = await readFile(join(RENDER_DIST_DIR, f), 'utf8');
      expect(js, f).not.toMatch(/from\s*['"]@/);
      expect(js, f).not.toMatch(/(?:from|import)\s*\(?\s*['"][^./'"][^'"]*['"]/);
    }
  });

  it('new open_doc → created, written, rev 0; reopening from a new session → created:false', async () => {
    const s = await newSession();
    const r = await call('/docs/open', { slug: 'tracer-a' }, s);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ slug: 'tracer-a', rev: 0, created: true });
    expect(r.body.data.docId).toMatch(/^[A-Za-z0-9]{8}$/);
    const onDisk = JSON.parse(await readFile(join(dataDir, 'docs', 'tracer-a.lakar.json'), 'utf8'));
    expect(onDisk.pages).toHaveLength(1);
    const r2 = await call('/docs/open', { slug: 'tracer-a' }, await newSession());
    expect(r2.body.data).toMatchObject({ docId: r.body.data.docId, rev: 0, created: false });
  });

  it('an existing document is read from its file; broken file → SCHEMA_INVALID', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'broken.lakar.json'), '{"schemaVersion":1,', 'utf8');
    const r = await call('/docs/open', { slug: 'broken' }, await newSession());
    expect(r.body.ok).toBe(false);
    expect(r.body.error!.code).toBe('SCHEMA_INVALID');
    await writeFile(join(dataDir, 'docs', 'broken2.lakar.json'), '{"schemaVersion":1}', 'utf8');
    expect((await call('/docs/open', { slug: 'broken2' }, await newSession())).body.error!.code).toBe('SCHEMA_INVALID');
  });

  it('newer schemaVersion file → VERSION_MISMATCH + update hint, not "broken"', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    await writeFile(join(dataDir, 'docs', 'masa-depan.lakar.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, id: 'Dddddddd', rev: 0, pages: [] }), 'utf8');
    const r = await call('/docs/open', { slug: 'masa-depan' }, await newSession());
    expect(r.body.ok).toBe(false);
    expect(r.body.error!.code).toBe('VERSION_MISMATCH');
    expect(r.body.error!.hint).toMatch(/update Lakar/);
    expect(r.body.error!.message).not.toMatch(/broken/);
  });

    it.each(['../x', 'A B', ''])('invalid slug %j → SCHEMA_INVALID + pattern hint', async (slug) => {
    const r = await call('/docs/open', { slug }, await newSession());
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'SCHEMA_INVALID', retryable: false });
    expect(r.body.error!.hint).toContain('^[a-z0-9][a-z0-9-]{0,63}$');
  });

  it('execute without open_doc → NO_ACTIVE_DOC', async () => {
    const r = await call('/execute', { code: TRACER }, await newSession());
    expect(r.body.error!.code).toBe('NO_ACTIVE_DOC');
    expect(r.body.error!.hint).toMatch(/open_doc/);
  });

  it('a plain NOT_FOUND on a slug containing "session" stays 404 (not a 401 session)', async () => {
    const s = await newSession();
    await call('/docs/open', { slug: 'practice-session' }, s);
    const r = await call('/screenshot', { boardId: 'ZZZZZZZZ' }, s);
    expect(r.status).toBe(404);
    expect(r.body.error!.code).toBe('NOT_FOUND');
    expect(r.body.error!.message).toContain('practice-session');
  });

  it('unknown session → 401 NOT_FOUND', async () => {
    const r = await call('/execute', { code: '1' }, 'does-not-exist');
    expect(r.status).toBe(401);
    expect(r.body.error!.code).toBe('NOT_FOUND');
  });

  describe('execute on a document', () => {
    let s: string;
    const file = () => join(dataDir, 'docs', 'exec-a.lakar.json');
    const hist = () => join(dataDir, 'docs', 'exec-a.history.jsonl');
    const snapshot = async () => ({ doc: await readFile(file(), 'utf8'), hist: existsSync(hist()) ? await readFile(hist(), 'utf8') : '' });

    beforeAll(async () => {
      s = await newSession();
      await call('/docs/open', { slug: 'exec-a' }, s);
    });

    it('success: rev +1, file written, one history line, 2 created entries', async () => {
      const r = await call('/execute', { code: TRACER, description: 'tracer board hello lakar' }, s);
      expect(r.status).toBe(200);
      expect(r.body.data.rev).toBe(1);
      expect(r.body.data.created).toEqual([
        { id: expect.stringMatching(/^[A-Za-z0-9]{8}$/), name: 'Tracer', path: ['Tracer'] },
        { id: expect.stringMatching(/^[A-Za-z0-9]{8}$/), name: 'Title', path: ['Tracer', 'Title'] },
      ]);
      const doc = JSON.parse(await readFile(file(), 'utf8'));
      expect(doc.rev).toBe(1);
      expect(doc.pages[0].children[0]).toMatchObject({ type: 'board', width: 390, height: 844 });
      const lines = (await readFile(hist(), 'utf8')).trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toMatchObject({ rev: 1, sessionId: s, description: 'tracer board hello lakar', opsSummary: 'add×2' });
      const files = readdirSync(join(dataDir, 'docs'));
      expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([]);
    });

    it('snippet without mutations → ok, rev unchanged, file and history unchanged', async () => {
      const before = await snapshot();
      const r = await call('/execute', { code: '1+1', description: 'read only without any mutation' }, s);
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      expect(r.body).toEqual({ ok: true, data: { docId: expect.stringMatching(/^[A-Za-z0-9]{8}$/), rev: 1, created: [], target: { slug: expect.any(String), name: expect.any(String), boardIds: expect.any(Array) }, value: 2 } });
      expect(await snapshot()).toEqual(before);
    });

    it('x/y on a flow node → SCHEMA_INVALID + hint, full rollback, file unchanged', async () => {
      const before = await snapshot();
      const r = await call('/execute', { code: `const b=add(null,{type:'board',name:'B2',x:500,y:0,width:100,height:100,screen:'app'}); add(b,{type:'text',name:'T',content:'a',size:12,x:10})` }, s);
      expect(r.body.error!.code).toBe('SCHEMA_INVALID');
      expect(r.body.error!.hint).toMatch(/x\/y is only for boards and absolute nodes/);
      expect(await snapshot()).toEqual(before);
    });

    it('uncaught error → EXEC_ERROR, rev unchanged, no history line', async () => {
      const before = await snapshot();
      const r = await call('/execute', { code: `add(null,{type:'board',name:'B3',x:0,y:0,width:10,height:10,screen:'app'}); throw new Error('x')` }, s);
      expect(r.body.error!.code).toBe('EXEC_ERROR');
      expect(r.body.error!.message).toContain('x');
      expect(await snapshot()).toEqual(before);
    });

    it('endless loop → EXEC_TIMEOUT, the daemon keeps serving', async () => {
      const before = await snapshot();
      const loop = call('/execute', { code: 'while(true){}' }, s);
      const other = call('/sessions', {});
      const [r, o] = await Promise.all([loop, other]);
      expect(r.body.error!.code).toBe('EXEC_TIMEOUT');
      expect(o.body.ok).toBe(true);
      expect(await snapshot()).toEqual(before);
      const after = await call('/docs/open', { slug: 'exec-a' }, await newSession());
      expect(after.body.data.rev).toBe(1);
    });

    it('screenshot of a missing board → NOT_FOUND', async () => {
      const r = await call('/screenshot', { boardId: 'ZZZZZZZZ' }, s);
      expect(r.body.error!.code).toBe('NOT_FOUND');
    });

    it.skipIf(!browserInstalled)('screenshot without id → first board, 390×844 PNG at scale 1 with text pixels', async () => {
      const r = await call('/screenshot', {}, s);
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      expect(r.body.data).toMatchObject({ width: 390, height: 844, mimeType: 'image/png' });
      const png = Buffer.from(r.body.data.png, 'base64');
      expect(readPngSize(png)).toEqual({ width: 390, height: 844 });
      const img = decodePng(png);
      // 32px text at the top left of the board, white background
      expect(countDarkPixels(img, 0, 0, 390, 60)).toBeGreaterThan(100);
      expect(countDarkPixels(img, 0, 200, 390, 844)).toBe(0);
      // a second call (any pool page) gives an identical PNG
      const r2 = await call('/screenshot', { boardId: r.body.data.boardId }, s);
      expect(r2.body.data.png).toBe(r.body.data.png);
    }, 60_000);
  });
});

describe('execute catalog v1', () => {
  let s: string;
  const file = () => join(dataDir, 'docs', 'catalog-v1.lakar.json');
  const hist = () => join(dataDir, 'docs', 'catalog-v1.history.jsonl');
  const snapshot = async () => ({ doc: await readFile(file(), 'utf8'), hist: existsSync(hist()) ? await readFile(hist(), 'utf8') : '' });
  const SEVEN = `
    const b = add(null, {type:'board', name:'Catalog', x:0, y:0, width:400, height:300, screen:'app', expectedSize:{width:400,height:300}, fills:[{type:'solid', color:'#F7F5F0'}]});
    const f = add(b, {type:'frame', name:'Content', layout:'column', gap:8, padding:[16,24], width:'fill', height:'hug', radius:8,
      fills:[{type:'linear', angle:90, stops:[{offset:0,color:'#FFFFFF'},{offset:1,color:'#EEEEEEFF'}]}],
      stroke:{color:'#E5E5E5', width:1, align:'inside'}, shadows:[{x:0,y:2,blur:4,color:'#0000001A'}]});
    add(f, {type:'text', name:'Title', content:'Hello', size:24, weight:600, family:'Inter', lineHeight:32, color:'#1A1A1A'});
    add(f, {type:'rect', name:'Line', width:100, height:1, fills:[{type:'solid', color:'#E5E5E5'}]});
    add(f, {type:'ellipse', name:'Dot', width:12, height:12, inner:0.5, sweepDeg:270});
    add(f, {type:'path', name:'Arrow', d:'M0 0L10 10', viewBox:[0,0,10,10], width:10, height:10});
    add(b, {type:'icon', name:'Icon / lucide / arrow-right', icon:'arrow-right', lib:'lucide', size:20, color:'#111111', position:'absolute', x:360, y:16});
  `;

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug: 'catalog-v1' }, s);
  });

  it('snippet with all seven types → ok, 7 created entries, file saved', async () => {
    const r = await call('/execute', { code: SEVEN, description: 'catalog of seven types' }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.data.created).toHaveLength(7);
    expect(r.body.data.created.map((c: { path: string[] }) => c.path)).toEqual([
      ['Catalog'],
      ['Catalog', 'Content'],
      ['Catalog', 'Content', 'Title'],
      ['Catalog', 'Content', 'Line'],
      ['Catalog', 'Content', 'Dot'],
      ['Catalog', 'Content', 'Arrow'],
      ['Catalog', 'Icon / lucide / arrow-right'],
    ]);
    const doc = JSON.parse(await readFile(file(), 'utf8'));
    expect(doc.rev).toBe(1);
    const board = doc.pages[0].children[0];
    expect(board.children.map((c: { type: string }) => c.type)).toEqual(['frame', 'icon']);
    expect(board.children[0].children.map((c: { type: string }) => c.type)).toEqual(['text', 'rect', 'ellipse', 'path']);
  });

  it.each([
    ['non-hex color', `const b=add(null,{type:'board',name:'X',x:0,y:0,width:10,height:10,screen:'app'}); add(b,{type:'rect',name:'R',fills:[{type:'solid',color:'rgba(0,0,0,1)'}]})`, /write colors as hex/],
    ['x/y on a flow node', `const b=add(null,{type:'board',name:'X',x:0,y:0,width:10,height:10,screen:'app'}); add(b,{type:'rect',name:'R',x:4})`, /x\/y is only for boards and absolute nodes/],
    ['unknown type', `const b=add(null,{type:'board',name:'X',x:0,y:0,width:10,height:10,screen:'app'}); add(b,{type:'image',name:'I'})`, /catalog/],
  ])('%s → HTTP 400 SCHEMA_INVALID, rev unchanged', async (_l, code, hint) => {
    const before = await snapshot();
    const r = await call('/execute', { code }, s);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
    expect(r.body.error!.hint).toMatch(hint);
    expect(await snapshot()).toEqual(before);
  });

  it('unknown token ref → TOKEN_UNKNOWN, rev unchanged', async () => {
    const before = await snapshot();
    const r = await call('/execute', { code: `const b=add(null,{type:'board',name:'X',x:0,y:0,width:10,height:10,screen:'app'}); add(b,{type:'text',name:'T',content:'a',size:12,color:{$token:'colors.text-primary'}})` }, s);
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ ok: false, error: { code: 'TOKEN_UNKNOWN' } });
    expect(r.body.error!.message).toContain('colors.text-primary');
    expect(await snapshot()).toEqual(before);
    expect((await call('/docs/open', { slug: 'catalog-v1' }, await newSession())).body.data.rev).toBe(1);
  });

  it.skipIf(!browserInstalled)('catalog board screenshot: 400×300 PNG, background from the board fills', async () => {
    const r = await call('/screenshot', {}, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const img = decodePng(Buffer.from(r.body.data.png, 'base64'));
    expect(img.width).toBe(400);
    expect(img.height).toBe(300);
    // bottom-right pixel = the board's solid fill #F7F5F0
    const at = (299 * img.width + 399) * img.channels;
    expect([...img.pixels.subarray(at, at + 3)]).toEqual([0xf7, 0xf5, 0xf0]);
  }, 60_000);
});

describe('execute AD-7: description, editId, keep, value/logs', () => {
  let s: string;
  const slug = 'ad7-exec';
  const file = () => join(dataDir, 'docs', `${slug}.lakar.json`);
  const hist = () => join(dataDir, 'docs', `${slug}.history.jsonl`);
  const snapshot = async () => ({ doc: await readFile(file(), 'utf8'), hist: existsSync(hist()) ? await readFile(hist(), 'utf8') : '' });
  const BOARD = `add(null,{type:'board',name:'Hero',x:0,y:0,width:390,height:844,screen:'mobile'})`;

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug }, s);
  });

  it.each([
    ['no description', { code: BOARD, description: undefined }],
    ['2 words', { code: BOARD, description: 'two words' }],
    ['9 words', { code: BOARD, description: 'one two three four five six seven eight nine' }],
  ])('%s → SCHEMA_INVALID + label example + editId; resending {editId, description} without code → runs', async (_l, body) => {
    const before = await snapshot();
    const r = await call('/execute', body, s);
    expect(r.status).toBe(400);
    expect(r.body.error!.code).toBe('SCHEMA_INVALID');
    expect(r.body.error!.message).toMatch(/description/);
    expect(r.body.error!.hint).toMatch(/e\.g\. description: /);
    expect(r.body.error!.editId).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(await snapshot()).toEqual(before);
    const again = await call('/execute', { editId: r.body.error!.editId, description: 'hero board from the editId' }, s);
    expect(again.status, JSON.stringify(again.body.error)).toBe(200);
    expect(again.body.data.created.map((c: { name: string }) => c.name)).toEqual(['Hero']);
    const last = JSON.parse((await readFile(hist(), 'utf8')).trim().split('\n').at(-1)!);
    expect(last).toMatchObject({ description: 'hero board from the editId', rev: again.body.data.rev });
  });

  it('3–8 word description → runs; value and logs are returned', async () => {
    const r = await call('/execute', { code: `console.log('hello', {a: 1}); find({name:'Hero'}).length`, description: 'count the existing hero boards' }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data).toMatchObject({ value: 3, logs: 'hello {"a":1}' });
    expect(r.body.data).not.toHaveProperty('valueTruncated');
    const u = await call('/execute', { code: 'let x = 1', description: 'no final value at all' }, s);
    expect(u.body.data).not.toHaveProperty('value');
    expect(u.body.data).not.toHaveProperty('logs');
  });

  it('failing snippet → editId + edits hint; fixing via edits commits; description is inherited', async () => {
    const before = await snapshot();
    const code = `const b = ${BOARD};\nconst t = add(b, {type:'text', name:'Title', content:'Hello', size:'big'});`;
    const r = await call('/execute', { code, description: 'hero title through a fix' }, s);
    expect(r.body.error!.code).toBe('SCHEMA_INVALID');
    expect(r.body.error!.message).toMatch(/^line 2:/);
    expect(r.body.error!.hint).toMatch(/execute\(\{editId:'[A-Za-z0-9]{8}', edits:\[\{find:/);
    const editId = r.body.error!.editId!;
    expect(await snapshot()).toEqual(before);

    // find matches 0 / >1 times → SCHEMA_INVALID names the index; the old editId stays valid
    const none = await call('/execute', { editId, edits: [{ find: "size:'big'", replace: 'size:32' }, { find: 'not-there', replace: '' }] }, s);
    expect(none.body.error!.code).toBe('SCHEMA_INVALID');
    expect(none.body.error!.message).toMatch(/edits\[1\]\.find was not found/);
    const many = await call('/execute', { editId, edits: [{ find: 'add(', replace: 'add (' }] }, s);
    expect(many.body.error!.message).toMatch(/edits\[0\]\.find occurs 2 times/);
    expect(many.body.error!.hint).toMatch(/extend find/);
    const overlap = await call('/execute', { editId, edits: [{ find: "size:'big'", replace: "size:'aaa'" }, { find: 'aa', replace: 'a' }] }, s);
    expect(overlap.body.error!.message).toMatch(/edits\[1\]\.find occurs 2 times/);

    // fails again → new editId, the old one stays valid
    const again = await call('/execute', { editId, edits: [{ find: "size:'big'", replace: "size:'giant'" }] }, s);
    expect(again.body.error!.code).toBe('SCHEMA_INVALID');
    expect(again.body.error!.editId).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(again.body.error!.editId).not.toBe(editId);

    const fixed = await call('/execute', { editId, edits: [{ find: "size:'big'", replace: 'size:32' }] }, s);
    expect(fixed.status, JSON.stringify(fixed.body.error)).toBe(200);
    expect(fixed.body.data.created.map((c: { path: string[] }) => c.path)).toEqual([['Hero'], ['Hero', 'Title']]);
    const last = JSON.parse((await readFile(hist(), 'utf8')).trim().split('\n').at(-1)!);
    expect(last.description).toBe('hero title through a fix');
  });

  it('EXEC_ERROR and EXEC_TIMEOUT also give an editId; empty edits = run again', async () => {
    const e = await call('/execute', { code: `throw new Error('on purpose')`, description: 'throw an error for testing' }, s);
    expect(e.body.error!.code).toBe('EXEC_ERROR');
    expect(e.body.error!.editId).toBeDefined();
    const t = await call('/execute', { code: 'while(true){}', description: 'endless loop for testing' }, s);
    expect(t.body.error!.code).toBe('EXEC_TIMEOUT');
    expect(t.body.error!.editId).toBeDefined();
    const rerun = await call('/execute', { editId: e.body.error!.editId }, s);
    expect(rerun.body.error!.code).toBe('EXEC_ERROR');
  });

  it('unknown editId / other session → NOT_FOUND + send-full-code hint; code+editId / edits without editId / unknown key → SCHEMA_INVALID', async () => {
    const e = await call('/execute', { code: 'throw 1', description: 'fails in the first session' }, s);
    const other = await newSession();
    await call('/docs/open', { slug }, other);
    const r = await call('/execute', { editId: e.body.error!.editId }, other);
    expect(r.status).toBe(404);
    expect(r.body.error!.code).toBe('NOT_FOUND');
    expect(r.body.error!.hint).toMatch(/code/);
    expect((await call('/execute', { editId: 'ZZZZZZZZ' }, s)).body.error!.code).toBe('NOT_FOUND');
    const both = await call('/execute', { code: '1', editId: e.body.error!.editId, description: 'two two two' }, s);
    expect(both.body.error!.code).toBe('SCHEMA_INVALID');
    expect(both.body.error!.editId).toBeUndefined();
    expect((await call('/execute', { code: '1', edits: [], description: 'just three words' }, s)).body.error!.code).toBe('SCHEMA_INVALID');
    expect((await call('/execute', { code: '1', description: 'just three words', extra: 1 }, s)).body.error!.code).toBe('SCHEMA_INVALID');
  });

  it('keep survives between calls in the same session; another session gets {}; a failed call does not change keep', async () => {
    const r1 = await call('/execute', { code: `keep.hero = ${BOARD}; keep.n = 1`, description: 'store the hero in keep' }, s);
    expect(r1.status, JSON.stringify(r1.body.error)).toBe(200);
    const heroId = r1.body.data.created[0].id;
    const fail = await call('/execute', { code: `keep.n = 99; keep.hero = null; throw new Error('abort')`, description: 'change keep then fail' }, s);
    expect(fail.body.error!.code).toBe('EXEC_ERROR');
    const bigKeep = await call('/execute', { code: `keep.x = 'a'.repeat(70000)`, description: 'oversized keep is rejected' }, s);
    expect(bigKeep.body.error!.code).toBe('SCHEMA_INVALID');
    const r2 = await call('/execute', { code: `[keep.n, get(keep.hero).name, get(keep.hero).id]`, description: 'read the hero from keep' }, s);
    expect(r2.body.data.value).toEqual([1, 'Hero', heroId]);
    const other = await newSession();
    await call('/docs/open', { slug }, other);
    expect((await call('/execute', { code: 'keep', description: 'other session keep is empty' }, other)).body.data.value).toEqual({});
  });

  it('endless loop: other requests are answered afterwards, the document lock is released, the next execute succeeds', async () => {
    const loop = call('/execute', { code: 'while(true){}', description: 'endless loop for testing' }, s);
    const other = call('/sessions', {});
    const next = call('/execute', { code: '1+1', description: 'execute after the loop ends' }, s);
    const [r, o, n] = await Promise.all([loop, other, next]);
    expect(r.body.error!.code).toBe('EXEC_TIMEOUT');
    expect(o.body.ok).toBe(true);
    expect(n.body).toMatchObject({ ok: true, data: { value: 2 } });
  });
});

describe('execute dryRun (story 9.5): preview without commit', () => {
  let s: string;
  const slug = 'dry-run-doc';
  const file = () => join(dataDir, 'docs', `${slug}.lakar.json`);
  const hist = () => join(dataDir, 'docs', `${slug}.history.jsonl`);
  const snapshot = async () => ({ doc: await readFile(file(), 'utf8'), hist: existsSync(hist()) ? await readFile(hist(), 'utf8') : '' });

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug }, s);
    const r = await call('/execute', {
      code: `const b=add(null,{type:'board',name:'Base',x:0,y:0,width:390,height:844,screen:'mobile'}); add(b,{type:'text',name:'One',content:'one',size:16}); add(b,{type:'text',name:'Two',content:'two',size:16})`,
      description: 'base board for dry run',
    }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
  });

  it('ops on a copy: changes added/updated/deleted per board, check present, rev+file+history byte-identical', async () => {
    const before = await snapshot();
    const diffBefore = (await call('/viewer/visual-diff', {}, s)).body.data;
    const docBefore = JSON.parse(before.doc) as { rev: number; pages: { id: string; children: { id: string; children: { id: string }[] }[] }[] };
    const pageId = docBefore.pages[0]!.id;
    const boardId = docBefore.pages[0]!.children[0]!.id;
    const [t1 = '', t2 = ''] = docBefore.pages[0]!.children[0]!.children.map((c) => c.id);
    const code = `update('${t1}',{content:'new'}); add('${boardId}',{type:'rect',name:'New',width:10,height:10}); remove('${t2}')`;
    const r = await call('/execute', { code, description: 'preview three kinds of change', dryRun: true }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const d = r.body.data;
    expect(d.dryRun).toBe(true);
    expect(d.rev).toBe(docBefore.rev);
    // Text updated, rect added, text removed; the board itself is updated because its children changed.
    expect(d.changes.counts).toEqual({ added: 1, updated: 2, deleted: 1, moved: 0 });
    expect(d.changes.added[0]).toMatchObject({ type: 'rect', name: 'New', pageId, boardId });
    const upd = Object.fromEntries(d.changes.updated.map((u: { id: string; props: string[] }) => [u.id, u.props]));
    expect(upd[t1]).toEqual(['content']);
    expect(upd[boardId]).toEqual(['children']);
    expect(d.changes.deleted[0]).toMatchObject({ id: t2, type: 'text', pageId, boardId });
    // Check is computed on the copy, like a real commit.
    expect(d.check.boards).toEqual([boardId]);
    expect(d.check.summary).toBeDefined();
    // Disk is byte-identical: no new rev/history/snapshot.
    expect(await snapshot()).toEqual(before);
    // In-memory traces: the docs map does not leak (New does not exist), the visual_diff base does not move.
    const find = await call('/execute', { code: `find({name:'New'}).length`, description: 'look for the previewed node' }, s);
    expect(find.body.data.value).toBe(0);
    expect((await call('/viewer/visual-diff', {}, s)).body.data).toEqual(diffBefore);
  });

  it('move on a copy: the node shows up in moved (not added/deleted), the parent gets updated children', async () => {
    const before = await snapshot();
    const doc = JSON.parse(before.doc) as { pages: { children: { id: string; children: { id: string }[] }[] }[] };
    const boardId = doc.pages[0]!.children[0]!.id;
    const t2 = doc.pages[0]!.children[0]!.children[1]!.id;
    const r = await call('/execute', { code: `move('${t2}','${boardId}',0)`, description: 'preview moving node order', dryRun: true }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.changes.moved.map((m: { id: string }) => m.id)).toContain(t2);
    expect(r.body.data.changes.counts.moved).toBe(2);
    expect(r.body.data.changes.deleted).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });

  it('setTokens on a copy: no node changes, other flags tokens', async () => {
    const before = await snapshot();
    const r = await call('/execute', { code: `setTokens({'colors.brand':'#FF0000'})`, description: 'preview setting a color token', dryRun: true }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.changes.counts).toEqual({ added: 0, updated: 0, deleted: 0, moved: 0 });
    expect(r.body.data.changes.other).toContain('tokens');
    // The token is not actually saved (file byte-identical).
    expect(await snapshot()).toEqual(before);
  });

  it('read-only snippet: empty changes, no check, no rev', async () => {
    const before = await snapshot();
    const r = await call('/execute', { code: `find({name:'Base'}).length`, description: 'count the boards only', dryRun: true }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.dryRun).toBe(true);
    expect(r.body.data.changes.counts).toEqual({ added: 0, updated: 0, deleted: 0, moved: 0 });
    expect(r.body.data).not.toHaveProperty('check');
    expect(r.body.data.value).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it('failing snippet → error + editId; fixing via editId is still a dry run with no trace', async () => {
    const before = await snapshot();
    const fail = await call('/execute', { code: `update('ZZzzzz99',{content:'x'})`, description: 'fails to get an editId', dryRun: true }, s);
    expect(fail.status).toBe(404);
    expect(fail.body.error!.editId).toMatch(/^[A-Za-z0-9]{8}$/);
    const docNow = JSON.parse((await snapshot()).doc) as { pages: { children: { children: { id: string }[] }[] }[] };
    const t1 = docNow.pages[0]!.children[0]!.children[0]!.id;
    const ok = await call('/execute', { editId: fail.body.error!.editId, edits: [{ find: 'ZZzzzz99', replace: t1 }], dryRun: true }, s);
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect(ok.body.data.dryRun).toBe(true);
    expect(ok.body.data.changes.updated.map((u: { id: string }) => u.id)).toContain(t1);
    expect(await snapshot()).toEqual(before);
  });

  it('dry run does not write keep: variables from the preview do not live into the next execute', async () => {
    const r = await call('/execute', { code: `keep.dry = 42`, description: 'fill keep through a dry run', dryRun: true }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const after = await call('/execute', { code: `typeof keep.dry`, description: 'check keep after the dry run' }, s);
    expect(after.body.data.value).toBe('undefined');
  });
});

describe('icons (AD-9): canonical, ICON_UNKNOWN, /icons/search, render', () => {
  let s: string;
  const slug = 'icon-a';
  const file = () => join(dataDir, 'docs', `${slug}.lakar.json`);
  const BOARD = `add(null,{type:'board',name:'Icon',x:0,y:0,width:200,height:120,screen:'app',fills:[{type:'solid',color:'#FFFFFF'}]})`;
  /** Suggestions from the ICON_UNKNOWN message (`…; suggestions: a, b, c`). */
  const suggestionsOf = (message: string) => /suggestions: ([a-z0-9_, -]+)/.exec(message)![1]!.split(', ');

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug }, s);
  });

  it.skipIf(!browserInstalled)('execute icon:home → get returns house + version + default name; screenshot contains colored icon pixels', async () => {
    const r = await call(
      '/execute',
      { code: `const b = ${BOARD};\nconst i = add(b, {type:'icon', lib:'lucide', icon:'home', size:48, color:'#E53935', strokeWidth:2.5, position:'absolute', x:76, y:36});\nget(i)` },
      s,
    );
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.value).toMatchObject({ type: 'icon', lib: 'lucide', icon: 'house', version: '1.74.0', name: 'Icon / lucide / house' });
    const shot = await call('/screenshot', {}, s);
    expect(shot.status, JSON.stringify(shot.body.error)).toBe(200);
    const img = decodePng(Buffer.from(shot.body.data.png, 'base64'));
    let red = 0;
    let redOutside = 0;
    for (let y = 0; y < img.height; y++) {
      for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * img.channels;
        const [pr, pg, pb] = [img.pixels[i]!, img.pixels[i + 1]!, img.pixels[i + 2]!];
        if (pr > 180 && pg < 110 && pb < 110) {
          if (x >= 74 && x < 126 && y >= 34 && y < 86) red++;
          else redOutside++;
        }
      }
    }
    expect(red).toBeGreaterThan(150);
    expect(redOutside).toBe(0);
  }, 60_000);

  it.each(['hoem', 'not-there'])('icon:%s → 422 ICON_UNKNOWN, exactly 3 suggestions, editId, rev unchanged', async (icon) => {
    const before = await readFile(file(), 'utf8');
    const r = await call('/execute', { code: `const b = ${BOARD};\nadd(b, {type:'icon', lib:'lucide', icon:'${icon}', size:24});` }, s);
    expect(r.status).toBe(422);
    expect(r.body.error!.code).toBe('ICON_UNKNOWN');
    expect(r.body.error!.message).toMatch(/^line 2:/);
    const sug = suggestionsOf(r.body.error!.message);
    expect(sug).toHaveLength(3);
    expect(new Set(sug).size).toBe(3);
    if (icon === 'hoem') expect(sug).toContain('house');
    expect(r.body.error!.hint).toMatch(/icon_search/);
    expect(r.body.error!.editId).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(await readFile(file(), 'utf8')).toBe(before);
  });

  it('wrong library → lib hint; unknown version → SCHEMA_INVALID', async () => {
    const r = await call('/execute', { code: `const b = ${BOARD}; add(b, {type:'icon', lib:'lucide', icon:'github', size:24});` }, s);
    expect(r.body.error!.code).toBe('ICON_UNKNOWN');
    expect(r.body.error!.hint).toContain("lib:'simple-icons'");
    const v = await call('/execute', { code: `const b = ${BOARD}; add(b, {type:'icon', lib:'lucide', icon:'house', version:'0.1.0', size:24});` }, s);
    expect(v.body.error!.code).toBe('SCHEMA_INVALID');
  });

  it('POST /icons/search: first dumbbell hit is lucide/dumbbell; invalid input → 400; no session → 401', async () => {
    const r = await call('/icons/search', { query: 'dumbbell' }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.query).toBe('dumbbell');
    expect(r.body.data.results[0]).toMatchObject({ lib: 'lucide', icon: 'dumbbell' });
    const gh = await call('/icons/search', { query: 'github', lib: 'simple-icons', limit: 2 }, s);
    expect(gh.body.data.results).toHaveLength(2);
    expect(gh.body.data.results[0]).toMatchObject({ lib: 'simple-icons', icon: 'github' });
    // works without an active document too
    expect((await call('/icons/search', { query: 'gym' }, await newSession())).body.data.results.map((m: { icon: string }) => m.icon)).toContain('dumbbell');
    for (const bad of [{}, { query: '' }, { query: 'x', limit: 0 }, { query: 'x', limit: 51 }, { query: 'x', lib: 'feather' }, { query: 'x', extra: 1 }]) {
      const e = await call('/icons/search', bad, s);
      expect(e.status, JSON.stringify(bad)).toBe(400);
      expect(e.body.error!.code).toBe('SCHEMA_INVALID');
    }
    expect((await call('/icons/search', { query: 'x' })).status).toBe(401);
  });

  it.each(Object.entries(API))('API example %s succeeds with the real catalog', async (name, fn) => {
    const sid = await newSession();
    await call('/docs/open', { slug: `example-${name.toLowerCase()}` }, sid);
    const r = await call('/execute', { code: fn.example }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
  });

  it('screenshot of an old document with an unknown icon → 422 ICON_UNKNOWN + 3 suggestions before rendering; after fixing → 200', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-icon-old-'));
    const seen: unknown[] = [];
    const capture = { screenshot: async (doc: unknown) => (seen.push(doc), new Uint8Array([1])), measure: fakeMeasure };
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: tmp }, render: capture });
    try {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(tmp, 'docs'), { recursive: true });
      const stored = {
        schemaVersion: SCHEMA_VERSION,
        id: 'Dddddddd',
        rev: 1,
        pages: [
          {
            id: 'Pppppppp',
            name: 'Page 1',
            children: [
              {
                type: 'board', name: 'B', x: 0, y: 0, width: 100, height: 100, screen: 'app', id: 'Bbbbbbbb',
                children: [{ type: 'icon', name: 'Icon', id: 'Iiiiiiii', lib: 'lucide', icon: 'hoem', size: 24 }],
              },
            ],
          },
        ],
      };
      await writeFile(join(tmp, 'docs', 'old.lakar.json'), JSON.stringify(stored), 'utf8');
      const post = (url: string, payload: unknown, session?: string) =>
        app.inject({ method: 'POST', url, payload: payload as object, headers: session ? { 'x-lakar-session': session } : {} });
      const sid = (await post('/sessions', {})).json().data.sessionId as string;
      expect((await post('/docs/open', { slug: 'old' }, sid)).json().ok).toBe(true);
      const r = await post('/screenshot', {}, sid);
      expect(r.statusCode).toBe(422);
      expect(r.json().error.code).toBe('ICON_UNKNOWN');
      expect(suggestionsOf(r.json().error.message)).toHaveLength(3);
      expect(seen).toHaveLength(0);
      const fix = await post('/execute', { code: `update('Iiiiiiii', {icon:'home'})`, description: 'fix the old icon name' }, sid);
      expect(fix.statusCode, fix.body).toBe(200);
      const ok = await post('/screenshot', {}, sid);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(seen).toHaveLength(1);
      expect((seen[0] as typeof stored).pages[0]!.children[0]!.children[0]).toMatchObject({ icon: 'house', version: '1.74.0', name: 'Icon' });
    } finally {
      await app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!browserInstalled)('check G0 (AD-8): execute + /layout-check', () => {
  let s: string;
  const slug = 'check-g0';
  const file = () => join(dataDir, 'docs', `${slug}.lakar.json`);
  const FIXTURE = `
    const b = add(null, {type:'board', name:'Home · mobile', x:0, y:0, width:390, height:800, screen:'mobile'});
    add(b, {type:'text', name:'Greeting', content:'Hello 👋', size:16, lineHeight:24});
    add(b, {type:'text', name:'Rating', content:'★★★★★', size:16, lineHeight:24});
    add(b, {type:'text', name:'Caption', content:'Small note', size:11});
    add(b, {type:'text', name:'Copyright', content:'© 2026 Coffee', size:12, lineHeight:16});
    const k = add(b, {type:'frame', name:'Card', width:200, height:40, clip:true});
    add(k, {type:'rect', name:'Wide', width:260, height:20, fills:[{type:'solid', color:'#DDDDDD'}]});
    const c = add(b, {type:'frame', name:'Content', layout:'column', width:390});
    add(c, {type:'rect', name:'Fill', width:390, height:640, fills:[{type:'solid', color:'#F0F0F0'}]});
    add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:0, y:736, width:390, height:64, fills:[{type:'solid', color:'#FFFFFF'}]});
    b`;
  const SIX = ['LC-01a', 'LC-01b', 'LC-05', 'LC-02a', 'LC-20', 'LC-12'];

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug }, s);
  });

  it('six-rule fixture: commit (rev +1) with exactly 6 findings, gate 5, © is not a finding; /layout-check matches', async () => {
    const r = await call('/execute', { code: FIXTURE, description: 'six-rule fixture check' }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.rev).toBe(1);
    const boardId = r.body.data.value as string;
    const byName = Object.fromEntries(r.body.data.created.map((c: { id: string; name: string }) => [c.name, c.id]));
    const { check } = r.body.data;
    expect(check.boards).toEqual([boardId]);
    expect(check.findings.map((f: { rule: string }) => f.rule)).toEqual(SIX);
    expect(check.findings.map((f: { nodeName: string }) => f.nodeName)).toEqual(['Greeting', 'Rating', 'Caption', 'Wide', 'Content', 'Home · mobile']);
    expect(check.summary).toEqual({ error: 5, warning: 1, gate: 5, info: 0 });
    expect(check.findings.some((f: { nodeId: string }) => f.nodeId === byName['Copyright'])).toBe(false);
    expect(check.findings[0]).toMatchObject({ level: 'error', rule: 'LC-01a', nodeId: byName.Greeting, detail: 'emoji "👋" U+1F44B in "Hello 👋"' });
    expect(check.findings[3].detail).toMatch(/^sticks out of clip Card/);
    expect(check.findings[5]).toMatchObject({ level: 'warning', detail: 'size 390×800', expected: 'width 390, height ≥ 844 (longer content: one long board)' });
    // bounds: board + new nodes, rounded, relative to the board
    expect(r.body.data.bounds[boardId]).toEqual([0, 0, 390, 800]);
    expect(r.body.data.bounds[byName['Overlay / Tab bar']]).toEqual([0, 736, 390, 64]);
    expect(Object.keys(r.body.data.bounds).sort()).toEqual(r.body.data.created.map((c: { id: string }) => c.id).sort());
    expect(r.body.data).not.toHaveProperty('boundsTruncated');
    expect(JSON.parse(await readFile(file(), 'utf8')).rev).toBe(1);

    const lc = await call('/layout-check', {}, s);
    expect(lc.status, JSON.stringify(lc.body.error)).toBe(200);
    // layout_check = execute findings + info (LC-22: the board contains `Overlay /`), ordered after warnings.
    const lcSummary = { error: 5, warning: 1, gate: 5, info: 1 };
    expect(lc.body.data).toMatchObject({ docId: r.body.data.docId, rev: 1, boards: [{ id: boardId, name: 'Home · mobile', summary: lcSummary }], summary: lcSummary });
    expect(lc.body.data.findings.slice(0, 6)).toEqual(check.findings);
    expect(lc.body.data.findings.slice(6)).toMatchObject([{ level: 'info', rule: 'LC-22', nodeId: boardId, detail: 'Crop 0, Overlay 1, Scroll 0, Ekstra 0' }]);
    const one = await call('/layout-check', { boardId }, s);
    expect(one.body.data.findings).toEqual(lc.body.data.findings);
    // screenshot is still FONT_MISSING for emoji (allowGlyphs is only for measuring)
    const shot = await call('/screenshot', { boardId }, s);
    expect(shot.status).toBe(422);
    expect(shot.body.error!.code).toBe('FONT_MISSING');
  }, 60_000);

  it('info findings (LC-13, LC-22) are not in execute; layout_check includes them after the warnings + summary.info', async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-info' }, sid);
    const code = `
      const b = add(null, {type:'board', name:'Info · mobile', x:0, y:0, width:390, height:844, screen:'mobile'});
      add(b, {type:'rect', name:'Rectangle', width:390, height:200, fills:[{type:'solid', color:'#EEEEEE'}]});
      add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:0, y:780, width:390, height:64, fills:[{type:'solid', color:'#FFFFFF'}]});
      b`;
    const r = await call('/execute', { code, description: 'board with default names and overlay' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const boardId = r.body.data.value as string;
    expect(r.body.data.check).toEqual({ boards: [boardId], summary: { error: 0, warning: 0, gate: 0, info: 0 }, findings: [] });
    const lc = await call('/layout-check', { boardId }, sid);
    expect(lc.status, JSON.stringify(lc.body.error)).toBe(200);
    expect(lc.body.data.summary).toEqual({ error: 0, warning: 0, gate: 0, info: 2 });
    expect(lc.body.data.boards[0].summary).toEqual({ error: 0, warning: 0, gate: 0, info: 2 });
    expect(lc.body.data.findings.map((f: { level: string; rule: string; nodeName: string }) => [f.level, f.rule, f.nodeName])).toEqual([
      ['info', 'LC-22', 'Info · mobile'],
      ['info', 'LC-13', 'Rectangle'],
    ]);
  }, 60_000);

  it('real P8 polish-4 document: LC-02c on Batang mini and LC-31 on the last table row (gate errors)', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dataDir, 'docs'), { recursive: true });
    const src = fileURLToPath(new URL('../test/fixtures/p8-polish-4-lumbung.lakar.json', import.meta.url));
    await writeFile(join(dataDir, 'docs', 'p8-polish-4.lakar.json'), await readFile(src, 'utf8'), 'utf8');
    const sid = await newSession();
    expect((await call('/docs/open', { slug: 'p8-polish-4' }, sid)).body.ok).toBe(true);
    const lc = await call('/layout-check', {}, sid);
    expect(lc.status, JSON.stringify(lc.body.error)).toBe(200);
    const found = lc.body.data.findings.filter((f: { rule: string }) => f.rule === 'LC-02c' || f.rule === 'LC-31');
    expect(found.map((f: { level: string; rule: string; nodeName: string }) => [f.level, f.rule, f.nodeName])).toEqual([
      ['error', 'LC-02c', 'Batang mini'],
      ['error', 'LC-31', 'Baris / Pasar Induk Cipinang Kios 14B'],
    ]);
    expect(found[0].detail).toMatch(/^overflows Nilai content 19\.5px on the right \(4\.5px left to Kartu \/ Pengiriman edge\)/);
    expect(found[1].detail).toBe('last row flush with the bottom edge of Kartu / Pesanan keluar (bottom 0px, top 20px)');
    expect(found.map((f: Parameters<typeof findingLine>[0]) => findingLine(f).split(' (')[0])).toEqual([
      'error·gate · LC-02c · Batang mini',
      'error·gate · LC-31 · Baris / Pasar Induk Cipinang Kios 14B',
    ]);
    expect(lc.body.data.summary.gate).toBeGreaterThanOrEqual(2);
  }, 60_000);

  // Golden regression (story G1 2.8 + 2.9, R3): target designs A–E rebuilt in Lakar; photos = local bytes (no Unsplash, AD-10).
  describe('golden regression A–E (real documents)', () => {
    const GOLDEN = new URL('../test/fixtures/golden/', import.meta.url);
    const cases = [
      // Height = the exact built height (landing: below the footer; mobile: one long board ≥ 844, bottom zone pinned).
      { file: 'A-kasku.lakar.json', board: 'Kasku / Beranda · landing · Jernih', screen: 'landing', width: 1440, height: 3954, assets: 0 },
      { file: 'B-gerak.lakar.json', board: 'Gerak / Beranda · mobile · Malam', screen: 'mobile', width: 390, height: 1292, assets: 3 },
      { file: 'D-singgah.lakar.json', board: 'Singgah / Checkout · mobile · Ramah', screen: 'mobile', width: 390, height: 1974, assets: 1 },
      // Web app: board size exactly as requested (C 1440 × 1024 sidebar 248; E 1440 × 900 sidebar 72 + detail panel).
      { file: 'C-arus.lakar.json', board: 'Arus / Ringkasan penjualan · app · Padat', screen: 'app', width: 1440, height: 1024, assets: 0 },
      { file: 'E-gudangku.lakar.json', board: 'Gudangku / Inventaris barang · app · Padat', screen: 'app', width: 1440, height: 900, assets: 0 },
    ];
    beforeAll(async () => {
      const { mkdir, copyFile } = await import('node:fs/promises');
      await mkdir(join(dataDir, 'assets'), { recursive: true });
      await mkdir(join(dataDir, 'docs'), { recursive: true });
      for (const f of readdirSync(fileURLToPath(new URL('assets/', GOLDEN)))) {
        if (/^[0-9a-f]{64}$/.test(f)) await copyFile(fileURLToPath(new URL(`assets/${f}`, GOLDEN)), join(dataDir, 'assets', f));
      }
    });
    for (const c of cases) {
      it(`${c.file}: 0 error, LC-17/18/19 = 0, one ${c.width} × ${c.height} board, local assets only`, async () => {
        const raw = await readFile(fileURLToPath(new URL(c.file, GOLDEN)), 'utf8');
        // Remote assets (Unsplash) have no bytes in the store: every assetId must be a byte file in the fixture.
        const assets = [...raw.matchAll(/"assetId":\s*"([^"]*)"/g)].map((m) => m[1]!);
        expect(assets).toHaveLength(c.assets);
        for (const a of assets) expect(existsSync(fileURLToPath(new URL(`assets/${a}`, GOLDEN))), `asset ${a} exists in the fixture`).toBe(true);
        const slug = `golden-${c.file.slice(0, 1).toLowerCase()}`;
        await writeFile(join(dataDir, 'docs', `${slug}.lakar.json`), raw, 'utf8');
        const sid = await newSession();
        expect((await call('/docs/open', { slug }, sid)).body.ok).toBe(true);
        const boards = (await call('/boards', {}, sid)).body.data.boards as { name: string; screen: string; width: number; height: number }[];
        expect(boards.map((b) => [b.name, b.screen, b.width, b.height])).toEqual([[c.board, c.screen, c.width, c.height]]);
        if (c.screen === 'mobile') expect(c.height).toBeGreaterThanOrEqual(844);
        const lc = await call('/layout-check', {}, sid);
        expect(lc.status, JSON.stringify(lc.body.error)).toBe(200);
        const findings = lc.body.data.findings as Parameters<typeof findingLine>[0][];
        expect(findings.filter((f) => f.level === 'error').map(findingLine)).toEqual([]);
        expect(findings.filter((f) => ['LC-17', 'LC-18', 'LC-19'].includes(f.rule)).map(findingLine)).toEqual([]);
        expect(lc.body.data.summary).toMatchObject({ error: 0, gate: 0 });
        // Built with 0 warnings; a new warning = a rule or render regression to look at.
        expect(findings.filter((f) => f.level === 'warning').map(findingLine)).toEqual([]);
      }, 120_000);
    }
  });

  it('/layout-check: missing board → 404 NOT_FOUND + hint; unknown body → 400; no active document → NO_ACTIVE_DOC', async () => {
    const r = await call('/layout-check', { boardId: 'Zzzzzzzz' }, s);
    expect(r.status).toBe(404);
    expect(r.body.error).toMatchObject({ code: 'NOT_FOUND' });
    expect(r.body.error!.hint).toMatch(/created\[\]/);
    expect((await call('/layout-check', { boardId: 'x', extra: 1 }, s)).status).toBe(400);
    expect((await call('/layout-check', {}, await newSession())).body.error!.code).toBe('NO_ACTIVE_DOC');
  });

  it('clean board: summary 0, findings [], bounds = board + new node; get() only → no check/bounds', async () => {
    const r = await call(
      '/execute',
      { code: `const b = add(null, {type:'board', name:'Clean', x:500, y:0, width:390, height:844, screen:'mobile'}); add(b, {type:'text', name:'Title', content:'Morning coffee', size:24, lineHeight:32}); b`, description: 'clean board without findings' },
      s,
    );
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.check).toEqual({ boards: [r.body.data.value], summary: { error: 0, warning: 0, gate: 0, info: 0 }, findings: [] });
    expect(Object.keys(r.body.data.bounds).sort()).toEqual(r.body.data.created.map((c: { id: string }) => c.id).sort());
    const ro = await call('/execute', { code: `get('${r.body.data.value}').name`, description: 'read the board name only' }, s);
    expect(ro.body.data).toEqual({ docId: r.body.data.docId, rev: r.body.data.rev, created: [], target: expect.objectContaining({ boardIds: expect.any(Array) }), value: 'Clean' });
    // update one node → bounds include the board + the changed node
    const titleId = r.body.data.created[1].id;
    const u = await call('/execute', { code: `update('${titleId}', {size: 28, lineHeight: 36})`, description: 'enlarge the clean board title' }, s);
    expect(Object.keys(u.body.data.bounds)).toEqual([r.body.data.value, titleId]);
  }, 60_000);

  // spec-board-hug-height: a hug board's height = its content, measured at render; paths without rendering use the last size.
  it("board height:'hug': bounds/screenshot/list_boards = content height; grows per section; measuredHeight and place use it", async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-hug' }, sid);
    const section = (name: string, h: number) => `add(b, {type:'frame', name:'${name}', layout:'column', width:'fill', height:${h}, fills:[{type:'solid', color:'#EEEEEE'}]})`;
    const r1 = await call(
      '/execute',
      { code: `const b = add(null, {type:'board', name:'Landing', x:0, y:0, width:1440, height:'hug', screen:'landing'}); keep.b = b; ${section('Navbar', 72)}; ${section('Section / Hero', 828)}; b`, description: 'hug landing: navbar and hero' },
      sid,
    );
    expect(r1.status, JSON.stringify(r1.body.error)).toBe(200);
    const b = r1.body.data.value as string;
    expect(r1.body.data.bounds[b]).toEqual([0, 0, 1440, 900]);
    // Second section: the board grows without a height number; LC-12 does not judge the exact height of a hug board.
    const r2 = await call('/execute', { code: `const b = keep.b; ${section('Section / Features', 600)}; get(b).measuredHeight`, description: 'hug landing: features section' }, sid);
    expect(r2.status, JSON.stringify(r2.body.error)).toBe(200);
    expect(r2.body.data.value).toBe(900); // last rendered size before this snippet
    expect(r2.body.data.bounds[b]).toEqual([0, 0, 1440, 1500]);
    expect(r2.body.data.check.findings.filter((f: { rule: string }) => f.rule === 'LC-12')).toEqual([]);
    const boards = (await call('/boards', {}, sid)).body.data.boards as { id: string; height: number; heightMode?: string }[];
    expect(boards.find((x) => x.id === b)).toMatchObject({ height: 1500, heightMode: 'hug' });
    const shot = await call('/screenshot', { boardId: b }, sid);
    expect(shot.body.data).toMatchObject({ width: 1440, height: 1500 });
    const p = await call('/execute', { code: `place(1440, 'hug', {near: keep.b, gap: 80})`, description: 'place a second board' }, sid);
    expect(p.body.data.value).toEqual({ x: 1520, y: 0 });
    // Dragging the height to a number = fixed (old fixed boards behave the same).
    const f = await call('/execute', { code: `update(keep.b, {height: 1600})`, description: 'landing height becomes fixed' }, sid);
    expect(f.body.data.bounds[b]).toEqual([0, 0, 1440, 1600]);
    expect(((await call('/boards', {}, sid)).body.data.boards as { id: string; heightMode?: string }[]).find((x) => x.id === b)!.heightMode).toBeUndefined();
  }, 60_000);

  // spec-collab-backlog-gaps: a hug board without flow children measures 0 px → the screenshot uses a 1 px floor (the model is unchanged).
  it("board height:'hug' empty: screenshot 200 with height 1 px; the model stays hug", async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-hug-empty' }, sid);
    const r = await call('/execute', { code: `add(null, {type:'board', name:'Empty', x:0, y:0, width:640, height:'hug', screen:'landing'})`, description: 'empty hug board' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const b = r.body.data.value as string;
    const shot = await call('/screenshot', { boardId: b }, sid);
    expect(shot.status, JSON.stringify(shot.body.error)).toBe(200);
    expect(shot.body.data).toMatchObject({ width: 640, height: 1 });
    const boards = (await call('/boards', {}, sid)).body.data.boards as { id: string; height: number; heightMode?: string }[];
    expect(boards.find((x) => x.id === b)).toMatchObject({ height: 0, heightMode: 'hug' });
  }, 60_000);

  it('setTokens used by 2 boards → both boards are rendered and checked', async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-token' }, sid);
    const mk = (name: string, x: number) =>
      `{ const b = add(null, {type:'board', name:'${name}', x:${x}, y:0, width:390, height:844, screen:'mobile'}); add(b, {type:'rect', name:'Blok', width:100, height:40, fills:[{type:'solid', color:{$token:'colors.brand'}}]}); }`;
    const r = await call('/execute', { code: `setTokens({'colors.brand':'#111111'}); ${mk('A', 0)} ${mk('B', 500)} add(null, {type:'board', name:'C', x:1000, y:0, width:390, height:844, screen:'mobile'})`, description: 'two boards use the token' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.check.boards).toHaveLength(3);
    const t = await call('/execute', { code: `setTokens({'colors.brand':'#222222'})`, description: 'change the brand token color' }, sid);
    expect(t.status, JSON.stringify(t.body.error)).toBe(200);
    expect(t.body.data.check.boards).toEqual(r.body.data.check.boards.slice(0, 2));
  }, 60_000);

  it('end scroll: end board (scrollY > 0) → LC-20 on the container; start board (scrollY 0) → container not evaluated, only the card cut by the tab bar', async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-scroll' }, sid);
    const code = `
      const b = add(null, {type:'board', name:'Feed start', x:0, y:0, width:390, height:844, screen:'mobile'});
      const s = add(b, {type:'frame', name:'Scroll / Feed', layout:'column', gap:16, width:390, height:844, clip:true});
      for (let i = 0; i < 8; i++) add(s, {type:'rect', name:'Card ' + i, width:390, height:150, fills:[{type:'solid', color:'#EEEEEE'}]});
      add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:0, y:780, width:390, height:64, fills:[{type:'solid', color:'#FFFFFF'}]});
      const b2 = duplicate(b, {name:'Feed end', x:470});
      update(children(b2)[0].id, {scrollY: 500});
      [b, b2]`;
    const r = await call('/execute', { code, description: 'start and end scroll of feed' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const [startId, endId] = r.body.data.value as string[];
    expect(r.body.data.check.boards).toEqual([startId, endId]);
    // Start: Card 4 (y 664–814) is cut by the tab bar at y 780; end: the container is reported, cards inside it no longer are.
    expect(r.body.data.check.findings.map((f: { rule: string; nodeName: string }) => [f.rule, f.nodeName])).toEqual([
      ['LC-20', 'Card 4'],
      ['LC-20', 'Scroll / Feed'],
      // The two-board (scrollY) pattern is now outdated: LC-12 warning on the end board.
      ['LC-12', 'Feed end'],
    ]);
    const lc = await call('/layout-check', { boardId: endId }, sid);
    // layout_check adds LC-22 info (Scroll / + Overlay /) after the warnings.
    expect(lc.body.data.findings.map((f: { rule: string }) => f.rule)).toEqual(['LC-20', 'LC-12', 'LC-22']);
    const f0 = (await call('/layout-check', { boardId: startId }, sid)).body.data.findings;
    expect(f0.map((f: { nodeName: string }) => f.nodeName)).toEqual(['Card 4', 'Feed start']);
    expect(f0[1]).toMatchObject({ level: 'info', rule: 'LC-22', detail: 'Crop 0, Overlay 1, Scroll 1, Ekstra 0' });
    expect(f0[0].detail).toMatch(/^card cut by the bottom zone: visible y 664–780, covered by "Overlay \/ Tab bar" \(\w+\) from y 780$/);
  }, 60_000);

  it('allowGlyphs per glyph: `❤️ Favorite` + `Like ❤` on one board → 422 FONT_MISSING + editId, rev/file unchanged; edits remove ❤ → commit with LC-01a', async () => {
    const sid = await newSession();
    const slug2 = 'check-mixed';
    await call('/docs/open', { slug: slug2 }, sid);
    const base = await call('/execute', { code: `add(null, {type:'board', name:'Base', x:0, y:0, width:390, height:844, screen:'mobile'})`, description: 'empty base board' }, sid);
    expect(base.status, JSON.stringify(base.body.error)).toBe(200);
    const path = join(dataDir, 'docs', `${slug2}.lakar.json`);
    const before = await readFile(path, 'utf8');
    const code = `
      const b = add(null, {type:'board', name:'Mixed', x:500, y:0, width:390, height:844, screen:'mobile'});
      add(b, {type:'text', name:'Favorite', content:'❤️ Favorite', size:16, lineHeight:24});
      add(b, {type:'text', name:'Like', content:'Like ❤', size:16, lineHeight:24});
      b`;
    const r = await call('/execute', { code, description: 'same emoji and glyph on one board' }, sid);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: 'FONT_MISSING', editId: expect.stringMatching(/^[A-Za-z0-9]{8}$/) });
    expect(r.body.error!.message).toContain('U+2764');
    expect(r.body.error!.hint).toContain('document not committed');
    expect(await readFile(path, 'utf8')).toBe(before);
    const fixed = await call('/execute', { editId: r.body.error!.editId, edits: [{ find: "'Like ❤'", replace: "'Like'" }] }, sid);
    expect(fixed.status, JSON.stringify(fixed.body.error)).toBe(200);
    expect(fixed.body.data.rev).toBe(base.body.data.rev + 1);
    expect(fixed.body.data.check.findings.map((f: { rule: string; nodeName: string }) => [f.rule, f.nodeName])).toEqual([['LC-01a', 'Favorite']]);
  }, 60_000);

  it('LC-20 visible bottom edge: wrapper past the board without end scroll → no LC-20 on the container (only the cut card); content covered by the tab bar (hug wrapper / fixed height without clip) → LC-20', async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-lc20' }, sid);
    const mk = (name: string, x: number, wrap: string, cards: number) => `
      { const b = add(null, {type:'board', name:'${name}', x:${x}, y:0, width:390, height:844, screen:'mobile'});
        const c = add(b, {type:'frame', name:'Content', layout:'column', width:390${wrap}});
        for (let i = 0; i < ${cards}; i++) add(c, {type:'rect', name:'Card ' + i, width:390, height:158, fills:[{type:'solid', color:'#EEEEEE'}]});
        add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:0, y:780, width:390, height:64, fills:[{type:'solid', color:'#FFFFFF'}]});
        out.push(b); }`;
    const code = `const out = [];
      ${mk('Long', 0, '', 8)}
      ${mk('Covered', 470, '', 5)}
      ${mk('Fixed', 940, ', height:700', 5)}
      out`;
    const r = await call('/execute', { code, description: 'three LC-20 container variants' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const [panjang, tertutup, tetap] = r.body.data.value as [string, string, string];
    const lc20 = async (boardId: string) =>
      (await call('/layout-check', { boardId }, sid)).body.data.findings.filter((f: { rule: string }) => f.rule === 'LC-20');
    // 8×158 = 1264 > 844: start position (cut by the board) → container not evaluated; Card 4 (y 632–790) is cut by the tab bar.
    expect((await lc20(panjang)).map((f: { nodeName: string }) => f.nodeName)).toEqual(['Card 4']);
    // 5×158 = 790 > 772 (tab bar y − 8), fully visible → LC-20 on Content.
    for (const id of [tertutup, tetap]) {
      const f = await lc20(id);
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ nodeName: 'Content', level: 'error' });
      expect(f[0].detail).toMatch(/ends at y 790, Overlay \/ Tab bar \(\w+\) starts at y 780/);
    }
    expect(r.body.data.check.findings.filter((f: { rule: string }) => f.rule === 'LC-20')).toHaveLength(3);
  }, 60_000);

  it('latency: 12 updates on a ±150-node board → p50 checkMs ≤ 600 ms (budget p50 300 / p95 800)', async () => {
    const sid = await newSession();
    await call('/docs/open', { slug: 'check-latensi' }, sid);
    const build = `
      const b = add(null, {type:'board', name:'List', x:0, y:0, width:390, height:844, screen:'mobile'});
      const list = add(b, {type:'frame', name:'Scroll / List', layout:'column', gap:4, width:390, height:844, clip:true});
      keep.items = [];
      for (let i = 0; i < 30; i++) {
        const row = add(list, {type:'frame', name:'Row ' + i, layout:'row', gap:8, padding:[4, 16], width:'fill', align:'center'});
        add(row, {type:'icon', lib:'lucide', icon:'coffee', size:20});
        keep.items.push(add(row, {type:'text', name:'Name', content:'Milk coffee ' + i, size:14, lineHeight:20}));
        add(row, {type:'text', name:'Price', content:'Rp 25.000', size:12, lineHeight:16, color:'#555555'});
        add(row, {type:'rect', name:'Line', width:40, height:1, fills:[{type:'solid', color:'#E5E5E5'}]});
      }
      b`;
    const r = await call('/execute', { code: build, description: 'list of 150 nodes total' }, sid);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data.created).toHaveLength(152);
    for (let i = 0; i < 12; i++) {
      const u = await call('/execute', { code: `update(keep.items[${i}], {content:'Palm sugar coffee ${i}'})`, description: `rename list item ${i}` }, sid);
      expect(u.status, JSON.stringify(u.body.error)).toBe(200);
      expect(u.body.data.check.boards).toEqual([r.body.data.value]);
    }
    const times = d.sessions.require(sid).log.slice(-12).map((e) => e.checkMs!);
    expect(times.every((t) => typeof t === 'number')).toBe(true);
    const sorted = [...times].sort((a, b) => a - b);
    const p50 = sorted[Math.floor((sorted.length - 1) * 0.5)]!;
    const p95 = sorted[Math.ceil((sorted.length - 1) * 0.95)]!;
    testLog(`[check] render + check latency (1 board, 152 node, 12 execute): p50 ${p50} ms, p95 ${p95} ms`);
    expect(d.sessions.require(sid).log.at(-1)!.summary).toEqual({ error: 0, warning: 0, gate: 0, info: 0 });
    expect(p50).toBeLessThanOrEqual(600);
  }, 120_000);
});

describe('screenshot receives the resolved document', () => {
  it('token refs are replaced with values before RenderPort is called', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-tokens-'));
    const seen: unknown[] = [];
    const capture = { screenshot: async (doc: unknown) => (seen.push(doc), new Uint8Array([1])), measure: fakeMeasure };
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: tmp }, render: capture });
    try {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(tmp, 'docs'), { recursive: true });
      // v2 document (flat tokens): opened through the v2 → v3 migration and written back.
      const stored = {
        schemaVersion: 2,
        id: 'Dddddddd',
        rev: 2,
        tokens: { 'colors.surface': '#101010', 'colors.text-primary': '#FAFAFA', 'type.body.size': 18 },
        pages: [
          {
            id: 'Pppppppp',
            name: 'Page 1',
            children: [
              {
                type: 'board', name: 'B', x: 0, y: 0, width: 100, height: 100, screen: 'app', id: 'Bbbbbbbb',
                fills: [{ type: 'solid', color: { $token: 'colors.surface' } }],
                children: [{ type: 'text', name: 'T', id: 'Tttttttt', content: 'a', size: { $token: 'type.body.size' }, color: { $token: 'colors.text-primary' } }],
              },
            ],
          },
        ],
      };
      await writeFile(join(tmp, 'docs', 'tok.lakar.json'), JSON.stringify(stored), 'utf8');
      const post = (url: string, payload: unknown, session?: string) =>
        app.inject({ method: 'POST', url, payload: payload as object, headers: session ? { 'x-lakar-session': session } : {} });
      const sid = (await post('/sessions', {})).json().data.sessionId as string;
      expect((await post('/docs/open', { slug: 'tok' }, sid)).json().ok).toBe(true);
      const r = await post('/screenshot', {}, sid);
      expect(r.statusCode, r.body).toBe(200);
      expect(seen).toHaveLength(1);
      const doc = seen[0] as typeof stored;
      expect(doc.pages[0]!.children[0]!.fills).toEqual([{ type: 'solid', color: '#101010' }]);
      expect(doc.pages[0]!.children[0]!.children[0]).toMatchObject({ size: 18, color: '#FAFAFA' });
      // the file still stores references, now as typed v3
      const file = await readFile(join(tmp, 'docs', 'tok.lakar.json'), 'utf8');
      expect(file).toContain('"$token"');
      expect(JSON.parse(file)).toMatchObject({
        schemaVersion: SCHEMA_VERSION,
        tokens: { 'colors.surface': { type: 'color', value: '#101010' }, 'type.body.size': { type: 'fontSize', value: 18 } },
      });
    } finally {
      await app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('RENDER_FAILED', () => {
  it('render port failure → HTTP 503, RENDER_FAILED retryable, document unchanged', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-render-fail-'));
    const failing = {
      screenshot: async () => {
        throw new LakarError('RENDER_FAILED', 'Chromium render failed: fake', { hint: 'try again', retryable: true });
      },
      measure: fakeMeasure,
    };
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: tmp }, render: failing });
    try {
      const post = (url: string, payload: unknown, session?: string) =>
        app.inject({ method: 'POST', url, payload: payload as object, headers: session ? { 'x-lakar-session': session } : {} });
      const s = (await post('/sessions', {})).json().data.sessionId as string;
      await post('/docs/open', { slug: 'rf' }, s);
      expect((await post('/execute', { code: TRACER, description: DESC }, s)).json().ok).toBe(true);
      const before = await readFile(join(tmp, 'docs', 'rf.lakar.json'), 'utf8');
      const r = await post('/screenshot', {}, s);
      expect(r.statusCode).toBe(503);
      expect(r.json().error).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
      expect(await readFile(join(tmp, 'docs', 'rf.lakar.json'), 'utf8')).toBe(before);
    } finally {
      await app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('render failure during the execute check → 503 RENDER_FAILED retryable + editId, rollback (file and rev unchanged)', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-check-fail-'));
    let broken = true;
    const render = {
      screenshot: async () => new Uint8Array([1]),
      measure: async (doc: any, id: string) => {
        if (broken) throw new LakarError('RENDER_FAILED', 'Chromium render failed: fake', { hint: 'try again', retryable: true });
        return fakeMeasure(doc, id);
      },
    };
    const { app } = buildServer({ config: { ...baseConfig, port: 0, dataDir: tmp }, render });
    try {
      const post = (url: string, payload: unknown, session?: string) =>
        app.inject({ method: 'POST', url, payload: payload as object, headers: session ? { 'x-lakar-session': session } : {} });
      const s = (await post('/sessions', {})).json().data.sessionId as string;
      await post('/docs/open', { slug: 'cf' }, s);
      const before = await readFile(join(tmp, 'docs', 'cf.lakar.json'), 'utf8');
      const r = await post('/execute', { code: TRACER, description: DESC }, s);
      expect(r.statusCode).toBe(503);
      expect(r.json().error).toMatchObject({ code: 'RENDER_FAILED', retryable: true, editId: expect.stringMatching(/^[A-Za-z0-9]{8}$/) });
      expect(r.json().error.hint).toContain('document not committed');
      expect(await readFile(join(tmp, 'docs', 'cf.lakar.json'), 'utf8')).toBe(before);
      broken = false;
      const again = await post('/execute', { editId: r.json().error.editId }, s);
      expect(again.statusCode, again.body).toBe(200);
      expect(again.json().data).toMatchObject({ rev: 1, check: { summary: { error: 0, warning: 0, gate: 0, info: 0 } } });
    } finally {
      await app.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it.skipIf(!browserInstalled)('Chromium adapter: render page cannot be loaded → LakarError RENDER_FAILED retryable', async () => {
    const renderer = new ChromiumRenderer({
      browsersPath,
      pageUrl: () => 'http://127.0.0.1:1/render/page',
      timeoutMs: 5000,
      fonts: FontRegistry.load(),
      icons: IconCatalog.load(),
    });
    try {
      const err = await renderer.screenshot({ schemaVersion: SCHEMA_VERSION, id: 'Dddddddd', rev: 0, pages: [{ id: 'Pppppppp', name: 'P', children: [] }] }, 'Bbbbbbbb').then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(LakarError);
      expect(err).toMatchObject({ code: 'RENDER_FAILED', retryable: true });
    } finally {
      await renderer.close();
    }
  }, 60_000);
});

describe('local fonts (registry + FONT_MISSING)', () => {
  let s: string;
  const board = (body: string, name: string) =>
    `const b=add(null,{type:'board',name:'${name}',x:0,y:0,width:200,height:60,screen:'app'}); ${body}; b`;
  const file = () => join(dataDir, 'docs', 'local-fonts.lakar.json');

  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug: 'local-fonts' }, s);
  });

  it('registry: 8 archetype families registered, no missing package', () => {
    const reg = FontRegistry.load();
    expect(reg.missing).toEqual([]);
    expect(reg.families()).toEqual(['Inter', 'Plus Jakarta Sans', 'JetBrains Mono', 'Manrope', 'IBM Plex Mono', 'Bricolage Grotesque', 'DM Sans', 'DM Mono']);
    const faces = reg.resolveFaces([{ family: 'Inter', weight: 400, style: 'normal' }]);
    expect(faces.map((f) => f.url)).toEqual(['/fonts/inter/inter-latin-400-normal.woff2', '/fonts/inter/inter-latin-ext-400-normal.woff2']);
    expect(faces[0]!.unicodeRange).toMatch(/^U\+0000-00FF/);
  });

  /** An execute that must fail to render during check: 422 FONT_MISSING + editId, rev and file unchanged. */
  const expectFontMissing = async (body: string, name: string) => {
    const before = await readFile(file(), 'utf8');
    const r = await call('/execute', { code: board(body, name) }, s);
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body).toMatchObject({ ok: false, error: { code: 'FONT_MISSING', retryable: false, editId: expect.stringMatching(/^[A-Za-z0-9]{8}$/) } });
    expect(r.body.error!.hint).toContain('document not committed');
    expect(await readFile(file(), 'utf8')).toBe(before);
    return r.body.error!;
  };

  it.skipIf(!browserInstalled).each([
    ['Manrope italic', `add(b,{type:'text',name:'T',content:'a',size:12,family:'Manrope',style:'italic'})`, /Manrope 400 italic/, /Manrope has weights 200\/300\/400\/500\/600\/700\/800 styles normal/],
    ['DM Mono 700', `add(b,{type:'text',name:'T',content:'a',size:12,family:'DM Mono',weight:700})`, /DM Mono 700 normal/, /DM Mono has weights 300\/400\/500/],
  ])('missing variant %s → execute 422 FONT_MISSING + available variants, not committed', async (_l, body, msg, hint) => {
    const e = await expectFontMissing(body, 'Variant');
    expect(e.message).toMatch(msg);
    expect(e.hint).toMatch(hint);
  });

  it.skipIf(!browserInstalled)('unregistered family → execute 422 FONT_MISSING (hint includes Inter); fixing via edits commits right away + screenshot 200', async () => {
    const e = await expectFontMissing(`add(b,{type:'text',name:'T',content:'Hello',size:16,family:'Roboto'})`, 'Roboto');
    expect(e.message).toContain('Roboto');
    expect(e.hint).toContain('Inter');
    const fixed = await call('/execute', { editId: e.editId, edits: [{ find: "family:'Roboto'", replace: 'weight:700' }] }, s);
    expect(fixed.status, JSON.stringify(fixed.body.error)).toBe(200);
    const r2 = await call('/screenshot', { boardId: fixed.body.data.created[0].id }, s);
    expect(r2.status, JSON.stringify(r2.body.error)).toBe(200);
    const img = decodePng(Buffer.from(r2.body.data.png, 'base64'));
    expect(img.width).toBe(200);
    expect(countDarkPixels(img, 0, 0, 200, 60)).toBeGreaterThan(50);
  }, 60_000);

  it.skipIf(!browserInstalled)('glyph coverage: "View →", "⌘K search", "Like ❤" → execute 422 FONT_MISSING (hint: icon node); fixing via edits commits', async () => {
    const arrow = await expectFontMissing(`add(b,{type:'text',name:'T',content:'View →',size:16})`, 'Arrow');
    expect(arrow.message).toContain('U+2192');
    expect(arrow.hint).toContain('Inter');
    expect(arrow.hint).toMatch(/icon node/);
    const cmd = await expectFontMissing(`add(b,{type:'text',name:'Shortcut',content:'⌘K search',size:14,lineHeight:20})`, 'Shortcut');
    expect(cmd.message).toContain('U+2318');
    const heart = await expectFontMissing(`add(b,{type:'text',name:'Like',content:'Like ❤',size:14})`, 'Like');
    expect(heart.message).toContain('U+2764');
    const rev = (await call('/docs/open', { slug: 'local-fonts' }, await newSession())).body.data.rev;
    const fixed = await call('/execute', { editId: cmd.editId, edits: [{ find: '⌘K search', replace: 'Ctrl K search' }] }, s);
    expect(fixed.status, JSON.stringify(fixed.body.error)).toBe(200);
    expect(fixed.body.data.rev).toBe(rev + 1);
    expect(fixed.body.data.check.summary).toEqual({ error: 0, warning: 1, gate: 0, info: 0 });
  }, 60_000);

  it.skipIf(!browserInstalled)('face fails to load (URL 404) → LakarError FONT_MISSING non-retryable, the renderer stays usable', async () => {
    const real = FontRegistry.load();
    let broken = true;
    const fonts = {
      families: () => real.families(),
      resolveFaces: (reqs: Parameters<FontRegistry['resolveFaces']>[0]) =>
        real.resolveFaces(reqs).map((f) => (broken ? { ...f, url: `${f.url}.missing` } : f)),
    } as unknown as FontRegistry;
    const renderer = new ChromiumRenderer({ browsersPath, pageUrl: () => `${d.url}/render/page`, timeoutMs: 15000, fonts, icons: IconCatalog.load() });
    try {
      const doc = {
        schemaVersion: SCHEMA_VERSION,
        id: 'Dddddddd',
        rev: 0,
        pages: [{ id: 'Pppppppp', name: 'P', children: [{ type: 'board' as const, name: 'B', id: 'Bbbbbbbb', x: 0, y: 0, width: 50, height: 30, screen: 'app' as const, children: [{ type: 'text' as const, name: 'T', id: 'Tttttttt', content: 'a', size: 12 }] }] }],
      };
      const err = await renderer.screenshot(doc, 'Bbbbbbbb').then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(LakarError);
      expect(err).toMatchObject({ code: 'FONT_MISSING', retryable: false });
      broken = false;
      const png = await renderer.screenshot(doc, 'Bbbbbbbb');
      expect(readPngSize(Buffer.from(png))).toEqual({ width: 50, height: 30 });
    } finally {
      await renderer.close();
    }
  }, 60_000);

  it('GET /status: fonts.entries contains family + weight + style (agent list_fonts)', async () => {
    const r = await fetch(`${d.url}/status`);
    expect(r.status).toBe(200);
    const { data } = (await r.json()) as { data: { fonts: { entries: { family: string; weights: number[]; styles: string[] }[] } } };
    const inter = data.fonts.entries.find((e) => e.family === 'Inter')!;
    expect(inter.weights).toContain(400);
    expect(inter.weights).toContain(900);
    expect(inter.styles).toContain('normal');
    expect(inter.styles).toContain('italic');
  });

  it('GET /fonts: registry file → 200 font/woff2; traversal / unknown id / unknown file → 404', async () => {
    const ok = await fetch(`${d.url}/fonts/inter/inter-latin-400-normal.woff2`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('font/woff2');
    const buf = Buffer.from(await ok.arrayBuffer());
    expect(buf.subarray(0, 4).toString('latin1')).toBe('wOF2');
    for (const path of [
      '/fonts/inter/..%2Fpackage.json',
      '/fonts/inter/..%2F..%2Fpackage.json',
      '/fonts/roboto/roboto-latin-400-normal.woff2',
      '/fonts/inter/inter-cyrillic-400-normal.woff2',
      '/fonts/inter/inter-latin-450-normal.woff2',
      '/fonts/manrope/manrope-latin-400-italic.woff2',
      '/fonts/..%2Finter/inter-latin-400-normal.woff2',
    ]) {
      expect((await fetch(`${d.url}${path}`)).status, path).toBe(404);
    }
  });

  it('GET /render/:file: dist modules are served; other names → 404', async () => {
    const r = await fetch(`${d.url}/render/layout.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/javascript/);
    expect((await fetch(`${d.url}/render/..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${d.url}/render/index.d.ts`)).status).toBe(404);
  });
});

/** PNG RGB 8-bit `w`×`h` of one color (minimal encoder for asset fixtures). */
function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('image assets (/assets + image fill)', () => {
  let s: string;
  let pngHash: string;
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const putAsset = async (bytes: Buffer, name = sha(bytes)) => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dataDir, 'assets'), { recursive: true });
    await writeFile(join(dataDir, 'assets', name), bytes);
    return name;
  };
  const imageBoard = async (assetId: string, name: string) => {
    const code = `const b=add(null,{type:'board',name:'${name}',x:0,y:0,width:100,height:80,screen:'app'}); add(b,{type:'frame',name:'Image',width:60,height:40,fills:[{type:'image',assetId:'${assetId}',fit:'cover'}]}); b`;
    const r = await call('/execute', { code }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    return r.body.data.created[0].id as string;
  };

  beforeAll(async () => {
    pngHash = await putAsset(solidPng(16, 16, [0xe5, 0x39, 0x35]));
    s = await newSession();
    await call('/docs/open', { slug: 'image-assets' }, s);
  });

  it('GET /assets: valid PNG → 200 image/png immutable; traversal/wrong hash/non-raster/missing → 404', async () => {
    const ok = await fetch(`${d.url}/assets/${pngHash}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect(ok.headers.get('cache-control')).toMatch(/immutable/);
    expect(sha(Buffer.from(await ok.arrayBuffer()))).toBe(pngHash);
    const svg = await putAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    const html = await putAsset(Buffer.from('<!doctype html><p>x</p>'));
    for (const path of [
      '/assets/..%2Fdocs%2Fimage-assets.lakar.json',
      '/assets/..%2F..%2Fetc%2Fpasswd',
      '/assets/abc',
      `/assets/${pngHash.toUpperCase()}`,
      `/assets/${pngHash}.png`,
      `/assets/${svg}`,
      `/assets/${html}`,
      `/assets/${'0'.repeat(64)}`,
    ]) {
      const r = await fetch(`${d.url}${path}`);
      expect(r.status, path).toBe(404);
    }
  });

  it.skipIf(!browserInstalled)('screenshot of an image fill from the store → 200 PNG showing the image; missing assetId → 404 NOT_FOUND; the next one 200', async () => {
    const good = await imageBoard(pngHash, 'Image');
    const r = await call('/screenshot', { boardId: good }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    const img = decodePng(Buffer.from(r.body.data.png, 'base64'));
    const at = (x: number, y: number) => [...img.pixels.subarray((y * img.width + x) * img.channels, (y * img.width + x) * img.channels + 3)];
    expect(at(30, 20)).toEqual([0xe5, 0x39, 0x35]);
    expect(at(80, 60)).toEqual([0xff, 0xff, 0xff]);

    const missing = 'a'.repeat(64);
    const before = await readFile(join(dataDir, 'docs', 'image-assets.lakar.json'), 'utf8');
    const code = `const b=add(null,{type:'board',name:'Missing',x:200,y:0,width:100,height:80,screen:'app'}); add(b,{type:'frame',name:'Image',width:60,height:40,fills:[{type:'image',assetId:'${missing}',fit:'cover'}]}); b`;
    const r2 = await call('/execute', { code }, s);
    expect(r2.status).toBe(404);
    expect(r2.body).toMatchObject({ ok: false, error: { code: 'NOT_FOUND', retryable: false, editId: expect.any(String) } });
    expect(r2.body.error!.message).toContain(missing);
    expect(r2.body.error!.hint).toMatch(/sha256/);
    expect(r2.body.error!.hint).toContain('document not committed');
    expect(await readFile(join(dataDir, 'docs', 'image-assets.lakar.json'), 'utf8')).toBe(before);

    const r3 = await call('/screenshot', { boardId: good }, s);
    expect(r3.status, JSON.stringify(r3.body.error)).toBe(200);
    expect(r3.body.data.png).toBe(r.body.data.png);
  }, 60_000);

  it('POST /photos/import: dataBase64/path → assetId sha + served at /assets; bad input → SCHEMA_INVALID/NOT_FOUND/401', async () => {
    const png = solidPng(8, 4, [0x12, 0x34, 0x56]);
    const r = await call('/photos/import', { dataBase64: png.toString('base64') }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    expect(r.body.data).toEqual({ assetId: sha(png), mime: 'image/png', bytes: png.byteLength, width: 8, height: 4 });
    const served = await fetch(`${d.url}/assets/${sha(png)}`);
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer())).toEqual(png);

    // path: the same local file → identical assetId (idempotent by content).
    const tmp = join(dataDir, `impor-${randomBytes(4).toString('hex')}.png`);
    await writeFile(tmp, png);
    const r2 = await call('/photos/import', { path: tmp }, s);
    expect(r2.status, JSON.stringify(r2.body.error)).toBe(200);
    expect(r2.body.data.assetId).toBe(sha(png));
    await rm(tmp);

    for (const bad of [{}, { path: tmp, dataBase64: 'aGk=' }, { dataBase64: 'bm90LWludWw=' }, { dataBase64: png.toString('base64'), extra: 1 }, { path: '' }]) {
      const e = await call('/photos/import', bad, s);
      expect(e.status, JSON.stringify(bad)).toBe(400);
      expect(e.body.error!.code).toBe('SCHEMA_INVALID');
    }
    expect((await call('/photos/import', { path: join(dataDir, 'does-not-exist.png') }, s)).status).toBe(404);
    expect((await call('/photos/import', { dataBase64: png.toString('base64') })).status).toBe(401);
  });
});

describe('lakard main', () => {
  const mainJs = fileURLToPath(new URL('../dist/main.js', import.meta.url));

  it('port in use → exit 1 with a LAKAR_PORT message', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const port = (blocker.address() as { port: number }).port;
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-main-'));
    try {
      const child = spawn(process.execPath, [mainJs], { env: { ...process.env, LAKAR_PORT: String(port), LAKAR_DATA_DIR: tmp } });
      let stderr = '';
      child.stderr.on('data', (c) => (stderr += c));
      const code = await new Promise<number | null>((r) => child.on('exit', r));
      expect(code).toBe(1);
      expect(stderr).toContain('LAKAR_PORT');
      await expect(stat(join(tmp, 'docs'))).rejects.toThrow();
    } finally {
      blocker.close();
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('SIGTERM → clean stop (exit 0)', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'lakar-main-'));
    const child = spawn(process.execPath, [mainJs], { env: { ...process.env, LAKAR_PORT: '0', LAKAR_DATA_DIR: tmp } });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.on('data', (c: Buffer) => c.toString().includes('listening on http://127.0.0.1:') && resolve());
        child.on('exit', () => reject(new Error('exited before listen')));
      });
      const exited = new Promise<number | null>((r) => child.on('exit', r));
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
    } finally {
      // Timeout/failed assert: do not leave an orphaned lakard behind.
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await rm(tmp, { recursive: true, force: true });
    }
  });
});


describe('video export (spec-video-export)', () => {
  let s: string;
  let boardId = '';
  beforeAll(async () => {
    s = await newSession();
    await call('/docs/open', { slug: 'video-export' }, s);
    const r = await call('/execute', {
      code: `const b=add(null,{type:'board',name:'Video',x:0,y:0,width:121,height:81,screen:'app',fills:[{type:'solid',color:'#FFFFFF'}]}); add(b,{type:'rect',name:'Box',x:10,y:10,width:40,height:30,position:'absolute',fills:[{type:'solid',color:'#FF0000'}]}); b`,
    }, s);
    expect(r.status, JSON.stringify(r.body.error)).toBe(200);
    boardId = r.body.data.created[0].id;
  });

  it('invalid video parameters / unknown field → 400 SCHEMA_INVALID; old PNG input unchanged', async () => {
    for (const body of [
      { type: 'video', durationSeconds: 0.5 },
      { type: 'video', durationSeconds: 151 },
      { type: 'video', fps: 0 },
      { type: 'video', fps: 61 },
      { type: 'video', format: 'gif' },
      { type: 'video', extra: true },
      { format: 'png', fps: 30 },
      { type: 'video', format: 'png' },
      { type: 'image', format: 'mp4' },
      { durationSeconds: 2 },
    ]) {
      const r = await call('/export', body as Record<string, unknown>, s);
      expect(r.status).toBe(400);
      expect(r.body.error!.code).toBe('SCHEMA_INVALID');
    }
    const png = await call('/export', { id: boardId }, s);
    expect(png.status, JSON.stringify(png.body.error)).toBe(200);
    expect(png.body.data).toMatchObject({ scale: 1, width: 121, height: 81 });
    expect(png.body.data.path).toMatch(/\.png$/);
    expect(png.body.data.type).toBeUndefined();
  });

  it.skipIf(!browserInstalled)('mp4/webm frame-stepped: valid file, additive metadata, size follows the board', async () => {
    for (const format of ['mp4', 'webm'] as const) {
      const r = await call('/export', { id: boardId, type: 'video', format, durationSeconds: 1, fps: 1 }, s);
      expect(r.status, JSON.stringify(r.body.error)).toBe(200);
      expect(r.body.data).toMatchObject({ type: 'video', format, codec: format === 'mp4' ? 'avc' : 'vp9', fps: 1, frames: 1, durationSeconds: 1, width: format === 'mp4' ? 122 : 121, height: format === 'mp4' ? 82 : 81 });
      const bytes = await readFile(r.body.data.path);
      expect(bytes.byteLength).toBe(r.body.data.bytes);
      if (format === 'mp4') expect(bytes.subarray(4, 8).toString('latin1')).toBe('ftyp');
      else expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
      const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
      expect(await input.canRead()).toBe(true);
      const track = await input.getPrimaryVideoTrack();
      expect(track).not.toBeNull();
      expect(await track!.getCodec()).toBe(format === 'mp4' ? 'avc' : 'vp9');
      expect(await track!.getCodedWidth()).toBe(format === 'mp4' ? 122 : 121);
      expect(await track!.getCodedHeight()).toBe(format === 'mp4' ? 82 : 81);
      expect(await input.computeDuration()).toBeCloseTo(1, 5);
      input.dispose();
    }
  }, 60_000);


  it.skipIf(!browserInstalled)('frame-stepping determinism: video frames follow screenshot(time) within lossy-encode tolerance', async () => {
    const ffmpegDir = existsSync(browsersPath) ? readdirSync(browsersPath).find((f) => f.startsWith('ffmpeg-')) : undefined;
    const ffmpeg = ffmpegDir ? join(browsersPath, ffmpegDir, readdirSync(join(browsersPath, ffmpegDir)).find((f) => f.startsWith('ffmpeg-'))!) : undefined;
    expect(ffmpeg && existsSync(ffmpeg), `playwright ffmpeg is missing in ${browsersPath}`).toBe(true);
    const renderer = new ChromiumRenderer({ browsersPath, pageUrl: () => `${d.url}/render/page`, timeoutMs: 15000, fonts: FontRegistry.load(), icons: IconCatalog.load() });
    const doc = {
      schemaVersion: SCHEMA_VERSION,
      id: 'Dddddddd',
      rev: 0,
      keyframes: { move: { steps: [{ offset: 0, props: { translate: [0, 0] as [number, number] } }, { offset: 1, props: { translate: [80, 0] as [number, number] } }] } },
      pages: [
        {
          id: 'Pppppppp',
          name: 'P',
          children: [
            {
              type: 'board' as const,
              name: 'B',
              id: 'Bbbbbbbb',
              x: 0,
              y: 0,
              width: 120,
              height: 60,
              screen: 'app' as const,
              fills: [{ type: 'solid' as const, color: '#FFFFFF' }],
              children: [
                {
                  type: 'rect' as const,
                  name: 'R',
                  id: 'Rrrrrrrr',
                  position: 'absolute' as const,
                  x: 10,
                  y: 15,
                  width: 20,
                  height: 20,
                  fills: [{ type: 'solid' as const, color: '#FF0000' }],
                  animations: [{ keyframesRef: 'move', trigger: 'load' as const, durationMs: 1000, iterations: 1, fillMode: 'both' as const, easing: 'linear' as const }],
                },
              ],
            },
          ],
        },
      ],
    };
    const centroid = (png: Uint8Array) => {
      const img = decodePng(png);
      let sx = 0;
      let sy = 0;
      let n = 0;
      for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
          const i = (y * img.width + x) * img.channels;
          const r = img.pixels[i]!;
          const g = img.pixels[i + 1]!;
          const b = img.pixels[i + 2]!;
          if (r > 120 && r > g * 1.5 && r > b * 1.5) {
            sx += x;
            sy += y;
            n++;
          }
        }
      }
      expect(n).toBeGreaterThan(100);
      return { x: sx / n, y: sy / n };
    };
    const decodeFrames = async (bytes: Uint8Array) => {
      const tmp = await mkdtemp(join(tmpdir(), 'lakar-video-decode-'));
      try {
        const input = join(tmp, 'in.webm');
        await writeFile(input, bytes);
        await new Promise<void>((resolve, reject) => {
          const child = spawn(ffmpeg!, ['-v', 'error', '-y', '-i', input, join(tmp, 'f-%02d.png')], { stdio: 'pipe' });
          let err = '';
          child.stderr.on('data', (c) => (err += c));
          child.on('error', reject);
          child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${err}`))));
        });
        return readdirSync(tmp)
          .filter((f) => /^f-\d+\.png$/.test(f))
          .sort()
          .map((f) => new Uint8Array(readFileSync(join(tmp, f))));
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    };
    try {
      const video = await renderer.video(doc, 'Bbbbbbbb', { format: 'webm', durationSeconds: 1, fps: 2 });
      expect(video.frames).toBe(2);
      const frames = await decodeFrames(video.data);
      expect(frames).toHaveLength(2);
      const shots = [await renderer.screenshot(doc, 'Bbbbbbbb', { time: 0 }), await renderer.screenshot(doc, 'Bbbbbbbb', { time: 500 })];
      for (const i of [0, 1]) {
        expect(readPngSize(frames[i]!)).toEqual(readPngSize(shots[i]!));
        const vf = centroid(frames[i]!);
        const sf = centroid(shots[i]!);
        expect(Math.abs(vf.x - sf.x), `x frame ${i}: video ${vf.x}, screenshot ${sf.x}`).toBeLessThan(3);
        expect(Math.abs(vf.y - sf.y), `y frame ${i}: video ${vf.y}, screenshot ${sf.y}`).toBeLessThan(3);
      }
      // Control: the two times really differ a lot, so the test is not two static frames by chance.
      expect(centroid(shots[1]!).x - centroid(shots[0]!).x).toBeGreaterThan(25);
    } finally {
      await renderer.close();
    }
  }, 60_000);
});
