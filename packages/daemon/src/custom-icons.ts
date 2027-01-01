// Document-owned icons (v25, spec-custom-icons) on the daemon side: icon reference gate before commit/render, combined
// search, and session route `POST /viewer/icons/add` behind the MCP tool `add_icons`. Their artwork is stored in the document,
// so render, export, and share links need no catalog.
import type { FastifyInstance } from 'fastify';
import { importCustomIcon, iconNameFrom, SvgImportError, type PasteDropped } from '@lakar/codegen/svg-import';
import type { IconCatalogPort } from '@lakar/ports';
import {
  CUSTOM_ICON_LIB,
  CustomIconName,
  ICON_SEARCH_DEFAULT_LIMIT,
  LakarError,
  SESSION_HEADER,
  requireCustomIcon,
  searchCustomIcons,
  type CustomIcon,
  type DocOp,
  type IconMatch,
  type LakarDocument,
} from '@lakar/schema';
import { z } from 'zod';
import { agentCommitter, type AgentCommitOptions } from './agent-commit.js';

type WithIcons = { readonly icons?: Readonly<Record<string, CustomIcon>> | undefined };
type IconRef = { lib: string; icon: string };

/** Every icon must be known: document icons are in `doc.icons`, others in the catalog (ICON_UNKNOWN + suggestions). */
export function assertIconRefs(catalog: { canonical(lib: string, icon: string): unknown }, doc: WithIcons, refs: readonly IconRef[]): void {
  for (const r of refs) {
    if (r.lib === CUSTOM_ICON_LIB) requireCustomIcon(doc, r.icon);
    else catalog.canonical(r.lib, r.icon);
  }
}

/** `icon_search`: document icons then catalog, within one result limit. `lib: 'custom'` = document icons only. */
export function searchIcons(
  catalog: Pick<IconCatalogPort, 'search'>,
  doc: WithIcons | undefined,
  { query, lib, limit = ICON_SEARCH_DEFAULT_LIMIT }: { query: string; lib?: string | undefined; limit?: number | undefined },
): IconMatch[] {
  const own = doc && (lib === undefined || lib === CUSTOM_ICON_LIB) ? searchCustomIcons(doc, query, limit) : [];
  if (lib === CUSTOM_ICON_LIB) return own;
  const rest = limit - own.length;
  return rest > 0 ? [...own, ...(catalog.search(query, { ...(lib ? { lib } : {}), limit: rest }) as IconMatch[])] : own;
}

export const ADD_ICONS_MAX = 50;
/** Source SVG length per icon (far above a sensible icon; the result is limited by the schema). */
const SVG_MAX = 256 * 1024;
const BODY_LIMIT = 4 * 1024 * 1024;

export const AddIconsBody = z
  .object({
    icons: z
      .array(z.object({ name: CustomIconName.optional(), svg: z.string().min(1, 'svg must not be empty').max(SVG_MAX) }).strict())
      .min(1)
      .max(ADD_ICONS_MAX),
    /** true → existing names get their artwork replaced (every use changes with it). */
    replace: z.boolean().optional(),
    description: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type AddIconsBody = z.infer<typeof AddIconsBody>;
export const ADD_ICONS_HINT = "kirim {icons:[{name?, svg}], replace?}, mis. {icons:[{name:'logo-coffee', svg:'<svg viewBox=…>…</svg>'}]}";

export type AddedIcon = { lib: typeof CUSTOM_ICON_LIB; icon: string; replaced: boolean; recolorable: boolean; dropped?: PasteDropped[] };

/** Build the add-icon op on `doc` (pure); one SVG fails → all are rejected. */
export function prepareAddIcons(doc: LakarDocument, body: AddIconsBody): { ops: DocOp[]; added: AddedIcon[]; description: string } {
  const existing = doc.icons ?? {};
  const map: Record<string, CustomIcon> = {};
  const added: AddedIcon[] = [];
  const problems: string[] = [];
  const clash: string[] = [];
  body.icons.forEach((entry, i) => {
    let r: ReturnType<typeof importCustomIcon>;
    try {
      r = importCustomIcon(entry.svg);
    } catch (e) {
      if (!(e instanceof SvgImportError)) throw e;
      problems.push(`icons[${i}]${entry.name ? ` (${entry.name})` : ''}: ${e.message}`);
      return;
    }
    const taken = (n: string) => Object.hasOwn(existing, n) || Object.hasOwn(map, n);
    const name = entry.name ?? iconNameFrom(r.title, taken);
    if (Object.hasOwn(map, name)) {
      problems.push(`icons[${i}]: name ${name} is used twice`);
      return;
    }
    const replaced = Object.hasOwn(existing, name);
    if (replaced && !body.replace) clash.push(name);
    map[name] = r.icon;
    added.push({ lib: CUSTOM_ICON_LIB, icon: name, replaced, recolorable: r.recolorable, ...(r.dropped.length ? { dropped: r.dropped } : {}) });
  });
  if (problems.length) throw new LakarError('SCHEMA_INVALID', problems.join('; '), { hint: ADD_ICONS_HINT });
  if (clash.length) throw new LakarError('CONFLICT', `icon already exists: ${clash.join(', ')}`, { hint: 'use another name, or replace:true to replace its artwork everywhere' });
  const names = added.map((a) => a.icon);
  return { ops: [{ op: 'setIcons', icons: map }], added, description: body.description ?? (names.length === 1 ? `Add icon ${names[0]}` : `Add ${names.length} icons`) };
}

export function registerCustomIconRoutes(app: FastifyInstance, opts: AgentCommitOptions): void {
  const { active, commit } = agentCommitter(opts);
  app.post('/viewer/icons/add', { bodyLimit: BODY_LIMIT }, async (req) => {
    const { session, slug } = active(req.headers[SESSION_HEADER]);
    const body = parseAddIcons(req.body);
    let last!: ReturnType<typeof prepareAddIcons>;
    const doc = await commit(slug, session, (d) => (last = prepareAddIcons(d, body)));
    return { ok: true, data: { docId: doc.id, slug, rev: doc.rev, icons: last.added } };
  });
}

export function parseAddIcons(raw: unknown): AddIconsBody {
  const r = AddIconsBody.safeParse(raw ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: ADD_ICONS_HINT });
  return r.data;
}
