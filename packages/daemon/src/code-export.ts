// MCP tool `export_code` (code epic story 5): `POST /viewer/export-code` (session, active document) → React + Tailwind
// or React + CSS files from @lakar/codegen (AD-16). Generator and glyph resolution are the same as the viewer's Export code dialog:
// `iconRefs` (expanded document) → `icons.glyph` catalog (route `/viewer/render-deps` uses the same function),
// then `generateCode` with the same options, so the files are byte identical. New route; old routes/tools unchanged (AD-4).
// The `flutter` target (spec-flutter-codegen) was added additively: Dart widgets + `lakar_tokens.dart`, same glyphs.
import type { FastifyInstance } from 'fastify';
import { dtcgTokensJson, generateCode, iconRefs, type CodegenOptions } from '@lakar/codegen';
import { exportPrototype } from '@lakar/codegen/prototype';
import type { IconCatalogPort } from '@lakar/ports';
import { vectorToSvg } from '@lakar/render';
import { ANIMATION_PRESETS, ICON_LIBS, LakarError, SESSION_HEADER, resolveDocument, switchStart, type IconGlyph, type IconLib, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { notFound } from './errors.js';
import type { FontRegistry } from './fonts.js';
import { writeFlutterBundle } from './flutter-bundle.js';
import { writeCodeFonts } from './font-files.js';
import { locateNode } from './inspect.js';
import { NO_ACTIVE_DOC_HINT, type Sessions } from './sessions.js';

export const CODE_TARGETS = ['react-tailwind', 'react-css', 'dtcg', 'flutter'] as const;

export const ExportCodeBody = z
  .object({
    id: z.string().min(1).optional(),
    target: z.enum(CODE_TARGETS).optional(),
    components: z.boolean().optional(),
    tokens: z.boolean().optional(),
    typescript: z.boolean().optional(),
  })
  .strict();
export const EXPORT_CODE_HINT =
  "send {id?, target?, components?, tokens?, typescript?}: board/node id (default first board), target 'react-tailwind' (default), 'react-css', 'flutter' (Dart widgets + lakar_tokens.dart), or 'dtcg' (all document tokens as W3C DTCG tokens.json), components/tokens/typescript boolean (default true; typescript is ignored for flutter)";

export type CodeExportOptions = Omit<CodegenOptions, 'icons' | 'assetBase' | 'componentName'>;

/**
 * `export_code` with a code prototype id → one React `.tsx` component (spec-prototype-tsx-export). Not a prototype id →
 * undefined. Images stay `/assets/<id>` as in board export.
 */
export function exportPrototypeCode(doc: LakarDocument, slug: string, body: z.infer<typeof ExportCodeBody>) {
  const p = body.id === undefined || body.target === 'dtcg' ? undefined : doc.codePrototypes?.find((x) => x.id === body.id);
  if (!p) return undefined;
  const refuse = (message: string, hint: string) => new LakarError('SCHEMA_INVALID', message, { hint });
  if (p.html === undefined) throw refuse(`prototype ${p.id} is an app at ${p.url}, not code stored by Lakar`, "the app's code lives in its own project");
  if (body.target === 'flutter') throw refuse('a code prototype cannot be exported to Flutter', "use target 'react-css' or leave target empty");
  const r = exportPrototype({ name: p.name, html: p.html });
  const files = [{ ...r.file, bytes: Buffer.byteLength(r.file.contents, 'utf8') }];
  return { docId: doc.id, slug, rev: doc.rev, id: p.id, name: p.name, target: 'react' as const, files, warnings: r.warnings };
}

export const ExportSvgBody = z.object({ id: z.string().min(1).optional() }).strict();
export const EXPORT_SVG_HINT = "send {id?}: vector board/node id (default first board); exportable: path, frame, board — other layers are reported in dropped; use export/screenshot for PNG";

export type ExportSvgData = {
  docId: string;
  slug: string;
  rev: number;
  id: string;
  name: string;
  type: string;
  bytes: number;
  dropped: string[];
  svg: string;
};

/**
 * Board/frame/path node → standalone SVG document (`vectorToSvg` AD-14, the same emitter as the viewer's Export file).
 * The node is looked up in the resolved document (composite addresses of instance contents `I/…` are recognised). Other nodes
 * (text/rect/ellipse/icon) inside the target are still exported faithfully when vectors have an equivalent; if not → `dropped` ("<nodeId>.<prop>").
 */
export function exportSvgNode(stored: LakarDocument, slug: string, id: string | undefined): ExportSvgData {
  const target = id ?? stored.pages[0]?.children[0]?.id;
  if (!target) throw notFound(`document ${slug} has no board yet`, 'create a board with execute first');
  const doc = resolveDocument(stored);
  const hit = locateNode(doc, target);
  if (!hit) throw notFound(`node ${target} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');
  const node = hit.node as { type?: string; name?: string };
  if (node.type !== 'board' && node.type !== 'frame' && node.type !== 'path') {
    throw new LakarError('EXPORT_FAILED', `${node.type ?? 'this'} node cannot be exported as SVG`, {
      hint: 'SVG supports path, frame, and board; use export/screenshot for a PNG of this layer',
    });
  }
  const out = vectorToSvg(node as Parameters<typeof vectorToSvg>[0], { keyframes: stored.keyframes, presets: ANIMATION_PRESETS, switches: switchStart(hit.board) });
  return {
    docId: stored.id,
    slug,
    rev: stored.rev,
    id: target,
    name: node.name ?? target,
    type: node.type,
    bytes: Buffer.byteLength(out.svg, 'utf8'),
    dropped: out.dropped.map((d) => `${d.nodeId}.${d.prop}`),
    svg: out.svg,
  };
}

/**
 * Glyphs for export `opts`: icons requested by the export (including enum variants and instance contents, `iconRefs`) that the
 * catalog knows. Unknown icons are skipped → codegen writes an `icon-glyph-missing` warning.
 */
export function exportGlyphs(doc: LakarDocument, opts: CodeExportOptions, icons: Pick<IconCatalogPort<string, IconGlyph>, 'glyph'>): IconGlyph[] {
  const out: IconGlyph[] = [];
  for (const r of iconRefs(doc, opts)) {
    if (!(ICON_LIBS as readonly string[]).includes(r.lib)) continue;
    const g = icons.glyph(r.lib as IconLib, r.icon);
    if (g) out.push(g);
  }
  return out;
}

export type CodeExportRoutesOptions = {
  docs: Map<string, LakarDocument>;
  sessions: Sessions;
  icons: IconCatalogPort<string, IconGlyph>;
  /** Joined `@lakar/sync` rooms: the active document can be a room replica. */
  rooms?: { doc(slug: string): LakarDocument | undefined };
  /** Font + image bundle for the flutter target (`<dataDir>/exports/...`); without it the response has no `bundle`. */
  bundle?: { dataDir: string; fonts: FontRegistry };
};

export function registerCodeExportRoutes(app: FastifyInstance, { docs, sessions, icons, rooms, bundle }: CodeExportRoutesOptions): void {
  app.post('/viewer/export-code', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    if (!session.activeSlug) {
      throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    }
    const slug = session.activeSlug;
    const parsed = ExportCodeBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_CODE_HINT });
    }
    const body = parsed.data;
    const stored = (docs.get(slug) ?? rooms?.doc(slug))!;
    const prototype = exportPrototypeCode(stored, slug, body);
    if (prototype) return reply.code(200).send({ ok: true, data: prototype });
    const target = body.target ?? 'react-tailwind';
    if (target === 'dtcg') {
      // Document-level tokens: one W3C DTCG tokens.json file (no node resolution).
      const contents = dtcgTokensJson(stored);
      const files = [{ path: 'tokens.json', contents, bytes: Buffer.byteLength(contents, 'utf8') }];
      return reply.code(200).send({ ok: true, data: { docId: stored.id, slug, rev: stored.rev, id: null, name: null, target, files, warnings: [] } });
    }
    // First board = same rule as `export`/`screenshot` (first child of the first page).
    const id = body.id ?? stored.pages[0]?.children[0]?.id;
    if (!id) throw notFound(`document ${slug} has no board yet`, 'create a board with execute first');
    // Composite addresses (instance contents) are resolved by codegen itself; stored IDs are checked here so the message matches export.
    const hit = id.includes('/') ? undefined : locateNode(stored, id);
    if (!id.includes('/') && !hit) throw notFound(`node ${id} does not exist in document ${slug}`, 'use an ID from execute created[] or list_boards');
    const opts: CodeExportOptions = {
      nodeId: id,
      target,
      ...(body.components !== undefined ? { components: body.components } : {}),
      ...(body.tokens !== undefined ? { tokens: body.tokens } : {}),
      ...(body.typescript !== undefined ? { typescript: body.typescript } : {}),
    };
    const result = generateCode(stored, { ...opts, icons: exportGlyphs(stored, opts, icons) });
    const files = result.files.map((f) => ({ path: f.path, contents: f.contents, bytes: Buffer.byteLength(f.contents, 'utf8') }));
    const data = { docId: stored.id, slug, rev: stored.rev, id, name: hit?.node.name ?? id, target, files, warnings: result.warnings };
    // Flutter: font registry + referenced images are written as a bundle on disk (additive field `bundle`, AD-4).
    if (target === 'flutter' && bundle) {
      const b = await writeFlutterBundle({ dataDir: bundle.dataDir, registry: bundle.fonts, slug, id, rev: stored.rev, fonts: result.fonts ?? [], documentFonts: stored.fonts, assets: result.assets ?? [] });
      return reply.code(200).send({ ok: true, data: { ...data, warnings: [...result.warnings, ...b.warnings], bundle: b.bundle } });
    }
    // React: the document fonts that `fonts.css` points to (same additive field `bundle`).
    if (result.fontFiles?.length && bundle) {
      const b = await writeCodeFonts({ dataDir: bundle.dataDir, slug, id, rev: stored.rev, files: result.fontFiles });
      return reply.code(200).send({ ok: true, data: { ...data, warnings: [...result.warnings, ...b.warnings], bundle: b.bundle } });
    }
    return reply.code(200).send({ ok: true, data });
  });

  // MCP tool `export_svg`: vector SVG of a node as response text (not a file on disk like /export-file).
  app.post('/viewer/export-svg', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    if (!session.activeSlug) {
      throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    }
    const slug = session.activeSlug;
    const parsed = ExportSvgBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: EXPORT_SVG_HINT });
    }
    const stored = (docs.get(slug) ?? rooms?.doc(slug))!;
    return reply.code(200).send({ ok: true, data: exportSvgNode(stored, slug, parsed.data.id) });
  });
}
