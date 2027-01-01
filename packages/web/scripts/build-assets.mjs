// Static web client assets (spec-web-client) → packages/web/generated (Vite publicDir, not committed):
// Fontsource fonts (exactly the same packages and versions as lakard) + manifest, icon glyphs by canonical name, aliases,
// search index, icon picker preview SVGs, and the viewer favicon. Needs `pnpm build` (tsc -b) first
// because @lakar/icons is loaded from dist.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IconCatalog } from '@lakar/icons';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'generated');
const FONT_PACKAGES = ['inter', 'plus-jakarta-sans', 'jetbrains-mono', 'manrope', 'ibm-plex-mono', 'bricolage-grotesque', 'dm-sans', 'dm-mono'];
const SUBSETS = ['latin', 'latin-ext'];

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ---- favicon (same as the viewer) ----
const viewerPublic = join(here, '..', '..', 'viewer', 'public');
for (const f of ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png']) copyFileSync(join(viewerPublic, f), join(out, f));
// Pre-render theme script (static file, not inline — CSP without 'unsafe-inline').
copyFileSync(join(here, '..', 'static', 'theme-boot.js'), join(out, 'theme-boot.js'));
// Empty code prototype iframe page (served at `/r/_prototype` with its own CSP, lakar-cloud Caddyfile.web).
copyFileSync(join(here, '..', 'static', 'prototype-frame.html'), join(out, 'prototype-frame.html'));

// ---- font ----
const families = [];
let fontFiles = 0;
for (const id of FONT_PACKAGES) {
  const meta = JSON.parse(readFileSync(fileURLToPath(import.meta.resolve(`@fontsource/${id}/metadata.json`)), 'utf8'));
  const unicodePath = fileURLToPath(import.meta.resolve(`@fontsource/${id}/unicode.json`));
  const unicode = JSON.parse(readFileSync(unicodePath, 'utf8'));
  const dir = join(dirname(unicodePath), 'files');
  const styles = meta.styles.filter((s) => s === 'normal' || s === 'italic');
  mkdirSync(join(out, 'fonts', meta.id), { recursive: true });
  for (const subset of SUBSETS) {
    if (!unicode[subset]) throw new Error(`${id}: subset ${subset} does not exist`);
    for (const w of meta.weights) {
      for (const s of styles) {
        const file = `${meta.id}-${subset}-${w}-${s}.woff2`;
        if (!existsSync(join(dir, file))) throw new Error(`${id}: ${file} does not exist`);
        copyFileSync(join(dir, file), join(out, 'fonts', meta.id, file));
        fontFiles++;
      }
    }
  }
  families.push({ id: meta.id, family: meta.family, weights: [...meta.weights].sort((a, b) => a - b), styles, unicodeRange: { latin: unicode.latin, 'latin-ext': unicode['latin-ext'] } });
}
writeFileSync(join(out, 'fonts', 'manifest.json'), JSON.stringify({ families }));

// ---- icons ----
const SVG_TAGS = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
const xmlAttr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** Copy of the daemon's glyphSvg (server.ts): standalone neutral color SVG for previews. */
function glyphSvg(g) {
  const paint = g.kind === 'stroke' ? 'fill="none" stroke="#8A8A8A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"' : 'fill="#8A8A8A"';
  const body = g.nodes
    .filter(([tag]) => SVG_TAGS.has(tag))
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => /^[a-z-]+$/i.test(k)).map(([k, v]) => `${k}="${xmlAttr(String(v))}"`).join(' ')}/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${g.viewBox.join(' ')}" ${paint}>${body}</svg>`;
}
const SAFE_NAME = /^[a-z0-9][a-z0-9-]*$/;

const catalog = IconCatalog.load();
const index = catalog.index();
const aliases = { lucide: Object.fromEntries(catalog.aliases()) };
let iconFiles = 0;
for (const e of index) {
  if (!SAFE_NAME.test(e.icon)) continue;
  const glyph = catalog.glyph(e.lib, e.icon);
  if (!glyph) continue;
  mkdirSync(join(out, 'icons', e.lib), { recursive: true });
  mkdirSync(join(out, 'icons', 'svg', e.lib), { recursive: true });
  writeFileSync(join(out, 'icons', e.lib, `${e.icon}.json`), JSON.stringify(glyph));
  const svg = glyphSvg(glyph);
  for (const name of e.names) if (SAFE_NAME.test(name)) writeFileSync(join(out, 'icons', 'svg', e.lib, `${name}.svg`), svg);
  iconFiles++;
}
writeFileSync(join(out, 'icons', 'aliases.json'), JSON.stringify(aliases));
writeFileSync(join(out, 'icons', 'search.json'), JSON.stringify(index));

console.log(`web assets: ${families.length} font families (${fontFiles} files), ${iconFiles} icons → ${out}`);
