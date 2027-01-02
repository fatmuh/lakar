// Route `POST /viewer/icons/add` (tool add_icons), combined search, icon reference gate, and paste across files.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildServer, loadConfig } from './index.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'lakar-icons-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

const LINE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14"/></svg>';
const TWO = '<svg viewBox="0 0 24 24"><path fill="red" d="M0 0h4v4z"/><path fill="blue" d="M8 0h4v4z"/></svg>';

async function setup() {
  const config = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/u', pexelsKeyFile: '/nonexistent/lakar-test/p', port: 0, dataDir: await mkdtemp(join(root, 'data-')) };
  const daemon = buildServer({ config, render: {} as never });
  const raw = (url: string, payload: object, headers: Record<string, string> = {}) => daemon.app.inject({ method: 'POST', url, payload, headers });
  const sid = (await raw('/sessions', { client: 'lakar-mcp' })).json().data.sessionId as string;
  const call = async (path: string, body: object = {}): Promise<[number, any]> => {
    const r = await raw(path, body, { 'x-lakar-session': sid });
    return [r.statusCode, r.json().data ?? r.json().error];
  };
  const create = async (name: string) => (await raw('/viewer/docs', { name, board: { preset: 'desktop' } })).json().data.slug as string;
  const ops = async (slug: string, list: object[]) => (await raw(`/viewer/docs/${slug}/ops`, { ops: list })).json();
  const doc = async (slug: string) => (await daemon.app.inject({ method: 'GET', url: `/viewer/docs/${slug}` })).json().data.doc;
  return { ...daemon, raw, call, create, ops, doc };
}

describe('add_icons', () => {
  it('adds to the active document, reports the result, shows in Activity, and the agent can undo it', async () => {
    const t = await setup();
    const slug = await t.create('Coffee');
    expect((await t.call('/viewer/icons/add', { icons: [{ svg: LINE }] }))[1].code).toBe('NO_ACTIVE_DOC');
    await t.call('/docs/open', { slug });
    const [status, r] = await t.call('/viewer/icons/add', { icons: [{ name: 'arrow', svg: LINE }, { svg: TWO }] });
    expect([status, r]).toEqual([200, expect.objectContaining({ slug, rev: 2, icons: [{ lib: 'custom', icon: 'arrow', replaced: false, recolorable: true }, { lib: 'custom', icon: 'icon', replaced: false, recolorable: false }] })]);
    expect(Object.keys((await t.doc(slug)).icons)).toEqual(['arrow', 'icon']);
    const activity = t.activity.recent().flatMap((e) => (e.type === 'call' && e.call.tool === 'add_icons' ? [e.call] : []));
    expect(activity.at(-1)).toMatchObject({ status: 'done', description: 'Add 2 icons' });
    expect((await t.call('/viewer/undo', {}))[0]).toBe(200);
    expect((await t.doc(slug)).icons).toBeUndefined();
  });

  it('one broken SVG → nothing is added; name in use → CONFLICT, replace:true replaces', async () => {
    const t = await setup();
    const slug = await t.create('Coffee');
    await t.call('/docs/open', { slug });
    const [bad, err] = await t.call('/viewer/icons/add', { icons: [{ name: 'a', svg: LINE }, { name: 'b', svg: '<p>x</p>' }] });
    expect([bad, err.code, err.message]).toEqual([400, 'SCHEMA_INVALID', expect.stringContaining('icons[1] (b)')]);
    expect((await t.doc(slug)).icons).toBeUndefined();
    await t.call('/viewer/icons/add', { icons: [{ name: 'a', svg: LINE }] });
    expect((await t.call('/viewer/icons/add', { icons: [{ name: 'a', svg: TWO }] }))[1].code).toBe('CONFLICT');
    expect((await t.call('/viewer/icons/add', { icons: [{ name: 'a', svg: TWO }], replace: true }))[1].icons[0]).toMatchObject({ icon: 'a', replaced: true });
    expect((await t.doc(slug)).icons.a.paths).toHaveLength(2);
  });

  it('icon_search: document icons first within the same limit; lib custom = document icons only', async () => {
    const t = await setup();
    await t.call('/docs/open', { slug: await t.create('Coffee') });
    await t.call('/viewer/icons/add', { icons: [{ name: 'house-coffee', svg: LINE }] });
    const all = (await t.call('/icons/search', { query: 'house', limit: 3 }))[1].results;
    expect(all).toHaveLength(3);
    expect(all.slice(0, 2)).toMatchObject([{ lib: 'custom', icon: 'house-coffee' }, { lib: 'lucide', icon: 'house' }]);
    expect((await t.call('/icons/search', { query: '*', lib: 'custom' }))[1].results).toEqual([{ lib: 'custom', icon: 'house-coffee' }]);
    expect((await t.call('/icons/search', { query: 'house', lib: 'lucide', limit: 1 }))[1].results[0].lib).toBe('lucide');
  });
});

it('a custom node with a missing icon is rejected; pasting into another file brings its icon under a unique name', async () => {
  const t = await setup();
  const [a, b] = [await t.create('Source'), await t.create('Target')];
  const boardOf = async (s: string) => (await t.doc(s)).pages[0].children[0];
  const node = { type: 'icon', name: 'Icon', lib: 'custom', icon: 'arrow', size: 24 };
  expect((await t.ops(a, [{ op: 'add', parentId: (await boardOf(a)).id, node }])).error.code).toBe('ICON_UNKNOWN');
  await t.call('/docs/open', { slug: a });
  await t.call('/viewer/icons/add', { icons: [{ name: 'arrow', svg: LINE }] });
  expect((await t.ops(a, [{ op: 'add', parentId: (await boardOf(a)).id, node }])).ok).toBe(true);
  await t.call('/docs/open', { slug: b });
  await t.call('/viewer/icons/add', { icons: [{ name: 'arrow', svg: TWO }] });

  const copied = (await boardOf(a)).children[0];
  const content = JSON.stringify({ $lakar: 2, nodes: [copied], icons: { arrow: (await t.doc(a)).icons.arrow } });
  const paste = async () => (await t.raw(`/viewer/docs/${b}/paste`, { kind: 'lakar', parentId: (await boardOf(b)).id, content })).json();
  expect((await paste()).ok).toBe(true);
  expect((await boardOf(b)).children[0]).toMatchObject({ lib: 'custom', icon: 'arrow-2' });
  const doc = await t.doc(b);
  expect(Object.keys(doc.icons)).toEqual(['arrow', 'arrow-2']);
  expect(doc.icons['arrow-2']).toEqual((await t.doc(a)).icons.arrow);
});
