/// <reference lib="dom" />
// Image assets (Design Notes story 8): every `assetId` on the board is collected, then loaded and decoded
// BEFORE mount, so a screenshot does not catch a half loaded image. Failure → NOT_FOUND.
import type { ResolvedBoardNode as BoardNode, ResolvedChildNode as ChildNode } from '@lakar/schema';
import { assetUrl } from './paint.js';

/** Unique image `assetId`s in the board and every node: fills, text paint and masks (in order of appearance). */
export function assetIds(board: BoardNode): string[] {
  const out = new Set<string>();
  const add = (fills: readonly { readonly type: string; readonly assetId?: string | undefined }[] | undefined) => {
    for (const f of fills ?? []) if (f.type === 'image' && f.assetId !== undefined) out.add(f.assetId);
  };
  const walk = (nodes: readonly ChildNode[]) => {
    for (const n of nodes) {
      if ('fills' in n) add(n.fills);
      if (n.type === 'text') for (const r of n.runs ?? []) add(r.style.fills);
      add(n.mask?.layers);
      if (n.type === 'frame') walk(n.children);
    }
  };
  add(board.fills);
  walk(board.children);
  return [...out];
}

/**
 * Load + `decode()` all assets for ONE render (no cache between renders: the daemon page is long
 * lived). `images` is held by the caller until the render is done; `failed` = assetIds that failed.
 */
export async function decodeAssets(d: Document, ids: readonly string[], assetBase: string): Promise<{ failed: string[]; images: HTMLImageElement[] }> {
  const images: HTMLImageElement[] = [];
  const results = await Promise.all(
    ids.map(async (id) => {
      const img = new (d.defaultView!.Image)();
      img.src = assetUrl(assetBase, id);
      try {
        await img.decode();
        images.push(img);
        return undefined;
      } catch {
        return id;
      }
    }),
  );
  return { failed: results.filter((x): x is string => x !== undefined), images };
}

const DATA_URL_RE = /url\("(data:[^"]*)"\)/g;

/** Unique `data:` URLs in the inline `background-image` of `el` and its descendants (mesh PNG bitmaps, SVG noise tiles). */
export function inlineDataUrls(el: HTMLElement): string[] {
  const out = new Set<string>();
  for (const e of [el, ...el.querySelectorAll<HTMLElement | SVGElement>('*')]) {
    const bg = e.style?.backgroundImage;
    if (!bg || !bg.includes('data:')) continue;
    for (const m of bg.matchAll(DATA_URL_RE)) out.add(m[1]!);
  }
  return [...out];
}

/**
 * `decode()` effect bitmaps (data URLs) after mount, before measure/screenshot, so the first paint does not wait for
 * decoding. Decode failures are ignored (not NOT_FOUND: the data is made by render itself). `images` is held by the caller.
 */
export async function decodeDataUrls(d: Document, urls: readonly string[]): Promise<HTMLImageElement[]> {
  const images: HTMLImageElement[] = [];
  await Promise.all(
    urls.map(async (url) => {
      const img = new (d.defaultView!.Image)();
      img.src = url;
      try {
        await img.decode();
        images.push(img);
      } catch {
        // ignore
      }
    }),
  );
  return images;
}
