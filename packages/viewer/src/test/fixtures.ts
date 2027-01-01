// Small document for viewer DOM tests: one page, one 400×300 board (`Board001`, "Hero") with frame `Card0001`.
// No text/icons, so the live canvas requests no font or glyph (empty render-deps).
import { SCHEMA_VERSION, type LakarDocument } from '@lakar/schema';

export const SLUG = 'demo';
export const BOARD = 'Board001';
export const CARD = 'Card0001';

/** Extra frame; `children` = nested frames (e.g. a new section with cards, spec-progressive-live-build). */
export type Extra = { id: string; name: string; x: number; y: number; width: number; height: number; children?: Extra[] };

const frame = (n: Extra): Record<string, unknown> => ({ type: 'frame', position: 'absolute', ...n, fills: [{ type: 'solid', color: '#0E7490' }], children: (n.children ?? []).map(frame) });

/** Document of rev `rev`; `extra` = extra frames on the board (e.g. new nodes from an agent execute). */
export function makeDoc(rev = 1, extra: Extra[] = []): LakarDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'Doc00001',
    rev,
    tokens: {},
    pages: [
      {
        id: 'Page0001',
        name: 'Page',
        children: [
          {
            type: 'board',
            id: BOARD,
            name: 'Hero',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            screen: 'landing',
            children: [frame({ id: CARD, name: 'Card', x: 20, y: 20, width: 120, height: 80 }), ...extra.map(frame)],
          },
        ],
      },
    ],
  } as unknown as LakarDocument;
}

/** Canvas board (`CanvasBoard` shape) for `makeDoc`. */
export const BOARDS = [{ id: BOARD, name: 'Hero', x: 0, y: 0, width: 400, height: 300 }];
