// Agent flow from a selection (epic agen-di-canvas story 4): a real lakard (Lakar Chromium) + the Lakar MCP server.
// The user selects a fixture board through the viewer route, a test agent calls get_selection → read_skill selection →
// open_doc → execute the variant example from the skill; the /viewer/events subscriber gets the events, History records the
// agent commit, and a manual edit made mid-flow stays. Then the consistency check (read-only block) on the selected frames.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { summaryText } from '@lakar/schema';
import { createLakarMcpServer } from './index.js';
import { loadConfig, startDaemon, type RunningDaemon } from '../../daemon/src/index.ts';
import { splitCode } from '../../skills/src/index.ts';
import { chromiumInstalled } from '../../../tests/support/browser.ts';
import { postJson } from '../../../tests/support/http.ts';
import { READ_ONLY_MARK, SELECTION_FIXTURE, withSelection } from '../../../tests/support/selection-fixture.ts';

const baseConfig = { ...loadConfig({}), unsplashKeyFile: '/nonexistent/lakar-test/unsplash-access-key', pexelsKeyFile: '/nonexistent/lakar-test/pexels-api-key' };
const browsersPath = process.env.LAKAR_BROWSERS_PATH || baseConfig.browsersPath;
const browserInstalled = chromiumInstalled(browsersPath);

const SLUG = 'coffee-variants';
const WINDOW = 'w1';

type StreamEvent = { event: string; data: any };

/** SSE subscriber of /viewer/events: parsed events + wait for a matching one. */
async function subscribe(base: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/viewer/events`, { signal: ac.signal });
  if (!res.ok || !res.body) throw new Error(`/viewer/events HTTP ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const events: StreamEvent[] = [];
  let buf = '';
  let waiters: (() => void)[] = [];
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(chunk)?.[1];
          const data = /^data: (.*)$/m.exec(chunk)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
        const w = waiters;
        waiters = [];
        w.forEach((f) => f());
      }
    } catch {
      // cancelled
    }
  })();
  const waitFor = async (pred: (e: StreamEvent) => boolean, label: string): Promise<StreamEvent> => {
    const t0 = Date.now();
    for (;;) {
      const hit = events.find(pred);
      if (hit) return hit;
      if (Date.now() - t0 > 20_000) throw new Error(`event did not arrive: ${label}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 200);
      });
    }
  };
  await waitFor((e) => e.event === 'hello', 'hello');
  return { events, waitFor, close: async () => (ac.abort(), await pump) };
}

const text = (r: any) => (r.content as { type: string; text: string }[]).find((c) => c.type === 'text')!.text;

describe.skipIf(!browserInstalled)('agent flow from a selection: get_selection → execute variants → live canvas + History', () => {
  let d: RunningDaemon;
  let dataDir: string;

  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'lakar-selection-flow-'));
    d = await startDaemon({ ...baseConfig, port: 0, dataDir, browsersPath });
    await d.warmed;
  }, 60_000);

  afterAll(async () => {
    await d?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
  });

  const req = async (method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) => {
    const r = await fetch(`${d.url}${path}`, {
      method,
      headers: { 'x-lakar-origin': WINDOW, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const getDoc = async () => (await req('GET', `/viewer/docs/${SLUG}`)).body.data.doc;

  it('viewer selection → get_selection → execute 390/768 variants; live events, History, manual edit stays; then consistency check', async () => {
    // Fixture document (a design that existed before the user asked for variants).
    const designer = (await postJson(d.url, '/sessions', { client: 'fixture' })).body.data.sessionId as string;
    expect((await postJson(d.url, '/docs/open', { slug: SLUG }, designer)).body.ok).toBe(true);
    const f = (await postJson(d.url, '/execute', { code: SELECTION_FIXTURE, description: 'coffee home fixture' }, designer)).body;
    expect(f.ok, JSON.stringify(f.error)).toBe(true);
    const { board, hero, fitur, cards } = f.data.value as { board: string; hero: string; fitur: string; cards: string[] };
    const sourceBefore = (await getDoc()).pages[0].children.find((b: any) => b.id === board);

    const stream = await subscribe(d.url);
    const agent = new Client({ name: 'test-agent', version: '0' });
    try {
      // The user selects a board on the canvas (the viewer sends the selection).
      const put = await req('PUT', `/viewer/docs/${SLUG}/selection`, { addresses: [board] });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
      await stream.waitFor((e) => e.event === 'selection' && e.data.selection.slug === SLUG, 'selection');

      const [ct, st] = InMemoryTransport.createLinkedPair();
      await createLakarMcpServer(d.url).connect(st);
      await agent.connect(ct);

      // 1. The agent reads the selection (session not yet open_doc → the document with the latest selection).
      const sel = await agent.callTool({ name: 'get_selection', arguments: {} });
      expect(sel.isError, text(sel)).toBeFalsy();
      const selection = JSON.parse(text(sel));
      expect(selection).toMatchObject({ slug: SLUG, addresses: [board], nodes: [{ id: board, type: 'board', name: 'Kopi / Beranda', boardId: board, bounds: [0, 0, 1440, 658] }] });

      // 2. The selection skill carries the flow and a tested example.
      const skill = text(await agent.callTool({ name: 'read_skill', arguments: { name: 'selection' } }));
      const blocks = splitCode(skill).blocks.filter((b) => b.lang === 'js');
      const variantCode = blocks.find((b) => !b.code.startsWith(READ_ONLY_MARK))!.code;
      const checkCode = blocks.find((b) => b.code.startsWith(READ_ONLY_MARK))!.code;

      // 3. open_doc on the selection slug, then the user edits by hand before the agent writes.
      expect((await agent.callTool({ name: 'open_doc', arguments: { slug: selection.slug } })).isError).toBeFalsy();
      const manual = await req('POST', `/viewer/docs/${SLUG}/ops`, { ops: [{ op: 'update', id: hero, patch: { gap: 32 } }] });
      expect(manual.status, JSON.stringify(manual.body)).toBe(200);
      const manualRev = manual.body.data.rev as number;
      await stream.waitFor((e) => e.event === 'change' && e.data.change.kind === 'edit' && e.data.change.rev === manualRev, 'change edit manual');

      // 4. Execute the variants from the skill with the selection ids.
      const ex = await agent.callTool({ name: 'execute', arguments: { code: withSelection(variantCode, selection.nodes.map((n: any) => n.id)), description: 'responsive variants 390 and 768' } });
      expect(ex.isError, text(ex)).toBeFalsy();
      const lines = text(ex).split('\n');
      const out = JSON.parse(lines[0]!);
      expect(out.rev).toBe(manualRev + 1);
      const variants = out.value as string[];
      expect(variants).toHaveLength(2);
      const head = /^check board ([A-Za-z0-9]{8}), ([A-Za-z0-9]{8}): (.*)$/.exec(lines[1]!);
      expect(head, lines[1]).not.toBeNull();
      expect([head![1], head![2]].sort()).toEqual([...variants].sort());
      // The only warning: LC-07 gap 10 of the deliberate fixture card, copied into each variant.
      expect(head![3]).toBe(summaryText({ error: 0, warning: 2, gate: 0, info: 0 }));

      // The /viewer/events subscriber receives the finished execute call (triggers the canvas remount, story 3).
      const done = await stream.waitFor((e) => e.event === 'call' && e.data.call.tool === 'execute' && e.data.call.status === 'warning' && e.data.call.rev === out.rev, 'execute call finished (LC-07 fixture warning)');
      expect(done.data.call).toMatchObject({ client: 'lakar-mcp', slug: SLUG, description: 'responsive variants 390 and 768' });
      expect([...done.data.call.boards].sort()).toEqual([...variants].sort());
      expect(done.data.call.created).toEqual(expect.arrayContaining(variants));
      await stream.waitFor((e) => e.event === 'call' && e.data.call.tool === 'get_selection' && e.data.call.status === 'done' && e.data.call.target === board, 'call get_selection');

      // History records the agent commit on top of the manual edit.
      const history = (await req('GET', `/viewer/docs/${SLUG}/history`)).body.data.entries as any[];
      expect(history[0]).toMatchObject({ rev: out.rev, description: 'responsive variants 390 and 768', client: 'lakar-mcp' });
      expect(history[1]).toMatchObject({ rev: manualRev, client: 'lakar-viewer' });

      // Document: the source only holds the manual edit, variants = one separate board per width that inherits it.
      const doc = await getDoc();
      const boards = doc.pages[0].children as any[];
      const source = boards.find((b) => b.id === board);
      const heroOf = (b: any) => b.children.find((n: any) => n.name === 'Seksi / Hero');
      expect(heroOf(source).gap).toBe(32);
      expect({ ...source, children: source.children.map((n: any) => (n.id === hero ? { ...n, gap: 24 } : n)) }).toEqual(sourceBefore);
      for (const [i, w] of [390, 768].entries()) {
        const v = boards.find((b) => b.id === variants[i]);
        expect(v).toMatchObject({ name: `Kopi / Beranda / ${w}`, width: w, screen: w < 600 ? 'mobile' : 'landing', expectedSize: { width: w } });
        expect(heroOf(v).gap).toBe(32);
        const fit = v.children.find((n: any) => n.name === 'Seksi / Fitur');
        expect(fit.layout).toBe(w < 600 ? 'column' : 'row');
        // Tokenized padding: token elements are kept, only numeric horizontal elements are trimmed.
        expect(fit.children[0].padding).toEqual([{ $token: 'spacing.card' }, w < 600 ? 20 : 24]);
      }

      // 5. Consistency check on the selected frames: read-only, rev unchanged, fixture findings reported.
      await req('PUT', `/viewer/docs/${SLUG}/selection`, { addresses: [fitur] });
      const sel2 = JSON.parse(text(await agent.callTool({ name: 'get_selection', arguments: {} })));
      expect(sel2.addresses).toEqual([fitur]);
      const ck = await agent.callTool({ name: 'execute', arguments: { code: withSelection(checkCode, [sel2.nodes[0].id]), description: 'check selection consistency' } });
      expect(ck.isError, text(ck)).toBeFalsy();
      const report = JSON.parse(text(ck).split('\n')[0]!);
      expect(report.rev).toBe(out.rev);
      expect(report.check).toBeUndefined();
      const v = report.value;
      // Tokenized peer (card title) and document token value without a peer (gap 24 = spacing.card, through getTokens).
      expect(v.literal).toEqual([
        expect.objectContaining({ id: fitur, name: 'Seksi / Fitur', prop: 'gap', value: 24, token: 'spacing.card' }),
        expect.objectContaining({ name: 'Judul', prop: 'color', value: '#0F766E', token: 'colors.accent' }),
      ]);
      const titleLiteral = v.literal[1];
      expect(v.nearColors).toEqual([{ colors: ['#475467FF', '#475569FF'], nodes: expect.any(Array) }]);
      expect(v.nearColors[0].nodes).toHaveLength(3);
      expect(v.uneven).toEqual(expect.arrayContaining([expect.objectContaining({ prop: 'gap', nodes: expect.arrayContaining([expect.objectContaining({ id: cards[1], value: 10 })]) })]));
      expect(v.offGrid.map((n: any) => n.id)).toEqual([cards[1]]);
      expect((await req('GET', `/viewer/docs/${SLUG}/history`)).body.data.entries[0].rev).toBe(out.rev);

      // Selecting the whole board: the hero title (parent `Seksi / …`) is not a peer of the card title (`Kartu / …`); the hero gap is already
      // 32 (manual edit) so it differs from spacing.card.
      const whole = await agent.callTool({ name: 'execute', arguments: { code: withSelection(checkCode, [board]), description: 'check board consistency' } });
      expect(JSON.parse(text(whole).split('\n')[0]!).value.literal).toEqual([
        expect.objectContaining({ id: fitur, prop: 'gap', token: 'spacing.card' }),
        expect.objectContaining({ id: titleLiteral.id, token: 'colors.accent' }),
      ]);

      // Separate layout_check on the variants (ticket step): same as the check in the execute response.
      const lc = await agent.callTool({ name: 'layout_check', arguments: { boardId: variants[0] } });
      expect(text(lc)).toMatch(new RegExp(`^layout_check rev ${out.rev}, 1 board \\(${variants[0]}\\): `));
      expect(text(lc).split('\n')[0]!.endsWith(summaryText({ error: 0, warning: 1, gate: 0, info: 0 }))).toBe(true);

      // 6. Two selected frames (not boards) → each copied into a new variant board; sources stay.
      const fx = await agent.callTool({ name: 'execute', arguments: { code: withSelection(variantCode, [hero, fitur]), description: 'responsive hero variants' } });
      expect(fx.isError, text(fx)).toBeFalsy();
      const fLines = text(fx).split('\n');
      const fOut = JSON.parse(fLines[0]!);
      expect(fOut.rev).toBe(out.rev + 1);
      expect(fLines[1]!.endsWith(`: ${summaryText({ error: 0, warning: 2, gate: 0, info: 0 })}`), fLines[1]).toBe(true);
      const after = (await getDoc()).pages[0].children as any[];
      expect(after).toHaveLength(7);
      for (const [i, [name, w]] of ([['Seksi / Hero', 390], ['Seksi / Hero', 768], ['Seksi / Fitur', 390], ['Seksi / Fitur', 768]] as const).entries()) {
        const vb = after.find((b) => b.id === fOut.value[i]);
        expect(vb).toMatchObject({ name: `${name} / ${w}`, width: w, fills: [{ type: 'solid', color: '#FFFFFF' }] });
        expect(vb.children).toHaveLength(1);
        expect(vb.children[0]).toMatchObject({ name, width: 'fill' });
        expect([hero, fitur]).not.toContain(vb.children[0].id);
      }
      expect(heroOf(after.find((b) => b.id === board)).id).toBe(hero);
    } finally {
      await agent.close();
      await stream.close();
    }
  }, 120_000);

  // epic token-tema story 2: import CSS variables and getTokens through the MCP execute tool; the selection skill `literal` check
  // uses the token values of the board effective mode (dark) and the main slot type.
  it('MCP execute: importCssVariables + getTokens; literals match dark mode values, not light values', async () => {
    const agent = new Client({ name: 'token-agent', version: '0' });
    try {
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await createLakarMcpServer(d.url).connect(st);
      await agent.connect(ct);
      expect((await agent.callTool({ name: 'open_doc', arguments: { slug: 'theme-css' } })).isError).toBeFalsy();
      const css = ':root { --colors-bg: #ffffff; --radius-md: 12px; --shadow-card: 0 8px 24px #0003; } [data-theme="dark"] { --colors-bg: #0f0f0f; }';
      const imp = await agent.callTool({ name: 'execute', arguments: { code: `importCssVariables(${JSON.stringify(css)})`, description: 'import tokens from css' } });
      expect(imp.isError, text(imp)).toBeFalsy();
      const impOut = JSON.parse(text(imp).split('\n')[0]!);
      expect(impOut.value.tokens.map((t: any) => `${t.variable}→${t.token}:${t.type}`)).toEqual(['--colors-bg→colors.bg:color', '--radius-md→radius.md:radius']);
      expect(impOut.value.modes).toEqual(['light', 'dark']);
      expect(impOut.value.skipped).toEqual([expect.objectContaining({ source: '--shadow-card', reason: 'unsupported-value' })]);

      const read = await agent.callTool({ name: 'execute', arguments: { code: 'getTokens()', description: 'read document tokens' } });
      const readOut = JSON.parse(text(read).split('\n')[0]!);
      expect(readOut.rev).toBe(impOut.rev);
      expect(readOut.value).toEqual({ tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } }, 'radius.md': { type: 'radius', value: 12 } }, modes: ['light', 'dark'] });

      const mk = await agent.callTool({
        name: 'execute',
        arguments: {
          code:
            "const b = add(null, {type:'board', name:'Dark', x:0, y:0, width:390, height:844, screen:'mobile', themeMode:'dark'});" +
            "add(b, {type:'frame', name:'Dark card', width:100, height:40, fills:[{type:'solid', color:'#0F0F0F'}]});" +
            "add(b, {type:'frame', name:'Light card', width:100, height:40, fills:[{type:'solid', color:'#FFFFFF'}]});" +
            "add(b, {type:'rect', name:'Corner', width:40, height:40, radius:12, fills:[{type:'solid', color:'#123456'}]}); b",
          description: 'dark board with literals',
        },
      });
      expect(mk.isError, text(mk)).toBeFalsy();
      const board = JSON.parse(text(mk).split('\n')[0]!).value as string;
      const skill = text(await agent.callTool({ name: 'read_skill', arguments: { name: 'selection' } }));
      const checkCode = splitCode(skill).blocks.find((b) => b.lang === 'js' && b.code.startsWith(READ_ONLY_MARK))!.code;
      const ck = await agent.callTool({ name: 'execute', arguments: { code: withSelection(checkCode, [board]), description: 'dark token consistency check' } });
      expect(ck.isError, text(ck)).toBeFalsy();
      expect(JSON.parse(text(ck).split('\n')[0]!).value.literal).toEqual([
        expect.objectContaining({ name: 'Dark card', prop: 'fills', value: '#0F0F0F', token: 'colors.bg' }),
        expect.objectContaining({ name: 'Corner', prop: 'radius', value: 12, token: 'radius.md' }),
      ]);
    } finally {
      await agent.close();
    }
  }, 60_000);

  // epic komponen story 3: the agent creates a master + instances through the MCP execute tool, overrides text, edits the master,
  // then removes the master (instances are detached in one rev).
  it('MCP execute: master, instance, text override; editing the master keeps the override; removing the master detaches', async () => {
    const agent = new Client({ name: 'component-agent', version: '0' });
    try {
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await createLakarMcpServer(d.url).connect(st);
      await agent.connect(ct);
      expect((await agent.callTool({ name: 'open_doc', arguments: { slug: 'component-mcp' } })).isError).toBeFalsy();
      const run = async (code: string, description: string) => {
        const r = await agent.callTool({ name: 'execute', arguments: { code, description } });
        expect(r.isError, text(r)).toBeFalsy();
        return JSON.parse(text(r).split('\n')[0]!);
      };
      const made = await run(
        "const b = add(null, {type:'board', name:'Card', x:0, y:0, width:390, height:844, screen:'mobile'});" +
          "const k = add(b, {type:'frame', name:'Card', layout:'column', padding:16}); const t = add(k, {type:'text', name:'Title', content:'Hello', size:16});" +
          "setComponent(k); const a = add(b, {type:'instance', name:'Card A', componentId:k}); const c = add(b, {type:'instance', name:'Card B', componentId:k});" +
          "update(a + '/' + t, {content:'Promo'}); keep.k = k; keep.t = t; keep.a = a; keep.c = c; [a, c]",
        'create the card component',
      );
      await run("update(keep.t, {color:'#B42318'})", 'master title color');
      const read = await run("[get(keep.a + '/' + keep.t), get(keep.c + '/' + keep.t)].map((n) => [n.content, n.color])", 'read instance content');
      expect(read.value).toEqual([['Promo', '#B42318'], ['Hello', '#B42318']]);
      const del = await run('remove(keep.k); find({type:\'instance\'}).length', 'remove the card master');
      expect(del.rev).toBe(read.rev + 1);
      expect(del.value).toBe(0);
      expect(made.value).toHaveLength(2);
    } finally {
      await agent.close();
    }
  }, 60_000);
});
