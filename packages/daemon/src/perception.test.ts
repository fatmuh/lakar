// Persepsi baca-saja (spec-perceptual-parity): /viewer/computed-styles, /viewer/find-nodes, /viewer/tokens,
// dan peningkatan /pages/tree (format/maxNodes/stats/marker instance+virtual). RenderPort palsu.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };

/** Measure palsu: kotak deterministik per node berdasarkan urutan. */
const fakeRender = {
  screenshot: async () => new Uint8Array(),
  measure: async (doc: any, boardId: string) => {
    const b = doc.pages.flatMap((p: any) => p.children).find((x: any) => x.id === boardId);
    const nodes: any[] = [];
    const walk = (n: any, i: number) => {
      nodes.push({ id: n.id, x: 10, y: 20, width: 100, height: 40 });
      (n.children ?? []).forEach(walk);
    };
    nodes.push({ id: b.id, x: 0, y: 0, width: b.width, height: b.height });
    b.children.forEach(walk);
    return { width: b.width, height: b.height, nodes, texts: [] };
  },
} as never;

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-perception-test-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await mkdtemp(join(root, 'data-'));
  const daemon = buildServer({ config: { ...baseConfig, port: 0, dataDir }, render: fakeRender });
  const { app } = daemon;
  const post = (url: string, payload?: unknown, session?: string) =>
    app.inject({ method: 'POST', url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: session ? { 'x-lakar-session': session } : {} });
  const session = async () => (await post('/sessions', { client: 'lakar-mcp' })).json().data.sessionId as string;
  const create = async (name: string) => {
    const r = await post('/viewer/docs', { name, board: { preset: 'mobile' } });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slug as string;
  };
  const ops = async (slug: string, list: unknown[]) => {
    const r = await post(`/viewer/docs/${slug}/ops`, { ops: list });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data;
  };
  const open = async (s: string, slug: string) => {
    const r = await post('/docs/open', { slug }, s);
    expect(r.statusCode, r.body).toBe(200);
  };
  return { ...daemon, post, session, create, ops, open };
}

/** Fixture: master komponen Card (teks T ber-token warna, radius ber-token) + instance dengan prop title + teks biasa. */
async function fixture(t: Awaited<ReturnType<typeof setup>>, slug: string) {
  const r1 = await t.ops(slug, [
      { op: 'setTokens', tokens: { 'colors.brand': { type: 'color', value: '#0057FF', modes: { dark: '#88AAFF' } }, 'radius.md': { type: 'radius', value: 12 } } },
      { op: 'setTokenModes', modes: ['light', 'dark'] },
      { op: 'add', parentId: null, node: { type: 'board', name: 'Home', x: 0, y: 0, width: 400, height: 800, screen: 'app' }, ref: 'b' },
      { op: 'add', parentId: '@b', node: { type: 'frame', name: 'Card', layout: 'column', radius: { $token: 'radius.md' }, width: 200, height: 100 }, ref: 'm' },
      { op: 'add', parentId: '@m', node: { type: 'text', name: 'Title', content: 'Default title', color: { $token: 'colors.brand' }, size: 20 }, ref: 't' },
      { op: 'add', parentId: '@b', node: { type: 'text', name: 'Plain note', content: 'Just a note', size: 14 }, ref: 'p' },
  ]);
  // Fase dua dengan ID minted nyata: ref @… tidak disubstitusi di dalam binds/props instance.
  const r2 = await t.ops(slug, [
      { op: 'setComponent', id: r1.refs.m, component: { props: [{ name: 'title', type: 'text', default: 'Default title', binds: [{ nodeId: r1.refs.t, prop: 'content' }] }], slots: [] } },
      { op: 'add', parentId: r1.refs.b, node: { type: 'instance', name: 'Card instance', componentId: r1.refs.m, props: { title: 'Custom hello' } }, ref: 'i' },
  ]);
return { board: r1.refs.b as string, master: r1.refs.m as string, text: r1.refs.t as string, inst: r2.refs.i as string, plain: r1.refs.p as string };
}

describe('POST /viewer/computed-styles', () => {
  it('node biasa: nilai efektif + bounds terukur; tanpa tokenSources untuk properti literal', async () => {
    const t = await setup();
    const slug = await t.create('Persepsi');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/computed-styles', { ids: [f.plain] }, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.docId).toBeTruthy();
    expect(d.slug).toBe(slug);
    const n = d.nodes[0];
    expect(n.requestedId).toBe(f.plain);
    expect(n.address).toBe(f.plain);
    expect(n.type).toBe('text');
    expect(n.mode).toBe('light');
    expect(n.bounds).toEqual([10, 20, 100, 40]);
    expect(n.node.content).toBe('Just a note');
    expect(n.tokenSources).toBeUndefined();
    expect(n.virtual).toBeUndefined();
  });

  it('root instance: mode per board, virtual content composite, tokenSources provenance, component context', async () => {
    const t = await setup();
    const slug = await t.create('Persepsi2');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/computed-styles', { ids: [f.inst, `${f.inst}/${f.text}`], includeBounds: false }, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    const [rootInst, inner] = d.nodes;
    // Root instance: component context + propCount di tree tidak, tetapi component.instanceId ada.
    expect(rootInst.address).toBe(f.inst);
    expect(rootInst.component.instanceId).toBe(f.inst);
    expect(rootInst.component.componentName).toBe('Card');
    // Nilai efektif radius dari token radius.md.
    expect(rootInst.node.radius).toBe(12);
    expect(rootInst.tokenSources.radius.token).toBe('radius.md');
    expect(rootInst.tokenSources.radius.value).toBe(12);
    // Anak virtual: alamat komposit, prop title ter-apply, warna dari token.
    expect(inner.address).toBe(`${f.inst}/${f.text}`);
    expect(inner.virtual).toBe(true);
    expect(inner.id).toBe(f.text);
    expect(inner.node.content).toBe('Custom hello');
    expect(inner.node.color).toBe('#0057FF');
    expect(inner.tokenSources.color.token).toBe('colors.brand');
    expect(inner.tokenSources.color.value).toBe('#0057FF');
    expect(inner.component.componentId).toBe(f.master);
    // Tanpa bounds saat includeBounds:false.
    expect(inner.bounds).toBeUndefined();
  });

  it('mode paksa dark: tokenSources dan nilai efektif mengikuti mode dark', async () => {
    const t = await setup();
    const slug = await t.create('Persepsi3');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/computed-styles', { ids: [`${f.inst}/${f.text}`], mode: 'dark', includeBounds: false }, s);
    expect(r.statusCode, r.body).toBe(200);
    const n = r.json().data.nodes[0];
    expect(n.mode).toBe('dark');
    expect(n.node.color).toBe('#88AAFF');
    expect(n.tokenSources.color.value).toBe('#88AAFF');
    expect(n.tokenSources.color.baseValue).toBe('#0057FF');
  });

  it('missing: sebagian id tidak ada → missing; semua tidak ada → NOT_FOUND 404', async () => {
    const t = await setup();
    const slug = await t.create('Persepsi4');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const partial = await t.post('/viewer/computed-styles', { ids: [f.plain, 'Xxxxxxx9'], includeBounds: false }, s);
    expect(partial.statusCode).toBe(200);
    expect(partial.json().data.missing).toEqual([{ requestedId: 'Xxxxxxx9', reason: 'NOT_FOUND' }]);
    const all = await t.post('/viewer/computed-styles', { ids: ['Xxxxxxx9'], includeBounds: false }, s);
    expect(all.statusCode).toBe(404);
    expect(all.json().error.code).toBe('NOT_FOUND');
  });

  it('validasi: ids kosong/lebih 20/field asing → VALIDATION 400', async () => {
    const t = await setup();
    const slug = await t.create('Persepsi5');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    expect((await t.post('/viewer/computed-styles', { ids: [] }, s)).statusCode).toBe(400);
    expect((await t.post('/viewer/computed-styles', { ids: Array.from({ length: 21 }, (_, i) => `x${i}`) }, s)).statusCode).toBe(400);
    expect((await t.post('/viewer/computed-styles', { ids: [f.plain], bogus: 1 }, s)).statusCode).toBe(400);
  });
});

describe('POST /viewer/find-nodes', () => {
  it('text substring case-insensitive + total/truncated + preview', async () => {
    const t = await setup();
    const slug = await t.create('Find1');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/find-nodes', { text: 'note' }, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.total).toBe(1);
    expect(d.truncated).toBe(false);
    expect(d.nodes[0].address).toBe(f.plain);
    expect(d.nodes[0].preview).toBe('Just a note');
    expect(d.nodes[0].matched).toContain('text');
    expect(d.query.text).toBe('note');
  });

  it('token usage: node virtual dalam instance ikut cocok dengan alamat komposit', async () => {
    const t = await setup();
    const slug = await t.create('Find2');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/find-nodes', { token: 'colors.brand' }, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    const addrs = d.nodes.map((n: any) => n.address);
    // Master Tttttt01 dan salinan virtual Iiiiiii1/Tttttt01 sama-sama mereferensikan token.
    expect(addrs).toContain(f.text);
    expect(addrs).toContain(`${f.inst}/${f.text}`);
    const virt = d.nodes.find((n: any) => n.address === `${f.inst}/${f.text}`);
    expect(virt.virtual).toBe(true);
    expect(virt.matched.some((m: string) => m.startsWith('token:'))).toBe(true);
  });

  it('styles exact pada nilai resolved + type filter + scope within instance', async () => {
    const t = await setup();
    const slug = await t.create('Find3');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const byStyle = await t.post('/viewer/find-nodes', { styles: { color: '#0057FF' } }, s);
    expect(byStyle.json().data.total).toBeGreaterThanOrEqual(2);
    const byType = await t.post('/viewer/find-nodes', { styles: { color: '#0057FF' }, type: 'text', within: f.inst }, s);
    const scoped = byType.json().data;
    // Scope instance: hanya salinan di dalam instance, bukan master.
    expect(scoped.nodes.map((n: any) => n.address)).toEqual([`${f.inst}/${f.text}`]);
  });

  it('props matcher melihat {$token} mentah; tanpa kriteria → VALIDATION', async () => {
    const t = await setup();
    const slug = await t.create('Find4');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/find-nodes', { props: { radius: { $token: 'radius.md' } } }, s);
    expect(r.statusCode, r.body).toBe(200);
    const addrs = r.json().data.nodes.map((n: any) => n.address);
    expect(addrs).toContain(f.master);
    expect((await t.post('/viewer/find-nodes', {}, s)).statusCode).toBe(400);
  });

  it('limit memotong nodes tetapi total penuh + truncated:true', async () => {
    const t = await setup();
    const slug = await t.create('Find5');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/find-nodes', { type: 'text', limit: 1 }, s);
    const d = r.json().data;
    expect(d.total).toBeGreaterThanOrEqual(2);
    expect(d.nodes.length).toBe(1);
    expect(d.truncated).toBe(true);
  });
});

describe('POST /viewer/tokens', () => {
  it('daftar token + modes; uses menghitung referensi di master, instance, dan node biasa', async () => {
    const t = await setup();
    const slug = await t.create('Tokens1');
    const f = await fixture(t, slug);
    // Node biasa memakai token juga.
    await t.ops(slug, [{ op: 'update', id: f.plain, patch: { color: { $token: 'colors.brand' } } }]);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/tokens', { includeUses: true }, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.modes).toEqual(['light', 'dark']);
    expect(d.count).toBe(2);
    const brand = d.tokens.find((x: any) => x.name === 'colors.brand');
    expect(brand.type).toBe('color');
    expect(brand.value).toBe('#0057FF');
    expect(brand.effective.dark).toBe('#88AAFF');
    expect(brand.effective.light).toBe('#0057FF');
    const ids = brand.uses.nodes.map((u: any) => u.nodeId ?? u.address ?? u.id);
    expect(ids).toContain(f.text);
    expect(ids).toContain(f.plain);
    expect(brand.uses.count).toBeGreaterThanOrEqual(2);
    const radius = d.tokens.find((x: any) => x.name === 'radius.md');
    expect(radius.uses.nodes.some((u: any) => u.nodeId === f.master)).toBe(true);
  });

  it('token tak terpakai tetap muncul dengan count 0; type filter membatasi', async () => {
    const t = await setup();
    const slug = await t.create('Tokens2');
    const f = await fixture(t, slug);
    await t.ops(slug, [{ op: 'setTokens', tokens: { 'colors.orphan': { type: 'color', value: '#123456' } } }]);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/viewer/tokens', { type: 'color', includeUses: true, maxUses: 1 }, s);
    const d = r.json().data;
    expect(d.tokens.every((x: any) => x.type === 'color')).toBe(true);
    const orphan = d.tokens.find((x: any) => x.name === 'colors.orphan');
    expect(orphan.uses.count).toBe(0);
    const brand = d.tokens.find((x: any) => x.name === 'colors.brand');
    // maxUses 1 memotong daftar tetapi count tetap total.
    expect(brand.uses.nodes.length).toBeLessThanOrEqual(1);
    expect(brand.uses.count).toBeGreaterThanOrEqual(1);
  });
});

describe('/pages/tree peningkatan (spec-perceptual-parity P1)', () => {
  it('kompatibel mundur: input lama {page?, depth?} valid; respons punya children + stats baru', async () => {
    const t = await setup();
    const slug = await t.create('Tree1');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/pages/tree', {}, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(Array.isArray(d.children)).toBe(true);
    expect(d.stats.boardCount).toBe(2);
    expect(d.stats.nodeCount).toBeGreaterThanOrEqual(4);
    expect(d.stats.maxNodes).toBe(1000);
    expect(d.truncatedReasons).toBeUndefined();
  });

  it('marker instance root + virtual pada node hasil ekspansi', async () => {
    const t = await setup();
    const slug = await t.create('Tree2');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/pages/tree', { depth: 4 }, s);
    const d = r.json().data;
    const flat: any[] = [];
    const walk = (n: any) => {
      flat.push(n);
      (n.children ?? []).forEach(walk);
    };
    d.children.forEach(walk);
    const instRoot = flat.find((n) => n.id === f.inst);
    expect(instRoot.instance.componentId).toBe(f.master);
    expect(instRoot.instance.componentName).toBe('Card');
    expect(instRoot.instance.propCount).toBe(1);
    const virt = flat.find((n) => n.id === `${f.inst}/${f.text}`);
    expect(virt.virtual).toBe(true);
    // Node biasa tanpa marker.
    const plain = flat.find((n) => n.id === f.plain);
    expect(plain.virtual).toBeUndefined();
    expect(plain.instance).toBeUndefined();
  });

  it('format outline: teks indentasi dua spasi + field outline ada; children ringkas', async () => {
    const t = await setup();
    const slug = await t.create('Tree3');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/pages/tree', { format: 'outline', depth: 4 }, s);
    const d = r.json().data;
    expect(typeof d.outline).toBe('string');
    const lines = d.outline.split('\n');
    expect(lines[0]).toMatch(/^Board|^Mobile|^\S/);
    expect(lines.some((l: string) => l.startsWith('  '))).toBe(true);
    expect(lines.some((l: string) => l.includes('instance → Card'))).toBe(true);
    expect(lines.some((l: string) => l.includes('virtual'))).toBe(true);
    // Children ringkas: board root dengan childCount, tanpa anak bersarang.
    expect(d.children[0].children).toBeUndefined();
    expect(d.children.some((c: any) => (c.childCount ?? 0) >= 1)).toBe(true);
  });

  it('maxNodes membatasi emisi depth-first dengan truncatedReasons maxNodes', async () => {
    const t = await setup();
    const slug = await t.create('Tree4');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const r = await t.post('/pages/tree', { maxNodes: 2, depth: 5 }, s);
    const d = r.json().data;
    expect(d.stats.returnedNodeCount).toBe(2);
    expect(d.truncated).toBe(true);
    expect(d.truncatedReasons).toContain('maxNodes');
    // stats.nodeCount tetap total penuh.
    expect(d.stats.nodeCount).toBeGreaterThan(2);
  });
});

describe('get_selection alamat komposit (hygiene spec-perceptual-parity)', () => {
  it('deep-selection isi instance tidak lagi missing', async () => {
    const t = await setup();
    const slug = await t.create('Sel1');
    const f = await fixture(t, slug);
    const s = await t.session();
    await t.open(s, slug);
    const put = await app_put_selection(t, slug, [`${f.inst}/${f.text}`]);
    expect(put).toBe(200);
    const r = await t.post('/viewer/selection', {}, s);
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.missing ?? []).toEqual([]);
    expect(d.nodes[0].address).toBe(`${f.inst}/${f.text}`);
    expect(d.nodes[0].type).toBe('text');
    expect(d.nodes[0].bounds).toBeTruthy();
  });
});

/** PUT selection lewat route viewer (memakai instance app dari setup). */
async function app_put_selection(t: Awaited<ReturnType<typeof setup>>, slug: string, addresses: string[]) {
  const r = await t.app.inject({ method: 'PUT', url: `/viewer/docs/${slug}/selection`, payload: { addresses } });
  return r.statusCode;
}
