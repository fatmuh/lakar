// Skeleton placeholders (spec-skeleton-live-build) never carry the skeleton style outside the viewer: the document made
// by `Skel` holds only ordinary frames (no paint), and codegen/render treat them as empty frames with minHeight.
// The tint/label/shimmer style lives only in the viewer's shadow root (packages/viewer/src/skeleton.ts).
import { describe, expect, it } from 'vitest';
import { createDocument, transact } from '../packages/core/src/index.ts';
import { runSnippet } from '../packages/exec/src/index.ts';
import { IconCatalog } from '../packages/icons/src/index.ts';
import { generateCode } from '../packages/codegen/src/index.ts';
import { frameDecls } from '../packages/render/src/css.ts';

const icons = IconCatalog.load();

async function skeletonDoc() {
  let board = '';
  let skel = '';
  const r = await transact(createDocument(), { sessionId: 't', description: 'skeleton' }, async (tx) => {
    const out = await runSnippet(
      "const b=add(null,{type:'board',name:'[WIP] Coffee / Home · landing · Jernih',x:0,y:0,width:1440,height:'hug',screen:'landing',fills:fill(C.bg)});" +
        "const page=F(b,'Page',{width:'fill'}); const s=Skel(page,'Section / Menu',640); [b,s]",
      tx,
      { timeoutMs: 2000, keep: {}, icons },
    );
    if (!out.ok) throw out.error;
    [board, skel] = out.value as [string, string];
  });
  return { doc: r.doc, board, skel };
}

const SKELETON_STYLE = /lakar-skel|skeleton|shimmer|dashed|data-generating/i;

describe('the skeleton is not shipped outside the viewer', () => {
  it('placeholder node = an ordinary frame without paint/stroke (only name, width fill, minHeight)', async () => {
    const { doc, skel } = await skeletonDoc();
    const page = doc.pages[0]!.children[0]! as unknown as { children: { children: Record<string, unknown>[] }[] };
    const node = page.children[0]!.children[0]!;
    expect(node.id).toBe(skel);
    expect(Object.keys(node).sort()).toEqual(['children', 'id', 'layout', 'minHeight', 'name', 'type', 'width']);
    expect(frameDecls(node as never).map(([p, v]) => `${p}:${v}`).join(';')).not.toMatch(SKELETON_STYLE);
  });

  it.each(['react-tailwind', 'react-css'] as const)('codegen %s: no skeleton style', async (target) => {
    const { doc, board } = await skeletonDoc();
    const out = generateCode(doc, { nodeId: board, target });
    const all = out.files.map((f) => f.contents).join('\n');
    // The placeholder marker reaches neither identifiers (CSS module class = sectionMenu) nor styles.
    expect(all).not.toMatch(SKELETON_STYLE);
    if (target === 'react-css') expect(all).toContain('.sectionMenu {');
    expect(all).toMatch(/640/); // minHeight stays (height estimate), no paint
  });

  it.each(['react-tailwind', 'react-css'] as const)('codegen %s of the placeholder node itself: header, component name and files without the marker', async (target) => {
    const { doc, skel } = await skeletonDoc();
    const out = generateCode(doc, { nodeId: skel, target });
    expect(out.files.map((f) => f.path)).toContain('SectionMenu.tsx');
    const main = out.files.find((f) => f.path === 'SectionMenu.tsx')!.contents;
    expect(main.split('\n')[0]).toContain('from "Section / Menu"');
    expect(out.files.map((f) => `${f.path}\n${f.contents}`).join('\n')).not.toMatch(SKELETON_STYLE);
  });
});
