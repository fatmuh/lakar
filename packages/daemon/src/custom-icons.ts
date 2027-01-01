// Ikon milik dokumen (v25, spec-custom-icons) di sisi daemon: gerbang referensi ikon sebelum commit/render, pencarian
// gabungan, dan route sesi `POST /viewer/icons/add` di balik tool MCP `add_icons`. Gambarnya tersimpan di dokumen,
// jadi render, ekspor, dan tautan berbagi tidak memerlukan katalog.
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

/** Setiap ikon harus dikenal: ikon dokumen ada di `doc.icons`, selain itu di katalog (ICON_UNKNOWN + saran). */
export function assertIconRefs(catalog: { canonical(lib: string, icon: string): unknown }, doc: WithIcons, refs: readonly IconRef[]): void {
  for (const r of refs) {
    if (r.lib === CUSTOM_ICON_LIB) requireCustomIcon(doc, r.icon);
    else catalog.canonical(r.lib, r.icon);
  }
}

/** `icon_search`: ikon dokumen lalu katalog, dalam satu batas jumlah. `lib: 'custom'` = ikon dokumen saja. */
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
/** Panjang SVG sumber per ikon (jauh di atas ikon wajar; hasilnya dibatasi skema). */
const SVG_MAX = 256 * 1024;
const BODY_LIMIT = 4 * 1024 * 1024;

export const AddIconsBody = z
  .object({
    icons: z
      .array(z.object({ name: CustomIconName.optional(), svg: z.string().min(1, 'svg tidak boleh kosong').max(SVG_MAX) }).strict())
      .min(1)
      .max(ADD_ICONS_MAX),
    /** true → nama yang sudah ada diganti gambarnya (semua pemakaian ikut berubah). */
    replace: z.boolean().optional(),
    description: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type AddIconsBody = z.infer<typeof AddIconsBody>;
export const ADD_ICONS_HINT = "kirim {icons:[{name?, svg}], replace?}, mis. {icons:[{name:'logo-kopi', svg:'<svg viewBox=…>…</svg>'}]}";

export type AddedIcon = { lib: typeof CUSTOM_ICON_LIB; icon: string; replaced: boolean; recolorable: boolean; dropped?: PasteDropped[] };

/** Bangun op tambah ikon pada `doc` (murni); satu SVG gagal → semuanya ditolak. */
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
      problems.push(`icons[${i}]: nama ${name} dipakai dua kali`);
      return;
    }
    const replaced = Object.hasOwn(existing, name);
    if (replaced && !body.replace) clash.push(name);
    map[name] = r.icon;
    added.push({ lib: CUSTOM_ICON_LIB, icon: name, replaced, recolorable: r.recolorable, ...(r.dropped.length ? { dropped: r.dropped } : {}) });
  });
  if (problems.length) throw new LakarError('SCHEMA_INVALID', problems.join('; '), { hint: ADD_ICONS_HINT });
  if (clash.length) throw new LakarError('CONFLICT', `ikon sudah ada: ${clash.join(', ')}`, { hint: 'pakai nama lain, atau replace:true untuk mengganti gambarnya di semua tempat' });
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
