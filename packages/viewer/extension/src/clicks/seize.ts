// Reads content that only showed after a click, the same way the page itself was read.
import { CAPTURE_STYLE_PROPS, SNAPSHOT_DEPTH_MAX, SPEC_PROPS, type SnapElement } from '@lakar/codegen/html-snapshot';
import snapshot from 'virtual:snapshot';
import { elementsIn, flattenTransforms, materializePseudo } from '../prepare';
import type { Item, News } from './state';

/** Elements of one piece of content, and of all of them together. */
export const PIECE_MAX = 500;
export const PIECES_MAX = 2000;

export type Piece = {
  key: string;
  up: Item;
  before?: Item;
  instead?: Item;
  flow: boolean;
  space?: [number, number];
  body: SnapElement;
  made: Map<Element, SnapElement>;
  count: number;
};

const shadowOf = (el: Element) => el.shadowRoot;

/** `undefined`: nothing of it can be seen; `large`: more than fits. */
export function seize(news: News): Omit<Piece, 'space'> | 'large' | undefined {
  const { el } = news;
  const all = elementsIn(el, shadowOf);
  if (all.length > PIECE_MAX * 4) return 'large';
  const made = new Map<Element, SnapElement>();
  const undo = materializePseudo(all, shadowOf);
  try {
    const flat = flattenTransforms(elementsIn(el, shadowOf));
    try {
      const snap = snapshot({ styleProps: CAPTURE_STYLE_PROPS, specProps: SPEC_PROPS, maxElements: PIECE_MAX, maxDepth: SNAPSHOT_DEPTH_MAX, capture: true, root: el, skip: (e: Element) => flat.hidden.has(e), shadowOf, transforms: flat.transforms, made: (e: Element, node: SnapElement) => made.set(e, node) });
      if (snap.truncated) return 'large';
      if (!snap.body) return undefined;
      return { key: news.key, up: news.up, ...(news.before ? { before: news.before } : {}), ...(news.instead ? { instead: news.instead } : {}), flow: news.flow, body: snap.body, made, count: made.size };
    } finally {
      flat.restore();
    }
  } finally {
    undo();
  }
}
