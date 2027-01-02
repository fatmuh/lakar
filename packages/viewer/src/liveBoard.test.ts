// Live canvas boards (editor-canvas story 3): deps keys and render deps cache. No DOM.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedBoardNode } from '@lakar/schema';
import { boardDepKeys, boardFontDeps, boardKeyframeDeps, boardKeyframeRefs, boardSignature, boardSource, fontDepKey, getPlayMotion, loadBoardDeps, RenderDepsCache, repaintAssets, setPlayMotion, subscribePlayMotion, type DepKeys, type RenderDepsResult } from './liveBoard.ts';

const board = {
  type: 'board',
  id: 'B1',
  name: 'Home',
  x: 0,
  y: 0,
  width: 390,
  height: 844,
  children: [
    { type: 'text', id: 'T1', content: 'Hello' },
    {
      type: 'frame',
      id: 'F1',
      children: [
        { type: 'text', id: 'T2', content: 'Bold', family: 'Space Grotesk', weight: 700 },
        { type: 'icon', id: 'I1', lib: 'lucide', icon: 'star', size: 24 },
        { type: 'icon', id: 'I2', lib: 'lucide', icon: 'star', size: 16 },
        { type: 'text', id: 'T3', content: 'More' },
      ],
    },
  ],
} as unknown as ResolvedBoardNode;

const face = (family: string, weight: number, style = 'normal', subset = 'latin') => ({ family, weight, style: style as 'normal', url: `/fonts/x/x-${subset}-${weight}-${style}.woff2`, unicodeRange: 'U+0000-00FF' });
const glyph = (lib: 'lucide', icon: string) => ({ lib, icon, viewBox: [0, 0, 24, 24] as const, kind: 'stroke' as const, nodes: [] });

/** Fake daemon: every key is known except those starting with `Nope` / `zzz`. */
function daemon() {
  const calls: DepKeys[] = [];
  const fetcher = vi.fn(async (keys: DepKeys): Promise<RenderDepsResult> => {
    calls.push(keys);
    const known = (k: string) => !k.startsWith('Nope') && !k.includes('zzz');
    return {
      fonts: keys.fonts.filter(known).flatMap((k) => {
        const [family, w, style] = k.split(':') as [string, string, string];
        return [face(family, Number(w), style, 'latin'), face(family, Number(w), style, 'latin-ext')];
      }),
      icons: keys.icons.filter(known).map((k) => glyph('lucide', k.split('/')[1]!)),
      missing: { fonts: keys.fonts.filter((k) => !known(k)), icons: keys.icons.filter((k) => !known(k)) },
    };
  });
  return { calls, fetcher };
}

describe('boardDepKeys', () => {
  it('unique fonts (default Inter 400 normal) and icons, in order of appearance', () => {
    expect(boardDepKeys(board)).toEqual({ fonts: ['Inter:400:normal', 'Space Grotesk:700:normal'], icons: ['lucide/star'] });
    expect(fontDepKey({ family: 'Inter', weight: 400, style: 'italic' })).toBe('Inter:400:italic');
  });

  it('the signature changes only when board content changes', () => {
    const same = JSON.parse(JSON.stringify(board)) as ResolvedBoardNode;
    expect(boardSignature(same)).toBe(boardSignature(board));
    expect(boardSignature({ ...board, name: 'Other' })).not.toBe(boardSignature(board));
    expect(boardSignature(undefined)).toBe('');
  });

  it('keyframes dependencies are only the names the board uses (recursive), so a relevant edit triggers a remount', () => {
    const animated = {
      ...board,
      animations: [{ keyframesRef: 'rise' }],
      children: [...board.children, { type: 'rect', id: 'R1', animations: [{ keyframesRef: 'pulse' }, { keyframesRef: 'rise' }] }],
    } as unknown as ResolvedBoardNode;
    expect(boardKeyframeRefs(animated)).toEqual(['rise', 'pulse']);
    const table = { rise: { steps: [{ offset: 0, props: { opacity: 0 } }] }, pulse: { steps: [{ offset: 0, props: { scale: 0.8 } }] }, unused: { steps: [{ offset: 0, props: { opacity: 1 } }] } };
    expect(boardKeyframeDeps(animated, table)).toEqual({ rise: table.rise, pulse: table.pulse });
    const base = boardSignature(animated, boardKeyframeDeps(animated, table));
    expect(boardSignature(animated, boardKeyframeDeps(animated, { ...table, unused: { steps: [{ offset: 1, props: { opacity: 0 } }] } }))).toBe(base);
    expect(boardSignature(animated, boardKeyframeDeps(animated, { ...table, rise: { steps: [{ offset: 0, props: { opacity: 0.2 } }] } }))).not.toBe(base);
  });

  it('setPlayMotion notifies subscribers once per change and unsubscribe stops it', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePlayMotion(listener);
    try {
      setPlayMotion(true);
      expect(listener).not.toHaveBeenCalled();
      setPlayMotion(false);
      expect(getPlayMotion()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(1);
      unsubscribe();
      setPlayMotion(true);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      setPlayMotion(true);
    }
  });
});

describe('boardSource', () => {
  it('live only for the current version with a document; History preview and no document → PNG', () => {
    expect(boardSource(true, false)).toBe('live');
    expect(boardSource(true, true)).toBe('snapshot');
    expect(boardSource(false, false)).toBe('snapshot');
  });
});

describe('RenderDepsCache', () => {
  it('only new keys are requested; concurrent requests are not doubled', async () => {
    const { calls, fetcher } = daemon();
    const cache = new RenderDepsCache(fetcher);
    const keys = boardDepKeys(board);
    const [a, b] = await Promise.all([cache.ensure(keys), cache.ensure(keys)]);
    expect(calls).toEqual([keys]);
    expect(a.complete).toBe(true);
    expect(a.fonts.length).toBe(4);
    expect(a.icons).toEqual([glyph('lucide', 'star')]);
    expect(b).toEqual(a);
    const c = await cache.ensure({ fonts: ['Inter:400:normal', 'Inter:700:normal'], icons: ['lucide/star', 'lucide/heart'] });
    expect(calls[1]).toEqual({ fonts: ['Inter:700:normal'], icons: ['lucide/heart'] });
    expect(c.fonts.map(fontDepKey)).toEqual(['Inter:400:normal', 'Inter:400:normal', 'Inter:700:normal', 'Inter:700:normal']);
    expect(c.icons.map((g) => g.icon)).toEqual(['star', 'heart']);
  });

  it('missing keys are cached as empty (not requested again)', async () => {
    const { calls, fetcher } = daemon();
    const cache = new RenderDepsCache(fetcher);
    const keys = { fonts: ['Nope:400:normal'], icons: ['lucide/zzz'] };
    expect(await cache.ensure(keys)).toEqual({ fonts: [], icons: [], complete: true });
    await cache.ensure(keys);
    expect(calls.length).toBe(1);
  });

  it('fetch failed (offline) → partial result, complete false; retried next time', async () => {
    const { calls, fetcher } = daemon();
    const cache = new RenderDepsCache(fetcher);
    await cache.ensure({ fonts: ['Inter:400:normal'], icons: [] });
    fetcher.mockRejectedValueOnce(new Error('offline'));
    const partial = await cache.ensure({ fonts: ['Inter:400:normal'], icons: ['lucide/star'] });
    expect(partial.complete).toBe(false);
    expect(partial.fonts.length).toBe(2);
    expect(partial.icons).toEqual([]);
    const again = await cache.ensure({ fonts: [], icons: ['lucide/star'] });
    expect(again).toEqual({ fonts: [], icons: [glyph('lucide', 'star')], complete: true });
    expect(calls.map((c) => c.icons)).toEqual([[], ['lucide/star']]);
  });
});

describe('document fonts (v26)', () => {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);
  const fonts = (assetId: string) => ({ 'Space Grotesk': { license: 'check' as const, faces: [{ assetId, format: 'woff2' as const, weight: [200, 800] as [number, number], style: 'normal' as const }] } });
  /** `document.fonts` and `FontFace` stand-ins: files in `gone` fail to load. */
  function page(gone: Set<string>) {
    const set = new Set<unknown>();
    const made: { family: string; source: string }[] = [];
    class Face {
      status = 'unloaded';
      loaded: Promise<unknown>;
      constructor(readonly family: string, readonly source: string) {
        made.push(this);
        this.loaded = [...gone].some((id) => source.includes(id)) ? Promise.reject(new Error('404')) : Promise.resolve(this);
        this.loaded.then(() => (this.status = 'loaded'), () => (this.status = 'error'));
      }
      load() {
        return this.loaded;
      }
    }
    vi.stubGlobal('FontFace', Face);
    return { set, made, document: { fonts: set, querySelectorAll: () => [] } as unknown as Document };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('a document font is not asked from lakard; changing its file changes the signature of boards that use it', () => {
    expect(boardDepKeys(board, fonts(A)).fonts).toEqual(['Inter:400:normal']);
    const sign = (f: ReturnType<typeof fonts> | undefined) => boardSignature(board, undefined, undefined, boardFontDeps(board, f));
    expect(sign(fonts(A))).not.toBe(sign(fonts(B)));
    expect(sign(undefined)).toBe(boardSignature(board));
    expect(boardFontDeps(board, { Other: fonts(A)['Space Grotesk'] })).toEqual([]);
  });

  it('a missing file is reported, the board can still be mounted, and the font loads once the file arrives', async () => {
    const gone = new Set([A]);
    const p = page(gone);
    const { calls, fetcher } = daemon();
    const cache = new RenderDepsCache(fetcher);
    const first = await loadBoardDeps(p.document, cache, board, fonts(A));
    expect(calls).toEqual([{ fonts: ['Inter:400:normal'], icons: ['lucide/star'] }]);
    expect(first).toMatchObject({ complete: false, missing: ['Space Grotesk:700:normal'] });
    expect(first.icons).toHaveLength(1);
    await Promise.resolve();
    const own = () => p.made.filter((f) => f.family.startsWith('Space Grotesk'));
    expect(own().some((f) => p.set.has(f))).toBe(false);

    gone.clear();
    repaintAssets(p.document, [A]);
    expect(own()).toHaveLength(2);
    expect(p.set.has(own()[1])).toBe(true);
    expect(await loadBoardDeps(p.document, cache, board, fonts(A))).toMatchObject({ complete: true, missing: [] });
  });

  it('two documents with the same family name load their own file under different names', async () => {
    const p = page(new Set());
    const cache = new RenderDepsCache(daemon().fetcher);
    await loadBoardDeps(p.document, cache, board, fonts('c'.repeat(64)));
    await loadBoardDeps(p.document, cache, board, fonts('d'.repeat(64)));
    const own = p.made.filter((f) => f.family.startsWith('Space Grotesk'));
    expect(own).toHaveLength(2);
    expect(own[0]!.family).not.toBe(own[1]!.family);
  });
});
