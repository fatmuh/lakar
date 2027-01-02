import { describe, expect, it } from 'vitest';
import { beginTransaction, createDocument } from '@lakar/core';
import type { CssVariablesParseOptions, CssVariablesPort, DtcgParseOptions, DtcgPort, IconCatalogPort, PhotoInfo, PhotoLibraryPort } from '@lakar/ports';
import { LakarDocument, LakarError, resolveTokens, type BoardNode, type LakarDocument as Doc } from '@lakar/schema';
import { API, API_GLOBALS, MAX_OPS, PACKAGE, photoRefsInCode, runSnippet as runSnippetRaw, type RunOptions, type RunResult } from './index.js';

/** A small fake icon catalog (structural); the real catalog is tested in @lakar/icons and the daemon. */
const FAKE_LIBS: Record<string, { version: string; icons: Record<string, string[]>; aliases: Record<string, string> }> = {
  lucide: {
    version: '1.74.0',
    icons: { house: ['home', 'building'], search: ['find', 'magnifier'], dumbbell: ['gym', 'workout'], ellipsis: ['more'], star: ['favorite'], check: ['done'] },
    aliases: { home: 'house', 'more-horizontal': 'ellipsis' },
  },
  'simple-icons': { version: '16.38.0', icons: { github: ['git'], hive_blockchain: ['hive'] }, aliases: {} },
};
const fakeIcons: IconCatalogPort & { searches: unknown[] } = {
  searches: [],
  versions: { lucide: '1.74.0', 'simple-icons': '16.38.0' },
  canonical(lib, icon) {
    const l = FAKE_LIBS[lib]!;
    const hit = Object.hasOwn(l.icons, icon) ? icon : l.aliases[icon];
    if (hit) return { icon: hit, version: l.version };
    const other = Object.keys(FAKE_LIBS).find((o) => o !== lib && Object.hasOwn(FAKE_LIBS[o]!.icons, icon));
    throw new LakarError('ICON_UNKNOWN', `icon ${JSON.stringify(icon)} is not in ${lib}; suggestions: ${Object.keys(l.icons).slice(0, 3).join(', ')}`, {
      hint: `${other ? `use lib:'${other}'; ` : ''}search with iconSearch() (MCP: icon_search)`,
    });
  },
  search(query, opts = {}) {
    this.searches.push({ query, ...opts });
    const out = [];
    for (const [lib, l] of Object.entries(FAKE_LIBS)) {
      if (opts.lib && opts.lib !== lib) continue;
      for (const [icon, tags] of Object.entries(l.icons)) if (icon.includes(query) || tags.includes(query)) out.push({ lib, icon, tags });
    }
    return out.slice(0, opts.limit ?? 10);
  },
  glyph: () => undefined,
};
/** Fake photo library: one imported photo (the ref from the api.md example). */
const FAKE_PHOTO: PhotoInfo = {
  assetId: 'a'.repeat(64),
  width: 2880,
  height: 1920,
  credit: 'Photo: Sample Photographer / Pexels',
  license: 'Pexels License',
  creator: 'Sample Photographer',
  sourcePageUrl: 'https://www.pexels.com/photo/2014422/',
};
const fakePhotos: PhotoLibraryPort & { asked: string[] } = {
  asked: [],
  resolve(ref) {
    this.asked.push(ref);
    return ref === 'pexels:2014422' || ref === 'unsplash:Kq3wLm8xT0a' ? { ...FAKE_PHOTO } : undefined;
  },
};
/**
 * Fake CSS variables parser (structural): fixed result for stylesheets containing `--colors-bg`, empty otherwise.
 * The real parser (@lakar/render) is tested in render and through `runSnippet` in tests/css-variables-import.test.ts.
 */
const fakeCss: CssVariablesPort & { calls: { css: string; opts: CssVariablesParseOptions | undefined }[] } = {
  calls: [],
  parse(css, opts) {
    this.calls.push({ css, opts });
    if (!css.includes('--colors-bg')) return { entries: [], tokenModes: null, skipped: [{ source: 'body', reason: 'unsupported-selector', detail: 'Only :root and [data-theme="…"] blocks are imported.' }] };
    return {
      entries: [
        { variable: '--colors-bg', token: 'colors.bg', type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' }, status: opts?.tokens?.['colors.bg'] ? 'update' : 'new' },
        { variable: '--radius-md', token: 'radius.md', type: 'radius', value: 12, status: 'new' },
      ],
      tokenModes: opts?.modes?.includes('dark') ? null : ['light', 'dark'],
      skipped: [{ source: '--shadow-card', reason: 'unsupported-value', detail: 'x' }],
    };
  },
};
/**
 * Fake DTCG parser (structural): fixed result for JSON containing `"colors"`, empty otherwise.
 * The real parser (@lakar/codegen) is tested in packages/codegen/src/dtcg.test.ts and tests/dtcg-roundtrip.test.ts.
 */
const fakeDtcg: DtcgPort & { calls: { input: unknown; opts: DtcgParseOptions | undefined }[] } = {
  calls: [],
  parse(input, opts) {
    this.calls.push({ input, opts });
    const has = typeof input === 'string' ? input.includes('"colors"') : false;
    if (!has) return { entries: [], tokenModes: null, skipped: [{ source: 'effects.shadow', reason: 'unsupported-type', detail: 'Type "shadow" is not supported.' }] };
    return {
      entries: [
        { path: 'colors.bg', token: 'colors.bg', type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' }, status: opts?.tokens?.['colors.bg'] ? 'update' : 'new' },
        { path: 'colors.link', token: 'colors.link', type: 'color', value: '#FFFFFF', alias: '{colors.bg}', status: 'new' },
        { path: 'radius-md', token: 'radius-md', type: 'radius', value: 12, status: 'new' },
      ],
      tokenModes: opts?.modes?.includes('dark') ? null : ['light', 'dark'],
      skipped: [{ source: 'effects.shadow', reason: 'unsupported-type', detail: 'x' }],
    };
  },
};
const runSnippet = (code: string, tx: Parameters<typeof runSnippetRaw>[1], opts: Partial<RunOptions> = {}) =>
  runSnippetRaw(code, tx, { icons: fakeIcons, photos: fakePhotos, cssVariables: fakeCss, dtcg: fakeDtcg, ...opts });

const tracer = `const b=add(null,{type:'board',name:'Tracer',x:0,y:0,width:390,height:844,screen:'mobile'}); add(b,{type:'text',name:'Title',content:'Hello from Lakar',size:32})`;
const BOARD = (name = 'B', x = 0, w = 390, h = 844) => `add(null,{type:'board',name:'${name}',x:${x},y:0,width:${w},height:${h},screen:'mobile'})`;
const txFor = (doc: Doc = createDocument()) => beginTransaction(doc, { sessionId: 's' });

function okRun(r: RunResult) {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}\n${r.error.hint}`);
  return r;
}
function errRun(r: RunResult) {
  if (r.ok) throw new Error(`expected a failure, got ${JSON.stringify(r)}`);
  return r.error;
}
/** Run then commit; returns the new document. */
async function commitRun(code: string, doc: Doc = createDocument()) {
  const tx = txFor(doc);
  const r = okRun(await runSnippet(code, tx, { timeoutMs: 5000 }));
  return { r, c: tx.commit('tes') };
}

describe('@lakar/exec', () => {
  it('exports the package name and the full API surface (AD-7)', () => {
    expect(PACKAGE).toBe('@lakar/exec');
    expect(Object.keys(API)).toEqual(['add', 'update', 'replace', 'move', 'duplicate', 'remove', 'setComponent', 'resetOverride', 'detach', 'arrange', 'setTokens', 'setTokenModes', 'setFlows', 'setInteractions', 'getInteractions', 'listFlows', 'renameToken', 'getKeyframes', 'setKeyframes', 'renameKeyframe', 'getFonts', 'setFonts', 'importCssVariables', 'importDtcgTokens', 'get', 'find', 'children', 'getTokens', 'analyze', 'diff', 'place', 'iconSearch', 'photo']);
    for (const [name, fn] of Object.entries(API)) {
      expect(fn.signature.startsWith(`${name}(`), name).toBe(true);
      expect(fn.doc.length, name).toBeGreaterThan(20);
      expect(fn.errors.length, name).toBeGreaterThan(0);
    }
    expect(Object.keys(API_GLOBALS)).toEqual(['keep', 'console']);
  });

  it.each(Object.entries(API))('API example %s succeeds on an empty document and the commit is valid', async (_name, fn) => {
    const { c } = await commitRun(fn.example);
    expect(c.entry).not.toBeNull();
    expect(LakarDocument.safeParse(c.doc).success).toBe(true);
    expect(() => resolveTokens(c.doc)).not.toThrow();
  });

  it('success: the ID is returned synchronously to the snippet, the caller commits', async () => {
    const tx = txFor();
    const r = await runSnippet(`${tracer}; typeof b === 'string' && b.length`, tx);
    expect(r).toEqual({ ok: true, value: 8, logs: [], keep: {} });
    const c = tx.commit('tracer');
    expect(c.created.map((x) => x.name)).toEqual(['Tracer', 'Title']);
    expect((c.doc.pages[0]!.children[0] as BoardNode).children[0]).toMatchObject({ type: 'text', content: 'Hello from Lakar' });
  });

  it('all ops in one snippet: opsSummary and created are correct', async () => {
    const { c } = await commitRun(`
      setTokens({'colors.a': '#111111'});
      const b = ${BOARD('Home')};
      const f = add(b, {type:'frame', name:'Card', layout:'column'});
      const t = add(b, {type:'text', name:'Title', content:'x', size:12});
      update(t, {size: 20, color: {$token:'colors.a'}});
      move(t, f);
      const r = add(f, {type:'rect', name:'Box', width:10, height:10});
      replace(r, {type:'ellipse', name:'Round', width:10, height:10});
      const f2 = duplicate(f, {name:'Card 2'});
      remove(children(f2)[1].id);
    `);
    expect(c.entry!.opsSummary).toBe('setTokens×1, add×4, update×1, move×1, replace×1, duplicate×1, remove×1');
    expect(c.created.map((x) => x.path)).toEqual([
      ['Home'],
      ['Home', 'Card'],
      ['Home', 'Card', 'Title'],
      ['Home', 'Card', 'Round'],
      ['Home', 'Card 2'],
      ['Home', 'Card 2', 'Title'],
    ]);
  });

  describe('reading the model', () => {
    const SETUP = `
      const b = ${BOARD('Home')};
      const f = add(b, {type:'frame', name:'Hero', layout:'column'});
      const t = add(f, {type:'text', name:'Title', content:'Hello', size:32, color:{$token:'colors.a'}});
      const k = add(b, {type:'text', name:'Title', content:'More', size:12});
      setTokens({'colors.a': '#111111'});
    `;
    const read = async (expr: string) => okRun(await runSnippet(`${SETUP}; ${expr}`, txFor())).value as any;

    it('get: stored properties (tokens as they are) + parentId/path/childIds, without children', async () => {
      const v = await read('[get(t), get(f), get(b)]');
      expect(v[0]).toEqual({
        type: 'text', name: 'Title', content: 'Hello', size: 32, color: { $token: 'colors.a' },
        id: expect.any(String), parentId: expect.any(String), path: ['Home', 'Hero', 'Title'],
      });
      expect(v[1].childIds).toEqual([v[0].id]);
      expect(v[1]).not.toHaveProperty('children');
      expect(v[2].parentId).toBeNull();
      expect(v[2].childIds).toHaveLength(2);
    });

    it('children(id) and children(null) in document order', async () => {
      const v = await read('[children(b).map(n => n.name), children(null).map(n => n.name), children(t)]');
      expect(v).toEqual([['Hero', 'Title'], ['Home'], []]);
    });

    it('find: exact type/name string/RegExp/within, document order', async () => {
      const v = await read(`[
        find({name:'Title'}).map(n => n.content),
        find({name:'Tit'}).length,
        find({name:/^tit/i, type:'text'}).map(n => n.content),
        find({within: f}).map(n => n.content),
        find().length,
        find({type:'frame'}).map(n => n.name),
      ]`);
      expect(v).toEqual([['Hello', 'More'], 0, ['Hello', 'More'], ['Hello'], 4, ['Hero']]);
    });

    it('reads see changes from the same snippet; mutating a view does not change the document', async () => {
      const v = await read(`update(t, {size: 40}); const g = get(t); g.size = 1; g.path.push('x'); [get(t).size, get(t).path.length]`);
      expect(v).toEqual([40, 3]);
    });

    it('missing ID → NOT_FOUND; not an ID → SCHEMA_INVALID; unknown query key → SCHEMA_INVALID + key list', async () => {
      expect(errRun(await runSnippet(`${SETUP}; get('ZZZZZZZZ')`, txFor())).code).toBe('NOT_FOUND');
      expect(errRun(await runSnippet(`${SETUP}; get('Title')`, txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet(`${SETUP}; children(42)`, txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet(`${SETUP}; find({within:'ZZZZZZZZ'})`, txFor())).code).toBe('NOT_FOUND');
      const e = errRun(await runSnippet(`${SETUP}; find({title:'x'})`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.message).toContain('title');
      expect(e.hint).toMatch(/type, name, within/);
    });

    it('a view reused in update/add → SCHEMA_INVALID + read-only hint', async () => {
      const e = errRun(await runSnippet(`${SETUP}; update(k, {...get(t)})`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toMatch(/parentId\/path\/childIds\/measuredHeight are read-only/);
      const e2 = errRun(await runSnippet(`${SETUP}; add(b, {type:'frame', name:'X', children:[]})`, txFor()));
      expect(e2.hint).toMatch(/one by one/);
    });
  });

  describe('place', () => {
    const place = async (code: string) => okRun(await runSnippet(code, txFor())).value as any;

    it('empty document → {0,0}', async () => {
      expect(await place('place(390, 844)')).toEqual({ x: 0, y: 0 });
    });

    it('top row left→right, including boards created in this snippet; default gap 80 and custom', async () => {
      expect(await place(`${BOARD('A', 0)}; ${BOARD('B', 500, 100, 100)}; place(390, 844)`)).toEqual({ x: 680, y: 0 });
      expect(await place(`${BOARD('A', 0)}; place(10, 10, {gap: 20})`)).toEqual({ x: 410, y: 0 });
    });

    it('near → right of that board; blocked → below it', async () => {
      expect(await place(`const a = ${BOARD('A', 0)}; ${BOARD('B', 2000)}; place(390, 844, {near: a})`)).toEqual({ x: 470, y: 0 });
      expect(await place(`const a = ${BOARD('A', 0)}; ${BOARD('B', 470)}; place(390, 844, {near: a})`)).toEqual({ x: 0, y: 924 });
    });

    it('results do not overlap when used repeatedly', async () => {
      const v = await place(`
        const rects = [];
        for (let i = 0; i < 6; i++) { const p = place(300, 200 + i * 50); add(null, {type:'board', name:'B'+i, x:p.x, y:p.y, width:300, height:200 + i*50, screen:'app'}); rects.push([p.x, p.y, 300, 200 + i*50]); }
        const a = children(null)[0].id;
        for (let i = 0; i < 3; i++) { const p = place(100, 100, {near: a}); add(null, {type:'board', name:'N'+i, x:p.x, y:p.y, width:100, height:100, screen:'app'}); rects.push([p.x, p.y, 100, 100]); }
        rects`);
      for (let i = 0; i < v.length; i++) {
        for (let j = i + 1; j < v.length; j++) {
          const [a, b] = [v[i], v[j]];
          const overlap = a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
          expect(overlap, `${i} vs ${j}`).toBe(false);
        }
      }
    });

    // spec-board-hug-height: h 'hug' for a new board; existing hug boards use the measured height (`boardHeights`).
    it("h 'hug': new board without height; existing hug board = measured height, not measured = 0", async () => {
      expect(await place("place(1440, 'hug')")).toEqual({ x: 0, y: 0 });
      const { r, c } = await commitRun("keep.l = add(null, {type:'board', name:'Landing', x:0, y:0, width:1440, height:'hug', screen:'landing'}); add(null, {type:'board', name:'Right', x:1520, y:0, width:390, height:844, screen:'mobile'})");
      const l = r.keep.l as string;
      const below = (heights?: Map<string, number>) => runSnippet(`place(1440, 'hug', {near: '${l}'})`, txFor(c.doc), heights ? { boardHeights: heights } : {});
      expect(okRun(await below(new Map([[l, 3000]]))).value).toEqual({ x: 0, y: 3080 });
      expect(okRun(await below()).value).toEqual({ x: 0, y: 80 });
    });

    it("get/find/children of a hug board: height stays 'hug' + measured measuredHeight (read-only); not measured → no measuredHeight", async () => {
      const { r, c } = await commitRun("keep.l = add(null, {type:'board', name:'Landing', x:0, y:0, width:1440, height:'hug', screen:'landing'})");
      const l = r.keep.l as string;
      const view = okRun(await runSnippet(`[get('${l}'), find({type:'board'})[0].measuredHeight, children(null)[0].measuredHeight]`, txFor(c.doc), { boardHeights: new Map([[l, 4050]]) })).value as any[];
      expect(view[0]).toMatchObject({ height: 'hug', measuredHeight: 4050 });
      expect(view.slice(1)).toEqual([4050, 4050]);
      expect((okRun(await runSnippet(`get('${l}')`, txFor(c.doc))).value as any).measuredHeight).toBeUndefined();
      const e = errRun(await runSnippet(`update('${l}', {measuredHeight: 1})`, txFor(c.doc)));
      expect(e.code).toBe('SCHEMA_INVALID');
    });

    it.each(['place(0, 10)', "place('a', 10)", 'place(10)', "place(10, 'fill')", "place('hug', 10)", 'place(10, 10, {gap:-1})', 'place(10, 10, {near2:1})'])('%s → SCHEMA_INVALID', async (code) => {
      expect(errRun(await runSnippet(code, txFor())).code).toBe('SCHEMA_INVALID');
    });
  });

  describe('arrange', () => {
    const run = async (code: string) => okRun(await runSnippet(code, txFor())).value as any;
    const THREE = "const a = add(null,{type:'board',name:'A',x:0,y:0,width:100,height:100,screen:'app'}); const b = add(null,{type:'board',name:'B',x:300,y:60,width:200,height:50,screen:'app'}); const c = add(null,{type:'board',name:'C',x:900,y:30,width:100,height:150,screen:'app'});";

    it('align edges and centers of the group box', async () => {
      expect(await run(`${THREE} arrange([a,b,c], {mode:'align', align:'top'}); [get(a).y, get(b).y, get(c).y]`)).toEqual([0, 0, 0]);
      expect(await run(`${THREE} arrange([a,b,c], {mode:'align', align:'left'}); [get(a).x, get(b).x, get(c).x]`)).toEqual([0, 0, 0]);
      // group bottom = 30+150=180 → b.y = 180-50, a.y = 180-100
      expect(await run(`${THREE} arrange([a,b,c], {mode:'align', align:'bottom'}); [get(a).y, get(b).y, get(c).y]`)).toEqual([80, 130, 30]);
    });

    it('spread gap is still measured from the group left edge, order follows the current positions', async () => {
      const v = await run(`${THREE} arrange([c,b,a], {mode:'spread', axis:'x', gap:40}); [get(a).x, get(b).x, get(c).x]`);
      // x order: a(100) b(200) c(100); cursor: a@0, b@0+100+40=140, c@140+200+40=380
      expect(v).toEqual([0, 140, 380]);
    });

    it('spread without a gap divides the remaining space between edges', async () => {
      const v = await run(`${THREE} arrange([a,b,c], {mode:'spread', axis:'x'}); [get(a).x, get(b).x, get(c).x]`);
      // span 0..1000, total width 400 → remaining 600 / 2 = 300 between edges: a@0, b@0+100+300=400, c@400+200+300=900
      expect(v).toEqual([0, 400, 900]);
    });

    it('grid: rows×columns from the top-left of the group, columns as wide as the widest content', async () => {
      const v = await run(`
        ${THREE}
        arrange([a,b,c], {mode:'grid', cols:2, gap:20});
        [get(a).x, get(a).y, get(b).x, get(b).y, get(c).x, get(c).y]`);
      // y,x order: a(y0) → c(y30) → b(y60). col0 = max(a.w=100, b.w=200)=200 → c at x=220; row0 = max(a.h,c.h)=150 → b at y=170.
      // a@(0,0) b@(0,170) c@(220,0)
      expect(v).toEqual([0, 0, 0, 170, 220, 0]);
    });

    it('absolute children in different boards still line up in page coordinates', async () => {
      const v = await run(`
        const p = add(null,{type:'board',name:'P',x:500,y:0,width:400,height:400,screen:'app'});
        const q = add(null,{type:'board',name:'Q',x:1000,y:0,width:400,height:400,screen:'app'});
        const r1 = add(p,{type:'rect',name:'R1',position:'absolute',x:10,y:10,width:40,height:40});
        const r2 = add(q,{type:'rect',name:'R2',position:'absolute',x:30,y:20,width:40,height:40});
        arrange([r1,r2], {mode:'align', align:'left'});
        [get(r1).x, get(r2).x]`);
      // abs r1 = 500+10=510, r2 = 1000+30=1030 → align left to 510: local r2 = 510-1000 = -490
      expect(v).toEqual([10, -490]);
    });

    it('auto layout children (no x/y) → SCHEMA_INVALID + hint', async () => {
      const e = errRun(await runSnippet(`
        const b = ${BOARD()};
        const f = add(b, {type:'frame', name:'F', layout:'column'});
        const t = add(f, {type:'text', name:'T', content:'x', size:16});
        arrange([b, t], {mode:'align', align:'left'})`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toContain('absolute');
    });

    it('the {moved} result counts the nodes that changed position', async () => {
      const v = await run(`${THREE} update(b, {x:0}); arrange([a,b,c], {mode:'align', align:'left'})`);
      // a and b are already at 0; only c moves
      expect(v).toEqual({ moved: 1 });
    });

    it.each([
      "arrange('x', {mode:'align', align:'left'})",
      "arrange(['Aaaaaaa1'], {mode:'align', align:'left'})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'middle'})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'align', align:'leftish'})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'spread', axis:'z'})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'spread', axis:'x', gap:-5})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'grid', cols:0})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], {mode:'grid', cols:1.5})",
      "arrange(['Aaaaaaa1','Bbbbbbb2'], 'left')",
    ])('%s → SCHEMA_INVALID', async (code) => {
      expect(errRun(await runSnippet(`${THREE} ${code}`, txFor())).code).toBe('SCHEMA_INVALID');
    });

    it("arrange(['Aaaaaaa1','ZZZZZZZZ'], {...}) → NOT_FOUND", async () => {
      expect(errRun(await runSnippet(`${THREE} arrange(['Aaaaaaa1','ZZZZZZZZ'], {mode:'align', align:'left'})`, txFor())).code).toBe('NOT_FOUND');
    });
  });

  describe('analyze', () => {
    const run = async (code: string) => okRun(await runSnippet(code, txFor())).value as any;
    const SETUP_A = `
      const b = ${BOARD('Home')};
      add(b, {type:'rect', name:'CardBg', position:'absolute', x:0, y:0, width:100, height:100, fills:[{type:'solid', color:'#1A1A1A'}]});
      add(b, {type:'text', name:'Title', content:'Hello', position:'absolute', x:0, y:0, size:32, weight:700, family:'Inter', color:'#1A1A1A'});
      add(b, {type:'text', name:'Body', content:'Copy', position:'absolute', x:0, y:40, size:14, color:'#FF0000'});
      add(b, {type:'rect', name:'Tok', position:'absolute', x:0, y:200, width:10, height:10, fills:[{type:'solid', color:{$token:'colors.primary'}}]});`;

    it('colors: frequency across fills/color, uppercase hex, literalColors vs tokenColors', async () => {
      const v = await run(`${SETUP_A} const r = analyze(); [r.colors, r.literalColors, r.tokenColors]`);
      expect(v[0][0]).toEqual({ value: '#1A1A1A', count: 2 });
      expect(v[0]).toContainEqual({ value: '#FF0000', count: 1 });
      expect(v[0]).toContainEqual({ value: '$token colors.primary', count: 1 });
      expect(v[1]).toBe(3);
      expect(v[2]).toBe(1);
    });

    it('typography: (family, weight, size) per text node, default "(default)"/400', async () => {
      const v = await run(`${SETUP_A} analyze().typography`);
      expect(v).toContainEqual({ family: 'Inter', weight: 700, size: 32, count: 1 });
      expect(v).toContainEqual({ family: '(default)', weight: 400, size: 14, count: 1 });
    });

    it('spacing: gap + padding component of the container', async () => {
      const v = await run(`
        const b = ${BOARD()};
        add(b, {type:'frame', name:'F1', layout:'column', gap:16, padding:[20, 24]});
        add(b, {type:'frame', name:'F2', layout:'row', gap:16, padding:20});
        const r = analyze(); [r.spacing.gaps, r.spacing.paddings]`);
      expect(v[0]).toContainEqual({ value: 16, count: 2 });
      expect(v[1]).toContainEqual({ value: 20, count: 2 });
      expect(v[1]).toContainEqual({ value: 24, count: 1 });
    });

    it('clusters: repeated structures ≥ minCluster, compact shape, ids capped by limit', async () => {
      const v = await run(`
        const b = ${BOARD()};
        for (let i = 0; i < 3; i++) {
          const k = add(b, {type:'frame', name:'Card'+i, position:'absolute', x:0, y:i*100, width:100, height:80});
          add(k, {type:'text', name:'T', content:'x', size:16});
          add(k, {type:'icon', name:'I', lib:'lucide', icon:'star', size:16});
        }
        analyze({minCluster: 3}).clusters`);
      const cluster = v.find((c: any) => c.shape.startsWith('frame('));
      expect(cluster.shape).toBe('frame(icon,text)');
      expect(cluster.count).toBe(3);
      expect(cluster.ids).toHaveLength(3);
    });

    it('scope limits to the subtree; nodes outside are not counted', async () => {
      const v = await run(`
        ${SETUP_A}
        const l = ${BOARD('Other', 500)};
        add(l, {type:'text', name:'X', content:'y', size:99, color:'#00FF00'});
        const scoped = analyze({scope: b});
        [scoped.nodes, scoped.colors.every((c) => c.value !== '#00FF00'), analyze().nodes]`);
      expect(v[1]).toBe(true);
      expect(v[2]).toBeGreaterThan(v[0]);
    });

    it('limit cuts each category', async () => {
      const v = await run(`${SETUP_A} analyze({limit: 1}).colors`);
      expect(v).toHaveLength(1);
      expect(v[0]).toEqual({ value: '#1A1A1A', count: 2 });
    });

    it.each([
      'analyze(5)',
      'analyze({scope: 42})',
      'analyze({scope: "ZZZZZZZZ"})',
      'analyze({limit: 0})',
      'analyze({limit: 1.5})',
      'analyze({minCluster: 1})',
      'analyze({nearby: 1})',
    ])('%s → SCHEMA_INVALID/NOT_FOUND', async (code) => {
      const e = errRun(await runSnippet(code, txFor()));
      expect(['SCHEMA_INVALID', 'NOT_FOUND']).toContain(e.code);
    });
  });

  describe('diff', () => {
    const BASE = `const b = ${BOARD('Home')}; keep.t = add(b, {type:'text', name:'Title', content:'Hello', size:32});`;

    it('no mutation → all lists empty', async () => {
      const { c } = await commitRun(BASE);
      const v = okRun(await runSnippet('diff()', txFor(c.doc))).value as any;
      expect(v).toEqual({ added: [], removed: [], changed: [], moved: [], docChanged: [], summary: { added: 0, removed: 0, changed: 0, moved: 0 } });
    });

    it('added + changed carry id/path and {from,to} per property', async () => {
      const { c } = await commitRun(BASE);
      const t = (c.doc.pages[0]!.children[0] as BoardNode).children![0]!.id;
      const b = c.doc.pages[0]!.children[0]!.id;
      const v = okRun(await runSnippet(`
        add('${b}', {type:'rect', name:'Card', width:10, height:10});
        update('${t}', {content:'Hai', color:'#FF0000'});
        diff()`, txFor(c.doc))).value as any;
      expect(v.summary).toEqual({ added: 1, removed: 0, changed: 1, moved: 0 });
      expect(v.added[0]).toMatchObject({ type: 'rect', name: 'Card', path: 'Home / Card' });
      expect(v.changed[0].id).toBe(t);
      expect(v.changed[0].props.content).toEqual({ from: 'Hello', to: 'Hai' });
      expect(v.changed[0].props.color).toEqual({ to: '#FF0000' });
    });

    it('removed carries the old path; a deleted property → {from} only', async () => {
      const { c } = await commitRun(`const b = ${BOARD('Home')}; keep.t = add(b, {type:'text', name:'Title', content:'Hello', size:32, color:'#0000FF'}); keep.r = add(b, {type:'rect', name:'R', width:5, height:5});`);
      const t = (c.doc.pages[0]!.children[0] as BoardNode).children![0]!.id;
      const r = (c.doc.pages[0]!.children[0] as BoardNode).children![1]!.id;
      const v = okRun(await runSnippet(`remove('${r}'); update('${t}', {color:null}); diff()`, txFor(c.doc))).value as any;
      expect(v.summary).toEqual({ added: 0, removed: 1, changed: 1, moved: 0 });
      expect(v.removed[0]).toMatchObject({ id: r, name: 'R', path: 'Home / R' });
      expect(v.changed[0].props.color).toEqual({ from: '#0000FF' });
    });

    it('moved: parent change and reorder within the same parent', async () => {
      const { c } = await commitRun(`
        const p = ${BOARD('P', 0)}; const q = ${BOARD('Q', 500)};
        keep.r1 = add(p, {type:'rect', name:'R1', position:'absolute', x:0, y:0, width:10, height:10});
        keep.r2 = add(p, {type:'rect', name:'R2', position:'absolute', x:20, y:0, width:10, height:10});
        keep.f = add(q, {type:'frame', name:'F'});`);
      const p = c.doc.pages[0]!.children[0]!.id;
      const f = (c.doc.pages[0]!.children[1] as BoardNode).children![0]!.id;
      const r1 = (c.doc.pages[0]!.children[0] as BoardNode).children![0]!.id;
      const r2 = (c.doc.pages[0]!.children[0] as BoardNode).children![1]!.id;
      const v = okRun(await runSnippet(`move('${r1}', '${f}'); move('${r2}', '${p}', 0); diff()`, txFor(c.doc))).value as any;
      expect(v.summary.moved).toBe(2);
      const m1 = v.moved.find((m: any) => m.id === r1);
      expect(m1).toMatchObject({ from: { parentId: p, index: 0 }, to: { parentId: f, index: 0 } });
      const m2 = v.moved.find((m: any) => m.id === r2);
      expect(m2).toMatchObject({ from: { parentId: p, index: 1 }, to: { parentId: p, index: 0 } });
    });

    it('docChanged: setTokens/setFlows → root keys', async () => {
      const { c } = await commitRun(BASE);
      const b = c.doc.pages[0]!.children[0]!.id;
      const v = okRun(await runSnippet(`setTokens({'colors.a': '#112233'}); setFlows([{id:'Fl000001', name:'F', startBoardId:'${b}'}]); diff()`, txFor(c.doc))).value as any;
      expect(v.docChanged).toEqual(expect.arrayContaining(['tokens', 'flows']));
    });

    it('scope limits both versions to the subtree', async () => {
      const { c } = await commitRun(BASE);
      const b = c.doc.pages[0]!.children[0]!.id;
      const v = okRun(await runSnippet(`
        const l = ${BOARD('Other', 500)};
        add(l, {type:'rect', name:'X', width:1, height:1});
        diff({scope: '${b}'})`, txFor(c.doc))).value as any;
      expect(v.summary).toEqual({ added: 0, removed: 0, changed: 0, moved: 0 });
    });

    it('limit cuts the list; summary stays total', async () => {
      const { c } = await commitRun(BASE);
      const b = c.doc.pages[0]!.children[0]!.id;
      const v = okRun(await runSnippet(`
        for (let i = 0; i < 5; i++) add('${b}', {type:'rect', name:'R'+i, width:1, height:1});
        diff({limit: 2})`, txFor(c.doc))).value as any;
      expect(v.added).toHaveLength(2);
      expect(v.summary.added).toBe(5);
    });

    it('baseline = snippet start: add then remove in the same snippet → clean', async () => {
      const { c } = await commitRun(BASE);
      const b = c.doc.pages[0]!.children[0]!.id;
      const v = okRun(await runSnippet(`const t = add('${b}', {type:'rect', name:'X', width:1, height:1}); remove(t); diff()`, txFor(c.doc))).value as any;
      expect(v.summary).toEqual({ added: 0, removed: 0, changed: 0, moved: 0 });
    });

    it.each(['diff(5)', 'diff({scope: 42})', 'diff({limit: 0})', 'diff({nearby: 1})'])('%s → SCHEMA_INVALID', async (code) => {
      expect(errRun(await runSnippet(code, txFor())).code).toBe('SCHEMA_INVALID');
    });

    it('diff({scope: missing id}) → NOT_FOUND', async () => {
      expect(errRun(await runSnippet("diff({scope: 'ZZZZZZZZ'})", txFor())).code).toBe('NOT_FOUND');
    });
  });

  // Story 9.2: `activePageId` makes add(null)/children(null)/place() target the session active page.
  describe('session active page (activePageId)', () => {
    const twoPages = () => {
      const doc = createDocument();
      doc.pages.push({ id: 'Ppppppp2', name: 'Second', children: [] });
      return doc;
    };

    it('add(null) and children(null) target the active page; without the option → the first page', async () => {
      const tx = txFor(twoPages());
      const r = okRun(await runSnippet(`${BOARD('B2', 0)}; children(null).map((n) => n.name)`, tx, { activePageId: 'Ppppppp2' }));
      expect(r.value).toEqual(['B2']);
      const c = tx.commit('tes');
      expect(c.doc.pages[0]!.children).toHaveLength(0);
      expect(c.doc.pages[1]!.children.map((b) => b.name)).toEqual(['B2']);
    });

    it('place() computes collisions on the active page only', async () => {
      const tx = txFor(twoPages());
      okRun(await runSnippet(`${BOARD('OnTwo', 0, 100, 100)}`, tx, { activePageId: 'Ppppppp2' }));
      const c = tx.commit('tes');
      // The second page has a board at x:0 (width 100) → place = x 180 (gap 80); the first page is empty → {0,0}.
      const onSecond = okRun(await runSnippet('place(100, 100)', txFor(c.doc), { activePageId: 'Ppppppp2' })).value;
      expect(onSecond).toEqual({ x: 180, y: 0 });
      const onFirst = okRun(await runSnippet('place(100, 100)', txFor(c.doc))).value;
      expect(onFirst).toEqual({ x: 0, y: 0 });
    });

    it('an activePageId missing from the document → falls back to the first page', async () => {
      const v = okRun(await runSnippet('children(null).length; place(100, 100)', txFor(twoPages()), { activePageId: 'ZZZZZZZZ' })).value;
      expect(v).toEqual({ x: 0, y: 0 });
    });
  });

  describe('keep, value, logs', () => {
    it('keep in and out; failure → error (the caller keeps the old keep)', async () => {
      const r1 = okRun(await runSnippet(`keep.hero = ${BOARD('Hero')}; keep.n = (keep.n || 0) + 1`, txFor()));
      expect(r1.keep).toEqual({ hero: expect.stringMatching(/^[A-Za-z0-9]{8}$/), n: 1 });
      const r2 = okRun(await runSnippet('keep.n += 1; keep.n', txFor(), { keep: r1.keep }));
      expect(r2.value).toBe(2);
      expect(r2.keep).toEqual({ ...r1.keep, n: 2 });
    });

    it('keep not a JSON object / > 64 KB → SCHEMA_INVALID', async () => {
      expect(errRun(await runSnippet('keep = 5', txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet('keep = [1]', txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet('keep.a = {}; keep.a.self = keep.a', txFor())).code).toBe('SCHEMA_INVALID');
      const big = errRun(await runSnippet("keep.x = 'a'.repeat(70000)", txFor()));
      expect(big.code).toBe('SCHEMA_INVALID');
      expect(big.message).toMatch(/too large/);
    });

    it('value: the last expression as JSON; undefined is dropped; > 32 KB is cut', async () => {
      expect(okRun(await runSnippet('({a: [1, "x"], b: null})', txFor())).value).toEqual({ a: [1, 'x'], b: null });
      const u = okRun(await runSnippet('let x = 1', txFor()));
      expect(u).not.toHaveProperty('value');
      const big = okRun(await runSnippet("'a'.repeat(40000)", txFor()));
      expect(big.valueTruncated).toBe(true);
      expect((big.value as string).length).toBeLessThan(33 * 1024);
    });

    it('console.log: strings as they are, other values as JSON; cut at 100 lines with a marker', async () => {
      expect(okRun(await runSnippet("console.log('a', {b: 1}, [2]); console.log(3)", txFor())).logs).toEqual(['a {"b":1} [2]', '3']);
      const many = okRun(await runSnippet('for (let i = 0; i < 150; i++) console.log(i)', txFor())).logs;
      expect(many).toHaveLength(101);
      expect(many[100]).toMatch(/log truncated: 50 lines/);
      const wide = okRun(await runSnippet("for (let i = 0; i < 10; i++) console.log('x'.repeat(4000))", txFor())).logs;
      expect(wide.at(-1)).toMatch(/log truncated/);
      expect(wide.slice(0, -1).join('\n').length).toBeLessThanOrEqual(16 * 1024);
    });
  });

  describe('errors and line locations', () => {
    it('uncaught throw → EXEC_ERROR + line:column + quote', async () => {
      const e = errRun(await runSnippet(`const a = 1;\nconst b = undefined;\n  b.x`, txFor()));
      expect(e.code).toBe('EXEC_ERROR');
      expect(e.message).toMatch(/^line 3:\d+: TypeError: cannot read property 'x' of undefined\n> b\.x$/);
      expect(e.hint).toMatch(/check the ID/);
      const e2 = errRun(await runSnippet(`${tracer}; throw new Error('x')`, txFor()));
      expect(e2.message).toContain('Error: x');
    });

    it('uncaught host error → its original code + the caller location (also through find)', async () => {
      const e = errRun(await runSnippet(`const b=${BOARD()};\nadd(b,{type:'text',name:'T',content:'a',size:12,x:10})`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.message).toMatch(/^line 2:\d+: /);
      expect(e.message).toContain("> add(b,{type:'text'");
      expect(e.hint).toMatch(/x\/y is only for boards and absolute nodes/);
      const e2 = errRun(await runSnippet(`\n\nfind({within:'ZZZZZZZZ', name:/x/})`, txFor()));
      expect(e2.code).toBe('NOT_FOUND');
      expect(e2.message).toMatch(/^line 3:/);
    });

    it('ReferenceError → global list hint; SyntaxError (TS/JSX) → plain JavaScript hint', async () => {
      const r = errRun(await runSnippet('import x from "y"', txFor()));
      expect(r.code).toBe('EXEC_ERROR');
      expect(r.message).toMatch(/^line 1/);
      expect(r.hint).toMatch(/plain JavaScript/);
      const ts = errRun(await runSnippet('const a = 1;\nconst b: number = 2', txFor()));
      expect(ts.message).toMatch(/^line 2:\d+: SyntaxError/);
      const ref = errRun(await runSnippet('fetch("x")', txFor()));
      expect(ref.hint).toContain('add, update, replace, move, duplicate, remove, setComponent, resetOverride, detach, arrange, setTokens, setTokenModes, setFlows, setInteractions, getInteractions, listFlows, renameToken, getKeyframes, setKeyframes, renameKeyframe, getFonts, setFonts, importCssVariables, importDtcgTokens, get, find, children, getTokens, analyze, diff, place, iconSearch, photo, keep, console.log');
    });

    it('a host error caught by the snippet does not abort the transaction; e.code is available', async () => {
      const tx = txFor();
      const r = await runSnippet(`const b=${BOARD()}; let code; try { add(b,{type:'nope'}) } catch (e) { code = [e.name, e.code] } code`, tx);
      expect(okRun(r).value).toEqual(['LakarError', 'SCHEMA_INVALID']);
      expect(tx.commit('x').created).toHaveLength(1);
    });

    it(`> ${MAX_OPS} mutation ops → EXEC_ERROR even when caught, hint to split execute`, async () => {
      const tx = txFor();
      const r = await runSnippet(
        `const b=${BOARD()}; const f = add(b, {type:'frame', name:'F'}); try { for (let i = 0; i < ${MAX_OPS}; i++) update(f, {gap: i}); } catch (e) {} 1`,
        tx,
        { timeoutMs: 20000 },
      );
      const e = errRun(r);
      expect(e.code).toBe('EXEC_ERROR');
      expect(e.hint).toMatch(/split the work/);
    }, 30000);
  });

  it('endless loop → EXEC_TIMEOUT', async () => {
    const t0 = Date.now();
    const r = await runSnippet('while(true){}', txFor(), { timeoutMs: 200 });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(errRun(r).code).toBe('EXEC_TIMEOUT');
  });

  it('find regex runs in the sandbox (can be interrupted)', async () => {
    const t0 = Date.now();
    const r = await runSnippet(`for (let i = 0; i < 50; i++) add(null,{type:'board',name:'a'.repeat(30),x:i*500,y:0,width:10,height:10,screen:'app'}); find({name:/^(a+)+b$/})`, txFor(), { timeoutMs: 300 });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(errRun(r).code).toBe('EXEC_TIMEOUT');
  });

  it('memory limit → EXEC_ERROR', async () => {
    const r = await runSnippet(`const a=[]; while(true){ a.push(new Array(1e5).fill(1)) }`, txFor(), { memoryBytes: 8 * 1024 * 1024, timeoutMs: 5000 });
    const e = errRun(r);
    expect(e.code).toBe('EXEC_ERROR');
    expect(e.message).toMatch(/memory limit/);
    // the module stays/can be used again after out of memory
    expect(okRun(await runSnippet('1+1', txFor(), { memoryBytes: 8 * 1024 * 1024 })).value).toBe(2);
  });

  it('no fs/network and no hidden host functions', async () => {
    const r = await runSnippet(
      `[typeof require, typeof fetch, typeof process, typeof XMLHttpRequest, typeof globalThis.std, typeof globalThis.os, typeof __lakar_find, typeof __lakar_log]`,
      txFor(),
    );
    expect(okRun(r).value).toEqual(Array(8).fill('undefined'));
  });
  describe('icons (AD-9)', () => {
    const B = `const b = ${BOARD('Ikon')};`;
    const icons = async (code: string) => {
      const { r, c } = await commitRun(`${B}\n${code}`);
      const board = c.doc.pages[0]!.children[0]! as BoardNode;
      return { r, c, nodes: board.children as Record<string, unknown>[] };
    };

    it('alias → canonical, version stamped, default name; canonical name + layer name kept', async () => {
      const { nodes } = await icons(`add(b, {type:'icon', lib:'lucide', icon:'home', size:24});\nadd(b, {type:'icon', lib:'lucide', icon:'search', name:'Find', size:20});`);
      expect(nodes[0]).toMatchObject({ type: 'icon', lib: 'lucide', icon: 'house', version: '1.74.0', name: 'Icon / lucide / house' });
      expect(nodes[1]).toMatchObject({ icon: 'search', name: 'Find', version: '1.74.0' });
    });

    it('simple-icons slugs with underscores are accepted', async () => {
      const { nodes } = await icons(`add(b, {type:'icon', lib:'simple-icons', icon:'hive_blockchain', size:24});`);
      expect(nodes[0]).toMatchObject({ icon: 'hive_blockchain', version: '16.38.0', name: 'Icon / simple-icons / hive_blockchain' });
    });

    it('update/replace/duplicate canonicalize and stamp version; lib/icon merged from the old node', async () => {
      const { nodes } = await icons(
        `const i = add(b, {type:'icon', lib:'lucide', icon:'star', size:24});\n` +
          `update(i, {icon:'more-horizontal'});\n` +
          `const j = duplicate(i, {icon:'home'});\n` +
          `const r = add(b, {type:'rect', name:'R', width:10, height:10});\n` +
          `replace(r, {type:'icon', lib:'simple-icons', icon:'github', size:16});\n` +
          `update(j, {lib:'lucide', version: null});`,
      );
      expect(nodes.map((n) => [n.icon, n.version, n.name])).toEqual([
        ['ellipsis', '1.74.0', 'Icon / lucide / star'],
        ['house', '1.74.0', 'Icon / lucide / star'],
        ['github', '16.38.0', 'Icon / simple-icons / github'],
      ]);
    });

    it('update lib to simple-icons on house → ICON_UNKNOWN + rollback', async () => {
      const e = errRun(await runSnippet(`${B}\nconst i = add(b, {type:'icon', lib:'lucide', icon:'house', size:24});\nupdate(i, {lib:'simple-icons'});`, txFor()));
      expect(e.code).toBe('ICON_UNKNOWN');
    });

    it('unknown name → ICON_UNKNOWN + line L:C + suggestions; wrong library → lib hint', async () => {
      const e = errRun(await runSnippet(`${B}\n\nadd(b, {type:'icon', lib:'lucide', icon:'hoem', size:24});`, txFor()));
      expect(e.code).toBe('ICON_UNKNOWN');
      expect(e.message).toMatch(/^line 3:/);
      expect(e.message).toMatch(/suggestions: house, search, dumbbell/);
      expect(e.hint).toMatch(/iconSearch/);
      const e2 = errRun(await runSnippet(`${B}\nadd(b, {type:'icon', lib:'lucide', icon:'github', size:24});`, txFor()));
      expect(e2.hint).toContain("lib:'simple-icons'");
    });

    it('foreign version → SCHEMA_INVALID + hint to remove version; the installed version is accepted', async () => {
      const e = errRun(await runSnippet(`${B}\nadd(b, {type:'icon', lib:'lucide', icon:'house', version:'0.1.0', size:24});`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toMatch(/remove version/);
      const { nodes } = await icons(`add(b, {type:'icon', lib:'lucide', icon:'house', version:'1.74.0', size:24});`);
      expect(nodes[0]!.version).toBe('1.74.0');
    });

    it('invalid input is left to core validation (SCHEMA_INVALID)', async () => {
      expect(errRun(await runSnippet(`${B}\nadd(b, {type:'icon', lib:'phosphor', icon:'house', size:24});`, txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet(`${B}\nadd(b, {type:'icon', lib:'lucide', icon:42, size:24});`, txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet(`${B}\nadd(b, {type:'icon', lib:'lucide', icon:'house'});`, txFor())).code).toBe('SCHEMA_INVALID');
    });

    it('iconSearch: forwards to the catalog; default limit 10; invalid input → SCHEMA_INVALID', async () => {
      fakeIcons.searches.length = 0;
      const r = okRun(await runSnippet(`[iconSearch('dumbbell')[0], iconSearch('gym', {lib:'lucide', limit:2}).map((m) => m.icon)]`, txFor()));
      expect(r.value).toEqual([{ lib: 'lucide', icon: 'dumbbell', tags: ['gym', 'workout'] }, ['dumbbell']]);
      expect(fakeIcons.searches).toEqual([{ query: 'dumbbell', limit: 10 }, { query: 'gym', lib: 'lucide', limit: 2 }]);
      for (const bad of [`iconSearch('')`, `iconSearch(5)`, `iconSearch('x', {lib:'feather'})`, `iconSearch('x', {limit:0})`, `iconSearch('x', {limit:51})`, `iconSearch('x', {top:1})`, `iconSearch('x', 3)`]) {
        expect(errRun(await runSnippet(bad, txFor())).code, bad).toBe('SCHEMA_INVALID');
      }
    });
  });

  describe('photo (imported stock photo)', () => {
    it('imported ref → photo info; used in an image fill', async () => {
      const { r, c } = await commitRun(`const b=${BOARD()}; const p = photo('pexels:2014422'); add(b, {type:'rect', name:'Image / Kamar', width:200, height:120, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]}); p`);
      expect(r.value).toEqual(FAKE_PHOTO);
      const rect = (c.doc.pages[0]!.children[0] as BoardNode).children[0] as { fills: unknown[] };
      expect(rect.fills).toEqual([{ type: 'image', assetId: FAKE_PHOTO.assetId, fit: 'cover' }]);
    });

    it('ref not imported yet → NOT_FOUND + literal hint; wrong format → SCHEMA_INVALID; no port → NOT_FOUND', async () => {
      const e = errRun(await runSnippet(`const x = 'pexels:' + '99'; photo(x)`, txFor()));
      expect(e.code).toBe('NOT_FOUND');
      expect(e.hint).toMatch(/literal/);
      for (const bad of [`photo('foo')`, `photo(42)`, `photo('https://images.pexels.com/x.jpg')`, `photo('unsplash:abc')`, `photo('wikimedia:abc')`, `photo()`]) {
        expect(errRun(await runSnippet(bad, txFor())).code, bad).toBe('SCHEMA_INVALID');
      }
      expect(errRun(await runSnippetRaw(`photo('pexels:2014422')`, txFor(), { icons: fakeIcons })).code).toBe('NOT_FOUND');
    });

    it('photoRefsInCode: only pexels/wikimedia/openverse literals, unique, in order of appearance', () => {
      const uuid = '0a1b2c3d-4e5f-6789-abcd-ef0123456789';
      const code = `const a = photo('pexels:2014422');\nconst b = photo( "openverse:${uuid}" );\nconst c = photo('wikimedia:98688894');\nconst d = photo('unsplash:Zp9_rT2uVb1');\nphoto('pexels:2014422'); photo(x); photo('foo'); photo(\`pexels:1\`); photo('pexels:12")`;
      expect(photoRefsInCode(code)).toEqual(['pexels:2014422', `openverse:${uuid}`, 'wikimedia:98688894', 'unsplash:Zp9_rT2uVb1']);
      expect(photoRefsInCode('add(b, {})')).toEqual([]);
    });
  });

  describe('token: getTokens, renameToken, importCssVariables (epic token-tema story 2)', () => {
    it('getTokens: new document → {tokens:{}, modes:[]}; sees ops from the same snippet; without ops → rev unchanged', async () => {
      const tx = txFor();
      expect(okRun(await runSnippet('getTokens()', tx)).value).toEqual({ tokens: {}, modes: [] });
      const r = okRun(await runSnippet("setTokenModes(['light','dark']); setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#000000'}}, 's.2': 8}); getTokens()", txFor()));
      expect(r.value).toEqual({ tokens: { 'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#000000' } }, 's.2': { type: 'spacing', value: 8 } }, modes: ['light', 'dark'] });
      const ro = txFor();
      okRun(await runSnippet('const t = getTokens(); t.tokens.x = 1; getTokens()', ro));
      expect(ro.commit('read').entry).toBeNull();
      expect(errRun(await runSnippet('getTokens(1)', txFor())).code).toBe('SCHEMA_INVALID');
    });

    it('renameToken through execute: refs follow, core errors are passed on', async () => {
      const { c } = await commitRun(`setTokens({'colors.a': '#111111'}); const b = ${BOARD()}; add(b, {type:'rect', name:'R', width:10, height:10, fills:[{type:'solid', color:{$token:'colors.a'}}]}); renameToken('colors.a', 'colors.b');`);
      expect(Object.keys(c.doc.tokens!)).toEqual(['colors.b']);
      expect(JSON.stringify(c.doc.pages)).toContain('{"$token":"colors.b"}');
      expect(c.inverse[0]).toEqual({ op: 'renameToken', from: 'colors.b', to: 'colors.a' });
      expect(errRun(await runSnippet("renameToken('colors.x', 'colors.y')", txFor())).code).toBe('TOKEN_UNKNOWN');
      expect(errRun(await runSnippet("setTokens({'a': '#111111', 'b': '#222222'}); renameToken('a', 'b')", txFor())).code).toBe('CONFLICT');
    });

    it('importCssVariables: commits setTokenModes + setTokens from the port, compact result, document-state options', async () => {
      fakeCss.calls.length = 0;
      const { r, c } = await commitRun("setTokens({'colors.bg': '#000000'}); importCssVariables(':root{--colors-bg:#fff}')");
      expect(r.value).toEqual({
        tokens: [
          { variable: '--colors-bg', token: 'colors.bg', type: 'color', status: 'update' },
          { variable: '--radius-md', token: 'radius.md', type: 'radius', status: 'new' },
        ],
        modes: ['light', 'dark'],
        skipped: [{ source: '--shadow-card', reason: 'unsupported-value', detail: 'x' }],
      });
      expect(fakeCss.calls[0]!.opts).toEqual({ tokens: { 'colors.bg': { type: 'color', value: '#000000' } } });
      expect(c.doc.tokens).toEqual({ 'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } }, 'radius.md': { type: 'radius', value: 12 } });
      expect(c.doc.tokenModes).toEqual(['light', 'dark']);
      expect(c.entry!.opsSummary).toBe('setTokens×2, setTokenModes×1');
    });

    it('importCssVariables: wrong arguments, no tokens, too large, and no port', async () => {
      expect(errRun(await runSnippet('importCssVariables(42)', txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet("importCssVariables('  ')", txFor())).code).toBe('SCHEMA_INVALID');
      const none = errRun(await runSnippet("importCssVariables('body{color:red}')", txFor()));
      expect(none.code).toBe('SCHEMA_INVALID');
      expect(none.message).toContain('body: unsupported-selector');
      expect(errRun(await runSnippet("importCssVariables(':root{--colors-bg:#fff}' + ' '.repeat(300000))", txFor())).code).toBe('SCHEMA_INVALID');
      const noPort = errRun(await runSnippetRaw("importCssVariables(':root{--colors-bg:#fff}')", txFor(), { icons: fakeIcons }));
      expect(noPort.code).toBe('EXEC_ERROR');
    });

    it('importDtcgTokens: commits setTokenModes + setTokens from the port in one transaction, returns path/alias/skipped', async () => {
      fakeDtcg.calls.length = 0;
      const { r, c } = await commitRun("setTokens({'colors.bg': '#000000'}); importDtcgTokens(JSON.stringify({colors:{bg:{$type:'color'}}}))");
      expect(r.value).toEqual({
        tokens: [
          { path: 'colors.bg', token: 'colors.bg', type: 'color', status: 'update' },
          { path: 'colors.link', token: 'colors.link', type: 'color', status: 'new', alias: '{colors.bg}' },
          { path: 'radius-md', token: 'radius-md', type: 'radius', status: 'new' },
        ],
        modes: ['light', 'dark'],
        skipped: [{ source: 'effects.shadow', reason: 'unsupported-type', detail: 'x' }],
      });
      expect(fakeDtcg.calls[0]!.opts).toEqual({ tokens: { 'colors.bg': { type: 'color', value: '#000000' } } });
      expect(c.doc.tokens).toEqual({
        'colors.bg': { type: 'color', value: '#FFFFFF', modes: { dark: '#0F0F0F' } },
        'colors.link': { type: 'color', value: '#FFFFFF' },
        'radius-md': { type: 'radius', value: 12 },
      });
      expect(c.doc.tokenModes).toEqual(['light', 'dark']);
      expect(c.entry!.opsSummary).toBe('setTokens×2, setTokenModes×1');
      expect(c.inverse.length).toBeGreaterThan(0);
    });

    it('importDtcgTokens: wrong arguments, no tokens, too large, and no port', async () => {
      expect(errRun(await runSnippet('importDtcgTokens(42)', txFor())).code).toBe('SCHEMA_INVALID');
      expect(errRun(await runSnippet("importDtcgTokens('  ')", txFor())).code).toBe('SCHEMA_INVALID');
      const none = errRun(await runSnippet("importDtcgTokens('{\"effects\":{\"x\":{}}}')", txFor()));
      expect(none.code).toBe('SCHEMA_INVALID');
      expect(none.message).toContain('effects.shadow: unsupported-type');
      expect(errRun(await runSnippet("importDtcgTokens('{\"colors\":{}}' + ' '.repeat(300000))", txFor())).code).toBe('SCHEMA_INVALID');
      const noPort = errRun(await runSnippetRaw("importDtcgTokens('{\"colors\":{}}')", txFor(), { icons: fakeIcons, cssVariables: fakeCss }));
      expect(noPort.code).toBe('EXEC_ERROR');
    });
  });

  describe('components: setComponent, instance, composite override, resetOverride, detach (epic komponen story 3)', () => {
    const CARD = `const b = ${BOARD()}; const k = add(b, {type:'frame', name:'Card', layout:'column'}); const t = add(k, {type:'text', name:'Title', content:'Hello', size:16}); const slot = add(k, {type:'frame', name:'Body', layout:'column'}); setComponent(k, {props:[], slots:[{name:'body', nodeId:slot}]}); const a = add(b, {type:'instance', name:'Card A', componentId:k}); const c = add(b, {type:'instance', name:'Card B', componentId:k});`;

    it('agent flow: override text on one instance, edit the master, get the composite, find/children slot content', async () => {
      const { r, c } = await commitRun(
        `${CARD} update(a + '/' + t, {content:'Promo'}); update(t, {color:'#B42318'}); const s = add(a + '/' + slot, {type:'text', name:'Note', content:'x', size:12});` +
          ` [get(a + '/' + t), get(c + '/' + t).content, get(a), find({name:'Note'}).map((n) => n.parentId), children(a).map((n) => n.name), get(a + '/' + slot).childIds, a]`,
      );
      const [eff, other, inst, parents, kids, slotKids, a] = r.value as [Record<string, unknown>, string, Record<string, unknown>, string[], string[], string[], string];
      expect(eff).toMatchObject({ type: 'text', content: 'Promo', color: '#B42318', parentId: a, path: ['B', 'Card A', 'Title'] });
      expect(String(eff.id)).toMatch(new RegExp(`^${a}/`));
      expect(other).toBe('Hello');
      expect(inst).toMatchObject({ type: 'instance', overrides: expect.any(Object) });
      expect(inst.childIds).toBeUndefined();
      expect(parents).toEqual([a]);
      expect(kids).toEqual(['Note']);
      expect(slotKids).toHaveLength(1);
      expect(c.inverse.length).toBeGreaterThan(0);
    });

    it('setComponent without arguments; resetOverride; detach → ordinary node; removing the master detaches', async () => {
      const { r, c } = await commitRun(
        `const b = ${BOARD()}; const k = add(b, {type:'frame', name:'Card'}); add(k, {type:'text', name:'Title', content:'Hello', size:16}); setComponent(k); setComponent(k);` +
          ` const a = add(b, {type:'instance', name:'A', componentId:k}); const z = add(b, {type:'instance', name:'Z', componentId:k}); update(a, {fills:[{type:'solid', color:'#FEF3C7'}]}); resetOverride(a);` +
          ` const d = detach(a); remove(k); [get(d).type, find({type:'instance'}).length, children(b).map((n) => n.type)]`,
      );
      expect(r.value).toEqual(['frame', 0, ['frame', 'frame']]);
      expect(c.entry!.opsSummary).toContain('detach');
    });

    it('setComponent without arguments on a defined master: props and slots stay', async () => {
      const { r } = await commitRun(`${CARD} setComponent(k, {props:[{name:'title', type:'text', default:'Hello', binds:[{nodeId:t, prop:'content'}]}], slots:[{name:'body', nodeId:slot}]}); setComponent(k); [get(k).component, get(a + '/' + t).content]`);
      const [def, content] = r.value as [Record<string, unknown[]>, string];
      expect(def.props).toHaveLength(1);
      expect(def.slots).toHaveLength(1);
      expect(content).toBe('Hello');
    });

    it('icon update through a composite address: alias → canonical name + version; unknown name → ICON_UNKNOWN', async () => {
      const ICON = `const b = ${BOARD()}; const k = add(b, {type:'frame', name:'Button', layout:'row'}); const ic = add(k, {type:'icon', lib:'lucide', icon:'search', size:16}); setComponent(k); const a = add(b, {type:'instance', name:'Button A', componentId:k});`;
      const { r } = await commitRun(`${ICON} update(a + '/' + ic, {icon:'home'}); [get(a + '/' + ic), get(a).overrides]`);
      const [eff, overrides] = r.value as [Record<string, unknown>, Record<string, Record<string, unknown>>];
      expect(eff).toMatchObject({ icon: 'house', version: '1.74.0' });
      expect(Object.values(overrides)[0]).toEqual({ icon: 'house', version: '1.74.0' });
      expect(errRun(await runSnippet(`${ICON} update(a + '/' + ic, {icon:'nope'})`, txFor())).code).toBe('ICON_UNKNOWN');
    });

    it('errors: missing address → NOT_FOUND, invalid override → SCHEMA_INVALID, composite passed to remove → SCHEMA_INVALID', async () => {
      expect(errRun(await runSnippet(`${CARD} get(a + '/Zzzzzzzz')`, txFor())).code).toBe('NOT_FOUND');
      expect(errRun(await runSnippet(`${CARD} update(a + '/' + t, {size:-1})`, txFor())).code).toBe('SCHEMA_INVALID');
      const e = errRun(await runSnippet(`${CARD} remove(a + '/' + t)`, txFor()));
      expect(e.code).toBe('SCHEMA_INVALID');
      expect(e.hint).toContain('detach');
      expect(errRun(await runSnippet(`${CARD} detach(k)`, txFor())).code).toBe('SCHEMA_INVALID');
    });
  });
});
