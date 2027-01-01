// Built-in design helpers of the sandbox (spec-skeleton-live-build): automatic prelude, palette from `keep`, old-prelude
// compatibility (AD-4), and the `Skel`/`Build` skeleton helpers.
import { describe, expect, it } from 'vitest';
import { beginTransaction, createDocument } from '@lakar/core';
import type { IconCatalogPort } from '@lakar/ports';
import { SKELETON_PREFIX } from '@lakar/schema';
import { DEFAULT_C, DEFAULT_FONT, HELPER_GLOBALS, runSnippet, type RunResult } from './index.js';

const icons: IconCatalogPort = {
  versions: { lucide: '1.74.0', 'simple-icons': '16.38.0' },
  canonical: (_lib, icon) => ({ icon, version: '1.74.0' }),
  search: () => [],
  glyph: () => undefined,
};
const run = (code: string, keep: Record<string, unknown> = {}) => {
  const tx = beginTransaction(createDocument(), { sessionId: 's' });
  return runSnippet(code, tx, { icons, keep, timeoutMs: 5000 }).then((r) => ({ r }));
};
function ok(r: RunResult) {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}\n${r.error.hint}`);
  return r;
}
const BOARD = "const b=add(null,{type:'board',name:'[WIP] B',x:0,y:0,width:1440,height:'hug',screen:'landing'});";

/** Old-style prelude (core.md before this spec), condensed: lexical redeclaration stays valid. */
const OLD_PRELUDE = `const C={bg:'#0B0C0F',t1:'#F5F6F8',acc:'#2DD4BF',on:'#0B0C0F'};
const FONT={h:'Manrope',b:'Manrope',m:'JetBrains Mono'};
const R=(size,lineHeight,weight,letterSpacing=0)=>({size,lineHeight,weight,letterSpacing});
const TY={body:R(16,24,400),h1:R(40,48,700),label:R(14,20,600)};
const HEAD=['h1'];
const fill=(c)=>[{type:'solid',color:c}];
const F=(p,name,o={})=>add(p,{type:'frame',name,layout:'column',...o});
const T=(p,name,content,role='body',o={})=>add(p,{type:'text',name,content,color:C.t1,family:HEAD.includes(role)?FONT.h:FONT.b,...TY[role],...o});`;

describe('built-in sandbox helpers', () => {
  it('all helpers are available without a prelude; default palette = Jernih', async () => {
    const { r } = await run(`[${HELPER_GLOBALS.map((n) => `typeof ${n}`).join(',')}].join(' ')+'|'+C.acc+'|'+FONT.h+'|'+TY.h2.size`);
    const [types, acc, h, size] = String(ok(r).value).split('|');
    expect(types!.split(' ')).toEqual(HELPER_GLOBALS.map((n) => (['C', 'FONT', 'TY', 'HEAD'].includes(n) ? 'object' : 'function')));
    expect([acc, h, size]).toEqual([DEFAULT_C.acc, DEFAULT_FONT.h, '32']);
  });

  it('a snippet without a prelude builds nodes with helpers (T uses FONT/TY)', async () => {
    const { r } = await run(`${BOARD} const t=T(b,'Title','Hello','h1'); Btn(b,'Try'); Badge(b,'New','success','check'); get(t)`);
    expect(ok(r).value).toMatchObject({ type: 'text', family: 'Plus Jakarta Sans', size: 40, lineHeight: 48, color: DEFAULT_C.t1 });
  });

  it('palette from keep.C/keep.FONT (stored once in the first execute)', async () => {
    const first = ok((await run("keep.C=Object.assign(C,{acc:'#4F46E5'}); keep.FONT=Object.assign(FONT,{h:'DM Sans'}); 1")).r);
    expect(first.keep).toMatchObject({ C: { acc: '#4F46E5', bg: DEFAULT_C.bg }, FONT: { h: 'DM Sans', b: 'Inter' } });
    const { r } = await run(`${BOARD} const t=T(b,'Title','Hello','h1'); C.acc+'|'+get(t).family`, first.keep);
    expect(ok(r).value).toBe('#4F46E5|DM Sans');
  });

  it('keep.C not an object → default palette (no error)', async () => {
    expect(ok((await run('C.acc', { C: 'broken', FONT: [1] })).r).value).toBe(DEFAULT_C.acc);
  });

  it('AD-4: the old prelude (const C, const T, …) stays valid and built-in helpers use the snippet declarations too', async () => {
    const { r } = await run(`${OLD_PRELUDE}\n${BOARD} const t=T(b,'Title','Hello','h1'); const btn=Btn(b,'Ok'); [get(t),get(btn),get(children(btn)[0].id)]`);
    const [t, btn, label] = ok(r).value as Record<string, unknown>[];
    expect(t).toMatchObject({ family: 'Manrope', size: 40, color: '#F5F6F8' });
    // The built-in Btn uses the snippet C/FONT/TY (free identifiers → the snippet lexical declarations).
    expect(label).toMatchObject({ name: 'Label', family: 'Manrope', color: '#0B0C0F' });
    expect(btn).toMatchObject({ fills: [{ type: 'solid', color: '#2DD4BF' }] });
  });

  it('AD-4: an old prelude with var/function and Object.assign is valid too', async () => {
    ok((await run("var C={acc:'#000000'}; function fill(c){return [{type:'solid',color:c}]} Object.assign(C,{t1:'#111111'}); C.t1")).r);
  });

  it('Palette writes a whole palette from the default values (does not stack on the previous one) and stores it in keep', async () => {
    const first = ok((await run("Palette({bg:'#0B0C0F',acc:'#2DD4BF'},{h:'Manrope'}); 1")).r);
    expect(first.keep).toMatchObject({ C: { bg: '#0B0C0F', acc: '#2DD4BF', t1: DEFAULT_C.t1 }, FONT: { h: 'Manrope', b: DEFAULT_FONT.b } });
    // The second palette only changes sub: bg/acc go back to the defaults, not leftovers of the first palette.
    const second = ok((await run("Palette({sub:'#F3F6F5'}); [C.bg,C.acc,C.sub,FONT.h]", first.keep)).r);
    expect(second.value).toEqual([DEFAULT_C.bg, DEFAULT_C.acc, '#F3F6F5', DEFAULT_FONT.h]);
    expect(second.keep).toMatchObject({ C: { bg: DEFAULT_C.bg, sub: '#F3F6F5' }, FONT: { h: DEFAULT_FONT.h } });
    // Built-in data is not mutated across calls (data arrays are copied).
    expect(ok((await run("Palette({}); C.data.push('#000000'); 1")).r).keep).toMatchObject({ C: { data: DEFAULT_C.data } });
    expect(ok((await run('C.data.length')).r).value).toBe(3);
  });

  it('helpers call each other by internal names: const line/fill/Row/T/I in a snippet do not break Btn/Badge', async () => {
    const { r } = await run(`const line=5; const fill='x'; const Row=null; const T=0; const I=undefined; const F=1;
${BOARD} const btn=Btn(b,'Ok','secondary'); Badge(b,'New','success','check'); get(btn)`);
    expect(ok(r).value).toMatchObject({ name: 'Button / Ok', stroke: { color: DEFAULT_C.line2, width: 1 }, fills: [{ type: 'solid', color: DEFAULT_C.bg }] });
  });

  it('a ReferenceError lists the built-in helpers in the hint', async () => {
    const r = (await run('Nope(1)')).r;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.hint).toContain('built-in helpers: C, FONT');
  });
});

describe('helper skeleton', () => {
  it("Skel makes a '[Skeleton] name' frame with width fill + minHeight; Build fills it in place (same id)", async () => {
    const { r } = await run(`${BOARD} const s=Skel(b,'Section / Menu',640); const before=get(s); const back=Build(s,{padding:[96,80],gap:24}); T(s,'Title','Menu','h2'); [before,get(s),back===s]`);
    const [before, n, same] = ok(r).value as [Record<string, unknown>, Record<string, unknown>, boolean];
    expect(before).toMatchObject({ name: `${SKELETON_PREFIX}Section / Menu`, width: 'fill', minHeight: 640 });
    expect(n).toMatchObject({ type: 'frame', name: 'Section / Menu', layout: 'column', width: 'fill', padding: [96, 80], gap: 24 });
    expect(n.minHeight).toBeUndefined();
    expect(n.childIds).toHaveLength(1);
    expect(same).toBe(true);
  });

  it('Build on a node without the prefix only applies the patch', async () => {
    const { r } = await run(`${BOARD} const s=F(b,'Section / FAQ',{minHeight:200}); Build(s,{gap:8}); Build(F(b,'No minHeight'),{gap:4}); get(s)`);
    // An ordinary frame keeps the designer minHeight (only placeholders are released).
    expect(ok(r).value).toMatchObject({ name: 'Section / FAQ', gap: 8, minHeight: 200 });
  });
});
