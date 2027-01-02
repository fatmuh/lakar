// Static assets of the web client: render-deps from the font manifest + glyph JSON, and icon search ordered
// like lakard's IconCatalog.search (index from IconCatalog.index, like build-assets.mjs).
import { describe, expect, it } from 'vitest';
import { IconCatalog } from '@lakar/icons';
import { WebAssets, parseFontKey, parseIconKey, searchEntries } from './assets.ts';

const manifest = {
  families: [{ id: 'inter', family: 'Inter', weights: [400, 700], styles: ['normal', 'italic'], unicodeRange: { latin: 'U+0000-00FF', 'latin-ext': 'U+0100-024F' } }],
};

function fakeFetch(files: Record<string, unknown>) {
  const calls: string[] = [];
  const f = async (url: string) => {
    calls.push(url);
    return url in files ? new Response(JSON.stringify(files[url])) : new Response('nope', { status: 404 });
  };
  return { f, calls };
}

describe('WebAssets', () => {
  it('parses font/icon keys like the daemon\'s render-deps', () => {
    expect(parseFontKey('Plus Jakarta Sans:600:italic')).toEqual({ family: 'Plus Jakarta Sans', weight: 600, style: 'italic' });
    expect(parseFontKey('Inter:abc:normal')).toBeUndefined();
    expect(parseIconKey('lucide/house')).toEqual({ lib: 'lucide', icon: 'house' });
    expect(parseIconKey('lucide/../x')).toBeUndefined();
    expect(parseIconKey('nope/house')).toBeUndefined();
  });

  it('renderDeps: face per subset, lucide alias → canonical glyph under the alias name, unknown → missing', async () => {
    const glyph = { lib: 'lucide', icon: 'house', viewBox: [0, 0, 24, 24], kind: 'stroke', nodes: [['path', { d: 'M0 0' }]] };
    const { f, calls } = fakeFetch({ '/fonts/manifest.json': manifest, '/icons/aliases.json': { lucide: { home: 'house' } }, '/icons/lucide/house.json': glyph });
    const a = new WebAssets('', f);
    const deps = await a.renderDeps(['Inter:400:normal', 'Inter:300:normal', 'Nope:400:normal'], ['lucide/home', 'lucide/house', 'lucide/zzz']);
    expect(deps.fonts.map((x) => x.url)).toEqual(['/fonts/inter/inter-latin-400-normal.woff2', '/fonts/inter/inter-latin-ext-400-normal.woff2']);
    expect(deps.fonts[0]!.unicodeRange).toBe('U+0000-00FF');
    expect(deps.missing.fonts).toEqual(['Inter:300:normal', 'Nope:400:normal']);
    expect(deps.icons.map((g) => g.icon)).toEqual(['home', 'house']);
    expect(deps.missing.icons).toEqual(['lucide/zzz']);
    // Manifest and aliases are loaded once; glyphs are cached per key.
    await a.renderDeps(['Inter:400:normal'], ['lucide/home']);
    expect(calls.filter((c) => c === '/fonts/manifest.json')).toHaveLength(1);
    expect(calls.filter((c) => c === '/icons/lucide/house.json')).toHaveLength(2);
  });

  it('families: shape of GET /viewer/fonts', async () => {
    const { f } = fakeFetch({ '/fonts/manifest.json': manifest });
    expect(await new WebAssets('', f).families()).toEqual([{ family: 'Inter', weights: [400, 700], styles: ['normal', 'italic'] }]);
  });

  it('searchEntries: same order as IconCatalog.search', () => {
    const cat = IconCatalog.load();
    const index = cat.index();
    for (const q of ['home', 'arrow right', 'github', 'chev', 'user plus', 'heart']) {
      const expected = cat.search(q, { limit: 20 }).map((m) => `${m.lib}/${m.icon}/${m.aliasOf ?? ''}`);
      const got = searchEntries(index, q, 20).map((m) => `${m.lib}/${m.icon}/${m.aliasOf ?? ''}`);
      expect(got, q).toEqual(expected);
    }
    expect(searchEntries(index, '  - ', 10)).toEqual([]);
  });
});
