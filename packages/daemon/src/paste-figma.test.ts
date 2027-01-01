// spec-paste-design-tools tests: the Kiwi decoder (round trip of schema+message made by a test encoder) and the Figma
// clipboard importer (envelope → NodeChange → ImportedNode) + pen JSON.
import { describe, expect, it } from 'vitest';
import { figmaBufferBase64, importFigma } from './paste/figma.js';
import { PenImportError, importPen } from './paste/pen.js';
import { decodeBinarySchema } from './paste/kiwi.js';
import { encodeSchema, figKiwiBuffer, guid, WH, XY } from '../../../tests/fixtures/figma-encoder.js';

describe('kiwi decoder', () => {
  it('decodes binary schema', () => {
    const defs = decodeBinarySchema(encodeSchema());
    expect(defs.map((d) => d.name)).toContain('NodeChange');
    const nc = defs.find((d) => d.name === 'NodeChange')!;
    expect(nc.kind).toBe('MESSAGE');
    expect(nc.fields.find((f) => f.name === 'fillPaints')).toMatchObject({ type: 'Paint', isArray: true, value: 8 });
    expect(nc.fields.find((f) => f.name === 'type')).toMatchObject({ type: 'NodeType' });
  });
});

describe('importFigma', () => {
  it('maps a frame with solid fill, text child, and auto layout', () => {
    const b64 = figKiwiBuffer([
      {
        guid: guid(1, 1),
        type: 'FRAME',
        name: 'Card',
        transform: XY(10, 20),
        size: WH(200, 100),
        stackMode: 'HORIZONTAL',
        fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, visible: true }],
      },
      { guid: guid(1, 2), parentIndex: { guid: guid(1, 1), position: 0 }, type: 'TEXT', name: 'Title', characters: 'Hello', fontSize: 16, transform: XY(8, 8), size: WH(50, 20) },
      { guid: guid(1, 3), parentIndex: { guid: guid(1, 1), position: 1 }, type: 'RECTANGLE', name: 'Box', transform: XY(8, 40), size: WH(30, 30) },
    ]);
    const { node, report } = importFigma(b64);
    expect(node).toMatchObject({
      type: 'frame',
      name: 'Card',
      x: 10,
      y: 20,
      width: 200,
      height: 100,
      layout: 'row',
      fills: [{ type: 'solid', color: '#ff0000' }],
    });
    expect(node.children).toHaveLength(2);
    expect(node.children![0]).toMatchObject({ type: 'text', name: 'Title', content: 'Hello', size: 16 });
    expect(node.children![1]).toMatchObject({ type: 'rect', name: 'Box' });
    expect(report).toMatchObject({ kind: 'figma', layers: 3, autoLayout: 1, texts: 1 });
  });

  it('wraps multiple roots in a frame and drops hidden nodes', () => {
    const b64 = figKiwiBuffer([
      { guid: guid(1, 1), type: 'RECTANGLE', name: 'A', size: WH(10, 10) },
      { guid: guid(1, 2), type: 'ELLIPSE', name: 'B', visible: false },
      { guid: guid(1, 3), type: 'RECTANGLE', name: 'C', size: WH(5, 5) },
    ]);
    const { node } = importFigma(b64);
    expect(node.type).toBe('frame');
    expect(node.children!.map((c) => c.name)).toEqual(['A', 'C']);
  });

  it('rejects a non-kiwi buffer', () => {
    expect(() => importFigma(Buffer.from('hello world this is not kiwi').toString('base64'))).toThrow(/fig-kiwi/);
  });

  it('extracts data-buffer from clipboard HTML', () => {
    const b64 = 'ZmlnLWtpd2kAAAAABAAAAA==';
    const html = `<meta charset="utf-8"><span data-buffer="<!--(figma)${b64}(/figma)-->"></span>`;
    expect(figmaBufferBase64(html)).toBe(b64);
  });
});

describe('importPen', () => {
  it('maps .pen JSON objects', () => {
    const json = JSON.stringify({
      type: 'frame',
      name: 'Screen',
      x: 0,
      y: 0,
      width: 320,
      height: 200,
      children: [
        { type: 'text', name: 'Hi', content: 'Hello', size: 14 },
        { type: 'rectangle', name: 'Btn', width: 80, height: 32, fill: '#0066ff' },
      ],
    });
    const { node, report } = importPen(json);
    expect(node).toMatchObject({ type: 'frame', name: 'Screen', width: 320 });
    expect(node.children![1]).toMatchObject({ type: 'rect', fills: [{ type: 'solid', color: '#0066ff' }] });
    expect(report).toMatchObject({ kind: 'pen', layers: 3, texts: 1 });
  });

  it('rejects non-node JSON', () => {
    expect(() => importPen('{"foo": 1}')).toThrow(PenImportError ? Error : Error);
    expect(() => importPen('123')).toThrow();
  });
});
