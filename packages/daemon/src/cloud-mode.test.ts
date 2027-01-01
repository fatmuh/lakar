// Cloud mode lakard (AD-C3, spec-lakard-cloud-mode): config env baru + penjaga bind, token workspace + `/healthz`,
// origin publik, gerbang route desktop (501 NOT_SUPPORTED), field `/status` aditif, startDaemon menolak bind, dan pool
// render tetap hangat saat token aktif (bila Chromium terpasang).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_ONLY_ROUTES,
  HOST,
  assertBindAllowed,
  bearerToken,
  buildServer,
  connectHost,
  isLoopbackHost,
  loadConfig,
  startDaemon,
  tokenMatches,
  type DaemonConfig,
  type RunningDaemon,
} from './index.js';
import { chromiumInstalled } from '../../../tests/support/browser.ts';

const TOKEN = 'ws-token-0123456789abcdef0123456789abcdef';
const baseConfig: DaemonConfig = {
  ...loadConfig({}),
  unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key',
  pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key',
};
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const mainJs = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const fakeRender = { screenshot: async () => new Uint8Array(), measure: async () => ({ width: 1, height: 1, nodes: [], texts: [] }) } as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-cloud-mode-'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** Error yang dilempar `fn` (undefined bila tidak melempar — assert pemanggil lalu gagal). */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

async function server(extra: Partial<DaemonConfig> = {}, port = 0) {
  const dataDir = await mkdtemp(join(root, 'data-'));
  return buildServer({ config: { ...baseConfig, port, dataDir, ...extra }, render: fakeRender });
}

describe('config cloud mode (env saja)', () => {
  it('default tanpa env baru: host 127.0.0.1, tanpa field cloud', () => {
    const c = loadConfig({});
    expect(c.host).toBe(HOST);
    expect(c).not.toHaveProperty('workspaceToken');
    expect(c).not.toHaveProperty('publicOrigin');
    expect(c).not.toHaveProperty('cloudWorkspace');
    expect(c).not.toHaveProperty('mcpPublicUrl');
    expect(c).not.toHaveProperty('build');
  });

  it('tanpa token LAKAR_HOST diabaikan (host terkunci, kompatibel mundur); dengan token → bind sesuai LAKAR_HOST', () => {
    for (const host of ['0.0.0.0', '::', '10.0.0.5', '::1', 'localhost', 'bad host', 'example.com']) {
      expect(loadConfig({ LAKAR_HOST: host }).host, host).toBe(HOST);
    }
    expect(loadConfig({ LAKAR_HOST: '0.0.0.0', LAKAR_WORKSPACE_TOKEN: TOKEN })).toMatchObject({ host: '0.0.0.0', workspaceToken: TOKEN });
    expect(loadConfig({ LAKAR_HOST: '[::]', LAKAR_WORKSPACE_TOKEN: TOKEN }).host).toBe('::');
    expect(loadConfig({ LAKAR_HOST: '[::1]', LAKAR_WORKSPACE_TOKEN: TOKEN }).host).toBe('::1');
    expect(loadConfig({ LAKAR_HOST: 'LocalHost', LAKAR_WORKSPACE_TOKEN: TOKEN }).host).toBe('localhost');
  });

  it('bind non-loopback tanpa token lewat config eksplisit (startDaemon) → Error yang menyebut LAKAR_WORKSPACE_TOKEN', () => {
    for (const host of ['0.0.0.0', '::', '10.0.0.5']) {
      expect(() => assertBindAllowed({ host }), host).toThrow(/LAKAR_WORKSPACE_TOKEN/);
    }
    for (const host of ['::1', 'localhost', '127.0.0.2']) {
      expect(() => assertBindAllowed({ host }), host).not.toThrow();
    }
  });

  it('LAKAR_HOST nama host selain localhost bersama token → Error (pool render tidak bisa me-resolve-nya)', () => {
    for (const host of ['example.com', 'my-box', 'localhost.evil', '127.0.0.1.nip.io', 'bad host']) {
      expect(() => loadConfig({ LAKAR_HOST: host, LAKAR_WORKSPACE_TOKEN: TOKEN }), host).toThrow(/LAKAR_HOST tidak valid/);
    }
  });

  it('token < 16 karakter atau berspasi → Error tanpa mencetak token', () => {
    const short = 'pendek-rahasia';
    expect(() => loadConfig({ LAKAR_WORKSPACE_TOKEN: short })).toThrow(/terlalu pendek/);
    const errShort = thrown(() => loadConfig({ LAKAR_HOST: '0.0.0.0', LAKAR_WORKSPACE_TOKEN: short }));
    expect(errShort).toBeInstanceOf(Error);
    expect(String(errShort)).not.toContain(short);
    const spaced = 'rahasia dengan spasi 1234';
    expect(() => loadConfig({ LAKAR_WORKSPACE_TOKEN: spaced })).toThrow(/tidak valid/);
    const errSpaced = thrown(() => loadConfig({ LAKAR_WORKSPACE_TOKEN: spaced }));
    expect(errSpaced).toBeInstanceOf(Error);
    expect(String(errSpaced)).not.toContain(spaced);
  });

  it('LAKAR_PUBLIC_ORIGIN: origin http(s) dinormalkan; skema lain, bukan URL, atau ber-path → Error', () => {
    expect(loadConfig({ LAKAR_PUBLIC_ORIGIN: 'https://app.lakar.dev' }).publicOrigin).toBe('https://app.lakar.dev');
    expect(loadConfig({ LAKAR_PUBLIC_ORIGIN: 'https://App.Lakar.dev:443/' }).publicOrigin).toBe('https://app.lakar.dev');
    expect(loadConfig({ LAKAR_PUBLIC_ORIGIN: 'http://localhost:5173' }).publicOrigin).toBe('http://localhost:5173');
    for (const bad of ['ftp://x', 'bukan url', 'https://app.lakar.dev/app', 'https://app.lakar.dev?x=1', 'https://u:p@app.lakar.dev']) {
      expect(() => loadConfig({ LAKAR_PUBLIC_ORIGIN: bad }), bad).toThrow(/LAKAR_PUBLIC_ORIGIN tidak valid/);
    }
  });

  it('LAKAR_CLOUD_WORKSPACE 1/true → cloud; 0/false → mati; nilai lain → Error', () => {
    expect(loadConfig({ LAKAR_CLOUD_WORKSPACE: '1' }).cloudWorkspace).toBe(true);
    expect(loadConfig({ LAKAR_CLOUD_WORKSPACE: 'true' }).cloudWorkspace).toBe(true);
    expect(loadConfig({ LAKAR_CLOUD_WORKSPACE: '0' })).not.toHaveProperty('cloudWorkspace');
    expect(loadConfig({ LAKAR_CLOUD_WORKSPACE: 'false' })).not.toHaveProperty('cloudWorkspace');
    expect(() => loadConfig({ LAKAR_CLOUD_WORKSPACE: 'yes' })).toThrow(/LAKAR_CLOUD_WORKSPACE tidak valid/);
  });

  it('LAKAR_MCP_PUBLIC_URL http(s) → mcpPublicUrl; selain itu → Error', () => {
    expect(loadConfig({ LAKAR_MCP_PUBLIC_URL: 'https://mcp.lakar.dev/mcp' }).mcpPublicUrl).toBe('https://mcp.lakar.dev/mcp');
    expect(() => loadConfig({ LAKAR_MCP_PUBLIC_URL: 'ws://mcp.lakar.dev/mcp' })).toThrow(/LAKAR_MCP_PUBLIC_URL tidak valid/);
    expect(() => loadConfig({ LAKAR_MCP_PUBLIC_URL: 'mcp.lakar.dev' })).toThrow(/LAKAR_MCP_PUBLIC_URL tidak valid/);
  });

  it('helper: isLoopbackHost, assertBindAllowed, connectHost', () => {
    expect(['127.0.0.1', '127.1.2.3', '::1', '[::1]', 'localhost', 'LOCALHOST'].every(isLoopbackHost)).toBe(true);
    expect(['0.0.0.0', '::', '128.0.0.1', '127.0.0.256', '10.0.0.1', 'localhost.evil', '127.0.0.1.nip.io'].some(isLoopbackHost)).toBe(false);
    expect(() => assertBindAllowed({ host: '0.0.0.0' })).toThrow(/LAKAR_WORKSPACE_TOKEN/);
    expect(() => assertBindAllowed({ host: '0.0.0.0', workspaceToken: TOKEN })).not.toThrow();
    expect(() => assertBindAllowed({ host: '127.0.0.1', workspaceToken: 'x' })).toThrow(/terlalu pendek/);
    expect(connectHost('127.0.0.1')).toBe('127.0.0.1');
    expect(connectHost('0.0.0.0')).toBe('127.0.0.1');
    expect(connectHost('::')).toBe('127.0.0.1');
    expect(connectHost('::1')).toBe('[::1]');
    expect(connectHost('localhost')).toBe('localhost');
  });

  it('bearerToken (skema case-insensitive) + tokenMatches constant-time', () => {
    expect(bearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`bearer ${TOKEN}`)).toBe(TOKEN);
    expect(bearerToken(`BEARER  ${TOKEN} `)).toBe(TOKEN);
    expect(bearerToken(`Basic ${TOKEN}`)).toBeUndefined();
    expect(bearerToken(TOKEN)).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(`${TOKEN}x`, TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
    expect(tokenMatches('', TOKEN)).toBe(false);
  });
});

describe('default tanpa env baru', () => {
  it('route tanpa auth; /status tanpa cloud/mcpUrl; /healthz 200; route desktop tidak digerbang', async () => {
    const { app } = await server();
    try {
      const st = await app.inject({ method: 'GET', url: '/status' });
      expect(st.statusCode).toBe(200);
      expect(st.json().data).not.toHaveProperty('cloud');
      expect(st.json().data).not.toHaveProperty('mcpUrl');
      expect(st.json().data.host).toBe('127.0.0.1');
      const hz = await app.inject({ method: 'GET', url: '/healthz' });
      expect(hz.statusCode).toBe(200);
      expect(hz.json()).toEqual({ ok: true, data: { status: 'ok' } });
      const conn = await app.inject({ method: 'GET', url: '/viewer/connections' });
      expect(conn.statusCode).toBe(200);
      expect(conn.json().data.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    } finally {
      await app.close();
    }
  });
});

describe('token workspace', () => {
  it('tanpa/beda Bearer → 401 UNAUTHORIZED (retryable:false, token tidak bocor); Bearer sah → route normal', async () => {
    const { app } = await server({ workspaceToken: TOKEN });
    try {
      for (const headers of [{}, { authorization: 'Bearer salah-token-yang-panjang-sekali' }, { authorization: TOKEN }, { authorization: `Basic ${TOKEN}` }]) {
        const r = await app.inject({ method: 'GET', url: '/status', headers });
        expect(r.statusCode, JSON.stringify(headers)).toBe(401);
        expect(r.json()).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED', retryable: false } });
        expect(r.body).not.toContain(TOKEN);
      }
      // Route tulis, SSE, route tak dikenal, dan viewer statis juga dijaga (hook paling awal).
      expect((await app.inject({ method: 'POST', url: '/sessions', payload: {} })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: '/viewer/docs', payload: { name: 'X' } })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/tidak-ada' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/app/' })).statusCode).toBe(401);

      const ok = await app.inject({ method: 'GET', url: '/status', headers: { authorization: `Bearer ${TOKEN}` } });
      expect(ok.statusCode).toBe(200);
      expect(JSON.stringify(ok.json())).not.toContain(TOKEN);
      expect((await app.inject({ method: 'GET', url: '/status', headers: { authorization: `bearer ${TOKEN}` } })).statusCode).toBe(200);
      const s = await app.inject({ method: 'POST', url: '/sessions', payload: {}, headers: { authorization: `Bearer ${TOKEN}` } });
      expect(s.statusCode).toBe(200);
      const nf = await app.inject({ method: 'GET', url: '/tidak-ada', headers: { authorization: `Bearer ${TOKEN}` } });
      expect(nf.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('GET/HEAD /healthz tanpa token → 200; metode lain tetap 401', async () => {
    const { app } = await server({ workspaceToken: TOKEN });
    try {
      const get = await app.inject({ method: 'GET', url: '/healthz' });
      expect(get.statusCode).toBe(200);
      expect(get.json()).toEqual({ ok: true, data: { status: 'ok' } });
      expect((await app.inject({ method: 'GET', url: '/healthz?x=1' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'HEAD', url: '/healthz' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/healthz' })).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});

describe('origin publik', () => {
  it('LAKAR_PUBLIC_ORIGIN persis → boleh; origin loopback lama tetap; origin asing / beda port / beda skema → 403', async () => {
    const { app } = await server({ publicOrigin: 'https://app.lakar.dev' }, 7466);
    try {
      const post = (origin: string, name: string) => app.inject({ method: 'POST', url: '/viewer/docs', payload: { name }, headers: { origin } });
      expect((await post('https://app.lakar.dev', 'Public Origin')).statusCode).toBe(200);
      expect((await post('http://127.0.0.1:7466', 'Loopback Origin')).statusCode).toBe(200);
      for (const origin of ['https://evil.example', 'https://app.lakar.dev:8443', 'http://app.lakar.dev', 'https://app.lakar.dev.evil.example']) {
        const r = await post(origin, 'Evil');
        expect(r.statusCode, origin).toBe(403);
        expect(r.json()).toMatchObject({ ok: false, error: { code: 'SCHEMA_INVALID' } });
      }
    } finally {
      await app.close();
    }
  });

  it('publicOrigin aditif di /status dan POST /sessions (AD-C6); tanpa env field tidak ada', async () => {
    const a = await server({ publicOrigin: 'https://app.lakar.dev' });
    const b = await server();
    try {
      expect((await a.app.inject({ method: 'GET', url: '/status' })).json().data.publicOrigin).toBe('https://app.lakar.dev');
      expect((await a.app.inject({ method: 'POST', url: '/sessions', payload: {} })).json().data).toMatchObject({ publicOrigin: 'https://app.lakar.dev' });
      expect((await b.app.inject({ method: 'GET', url: '/status' })).json().data).not.toHaveProperty('publicOrigin');
      expect((await b.app.inject({ method: 'POST', url: '/sessions', payload: {} })).json().data).not.toHaveProperty('publicOrigin');
    } finally {
      await Promise.all([a.app.close(), b.app.close()]);
    }
  });

  it('origin publik + token: gateway (Bearer + Origin publik) lolos keduanya', async () => {
    const { app } = await server({ publicOrigin: 'https://app.lakar.dev', workspaceToken: TOKEN });
    try {
      const r = await app.inject({ method: 'POST', url: '/viewer/docs', payload: { name: 'Via Gateway' }, headers: { origin: 'https://app.lakar.dev', authorization: `Bearer ${TOKEN}` } });
      expect(r.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('workspace cloud (LAKAR_CLOUD_WORKSPACE=1)', () => {
  it('/status cloud:true + mcpUrl; tanpa mcpPublicUrl field mcpUrl tidak ada', async () => {
    const a = await server({ cloudWorkspace: true, mcpPublicUrl: 'https://mcp.lakar.dev/mcp' });
    const b = await server({ cloudWorkspace: true });
    const c = await server({ mcpPublicUrl: 'https://mcp.lakar.dev/mcp' });
    try {
      expect((await a.app.inject({ method: 'GET', url: '/status' })).json().data).toMatchObject({ cloud: true, mcpUrl: 'https://mcp.lakar.dev/mcp' });
      const bd = (await b.app.inject({ method: 'GET', url: '/status' })).json().data;
      expect(bd.cloud).toBe(true);
      expect(bd).not.toHaveProperty('mcpUrl');
      const cd = (await c.app.inject({ method: 'GET', url: '/status' })).json().data;
      expect(cd).not.toHaveProperty('cloud');
      expect(cd.mcpUrl).toBe('https://mcp.lakar.dev/mcp');
    } finally {
      await Promise.all([a.app.close(), b.app.close(), c.app.close()]);
    }
  });

  it('route desktop → 501 NOT_SUPPORTED + hint (retryable:false); route bersama tidak digerbang', async () => {
    const { app } = await server({ cloudWorkspace: true });
    try {
      const desktop: [string, string][] = [
        ['GET', '/viewer/connections'],
        ['GET', '/viewer/connections/harnesses'],
        ['POST', '/viewer/connections/harnesses/claude-code/install'],
        ['POST', '/viewer/connections/harnesses/claude-code/uninstall'],
        ['POST', '/viewer/connections/harnesses/claude-code/revert'],
        ['POST', '/viewer/connections/harnesses/claude-code/reveal'],
        ['POST', '/viewer/auth/start'],
        ['POST', '/viewer/auth/otp/verify'],
        ['POST', '/viewer/auth/session'],
        ['POST', '/viewer/auth/logout'],
        ['GET', '/viewer/auth/callback'],
        ['POST', '/viewer/docs/landing/export-file'],
        ['GET', '/viewer/app-frame'],
        ['POST', '/viewer/app-check'],
        ['HEAD', '/viewer/connections'],
      ];
      expect(DESKTOP_ONLY_ROUTES.size).toBe(15);
      for (const [method, url] of desktop) {
        const r = await app.inject({ method: method as 'GET', url, ...(method === 'POST' ? { payload: {} } : {}) });
        expect(r.statusCode, `${method} ${url}`).toBe(501);
        if (method === 'HEAD') continue;
        const err = r.json().error;
        expect(err).toMatchObject({ code: 'NOT_SUPPORTED', retryable: false });
        expect(err.hint.length, `${method} ${url}`).toBeGreaterThan(0);
      }
      // AD-C2: status auth, onboarding, room/share/komentar, export-download tetap seperti desktop.
      expect((await app.inject({ method: 'GET', url: '/viewer/auth/status' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/viewer/docs' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'POST', url: '/viewer/docs/tidak-ada/export-download', payload: {} })).statusCode).not.toBe(501);
      expect((await app.inject({ method: 'POST', url: '/viewer/docs/tidak-ada/export', payload: {} })).statusCode).not.toBe(501);
    } finally {
      await app.close();
    }
  });

  it('gerbang cloud berjalan sesudah token: tanpa Bearer tetap 401, dengan Bearer → 501', async () => {
    const { app } = await server({ cloudWorkspace: true, workspaceToken: TOKEN });
    try {
      expect((await app.inject({ method: 'GET', url: '/viewer/connections' })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/viewer/connections', headers: { authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(501);
    } finally {
      await app.close();
    }
  });
});

describe('identitas build (LAKAR_BUILD_VERSION / LAKAR_BUILD_COMMIT)', () => {
  it('tidak diset / kosong / whitespace → tanpa field build', () => {
    expect(loadConfig({})).not.toHaveProperty('build');
    expect(loadConfig({ LAKAR_BUILD_VERSION: '', LAKAR_BUILD_COMMIT: '   ' })).not.toHaveProperty('build');
  });

  it('lengkap → {version, commit}; sebagian → hanya field yang diset (nilai di-trim)', () => {
    expect(loadConfig({ LAKAR_BUILD_VERSION: '0.1.9-nightly.202612310100', LAKAR_BUILD_COMMIT: 'abc1234def' }).build).toEqual({
      version: '0.1.9-nightly.202612310100',
      commit: 'abc1234def',
    });
    expect(loadConfig({ LAKAR_BUILD_COMMIT: 'abc1234def' }).build).toEqual({ commit: 'abc1234def' });
    expect(loadConfig({ LAKAR_BUILD_VERSION: ' 0.1.9 ', LAKAR_BUILD_COMMIT: '' }).build).toEqual({ version: '0.1.9' });
  });

  it('nilai tidak valid (spasi di tengah, bukan ASCII terlihat, > 64 karakter) → Error yang menyebut nama env', () => {
    expect(() => loadConfig({ LAKAR_BUILD_VERSION: '0.1.9 nightly' })).toThrow(/LAKAR_BUILD_VERSION/);
    expect(() => loadConfig({ LAKAR_BUILD_VERSION: 'versi-é' })).toThrow(/LAKAR_BUILD_VERSION/);
    expect(() => loadConfig({ LAKAR_BUILD_COMMIT: 'a'.repeat(65) })).toThrow(/LAKAR_BUILD_COMMIT/);
    expect(loadConfig({ LAKAR_BUILD_COMMIT: 'a'.repeat(64) }).build).toEqual({ commit: 'a'.repeat(64) });
  });

  it('/status: build aditif hanya bila diset', async () => {
    const a = await server({ cloudWorkspace: true, build: { version: '0.1.9-nightly.202612310100', commit: 'abc1234def' } });
    const b = await server({ build: { commit: 'abc1234def' } });
    const c = await server();
    try {
      expect((await a.app.inject({ method: 'GET', url: '/status' })).json().data).toMatchObject({
        cloud: true,
        build: { version: '0.1.9-nightly.202612310100', commit: 'abc1234def' },
      });
      expect((await b.app.inject({ method: 'GET', url: '/status' })).json().data.build).toEqual({ commit: 'abc1234def' });
      expect((await c.app.inject({ method: 'GET', url: '/status' })).json().data).not.toHaveProperty('build');
    } finally {
      await Promise.all([a.app.close(), b.app.close(), c.app.close()]);
    }
  });
});

describe('startDaemon menolak bind', () => {
  it('config langsung: 0.0.0.0 tanpa token / token pendek → reject sebelum listen', async () => {
    const dataDir = await mkdtemp(join(root, 'start-'));
    await expect(startDaemon({ ...baseConfig, host: '0.0.0.0', port: 0, dataDir })).rejects.toThrow(/LAKAR_WORKSPACE_TOKEN/);
    await expect(startDaemon({ ...baseConfig, port: 0, dataDir, workspaceToken: 'pendek' })).rejects.toThrow(/terlalu pendek/);
  });

  it('lakard LAKAR_HOST=0.0.0.0 dengan token terlalu pendek → exit 1 + pesan menyebut LAKAR_WORKSPACE_TOKEN', async () => {
    const dataDir = await mkdtemp(join(root, 'main-'));
    const env: NodeJS.ProcessEnv = { ...process.env, LAKAR_HOST: '0.0.0.0', LAKAR_PORT: '0', LAKAR_DATA_DIR: dataDir, LAKAR_WORKSPACE_TOKEN: 'pendek' };
    const child = spawn(process.execPath, [mainJs], { env });
    let stderr = '';
    child.stderr.on('data', (c) => (stderr += c));
    const code = await new Promise<number | null>((r) => child.on('exit', r));
    expect(code).toBe(1);
    expect(stderr).toMatch(/lakard: .*LAKAR_WORKSPACE_TOKEN/);
  });
});

describe.skipIf(!chromiumInstalled(browsersPath))('pool render bertoken (Chromium asli)', () => {
  let d: RunningDaemon;
  let dataDir: string;
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-cloud-pool-'));
    d = await startDaemon({ ...baseConfig, host: '0.0.0.0', port: 0, dataDir, browsersPath, workspaceToken: TOKEN, renderTimeoutMs: 5000, renderPages: 2 });
    await d.warmed;
  }, 60_000);
  afterAll(async () => {
    await d?.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const auth = { authorization: `Bearer ${TOKEN}` };
  const post = async (path: string, body: unknown, session?: string) => {
    const r = await fetch(`${d.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth, ...(session ? { 'x-lakar-session': session } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as { ok: boolean; data?: any; error?: { code: string } } };
  };

  it('bind 0.0.0.0 → URL internal 127.0.0.1; pool ready === size; tanpa Bearer 401', async () => {
    expect(d.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const noAuth = await fetch(`${d.url}/status`);
    expect(noAuth.status).toBe(401);
    const st = (await (await fetch(`${d.url}/status`, { headers: auth })).json()) as { data: { pool: { size: number; ready: number } } };
    expect(st.data.pool.size).toBe(2);
    expect(st.data.pool.ready).toBe(st.data.pool.size);
  });

  it('screenshot board berteks (font + modul render dari daemon bertoken) → PNG', async () => {
    const s = (await post('/sessions', {})).body.data.sessionId as string;
    expect((await post('/docs/open', { slug: 'cloud-pool' }, s)).status).toBe(200);
    const ex = await post(
      '/execute',
      {
        code: "const b=add(null,{type:'board',name:'B',x:0,y:0,width:320,height:200,screen:'mobile',fills:[{type:'solid',color:'#ff0000'}]}); add(b,{type:'text',name:'T',content:'Halo',size:24}); b",
        description: 'board uji pool bertoken',
      },
      s,
    );
    expect(ex.status, JSON.stringify(ex.body.error)).toBe(200);
    const shot = await post('/screenshot', {}, s);
    expect(shot.status, JSON.stringify(shot.body.error)).toBe(200);
  }, 30_000);
});
