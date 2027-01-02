// What an import brings along (keyframes, fonts) next to what the document already has.
import { describe, expect, it } from 'vitest';
import { createDocument } from '@lakar/core';
import { KEYFRAMES_MAX, type DocumentFont, type LakarDocument } from '@lakar/schema';
import { keyframePasteOps } from './paste.js';
import type { ImportedNode } from './paste/html.js';
import { fontOps, withFonts } from './paste/page-fonts.js';

const fade = (opacity: number) => ({ steps: [{ offset: 0, props: { opacity } }, { offset: 1, props: { opacity: 1 } }] });
const layer = (...refs: string[]): ImportedNode => ({ type: 'frame', name: 'F', children: refs.map((keyframesRef) => ({ type: 'rect', name: keyframesRef, animations: [{ keyframesRef }] })) }) as unknown as ImportedNode;
const refs = (n: ImportedNode) => n.children!.map((c) => (c.animations as { keyframesRef: string }[] | undefined)?.[0]?.keyframesRef);
const withKeyframes = (keyframes: Record<string, unknown>) => ({ ...createDocument(), keyframes }) as LakarDocument;

describe('keyframes of an import', () => {
  it('a renamed one does not take the name of another one that comes along', () => {
    const node = layer('fade', 'fade-2');
    const ops = keyframePasteOps(node, { fade: fade(0.3), 'fade-2': fade(0.6) }, withKeyframes({ fade: fade(0) }));
    expect(ops).toEqual([{ op: 'setKeyframes', keyframes: { 'fade-3': fade(0.3), 'fade-2': fade(0.6) } }]);
    expect(refs(node)).toEqual(['fade-3', 'fade-2']);
  });

  it('what does not fit in the document any more is left out and reported', () => {
    const doc = withKeyframes(Object.fromEntries(Array.from({ length: KEYFRAMES_MAX - 1 }, (_, i) => [`old-${i}`, fade(0)])));
    const report = { exact: 2, approximated: 1, skipped: [] as { name: string; reason: string; count: number }[] };
    const node = layer('a', 'b', 'c');
    expect(keyframePasteOps(node, { a: fade(0.1), b: fade(0.2), c: fade(0.3) }, doc, report)).toEqual([{ op: 'setKeyframes', keyframes: { a: fade(0.1) } }]);
    expect(refs(node)).toEqual(['a', undefined, undefined]);
    expect(report).toMatchObject({ exact: 0, approximated: 1, skipped: [{ count: 2 }] });
  });
});

it('the second board of an import adds its font faces to those of the first', () => {
  const font = (sha: string): DocumentFont => ({ license: 'check', source: 'site.test', faces: [{ assetId: sha.repeat(64), format: 'woff2', weight: 400, style: 'normal' }] }) as DocumentFont;
  const doc = createDocument();
  const first = fontOps(layer(), { Site: font('a') }, doc);
  const second = fontOps(layer(), { Site: font('b') }, withFonts(doc, first));
  expect((second[0] as unknown as { fonts: Record<string, DocumentFont> }).fonts.Site!.faces.map((f) => f.assetId[0])).toEqual(['a', 'b']);
});
