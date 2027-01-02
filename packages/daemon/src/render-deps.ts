// Viewer canvas render deps (AD-6, editor-canvas story 3): `GET /viewer/render-deps?font=…&icon=…` returns font
// faces (`/fonts/...` URLs of the registry) and icon glyphs (catalog) for the requested keys. The viewer mounts boards
// with `mountBoard` in its own DOM; image assets still come from `/assets/:hash`. Unknown font variants or icons
// do not cause an error: they are reported in `missing` (the canvas still shows, the pixel reference is still the daemon PNG).
// Read-only route; old routes unchanged.
import type { FastifyInstance } from 'fastify';
import type { IconCatalogPort } from '@lakar/ports';
import type { FontFaceSource, FontStyle } from '@lakar/render';
import { ICON_LIBS, LakarError, type IconGlyph, type IconLib } from '@lakar/schema';
import type { FontRegistry } from './fonts.js';

/** Key limit per kind in one request. */
export const RENDER_DEPS_MAX = 256;

export type RenderDepsData = {
  fonts: FontFaceSource[];
  icons: IconGlyph[];
  missing: { fonts: string[]; icons: string[] };
};

const HINT = `send font=<family>:<weight>:<normal|italic> and icon=<${ICON_LIBS.join('|')}>/<name>, may repeat (at most ${RENDER_DEPS_MAX} per kind)`;
const invalid = (message: string) => new LakarError('SCHEMA_INVALID', message, { hint: HINT });

/** Query value (string or array from repeated keys) → unique list. */
function listOf(v: unknown, what: string): string[] {
  if (v === undefined) return [];
  const raw = Array.isArray(v) ? v : [v];
  if (raw.some((x) => typeof x !== 'string')) throw invalid(`${what} must be strings`);
  const out = [...new Set(raw as string[])];
  if (out.length > RENDER_DEPS_MAX) throw invalid(`at most ${RENDER_DEPS_MAX} ${what} per request, not ${out.length}`);
  return out;
}

/** `family:weight:style` (weight and style are taken from the right; family may contain spaces or colons). */
export function parseFontKey(key: string): { family: string; weight: number; style: FontStyle } | undefined {
  const parts = key.split(':');
  if (parts.length < 3) return undefined;
  const style = parts.pop()!;
  const weight = parts.pop()!;
  const family = parts.join(':');
  if (!family.trim() || !/^(?:[1-9]\d{0,2}|1000)$/.test(weight) || (style !== 'normal' && style !== 'italic')) return undefined;
  return { family, weight: Number(weight), style };
}

/** `lib/name` with lib from `ICON_LIBS`. */
export function parseIconKey(key: string): { lib: IconLib; icon: string } | undefined {
  const at = key.indexOf('/');
  if (at <= 0) return undefined;
  const lib = key.slice(0, at);
  const icon = key.slice(at + 1);
  if (!icon || !(ICON_LIBS as readonly string[]).includes(lib)) return undefined;
  return { lib: lib as IconLib, icon };
}

export function registerRenderDepsRoutes(app: FastifyInstance, { fonts, icons }: { fonts: FontRegistry; icons: IconCatalogPort<string, IconGlyph> }): void {
  app.get<{ Querystring: Record<string, unknown> }>('/viewer/render-deps', async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const fontKeys = listOf(q.font, 'font');
    const iconKeys = listOf(q.icon, 'icon');
    const data: RenderDepsData = { fonts: [], icons: [], missing: { fonts: [], icons: [] } };
    for (const key of fontKeys) {
      const req = parseFontKey(key);
      if (!req) throw invalid(`invalid font key: ${JSON.stringify(key)}`);
      try {
        data.fonts.push(...fonts.resolveFaces([req]));
      } catch (e) {
        if (!(e instanceof LakarError) || e.code !== 'FONT_MISSING') throw e;
        data.missing.fonts.push(key);
      }
    }
    for (const key of iconKeys) {
      const ref = parseIconKey(key);
      if (!ref) throw invalid(`invalid icon key: ${JSON.stringify(key)}`);
      const glyph = icons.glyph(ref.lib, ref.icon);
      if (glyph) data.icons.push(glyph);
      else data.missing.icons.push(key);
    }
    return reply.code(200).header('cache-control', 'no-cache').send({ ok: true, data });
  });

  // Installed font list for the Design panel (editor-canvas story 5): families + weights + styles, sorted by name. Read-only.
  app.get('/viewer/fonts', async (_req, reply) => {
    const families = fonts.entries().sort((a, b) => a.family.localeCompare(b.family));
    return reply.code(200).header('cache-control', 'no-cache').send({ ok: true, data: { families } });
  });
}
