// SVG paste importer (epic paste-vektor story 3, AD-14/AD-15): mapping of attributes, transforms, inheritance, the report,
// and a round trip of the vector icon corpus (import → layers identical to the v6 fixtures → `vectorToSvg` restores the source attributes).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyOps, parseDocument, transact } from '@lakar/core';
import { parsePath, serializePath, transformPath, vectorToSvg } from '@lakar/render';
import { findBoard, resolveDocument, type LakarDocument, type ResolvedFrameNode, type ResolvedPathNode } from '@lakar/schema';
import { locateNode } from '../inspect.js';
import { pasteOps } from '../paste.js';
import { parseColor } from './colors.js';
import { SVG_DEPTH_MAX, SvgImportError, importSvg, parseTransform, type ImportedNode } from './svg.js';
import { parseXml, type XmlElement } from './xml.js';

const fixture = (p: string) => readFileSync(new URL(`../../../../tests/fixtures/${p}`, import.meta.url), 'utf8');
const ICONS = { lonceng: 'BrdBel01', cincin: 'BrdCin01', zigzag: 'BrdZig01' } as const;
// v6 fixtures brought to the current version (identity migration) so they can be committed.
const corpus = (): LakarDocument => parseDocument(JSON.parse(fixture('docs/v6/ikon-vektor.lakar.json')));

/** Drop ids/names (recursively) for structure comparison. */
function shape(n: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, name: _name, children, ...rest } = n;
  return children ? { ...rest, children: (children as Record<string, unknown>[]).map(shape) } : rest;
}

const TRACKED = [
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'paint-order',
  'shape-rendering',
] as const;
const FILL_ONLY = new Set(['fill-rule', 'fill-opacity']);
const INHERIT = new Set<string>(TRACKED);

/** Effective attributes of each `<path>` (svg/g inheritance); inherited attributes with no effect (stroke-* without stroke) are dropped. */
function effectivePaths(svg: string): { d: string; attrs: Map<string, string> }[] {
  const out: { d: string; attrs: Map<string, string> }[] = [];
  const walkEl = (el: XmlElement, parent: Map<string, { v: string; own: boolean }>) => {
    const cur = new Map([...parent].map(([k, v]) => [k, { v: v.v, own: false }]));
    for (const [k, v] of el.attrs) if (INHERIT.has(k)) cur.set(k, { v, own: true });
    if (el.name === 'path') {
      const stroke = cur.get('stroke')?.v;
      const hasStroke = stroke !== undefined && stroke !== 'none';
      const hasFill = (cur.get('fill')?.v ?? 'black') !== 'none';
      const attrs = new Map<string, string>();
      for (const [k, { v, own }] of cur) {
        if (k.startsWith('stroke-') && !hasStroke && !own) continue;
        if (FILL_ONLY.has(k) && !hasFill && !own) continue;
        attrs.set(k, v);
      }
      out.push({ d: el.attrs.get('d')!, attrs });
      return;
    }
    if (['clipPath', 'mask', 'defs'].includes(el.name)) return;
    for (const c of el.children) if ('name' in c) walkEl(c, cur);
  };
  walkEl(parseXml(svg), new Map());
  return out;
}

const sameValue = (k: string, a: string, b: string) => {
  if (k === 'fill' || k === 'stroke') return a === 'none' || b === 'none' ? a === b : parseColor(a) === parseColor(b);
  const na = a.split(/[\s,]+/).map(Number);
  const nb = b.split(/[\s,]+/).map(Number);
  if (na.every(Number.isFinite) && nb.every(Number.isFinite)) return na.length === nb.length && na.every((x, i) => Math.abs(x - nb[i]!) < 1e-6);
  return a === b;
};

/** Paste `node` into corpus board `boardId` through a core op (the route's commit path) → resolved stored node. */
function commit(doc: LakarDocument, boardId: string, node: ImportedNode) {
  const board = findBoard(doc, boardId)!;
  return transact(doc, { sessionId: 'test', description: 'Paste SVG' }, (tx) => applyOps(tx, pasteOps(node, board as never, { x: 0, y: 0 }))).then((c) => {
    const id = c.value.refs.paste!;
    return { doc: c.doc, id, resolved: locateNode(resolveDocument(c.doc), id)!.node };
  });
}

describe('importSvg: vector icon corpus', () => {
  for (const [file, boardId] of Object.entries(ICONS)) {
    it(`${file}.svg → layers identical to the v6 fixture, re-export without losing attributes`, async () => {
      const source = fixture(`svg/ikon-vektor/${file}.svg`);
      const r = importSvg(source);
      const frame = (findBoard(corpus(), boardId) as unknown as { children: Record<string, unknown>[] }).children[0]!;
      expect(r.node.type).toBe('frame');
      expect(shape(r.node)).toEqual(shape(frame));
      expect(r.dropped).toEqual([]);

      const { resolved } = await commit(corpus(), boardId, r.node);
      const out = vectorToSvg(resolved as ResolvedFrameNode);
      const src = effectivePaths(source);
      const exp = effectivePaths(out.svg);
      expect(exp.map((p) => p.d)).toEqual(src.map((p) => p.d));
      src.forEach((p, i) => {
        for (const k of TRACKED) {
          const want = p.attrs.get(k);
          if (want === undefined) continue;
          // SVG default: no stroke attribute = none.
          const got = exp[i]!.attrs.get(k) ?? (k === 'stroke' ? 'none' : undefined);
          expect({ path: i, attr: k, ok: got !== undefined && sameValue(k, want, got), got, want }).toMatchObject({ ok: true });
        }
      });
    });
  }

  it('icon with transforms: d is baked, other attributes intact on re-export', async () => {
    const source = fixture('svg/ikon-vektor/zigzag.svg');
    const rotated = source.replace(/(<svg[^>]*>)/, '$1<g transform="rotate(90 12 12)">').replace('</svg>', '</g></svg>');
    const r = importSvg(rotated);
    expect(r.kept).toContain('transform');
    const { resolved } = await commit(corpus(), 'BrdZig01', r.node);
    const exp = effectivePaths(vectorToSvg(resolved as ResolvedFrameNode).svg);
    const src = effectivePaths(source);
    src.forEach((p, i) => {
      // The source's horizontal line becomes vertical after the 90° rotation around (12,12).
      expect(exp[i]!.d).toBe(serializePath(transformPath(parsePath(p.d), parseTransform('rotate(90 12 12)')!)));
      for (const k of TRACKED) {
        const want = p.attrs.get(k);
        if (want === undefined) continue;
        const got = exp[i]!.attrs.get(k);
        expect({ path: i, attr: k, ok: got !== undefined && sameValue(k, want, got), got, want }).toMatchObject({ ok: true });
      }
    });
  });

  it('kept reports the mapped typed attributes', () => {
    expect(importSvg(fixture('svg/ikon-vektor/zigzag.svg')).kept).toEqual(['stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'shape-rendering']);
    expect(importSvg(fixture('svg/ikon-vektor/cincin.svg')).kept).toEqual(['fill-rule', 'fill-opacity', 'stroke-opacity', 'paint-order']);
  });
});

describe('importSvg: mapping', () => {
  it('one path → path node with the default black fill; d copied as is', () => {
    const r = importSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d=" M0 0h24v24z"/></svg>', { name: 'Logo' });
    expect(r.paths).toBe(1);
    expect(r.node).toEqual({ type: 'path', name: 'Logo', d: 'M0 0h24v24z', viewBox: [0, 0, 24, 24], width: 24, height: 24, fills: [{ type: 'solid', color: '#000000' }] });
  });

  it('path name from id/inkscape:label/<title>; frame from the root <title>', () => {
    const r = importSvg(
      '<svg viewBox="0 0 10 10"><title>Rocket</title><path id="body" d="M0 0L1 1"/><path inkscape:label="Fin" d="M0 0L1 1"/><path d="M0 0L1 1"><title>Flame</title></path><path d="M0 0L1 1"/></svg>',
    );
    expect(r.node.name).toBe('Rocket');
    expect(r.node.children!.map((c) => c.name)).toEqual(['body', 'Fin', 'Flame', 'Path 4']);
  });

  it('basic shapes → equivalent d', () => {
    const r = importSvg(
      '<svg viewBox="0 0 100 100" fill="none" stroke="#000">' +
        '<rect x="1" y="2" width="10" height="20"/><rect x="0" y="0" width="10" height="10" rx="2"/>' +
        '<circle cx="5" cy="5" r="5"/><ellipse cx="5" cy="5" rx="4" ry="2"/>' +
        '<line x1="0" y1="0" x2="10" y2="10"/><polyline points="0,0 10,0 10,10"/><polygon points="0 0 10 0 10 10"/>' +
        '<rect width="0" height="5"/></svg>',
    );
    expect(r.node.children!.map((c) => c.d)).toEqual([
      'M1 2H11V22H1Z',
      'M2 0H8A2 2 0 0 1 10 2V8A2 2 0 0 1 8 10H2A2 2 0 0 1 0 8V2A2 2 0 0 1 2 0Z',
      'M0 5A5 5 0 1 0 10 5A5 5 0 1 0 0 5Z',
      'M1 5A4 2 0 1 0 9 5A4 2 0 1 0 1 5Z',
      'M0 0L10 10',
      'M0 0L10 0L10 10',
      'M0 0L10 0L10 10Z',
    ]);
    expect(r.kept).toEqual([]);
  });

  it('stacked transforms are baked into d; stroke is scaled', () => {
    const r = importSvg('<svg width="48" height="48" viewBox="0 0 24 24"><g transform="translate(2 2) scale(2)"><path d="M0 0L5 0" stroke="red" stroke-width="1" fill="none"/></g></svg>');
    expect(r.node).toMatchObject({ type: 'path', d: 'M2 2L12 2', stroke: { color: '#FF0000', width: 4, align: 'center' } });
    expect(r.node.fills).toBeUndefined();
    expect(r.kept).toEqual(['transform']);
  });

  it('rotate(a cx cy) on an arc → rotated cubics', () => {
    const r = importSvg('<svg viewBox="0 0 24 24"><path transform="rotate(90 12 12)" d="M2 12A10 10 0 0 1 22 12"/></svg>');
    const d = r.node.d as string;
    expect(d.startsWith('M12 2C')).toBe(true);
    expect(d).not.toContain('A');
    expect(d.endsWith('12 22')).toBe(true);
  });

  it('style overrides attributes; currentColor from color; inherit', () => {
    const r = importSvg('<svg viewBox="0 0 10 10" color="#123456"><g stroke="blue" style="stroke: #f00; stroke-width: 2 !important" fill="currentColor"><path d="M0 0L1 1" stroke="inherit"/></g></svg>');
    expect(r.node).toMatchObject({ fills: [{ type: 'solid', color: '#123456' }], stroke: { color: '#FF0000', width: 2 } });
  });

  it('rgb()/hsl()/named/short hex colors and alpha', () => {
    const r = importSvg(
      '<svg viewBox="0 0 1 1"><path d="M0 0" fill="rgb(255 0 0 / 50%)"/><path d="M0 0" fill="hsl(120, 100%, 50%)"/><path d="M0 0" fill="rebeccapurple"/><path d="M0 0" fill="#abc8"/></svg>',
    );
    expect(r.node.children!.map((c) => (c.fills as { color: string }[])[0]!.color)).toEqual(['#FF000080', '#00FF00', '#663399', '#AABBCC88']);
  });

  it('element × ancestor opacity; fill-opacity/stroke-opacity normalized', () => {
    const r = importSvg('<svg viewBox="0 0 1 1"><g opacity="0.5"><path d="M0 0" opacity="50%" fill-opacity="40%" stroke="#000" stroke-opacity="1.5"/></g></svg>');
    expect(r.node).toMatchObject({ opacity: 0.25, svg: { 'fill-opacity': '0.4', 'stroke-opacity': '1' } });
    expect(r.kept).toEqual(['fill-opacity', 'stroke-opacity', 'opacity']);
  });

  it('vector-effect non-scaling-stroke → px width as is', () => {
    const r = importSvg('<svg width="96" height="96" viewBox="0 0 24 24"><path d="M0 0L1 1" stroke="#000" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>');
    expect((r.node.stroke as { width: number }).width).toBe(2);
  });

  it('without viewBox and size → the control point box', () => {
    const r = importSvg('<svg><path d="M10 20L30 60"/></svg>');
    expect(r.node).toMatchObject({ viewBox: [10, 20, 20, 40], width: 20, height: 40 });
  });

  it('preserveAspectRatio meet on a box of another ratio → frame with offset paths', () => {
    const r = importSvg('<svg width="100" height="50" viewBox="0 0 10 10"><path d="M0 0L10 10" stroke="#000"/></svg>');
    expect(r.node.type).toBe('frame');
    expect(r.node.children![0]).toMatchObject({ position: 'absolute', x: 25, y: 0, width: 50, height: 50, stroke: { width: 5 } });
    const n = importSvg('<svg width="100" height="50" viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M0 0L10 10"/></svg>');
    expect(n.node).toMatchObject({ type: 'path', width: 100, height: 50 });
  });

  it('display none / visibility hidden skipped without a report; metadata and editor namespaces ignored', () => {
    const r = importSvg(
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><!-- c --><svg xmlns:inkscape="i" xmlns:sodipodi="s" viewBox="0 0 1 1" version="1.1" data-x="1" aria-label="a"><metadata>m</metadata><sodipodi:namedview/>' +
        '<path d="M0 0" display="none"/><g visibility="hidden"><path d="M0 0"/></g><path d="M0 0" class="k" inkscape:connector="1"/></svg>',
    );
    expect(r.paths).toBe(1);
    expect(r.dropped).toEqual([]);
  });

  it('what cannot be mapped is dropped and reported with a count', () => {
    const r = importSvg(
      '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"/><mask id="m"/></defs><mask id="m2"/>' +
        '<path d="M0 0L1 1" filter="url(#f)" fill="url(#g)" stroke="#000" stroke-linejoin="arcs" style="mix-blend-mode: multiply"/>' +
        '<path d="M0 0L1 1" filter="blur(2)" mask="url(#m)"/><text>Hi</text><use href="#x"/><image href="a.png"/><style>.a{}</style><script>alert(1)</script>' +
        '<path d="M0 0L1 1" stroke="#000" stroke-dasharray="10%" stroke-miterlimit="0.5"/><path d="M0 0 Q"/><path d="M0 0L1 1" onclick="x()"/></svg>',
    );
    expect(r.dropped).toEqual([
      { kind: 'element', name: '<linearGradient>', count: 1 },
      { kind: 'element', name: '<mask>', count: 2 },
      { kind: 'attribute', name: 'filter', count: 2 },
      { kind: 'attribute', name: 'mix-blend-mode', count: 1 },
      { kind: 'attribute', name: 'mask', count: 1 },
      { kind: 'element', name: '<text>', count: 1 },
      { kind: 'element', name: '<use>', count: 1 },
      { kind: 'element', name: '<image>', count: 1 },
      { kind: 'element', name: '<style>', count: 1 },
      { kind: 'element', name: '<script>', count: 1 },
      { kind: 'value', name: 'd', count: 1 },
      { kind: 'attribute', name: 'onclick', count: 1 },
      { kind: 'value', name: 'fill', count: 1 },
      { kind: 'value', name: 'stroke-linejoin', count: 1 },
      { kind: 'value', name: 'stroke-miterlimit', count: 1 },
      { kind: 'value', name: 'stroke-dasharray', count: 1 },
    ]);
    expect(r.paths).toBe(4);
    expect(r.node.children![0]!.fills).toBeUndefined();
  });

  it('preserveAspectRatio: xMin/xMax alignment; slice and broken values reported once', () => {
    const at = (par: string) => importSvg(`<svg width="100" height="50" viewBox="0 0 10 10" preserveAspectRatio="${par}"><path d="M0 0L10 10"/></svg>`);
    expect(at('xMinYMin meet').node).toMatchObject({ type: 'frame', width: 100, height: 50 });
    expect(at('xMinYMin meet').node.children![0]).toMatchObject({ width: 50, height: 50 });
    expect(at('xMinYMin meet').node.children![0]!.x).toBeUndefined();
    expect(at('xMaxYMax meet').node.children![0]).toMatchObject({ x: 50, y: 0 });
    expect(at('xMidYMid slice').dropped).toEqual([{ kind: 'value', name: 'preserveAspectRatio', count: 1 }]);
    expect(at('foo').dropped).toEqual([{ kind: 'value', name: 'preserveAspectRatio', count: 1 }]);
    expect(at('xMinYMin meet').dropped).toEqual([]);
  });

  it('unsupported inherited values are reported once per source element, not per path', () => {
    const r = importSvg('<svg viewBox="0 0 1 1"><g fill="url(#g)" stroke-linejoin="arcs" stroke="#000"><path d="M0 0L1 1"/><path d="M0 0L1 1"/><path d="M0 0L1 1"/></g><path d="M0 0L1 1" fill="url(#h)"/></svg>');
    expect(r.dropped).toEqual([
      { kind: 'value', name: 'fill', count: 2 },
      { kind: 'value', name: 'stroke-linejoin', count: 1 },
    ]);
  });

  it('name: root <title> comes before the root id; an explicit name names a single path', () => {
    expect(importSvg('<svg id="Layer_1" viewBox="0 0 1 1"><title>Rocket</title><path d="M0 0"/><path d="M0 0"/></svg>').node.name).toBe('Rocket');
    expect(importSvg('<svg id="Layer_1" viewBox="0 0 1 1"><path d="M0 0"/><path d="M0 0"/></svg>').node.name).toBe('Layer_1');
    expect(importSvg('<svg viewBox="0 0 1 1"><path id="path1" d="M0 0"/></svg>', { name: 'logo' }).node.name).toBe('logo');
    expect(importSvg('<svg viewBox="0 0 1 1"><path id="path1" d="M0 0"/></svg>').node.name).toBe('path1');
  });

  it('without viewBox with one size: user units = px from 0,0; other unit sizes are reported', () => {
    const r = importSvg('<svg width="100"><path d="M10 10L20 40"/></svg>');
    expect(r.node).toMatchObject({ viewBox: [0, 0, 100, 40], width: 100, height: 40 });
    const pct = importSvg('<svg width="100%" height="2em" viewBox="0 0 24 24"><path d="M0 0L1 1"/></svg>');
    expect(pct.node).toMatchObject({ width: 24, height: 24 });
    expect(pct.dropped).toEqual([
      { kind: 'value', name: 'width', count: 1 },
      { kind: 'value', name: 'height', count: 1 },
    ]);
  });

  it('edge cases: odd points, currentColor fallback, alpha ≈ 1, infinite numbers, other vector-effect', () => {
    const r = importSvg(
      '<svg viewBox="0 0 10 10" color="#123456"><polyline points="0 0 5 5 9" stroke="#000"/><path d="M0 0L1 1" fill="url(#g) currentColor"/>' +
        '<path d="M0 0L1 1" fill="rgba(255,0,0,0.999)"/><path d="M0 0L1e999 1"/><rect width="1e999" height="1"/><path d="M0 0L1 1" vector-effect="non-rotation"/></svg>',
    );
    expect(r.node.children!.map((c) => (c.fills as { color: string }[] | undefined)?.[0]?.color)).toEqual(['#000000', '#123456', '#FF0000', '#000000']);
    expect(r.node.children![0]!.d).toBe('M0 0L5 5');
    expect(r.dropped).toEqual([
      { kind: 'value', name: 'points', count: 1 },
      { kind: 'value', name: 'd', count: 1 },
      { kind: 'value', name: 'width', count: 1 },
      { kind: 'value', name: 'fill', count: 1 },
      { kind: 'value', name: 'vector-effect', count: 1 },
    ]);
  });

  it('<a> as a group, root with an svg: prefix, nested <svg> dropped', () => {
    const r = importSvg('<svg:svg xmlns:svg="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><svg:a href="#x"><svg:path d="M0 0L1 1"/></svg:a><svg:svg><svg:path d="M0 0"/></svg:svg><svg:path d="M0 0L1 1"/></svg:svg>');
    expect(r.paths).toBe(2);
    expect(r.dropped).toEqual([{ kind: 'element', name: '<svg>', count: 1 }]);
  });

  it(`nested more than ${SVG_DEPTH_MAX} levels → SvgImportError (not a stack overflow)`, () => {
    const deep = `<svg>${'<g>'.repeat(100_000)}<path d="M0 0L1 1"/>${'</g>'.repeat(100_000)}</svg>`;
    expect(() => importSvg(deep)).toThrow(SvgImportError);
    const ok = `<svg>${'<g>'.repeat(SVG_DEPTH_MAX - 1)}<path d="M0 0L1 1"/>${'</g>'.repeat(SVG_DEPTH_MAX - 1)}</svg>`;
    expect(importSvg(ok).paths).toBe(1);
  });

  it('not SVG, broken, or without shapes → SvgImportError', () => {
    for (const bad of ['hello', '<svg><path d="M0 0"></svg>', '<svg></svg>', '<html><svg/></html>', '<svg><g><text>x</text></g></svg>', '<svg/><svg/>']) {
      expect(() => importSvg(bad), bad).toThrow(SvgImportError);
    }
  });

  it('parseTransform: function list, commas, and errors', () => {
    expect(parseTransform('translate(10,20) scale(2)')).toEqual([2, 0, 0, 2, 10, 20]);
    expect(parseTransform('matrix(1 0 0 1 5 6)')).toEqual([1, 0, 0, 1, 5, 6]);
    expect(parseTransform('skewX(45)')![2]).toBeCloseTo(1);
    expect(parseTransform('translate(1 2 3)')).toBeUndefined();
    expect(parseTransform('wobble(1)')).toBeUndefined();
  });

  it('the result passes the schema on commit (resolved paths can be exported)', async () => {
    const r = importSvg('<svg viewBox="0 0 24 24"><path d="M0 0h24v24z" fill="#fff" stroke="#000" stroke-dasharray="2,1"/></svg>');
    const { resolved } = await commit(corpus(), 'BrdBel01', r.node);
    expect(vectorToSvg(resolved as ResolvedPathNode).svg).toContain('stroke-dasharray="2 1"');
  });
});
