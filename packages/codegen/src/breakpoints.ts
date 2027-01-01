// Emisi media query breakpoint (v19, spec-breakpoints). Lingkup v1 sengaja jujur: target react-css tanpa
// komponen mendapat media query penuh untuk deklarasi kelas; target lain mendapat peringatan parsial.
import type { CssDecl } from '@lakar/render';
import { breakpointBoards, type ExpandedChildNode, type LakarDocument } from '@lakar/schema';
import { buildTree, mergeDecls, type CodeElement, type CodegenWarning, type CodeTree } from './tree.js';
import { rule } from './emit.js';

const declMap = (decls: readonly CssDecl[]) => new Map(mergeDecls(decls));

/**
 * Beda nilai akhir per properti CSS. Properti yang hilang di breakpoint ditulis `revert`: bukan replikasi
 * sempurna untuk warisan non-bawaan, tetapi perilaku paling setia yang tersedia pada CSS murni.
 * A new `background` shorthand resets its longhands, so those are written again after it.
 */
export function declDiff(base: readonly CssDecl[], variant: readonly CssDecl[]): CssDecl[] {
  const a = declMap(base);
  const b = declMap(variant);
  const out: CssDecl[] = [];
  const repaint = b.has('background') && a.get('background') !== b.get('background');
  for (const [prop, value] of b) if (a.get(prop) !== value || (repaint && /^(-webkit-)?background-/.test(prop))) out.push([prop, value]);
  for (const prop of a.keys()) if (!b.has(prop)) out.push([prop, 'revert']);
  return out;
}

function indexElements(root: CodeElement, stripPrefix?: string): Map<string, CodeElement> {
  const out = new Map<string, CodeElement>();
  const walk = (e: CodeElement) => {
    const id = stripPrefix && e.nodeId.startsWith(`${stripPrefix}/`) ? e.nodeId.slice(stripPrefix.length + 1) : e.nodeId;
    out.set(id, e);
    for (const c of e.children) if (c.kind === 'element') walk(c);
  };
  walk(root);
  return out;
}

function indexNodes(nodes: readonly ExpandedChildNode[], stripPrefix?: string): Map<string, ExpandedChildNode> {
  const out = new Map<string, ExpandedChildNode>();
  const walk = (n: ExpandedChildNode) => {
    const id = stripPrefix && n.id.startsWith(`${stripPrefix}/`) ? n.id.slice(stripPrefix.length + 1) : n.id;
    out.set(id, n);
    if (n.type === 'frame') n.children.forEach(walk);
  };
  nodes.forEach(walk);
  return out;
}

/** Breakpoint board untuk base `baseId`, bila ada (dipakai untuk peringatan target yang belum penuh). */
export function hasResponsiveBreakpoints(doc: LakarDocument, baseId: string): boolean {
  return breakpointBoards(doc, baseId).length > 0;
}

/** Peringatan target yang belum mengimplementasikan media query (deduplikasi dilakukan caller). */
export function breakpointUnsupportedWarning(baseId: string, detail: string): CodegenWarning {
  return {
    code: 'breakpoint-partial',
    nodeId: baseId,
    message: `Responsive breakpoints are not fully reproduced in this export (${detail}); exported output uses base breakpoint values.`,
  };
}

/**
 * CSS media query untuk base board `tree` pada target react-css inline. `classNames` harus hasil
 * `assignClassNames(tree.root)`. Cascade ditulis wider → narrower sehingga aturan narrower yang muncul
 * belakangan menang untuk width yang memenuhi keduanya, persis semantik max-width.
 */
export function breakpointMediaCss(doc: LakarDocument, tree: CodeTree, classNames: Map<CodeElement, string>, warnings: CodegenWarning[]): string {
  if (tree.node.type !== 'board' || tree.node.breakpoint) return '';
  const bases = breakpointBoards(doc, tree.node.id).sort((a, b) => b.width - a.width);
  if (!bases.length) return '';
  const baseElements = indexElements(tree.root);
  const baseNodes = indexNodes(tree.board.children);
  const emitted = new Set<string>();
  const chunks: string[] = [];
  for (const bp of bases) {
    const bpWarnings: CodegenWarning[] = [];
    const bpTree = buildTree(doc, { nodeId: bp.id }, bpWarnings);
    const bpElements = indexElements(bpTree.root, bp.id);
    const bpNodes = indexNodes(bpTree.board.children, bp.id);
    const rules: string[] = [];
    let unsupported = false;
    // Root board ikut dibandingkan: width/height root adalah perbedaan utama breakpoint, bukan override map.
    const rootCls = classNames.get(tree.root);
    if (rootCls) {
      const rootDiff = declDiff(tree.root.decls, bpTree.root.decls);
      if (rootDiff.length) rules.push(rule(`.${rootCls}`, rootDiff));
    }
    for (const [key, be] of baseElements) {
      if (key === tree.node.id || be.svgChild) continue;
      const ve = bpElements.get(key);
      if (!ve) continue;
      const cls = classNames.get(be);
      if (!cls) continue;
      const diff = declDiff(be.decls, ve.decls);
      if (diff.length) rules.push(rule(`.${cls}`, diff));
      const afterDiff = declDiff(be.after ?? [], ve.after ?? []);
      if (afterDiff.length) rules.push(rule(`.${cls}::after`, afterDiff));
    }
    for (const [key, ve] of bpElements) {
      if (ve.svgChild) {
        const be = baseElements.get(key);
        if (be?.svgChild && (declDiff(be.decls, ve.decls).length || declDiff(be.after ?? [], ve.after ?? []).length)) unsupported = true;
      }
      const node = bpNodes.get(key);
      if (node?.type === 'text') {
        const baseNode = baseNodes.get(key);
        if (baseNode?.type === 'text' && (baseNode.content !== node.content || JSON.stringify(baseNode.runs) !== JSON.stringify(node.runs))) {
          const once = `${bp.id}|${key}|text`;
          if (!emitted.has(once)) {
            emitted.add(once);
            warnings.push({
              code: 'breakpoint-text-override',
              nodeId: `${bp.id}/${key}`,
              message: `Text override in breakpoint "${(bp as { name?: string }).name ?? bp.id}" cannot be represented by CSS media queries alone; exported text keeps the base value.`,
            });
          }
        }
      }
    }
    if (unsupported) {
      const once = `${bp.id}|svg`;
      if (!emitted.has(once)) {
        emitted.add(once);
        warnings.push({ code: 'breakpoint-partial', nodeId: bp.id, message: `Breakpoint "${(bp as { name?: string }).name ?? bp.id}" changes inline SVG paint/geometry; those properties cannot be moved into CSS classes in v1 and keep base values.` });
      }
    }
    if (rules.length) chunks.push(`@media (max-width: ${bp.width}px) {\n${rules.map((r) => r.trimEnd().replace(/^/gm, '  ')).join('\n')}\n}\n`);
  }
  return chunks.length ? `\n/* Responsive breakpoint overrides (Lakar schema v19). */\n${chunks.join('\n')}` : '';
}
