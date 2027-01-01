import { describe, expect, it } from 'vitest';
import { isAutoTextName, layerNamer, nextLayerName, textLayerName } from './layerNames.js';

const doc = (names: string[]) => ({
  pages: [
    {
      children: [{ name: 'Desktop', children: names.map((name) => ({ name })) }, { name: 'Rectangle 7' }],
    },
    { children: [{ name: 'Frame 2' }] },
  ],
});

describe('penamaan layer bawaan (paritas Figma)', () => {
  it('next number = largest "Base N" in the whole document + 1; manual names do not count', () => {
    expect(nextLayerName(doc([]), 'Ellipse')).toBe('Ellipse 1');
    expect(nextLayerName(doc(['Rectangle 2', 'Rectangle', 'Rectangle x', 'My Rectangle 9']), 'Rectangle')).toBe('Rectangle 8');
    expect(nextLayerName(doc([]), 'Frame')).toBe('Frame 3');
    expect(nextLayerName(undefined, 'Group')).toBe('Group 1');
  });

  it('layerNamer: several layers in one operation get different numbers', () => {
    const next = layerNamer(doc(['Group 1']));
    expect([next('Group'), next('Group'), next('Frame')]).toEqual(['Group 2', 'Group 3', 'Frame 3']);
  });

  it('text name from the content; automatic until renamed', () => {
    expect(textLayerName('\n  Hello   world \nsecond')).toBe('Hello world');
    expect(textLayerName('x'.repeat(100))).toHaveLength(80);
    expect(isAutoTextName('Text', 'Text')).toBe(true);
    expect(isAutoTextName('Text 3', 'Anything')).toBe(true);
    expect(isAutoTextName('Hello', 'Hello')).toBe(true);
    expect(isAutoTextName('Headline', 'Hello')).toBe(false);
  });
});

describe('copy names (Figma: the copy of "Frame 1" = "Frame 2")', () => {
  it('copyName renumbers default names; manual/unnumbered names stay', async () => {
    const { copyName } = await import('./layerNames.js');
    const next = layerNamer(doc(['Frame 1', 'Group 4']));
    expect(copyName('Frame 1', next)).toBe('Frame 3');
    expect(copyName('Group 4', next)).toBe('Group 5');
    expect(copyName('Hero card', next)).toBeUndefined();
    expect(copyName('Frame', next)).toBeUndefined();
    expect(copyName('Frame 1', undefined)).toBeUndefined();
  });

  it('renameEnvelope: default-named roots of a clipboard envelope are renumbered; the rest intact; non-JSON as it is', async () => {
    const { renameEnvelope } = await import('./layerNames.js');
    const env = JSON.stringify({
      $lakar: 1,
      nodes: [
        { type: 'frame', name: 'Frame 1', children: [{ name: 'Rectangle 1' }] },
        { type: 'text', name: 'Title' },
      ],
    });
    const out = JSON.parse(renameEnvelope(env, layerNamer(doc(['Frame 1'])))) as {
      $lakar: number;
      nodes: { name: string; children?: { name: string }[] }[];
    };
    expect(out.$lakar).toBe(1);
    expect(out.nodes.map((n) => n.name)).toEqual(['Frame 3', 'Title']);
    expect(out.nodes[0]!.children![0]!.name).toBe('Rectangle 1');
    expect(renameEnvelope('<svg/>', layerNamer(doc([])))).toBe('<svg/>');
  });
});
