// Import from URL reads a page on this computer, whose `system-ui` or `sans-serif` is rarely what the design uses. Before
// the page is measured those generic names become the very fonts the import will use, so lines break in the same places.
import { readFileSync } from 'node:fs';
import type { FontRegistry } from '../fonts.js';
import { systemFonts, type SystemFontLookup } from '../system-fonts.js';
import { UI_FAMILY, UI_MONO_FAMILY } from './generic-names.js';
import { DEFAULT_FAMILY, MONO_FAMILY } from './html.js';

const HOST = 'https://fonts.lakar.invalid/';

export type GenericFonts = {
  /** Fonts to add to the page. */
  faces: { family: string; weight: string; style: string; range: string; url: string }[];
  /** CSS family name (lower case) → the family that takes its place. */
  names: Record<string, string>;
};
export type GenericFontFiles = GenericFonts & { file(url: string): Buffer | undefined };

export function genericFonts(registry: FontRegistry, system: SystemFontLookup = systemFonts()): GenericFontFiles {
  const faces: GenericFonts['faces'] = [];
  const paths = new Map<string, string>();
  for (const [family, name] of [[DEFAULT_FAMILY, UI_FAMILY], [MONO_FAMILY, UI_MONO_FAMILY]] as const) {
    const e = registry.entry(family);
    if (!e) continue;
    for (const style of e.styles)
      for (const weight of e.weights)
        for (const f of registry.resolveFaces([{ family, weight, style }])) {
          const file = f.url.slice(f.url.lastIndexOf('/') + 1);
          const path = registry.filePath(e.id, file);
          if (!path) continue;
          const url = `${HOST}${file}`;
          paths.set(url, path);
          faces.push({ family: name, weight: String(weight), style, range: f.unicodeRange ?? 'U+0-10FFFF', url });
        }
  }
  const has = (name: string) => faces.some((f) => f.family === name);
  const names: Record<string, string> = {};
  if (has(UI_FAMILY)) for (const k of ['system-ui', '-apple-system', 'blinkmacsystemfont', 'ui-sans-serif', 'ui-rounded']) names[k] = UI_FAMILY;
  if (has(UI_MONO_FAMILY)) names['ui-monospace'] = UI_MONO_FAMILY;
  const plain = (key: string, like: string, instead: string | undefined) => {
    const family = system(like)?.family ?? instead;
    if (family) names[key] = family;
  };
  plain('sans-serif', 'arial', has(UI_FAMILY) ? UI_FAMILY : undefined);
  plain('serif', 'times', undefined);
  plain('monospace', 'courier', has(UI_MONO_FAMILY) ? UI_MONO_FAMILY : undefined);
  return {
    faces,
    names,
    file(url) {
      const path = paths.get(url);
      try {
        return path ? readFileSync(path) : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
