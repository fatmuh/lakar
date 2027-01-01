// Changelog (spec-changelog-screen): kategori badge dari judul PR, parsing catatan rilis GitHub, pemisahan
// kanal stable/nightly, cache salinan terakhir (memori + disk), dan state error route `GET /viewer/changelog`.
// GitHub diganti fetch palsu — tes tidak menyentuh jaringan.
import Fastify from 'fastify';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangelogService, categorize, channelOf, parseNotes, registerChangelogRoutes, splitReleases, type GithubRelease } from './changelog.js';

describe('categorize', () => {
  it.each([
    ['feat(viewer): design batch', 'new', 'Design batch'],
    ['feature: thing', 'new', 'Thing'],
    ['perf: faster thumbnails', 'improved', 'Faster thumbnails'],
    ['refactor(core): split ops', 'improved', 'Split ops'],
    ['style: tidy', 'improved', 'Tidy'],
    ['polish(viewer): spacing', 'improved', 'Spacing'],
    ['fix(daemon): close collab backlog gaps (spec-collab-backlog-gaps)', 'fixed', 'Close collab backlog gaps'],
    ['feat(daemon,mcp)!: drop v1 nodes', 'breaking', 'Drop v1 nodes'],
    ['fix!: change error code', 'breaking', 'Change error code'],
    ['feat: BREAKING new schema', 'breaking', 'BREAKING new schema'],
    ['docs: HANDOVER update', 'other', 'HANDOVER update'],
    ['build(deps): bump vite', 'other', 'Bump vite'],
    ['Add delete_comment (daemon + MCP + viewer)', 'other', 'Add delete_comment (daemon + MCP + viewer)'],
    ['feat(codegen): component widgets (story 2b)', 'new', 'Component widgets'],
  ])('%s → %s', (title, badge, text) => {
    expect(categorize(title)).toEqual({ badge, text });
  });

  it.each(['chore: bump', 'ci(release): keep nightlies', 'test(codegen): parity harness', 'tests: more'])('%s disembunyikan', (title) => {
    expect(categorize(title)).toBeNull();
  });

  it('chore dengan ! tetap tampil sebagai Breaking', () => {
    expect(categorize('chore!: drop node 24')?.badge).toBe('breaking');
  });
});

const GEN_NOTES = [
  "## What's Changed",
  '* feat(codegen,mcp): Flutter target for export_code (story 1) by @adamramadhn in https://github.com/fatmuh/lakar/pull/110',
  '* test(codegen): Flutter parity harness and fixes (story 2a) by @adamramadhn in https://github.com/fatmuh/lakar/pull/111',
  '* fix(auth): harden sign-in gate against local bypass by @fatmuh in https://github.com/fatmuh/lakar/pull/121',
  '* feat!: documents need lakard 0.8 by @fatmuh in https://github.com/fatmuh/lakar/pull/84',
  '* Bump deps by @dependabot[bot] in https://github.com/fatmuh/lakar/pull/90',
  '',
  '## New Contributors',
  '* @adamramadhn made their first contribution in https://github.com/fatmuh/lakar/pull/110',
  '',
  '**Full Changelog**: https://github.com/fatmuh/lakar/compare/nightly-202611300139...nightly-202612010230',
].join('\n');

describe('parseNotes', () => {
  it('generate-notes: PR ref + url, chore/ci/test dibuang, New Contributors diabaikan, Breaking di atas', () => {
    expect(parseNotes(GEN_NOTES)).toEqual([
      { badge: 'breaking', text: 'Documents need lakard 0.8', pr: 84, url: 'https://github.com/fatmuh/lakar/pull/84' },
      { badge: 'new', text: 'Flutter target for export_code', pr: 110, url: 'https://github.com/fatmuh/lakar/pull/110' },
      { badge: 'fixed', text: 'Harden sign-in gate against local bypass', pr: 121, url: 'https://github.com/fatmuh/lakar/pull/121' },
      { badge: 'other', text: 'Bump deps', pr: 90, url: 'https://github.com/fatmuh/lakar/pull/90' },
    ]);
  });

  it('fallback git log: `- judul (#N)`', () => {
    expect(parseNotes('- fix(viewer): keep emoji (#108)\n- feat: presets\n- ci: x')).toEqual([
      { badge: 'new', text: 'Presets' },
      { badge: 'fixed', text: 'Keep emoji', pr: 108, url: 'https://github.com/fatmuh/lakar/pull/108' },
    ]);
  });

  it('catatan tulisan tangan: badge dari heading, termasuk file rilis yang sungguhan', () => {
    expect(parseNotes('Intro.\n\n## Fixed\n- Cursor jumps\n## Before you update\n- Sign in once\n## New\n- Teams\n- fix: typo\n## Notes\n- Thanks')).toEqual([
      { badge: 'breaking', text: 'Sign in once' },
      { badge: 'new', text: 'Teams' },
      { badge: 'fixed', text: 'Cursor jumps' },
      { badge: 'fixed', text: 'Typo' },
      { badge: 'other', text: 'Thanks' },
    ]);
    const dir = new URL('../../../apps/desktop/release-notes/', import.meta.url);
    for (const f of readdirSync(dir)) expect(parseNotes(readFileSync(new URL(f, dir), 'utf8')).filter((c) => c.badge === 'other'), f).toEqual([]);
  });

  it('body kosong / hanya Full Changelog (nightly tanpa commit baru) → tanpa entri', () => {
    expect(parseNotes(null)).toEqual([]);
    expect(parseNotes('\n\n**Full Changelog**: https://github.com/fatmuh/lakar/compare/a...b')).toEqual([]);
  });
});

const rel = (tag: string, p: Partial<GithubRelease> = {}): GithubRelease => ({
  tag_name: tag,
  body: "## What's Changed\n* feat: thing by @fatmuh in https://github.com/fatmuh/lakar/pull/1",
  draft: false,
  prerelease: tag.startsWith('nightly'),
  published_at: '2026-11-28T08:12:00Z',
  html_url: `https://github.com/fatmuh/lakar/releases/tag/${tag}`,
  target_commitish: 'main',
  assets: [],
  ...p,
});

describe('splitReleases', () => {
  it('v* → stable, nightly-<ts> → nightly (versi dari aset + sha pendek), draft dan tag lain dibuang, terbaru di atas', () => {
    const s = splitReleases([
      rel('v0.1.8', { published_at: '2026-11-21T03:04:00Z' }),
      rel('nightly-202612010139', {
        published_at: '2026-11-30T18:39:00Z',
        target_commitish: '8da7b3972f94aa9457faadfface1fb9051a53f5c',
        assets: [{ name: 'SHA256SUMS.txt' }, { name: 'Lakar_0.2.1-nightly.202612010139_x64-setup.exe' }],
      }),
      rel('v0.2.0', { published_at: '2026-11-28T08:12:00Z' }),
      rel('v0.3.0', { draft: true }),
      rel('nightly'),
    ]);
    expect(s.stable.map((r) => r.version)).toEqual(['v0.2.0', 'v0.1.8']);
    expect(s.nightly).toHaveLength(1);
    expect(s.nightly[0]).toMatchObject({ tag: 'nightly-202612010139', version: '0.2.1-nightly.202612010139', commit: '8da7b39', prerelease: true });
    expect(s.stable[0]!.commit).toBeUndefined();
  });

  it('channelOf', () => {
    expect(channelOf('v1.0.0')).toBe('stable');
    expect(channelOf('nightly-202612010139')).toBe('nightly');
    expect(channelOf('nightly')).toBeNull();
    expect(channelOf('release-1')).toBeNull();
  });
});

/** Fetch GitHub palsu: antrean respons; `calls` mencatat URL. */
function fakeGithub(script: (() => Response | Promise<Response>)[]) {
  const calls: string[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(url));
    const next = script.shift();
    if (!next) throw new Error('no more responses');
    if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    return next();
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lakar-changelog-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('ChangelogService', () => {
  it('satu fetch mengisi kedua kanal; salinan segar dipakai tanpa fetch ulang sampai TTL / refresh', async () => {
    let now = Date.parse('2026-12-01T00:00:00Z');
    const gh = fakeGithub([json([rel('v0.2.0'), rel('nightly-202612010139')]), json([rel('v0.2.1'), rel('v0.2.0')])]);
    const s = new ChangelogService({ fetch: gh.fetch, now: () => now, ttlMs: 60_000 });
    const stable = await s.get('stable');
    expect(stable.releases.map((r) => r.tag)).toEqual(['v0.2.0']);
    expect(stable.savedAt).toBe('2026-12-01T00:00:00.000Z');
    expect(stable.error).toBeUndefined();
    expect(stable.releasesUrl).toBe('https://github.com/fatmuh/lakar/releases');
    expect((await s.get('nightly')).releases.map((r) => r.tag)).toEqual(['nightly-202612010139']);
    expect(gh.calls).toHaveLength(1);
    expect(gh.calls[0]).toBe('https://api.github.com/repos/fatmuh/lakar/releases?per_page=100&page=1');
    now += 120_000;
    expect((await s.get('stable')).releases.map((r) => r.tag)).toEqual(['v0.2.1', 'v0.2.0']);
    expect(gh.calls).toHaveLength(2);
  });

  it('halaman penuh (100) → halaman berikutnya diambil', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => rel(`nightly-2026110${String(i).padStart(5, '0')}`));
    const gh = fakeGithub([json(page1), json([rel('v0.1.0')])]);
    const s = new ChangelogService({ fetch: gh.fetch });
    expect((await s.get('stable')).releases).toHaveLength(1);
    expect(gh.calls[1]).toContain('page=2');
  });

  it('refresh gagal tidak mengosongkan daftar: salinan terakhir + error; sukses berikutnya menghapus error', async () => {
    const gh = fakeGithub([
      json([rel('v0.2.0')]),
      () => {
        throw new TypeError('fetch failed');
      },
      json([rel('v0.2.0')]),
    ]);
    const s = new ChangelogService({ fetch: gh.fetch });
    await s.get('stable');
    const failed = await s.get('stable', { refresh: true });
    expect(failed.releases.map((r) => r.tag)).toEqual(['v0.2.0']);
    expect(failed.savedAt).toBeDefined();
    expect(failed.error).toMatchObject({ kind: 'network' });
    // Setelah gagal, permintaan biasa mencoba lagi (tidak dianggap segar).
    const ok = await s.get('stable');
    expect(ok.error).toBeUndefined();
    expect(gh.calls).toHaveLength(3);
  });

  it('belum pernah dimuat + gagal → releases kosong tanpa savedAt; rate limit / timeout / HTTP dibedakan', async () => {
    const rate = new ChangelogService({ fetch: fakeGithub([json({ message: 'rate' }, 403, { 'x-ratelimit-remaining': '0' })]).fetch });
    const r = await rate.get('nightly');
    expect(r).toMatchObject({ channel: 'nightly', releases: [], error: { kind: 'rate-limited' } });
    expect(r.savedAt).toBeUndefined();
    expect((await new ChangelogService({ fetch: fakeGithub([json({}, 429)]).fetch }).get('stable')).error?.kind).toBe('rate-limited');
    expect((await new ChangelogService({ fetch: fakeGithub([json({}, 500)]).fetch }).get('stable')).error?.kind).toBe('http');
    const hang = (async (_u: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
      })) as typeof fetch;
    expect((await new ChangelogService({ fetch: hang, timeoutMs: 30 }).get('stable')).error?.kind).toBe('timeout');
  });

  it('salinan disk dipakai setelah restart saat GitHub tidak terjangkau', async () => {
    const dataDir = join(dir, 'persist');
    const first = new ChangelogService({ dataDir, fetch: fakeGithub([json([rel('v0.2.0'), rel('nightly-202612010139')])]).fetch });
    await first.get('stable');
    expect(JSON.parse(await readFile(join(dataDir, 'changelog.json'), 'utf8')).stable.releases[0].tag).toBe('v0.2.0');
    // Restart sesudah TTL: salinan disk tidak segar lagi → ambil ulang, gagal → salinan disk + error.
    const offline = new ChangelogService({
      dataDir,
      now: () => Date.now() + 3_600_000,
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as typeof fetch,
    });
    const n = await offline.get('nightly');
    expect(n.releases.map((r) => r.tag)).toEqual(['nightly-202612010139']);
    expect(n.savedAt).toBeDefined();
    expect(n.error?.kind).toBe('network');
  });

  it('permintaan bersamaan berbagi satu fetch', async () => {
    const gh = fakeGithub([json([rel('v0.2.0')])]);
    const s = new ChangelogService({ fetch: gh.fetch });
    await Promise.all([s.get('stable'), s.get('nightly'), s.get('stable')]);
    expect(gh.calls).toHaveLength(1);
  });
});

describe('GET /viewer/changelog', () => {
  const app = () => {
    const a = Fastify();
    const gh = fakeGithub([json([rel('v0.2.0'), rel('nightly-202612010139')]), json([rel('v0.2.1')])]);
    registerChangelogRoutes(a, { service: new ChangelogService({ fetch: gh.fetch }) });
    // Pola handler error daemon: LakarError → 400 SCHEMA_INVALID.
    a.setErrorHandler((err, _req, reply) => reply.code(400).send({ ok: false, error: { code: (err as { code?: string }).code, message: (err as Error).message } }));
    return { a, gh };
  };

  it('channel default stable; nightly; refresh=1 memaksa ambil ulang', async () => {
    const { a, gh } = app();
    const res = await a.inject({ method: 'GET', url: '/viewer/changelog' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, data: { channel: 'stable', releases: [{ tag: 'v0.2.0', changes: [{ badge: 'new', text: 'Thing', pr: 1 }] }] } });
    expect((await a.inject({ method: 'GET', url: '/viewer/changelog?channel=nightly' })).json().data.releases[0].tag).toBe('nightly-202612010139');
    expect(gh.calls).toHaveLength(1);
    expect((await a.inject({ method: 'GET', url: '/viewer/changelog?channel=stable&refresh=1' })).json().data.releases[0].tag).toBe('v0.2.1');
    await a.close();
  });

  it('channel tidak dikenal → 400 SCHEMA_INVALID', async () => {
    const { a } = app();
    const res = await a.inject({ method: 'GET', url: '/viewer/changelog?channel=beta' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('SCHEMA_INVALID');
    await a.close();
  });
});
