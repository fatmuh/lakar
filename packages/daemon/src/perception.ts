// Persepsi baca-saja untuk agen (spec-perceptual-parity): tiga route `/viewer/*` yang menjawab pertanyaan
// "nilai efektif node ini apa?" (`/viewer/computed-styles`), "node mana yang memakai teks/gaya/token ini?"
// (`/viewer/find-nodes`), dan "token apa saja yang ada + di mana dipakai?" (`/viewer/tokens`). Semua read-only:
// tanpa commit, tanpa riwayat, tanpa state. Nilai efektif datang dari pipa `resolveDocumentStages` (AD-10) —
// ekspansi instance + resolusi token — bukan peniruan ulang; provenance token dibaca dari dokumen antar-ekspansi
// (ref `{$token}` masih utuh) yang disandingkan dengan dokumen ter-resolve berdasarkan alamat node yang identik.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { isDeepStrictEqual } from 'node:util';
import { glyphScan } from '@lakar/check';
import type { RenderPort } from '@lakar/ports';
import {
  LakarError,
  NODE_TYPES,
  SESSION_HEADER,
  TOKEN_TYPES,
  TokenName,
  findTokenRefs,
  masterForInstance,
  resolveDocumentStages,
  tokenModeOf,
  tokenValueAt,
  visitStored,
  type LakarDocument,
  type ResolvedDocument,
} from '@lakar/schema';
import { z } from 'zod';
import type { ActiveDoc } from './agent-pages.js';
import { boardLike } from './free-nodes.js';
import type { HugHeights } from './hug-heights.js';
import { boundsMap, type BoundsTuple } from './inspect.js';

// ---------------------------------------------------------------------------
// Konteks persepsi bersama
// ---------------------------------------------------------------------------

/** Node pohon generik (struktural): berlaku untuk dokumen ter-ekspansi maupun ter-resolve. */
type TreeNode = {
  id: string;
  type: string;
  name: string;
  children?: readonly TreeNode[];
} & Record<string, unknown>;

/** Info instance tersimpan yang diperlukan introspeksi. */
export type StoredInstanceInfo = {
  componentId: string;
  variant?: Record<string, string>;
  props?: Record<string, string | boolean>;
};

/** Peta id instance tersimpan → info introspeksinya (seluruh dokumen, termasuk di dalam master dan isi slot). */
export function collectInstances(stored: LakarDocument): Map<string, StoredInstanceInfo> {
  const out = new Map<string, StoredInstanceInfo>();
  visitStored(stored, ({ node }) => {
    if (node.type === 'instance' && typeof node.id === 'string' && typeof node.componentId === 'string') {
      out.set(node.id, {
        componentId: node.componentId,
        ...(node.variant ? { variant: node.variant as Record<string, string> } : {}),
        ...(node.props ? { props: node.props as Record<string, string | boolean> } : {}),
      });
    }
  });
  return out;
}

/** Segmen pertama alamat = id instance terluar pemilik node; `undefined` bila node bukan bagian ekspansi instance. */
export function ownerInstanceId(instances: ReadonlyMap<string, StoredInstanceInfo>, address: string): string | undefined {
  const first = address.split('/')[0]!;
  return instances.has(first) ? first : undefined;
}

/** Alamat komposit (mengandung `/`) = salinan hasil ekspansi instance, bukan node tersimpan. */
export const isVirtualAddress = (address: string): boolean => address.includes('/');

/** Segmen terakhir alamat — ID tersimpan node di master/dokumen (untuk keterbacaan, bukan alamat tulis). */
export const lastSegment = (address: string): string => address.split('/').at(-1)!;

/** Konteks komponen untuk satu alamat node; `undefined` bila node tidak berada dalam ekspansi instance. */
export function componentContext(
  stored: LakarDocument,
  instances: ReadonlyMap<string, StoredInstanceInfo>,
  address: string,
): Record<string, unknown> | undefined {
  const ownerId = ownerInstanceId(instances, address);
  if (!ownerId) return undefined;
  const inst = instances.get(ownerId)!;
  const master = masterForInstance(stored, { componentId: inst.componentId, ...(inst.variant ? { variant: inst.variant } : {}) });
  return {
    instanceId: ownerId,
    componentId: inst.componentId,
    masterId: master ? (master.id as string) : inst.componentId,
    ...(master && typeof master.name === 'string' ? { componentName: master.name } : {}),
    ...(inst.variant ? { variant: inst.variant } : {}),
    ...(inst.props && Object.keys(inst.props).length ? { props: inst.props } : {}),
    // Penanda jalur tulis: alamat komposit di bawah instance ini berarti override pada instance,
    // props root instance menulis properti master, selebihnya edit master langsung.
    source: 'instance' as const,
  };
}

/** Konteks persepsi dokumen aktif: tersimpan + antar-ekspansi (ref utuh) + ter-resolve + indeks node. */
export type PerceptionContext = {
  stored: LakarDocument;
  /** Dokumen ter-resolve (nilai efektif; mode board/default atau mode paksa). */
  resolved: ResolvedDocument;
  /** Alamat → node antar-ekspansi (ref token utuh); struktur identik dengan `resolved`. */
  expandedById: ReadonlyMap<string, TreeNode>;
  instances: ReadonlyMap<string, StoredInstanceInfo>;
  /** Mode paksa dari input (undefined = ikut themeMode board/default). */
  forcedMode: string | undefined;
};

/** Bangun konteks persepsi dokumen tersimpan. Error sama dengan `resolveDocument` (mode tak dikenal → SCHEMA_INVALID). */
export function perceptionContext(stored: LakarDocument, opts: { mode?: string } = {}): PerceptionContext {
  const { expanded, resolved } = resolveDocumentStages(stored, opts.mode !== undefined ? { mode: opts.mode } : {});
  const expandedById = new Map<string, TreeNode>();
  const index = (n: TreeNode) => {
    expandedById.set(n.id, n);
    if (Array.isArray(n.children)) n.children.forEach(index);
  };
  for (const p of expanded.pages) for (const b of p.children) index(b as unknown as TreeNode);
  return {
    stored,
    resolved: resolved as ResolvedDocument,
    expandedById,
    instances: collectInstances(stored),
    forcedMode: opts.mode,
  };
}

/** Satu node hasil telusur dokumen ter-resolve beserta konteks lokasinya. */
export type WalkedNode = {
  /** Alamat kanonik pada dokumen resolved (= node.id; komposit untuk node virtual). */
  address: string;
  node: TreeNode;
  pageId: string;
  boardId: string;
  board: TreeNode;
  /** Nama dari board sampai node ini (inklusif), mis. ["Home", "Hero", "CTA", "Label"]. */
  path: string[];
  /** Mode token efektif board pemilik (undefined bila dokumen tanpa tokenModes). */
  mode: string | undefined;
  virtual: boolean;
};

/**
 * Telusur seluruh node dokumen ter-resolve (pre-order, urutan dokumen; board ikut sebagai node pertama per board).
 * Murni dan deterministik — dipakai computed-styles, find-nodes, dan outline tree.
 */
export function walkResolved(ctx: PerceptionContext): WalkedNode[] {
  const out: WalkedNode[] = [];
  const modes = ctx.stored.tokenModes;
  const walk = (n: TreeNode, pageId: string, board: TreeNode, names: string[], mode: string | undefined) => {
    out.push({
      address: n.id,
      node: n,
      pageId,
      boardId: board.id,
      board,
      path: [...names, n.name],
      mode,
      virtual: isVirtualAddress(n.id),
    });
    if (Array.isArray(n.children)) for (const c of n.children) walk(c, pageId, board, [...names, n.name], mode);
  };
  for (const p of ctx.resolved.pages) {
    for (const b of p.children) {
      const board = b as unknown as TreeNode;
      walk(board, p.id, board, [], tokenModeOf(b.type === 'board' ? b : undefined, modes, ctx.forcedMode));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Provenance token (tokenSources)
// ---------------------------------------------------------------------------

export type TokenSource = { token: string; mode: string | null; value: unknown; baseValue: unknown };

/**
 * Peta dot-path → provenance token untuk satu node antar-ekspansi (ref utuh). Hanya properti yang benar-benar
 * berasal dari referensi `{$token}`; properti literal tidak masuk. Path deterministik (`fills.0.color`,
 * `stroke.width`, …). `mode`/`value` mengikuti mode efektif board pemilik (atau mode paksa).
 */
export function tokenSourcesOf(expandedNode: TreeNode | undefined, stored: LakarDocument, mode: string | undefined): Record<string, TokenSource> | undefined {
  if (!expandedNode) return undefined;
  const tokens = stored.tokens ?? {};
  const out: Record<string, TokenSource> = {};
  for (const [key, value] of Object.entries(expandedNode)) {
    if (key === 'children') continue;
    for (const ref of findTokenRefs(value)) {
      const def = tokens[ref.token];
      if (!def) continue;
      const path = [key, ...ref.path].map(String).join('.');
      out[path] = { token: ref.token, mode: mode ?? null, value: tokenValueAt(def, mode), baseValue: def.value };
    }
  }
  return Object.keys(out).length ? out : undefined;
}

// ---------------------------------------------------------------------------
// getPath dot-path + deep equality (matcher find_nodes)
// ---------------------------------------------------------------------------

/** Nilai pada dot-path (`fills.0.color`); segmen numerik = indeks array. `undefined` bila path tidak ada. */
export function getPath(value: unknown, dotPath: string): unknown {
  let cur = value;
  for (const seg of dotPath.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const i = Number(seg);
      if (!Number.isInteger(i) || String(i) !== seg) return undefined;
      cur = cur[i];
    } else {
      if (!Object.hasOwn(cur, seg)) return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    }
  }
  return cur;
}

export const deepEqual = isDeepStrictEqual;

// ---------------------------------------------------------------------------
// computed-styles
// ---------------------------------------------------------------------------

/** Batas batch id per panggilan (spec). */
export const COMPUTED_IDS_MAX = 20;
/** Target byte respons normal computed-styles; field string raksasa dipotong eksplisit (bukan diam-diam). */
export const COMPUTED_MAX_BYTES = 128 * 1024;
/** Ukuran field string minimum yang boleh dipotong saat respons melebihi target. */
const TRUNC_FIELD_BYTES = 512;

export const ComputedStylesBody = z
  .object({
    ids: z.array(z.string().min(1)).min(1, 'ids minimal 1').max(COMPUTED_IDS_MAX, `ids maks ${COMPUTED_IDS_MAX}`),
    mode: z.string().min(1).optional(),
    includeBounds: z.boolean().optional(),
  })
  .strict();
export const COMPUTED_STYLES_HINT = `kirim {ids:[id, …]} (1–${COMPUTED_IDS_MAX} id node/board atau alamat komposit <instanceId>/<idNodeMaster>), mode? (paksa satu mode token), includeBounds? (default true; false = tanpa render)`;

/** Node ter-resolve tanpa `children` (payload `node` computed-styles). */
const nodePayload = (n: TreeNode): Record<string, unknown> => {
  const { children: _c, ...rest } = n;
  return rest;
};

export type ComputedEntry = {
  walked: WalkedNode;
  expandedNode: TreeNode | undefined;
  tokenSources: Record<string, TokenSource> | undefined;
  component: Record<string, unknown> | undefined;
};

/** Bentuk satu entri node computed-styles sebelum bounds dan pemotongan. */
export function computedEntry(ctx: PerceptionContext, walked: WalkedNode): ComputedEntry {
  const expandedNode = ctx.expandedById.get(walked.address);
  return {
    walked,
    expandedNode,
    tokenSources: tokenSourcesOf(expandedNode, ctx.stored, walked.mode),
    component: componentContext(ctx.stored, ctx.instances, walked.address),
  };
}

function entryJson(entry: ComputedEntry, requestedId: string, bounds: BoundsTuple | undefined): Record<string, unknown> {
  const { walked } = entry;
  return {
    requestedId,
    address: walked.address,
    id: lastSegment(walked.address),
    type: walked.node.type,
    name: walked.node.name,
    pageId: walked.pageId,
    boardId: walked.boardId,
    mode: walked.mode ?? null,
    path: walked.path,
    ...(walked.virtual ? { virtual: true } : {}),
    ...(bounds ? { bounds } : {}),
    node: nodePayload(walked.node),
    ...(entry.tokenSources ? { tokenSources: entry.tokenSources } : {}),
    ...(entry.component ? { component: entry.component } : {}),
  };
}

/**
 * Potong field string raksasa di payload node secara eksplisit sampai respons muat `maxBytes`: kandidat terbesar
 * lebih dulu, nilai dipotong ke 512 byte + '…', dan setiap pemotongan dicatat di `truncatedFields`
 * ({address, path, bytes} — bytes = ukuran asli). Tanpa pemotongan → entri tidak ada dan `truncated` absen.
 */
export function truncateComputedPayloads(
  entries: { address: string; json: Record<string, unknown> }[],
  byteSize: () => number,
  maxBytes = COMPUTED_MAX_BYTES,
): { address: string; path: string; bytes: number }[] {
  const cut: { address: string; path: string; bytes: number }[] = [];
  /** Kandidat field string di dalam `node` (rekursif), terurut terbesar dulu. */
  const candidates = () => {
    const out: { address: string; path: string; value: string; bytes: number; set: (v: string) => void }[] = [];
    for (const { address, json } of entries) {
      const walk = (v: unknown, path: (string | number)[], parent: Record<string, unknown> | unknown[] | undefined, key: string | number | undefined) => {
        if (typeof v === 'string') {
          const bytes = Buffer.byteLength(v);
          if (bytes > TRUNC_FIELD_BYTES && parent !== undefined && key !== undefined) {
            out.push({
              address,
              path: path.map(String).join('.'),
              value: v,
              bytes,
              set: (nv) => {
                (parent as Record<string, unknown>)[key as string] = nv;
              },
            });
          }
        } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...path, i], v, i));
        else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, [...path, k], v as Record<string, unknown>, k);
      };
      walk(json.node, ['node'], undefined, undefined);
    }
    return out.sort((a, b) => b.bytes - a.bytes || a.address.localeCompare(b.address) || a.path.localeCompare(b.path));
  };
  for (;;) {
    if (byteSize() <= maxBytes) break;
    const big = candidates()[0];
    if (!big) break;
    // Pemotongan byte-aman UTF-8: ambil prefix byte lalu perbaiki ke batas karakter.
    const prefix = Buffer.from(big.value).subarray(0, TRUNC_FIELD_BYTES).toString();
    big.set(`${prefix}…`);
    cut.push({ address: big.address, path: big.path, bytes: big.bytes });
  }
  return cut;
}

// ---------------------------------------------------------------------------
// find-nodes
// ---------------------------------------------------------------------------

export const FIND_LIMIT_MAX = 200;
export const FIND_LIMIT_DEFAULT = 50;
/** Batas karakter preview teks di hasil find_nodes. */
export const FIND_PREVIEW_MAX = 80;

const DotPathRecord = z.record(z.string().min(1), z.unknown());
export const FindNodesBody = z
  .object({
    type: z.union([z.enum(NODE_TYPES), z.array(z.enum(NODE_TYPES)).min(1)]).optional(),
    name: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    token: TokenName.optional(),
    props: DotPathRecord.optional(),
    styles: DotPathRecord.optional(),
    within: z.string().min(1).optional(),
    includeBounds: z.boolean().optional(),
    limit: z.number().int().min(1).max(FIND_LIMIT_MAX).optional(),
  })
  .strict();
export const FIND_NODES_HINT =
  `kirim filter (AND): {type?, name?, text?, token?, props?, styles?, within?, includeBounds?, limit?} — ` +
  `type = ${NODE_TYPES.join('|')} (atau array); name/text substring case-insensitive; token = nama token (mis. colors.brand); ` +
  `props/styles = dot-path → nilai eksak (props sebelum token di-resolve, styles sesudah); within = id page/board/node/alamat instance; limit 1–${FIND_LIMIT_MAX} (default ${FIND_LIMIT_DEFAULT})`;

export type FindQuery = z.output<typeof FindNodesBody>;

type FindScope = { kind: 'all' } | { kind: 'page'; id: string } | { kind: 'board'; id: string } | { kind: 'node'; address: string };

/** Resolve `within` menjadi scope scan; NOT_FOUND bila tidak cocok page/board/node mana pun. */
export function findScope(ctx: PerceptionContext, within: string | undefined, slug: string): FindScope {
  if (within === undefined) return { kind: 'all' };
  const page = ctx.resolved.pages.find((p) => p.id === within);
  if (page) return { kind: 'page', id: page.id };
  for (const p of ctx.resolved.pages) for (const b of p.children) if (b.id === within) return { kind: 'board', id: within };
  if (walkResolved(ctx).some((w) => w.address === within)) return { kind: 'node', address: within };
  throw new LakarError('NOT_FOUND', `within ${within} tidak ada di dokumen ${slug} (bukan id page, board, node, atau alamat instance)`, {
    hint: 'pakai id dari list_pages / list_boards / get_page_tree, atau alamat komposit <instanceId>/<idNodeMaster>',
  });
}

/** True bila node `w` berada dalam scope (subtree target = lewat chain ancestor, inklusif target sendiri). */
function inScope(w: WalkedNode, scope: FindScope, ancestorsOf: ReadonlyMap<string, readonly string[]>): boolean {
  switch (scope.kind) {
    case 'all':
      return true;
    case 'page':
      return w.pageId === scope.id;
    case 'board':
      return w.boardId === scope.id;
    case 'node':
      return w.address === scope.address || (ancestorsOf.get(w.address)?.includes(scope.address) ?? false);
  }
}

/** Tipe efektif node untuk filter `type`: tipe resolved, plus 'instance' untuk root ekspansi instance. */
function matchesType(w: WalkedNode, ctx: PerceptionContext, wanted: readonly string[]): boolean {
  if (wanted.includes(w.node.type)) return true;
  if (wanted.includes('instance') && ownerInstanceId(ctx.instances, w.address) !== undefined && !w.virtual) return true;
  return false;
}

export type FindMatch = { walked: WalkedNode; matched: string[] };

/** Evaluasi semua filter (AND) terhadap satu node; `undefined` bila ada satu saja yang gagal. */
export function matchNode(w: WalkedNode, ctx: PerceptionContext, query: FindQuery): FindMatch | undefined {
  const matched: string[] = [];
  if (query.type !== undefined) {
    const wanted = Array.isArray(query.type) ? query.type : [query.type];
    if (!matchesType(w, ctx, wanted)) return undefined;
    matched.push('type');
  }
  if (query.name !== undefined) {
    if (!w.node.name.toLowerCase().includes(query.name.toLowerCase())) return undefined;
    matched.push('name');
  }
  if (query.text !== undefined) {
    const content = w.node.content;
    if (typeof content !== 'string' || !content.toLowerCase().includes(query.text.toLowerCase())) return undefined;
    matched.push('text');
  }
  const expandedNode = ctx.expandedById.get(w.address);
  if (query.token !== undefined) {
    // Referensi token dicari pada node hasil ekspansi SEBELUM resolusi (ref {$token} masih utuh).
    const paths: string[] = [];
    if (expandedNode) {
      for (const [key, value] of Object.entries(expandedNode)) {
        if (key === 'children') continue;
        for (const ref of findTokenRefs(value)) if (ref.token === query.token) paths.push([key, ...ref.path].map(String).join('.'));
      }
    }
    if (!paths.length) return undefined;
    matched.push(...paths.map((p) => `token:${p}`));
  }
  if (query.props !== undefined) {
    // props: nilai apa adanya pada node hasil ekspansi sebelum token diganti — literal dan {$token} terbedakan.
    for (const [path, expected] of Object.entries(query.props)) {
      if (!deepEqual(expandedNode ? getPath(expandedNode, path) : undefined, expected)) return undefined;
      matched.push(`props.${path}`);
    }
  }
  if (query.styles !== undefined) {
    // styles: nilai efektif sesudah resolusi token pada mode board/default.
    for (const [path, expected] of Object.entries(query.styles)) {
      if (!deepEqual(getPath(w.node, path), expected)) return undefined;
      matched.push(`styles.${path}`);
    }
  }
  return { walked: w, matched };
}

/** Jalankan query find_nodes pada konteks; deterministik (urutan dokumen). */
export function runFindNodes(ctx: PerceptionContext, query: FindQuery, slug: string): { scope: FindScope; matches: FindMatch[] } {
  const scope = findScope(ctx, query.within, slug);
  // Chain ancestor per alamat untuk scope node (subtree alamat komposit ikut).
  const ancestorsOf = new Map<string, readonly string[]>();
  if (scope.kind === 'node') {
    const walkAnc = (n: TreeNode, anc: readonly string[]) => {
      ancestorsOf.set(n.id, anc);
      if (Array.isArray(n.children)) for (const c of n.children) walkAnc(c, [...anc, n.id]);
    };
    for (const p of ctx.resolved.pages) for (const b of p.children) walkAnc(b as unknown as TreeNode, []);
  }
  const matches: FindMatch[] = [];
  for (const w of walkResolved(ctx)) {
    if (!inScope(w, scope, ancestorsOf)) continue;
    const m = matchNode(w, ctx, query);
    if (m) matches.push(m);
  }
  return { scope, matches };
}

// ---------------------------------------------------------------------------
// list-tokens (list_tokens)
// ---------------------------------------------------------------------------

export const TOKENS_USES_MAX_DEFAULT = 20;
export const TOKENS_USES_MAX = 100;

export const TokensBody = z
  .object({
    type: z.enum(TOKEN_TYPES).optional(),
    includeUses: z.boolean().optional(),
    maxUses: z.number().int().min(1).max(TOKENS_USES_MAX).optional(),
  })
  .strict();
export const TOKENS_HINT = `kirim {} (semua token), {type} (salah satu ${TOKEN_TYPES.join('|')}), {includeUses:true, maxUses?} (usage scan; maxUses 1–${TOKENS_USES_MAX}, default ${TOKENS_USES_MAX_DEFAULT})`;

export type TokenUseEntry = { nodeId: string; address: string; boardId: string; pageId: string; prop: string };

/**
 * Scan usage token pada dokumen TERSIMPAN: properti node (kecuali children), props/overrides instance, dan isi
 * slot — isi slot dilaporkan atas node slot itu sendiri, bukan instance pemiliknya. Hasil: nama token → entri
 * penggunaan urut dokumen (deterministik).
 */
export function scanTokenUses(stored: LakarDocument): Map<string, TokenUseEntry[]> {
  const out = new Map<string, TokenUseEntry[]>();
  const put = (token: string, use: TokenUseEntry) => {
    const list = out.get(token) ?? [];
    list.push(use);
    if (!out.has(token)) out.set(token, list);
  };
  const scanNode = (node: Record<string, unknown>, pageId: string, boardId: string) => {
    const nodeId = typeof node.id === 'string' ? node.id : '';
    for (const [key, value] of Object.entries(node)) {
      // children/slots berisi node lain: discan sebagai node tersendiri, supaya prop terlapor atas pemiliknya.
      if (key === 'children' || key === 'slots') continue;
      for (const ref of findTokenRefs(value)) {
        put(ref.token, { nodeId, address: nodeId, boardId, pageId, prop: [key, ...ref.path].map(String).join('.') });
      }
    }
  };
  const walk = (node: Record<string, unknown>, pageId: string, boardId: string) => {
    scanNode(node, pageId, boardId);
    if (Array.isArray(node.children)) for (const c of node.children) walk(c as Record<string, unknown>, pageId, boardId);
    if (node.type === 'instance' && node.slots !== null && typeof node.slots === 'object') {
      for (const list of Object.values(node.slots as Record<string, unknown>)) {
        if (Array.isArray(list)) for (const c of list) walk(c as Record<string, unknown>, pageId, boardId);
      }
    }
  };
  for (const p of stored.pages) {
    for (const b of p.children) {
      // Node bebas (v20): akar halaman non-board dikunjungi seperti anak board.
      if (b.type !== 'board') {
        walk(b as unknown as Record<string, unknown>, p.id, b.id);
        continue;
      }
      scanNode(b as unknown as Record<string, unknown>, p.id, b.id);
      for (const c of b.children) walk(c as unknown as Record<string, unknown>, p.id, b.id);
    }
  }
  return out;
}

/** Payload list_tokens murni (tanpa route): definisi token + effective per mode + usage opsional. */
export function listTokensPayload(stored: LakarDocument, query: z.output<typeof TokensBody>): Record<string, unknown> {
  const defs = Object.entries(stored.tokens ?? {});
  const modes = stored.tokenModes ?? [];
  const uses = query.includeUses === true ? scanTokenUses(stored) : undefined;
  const maxUses = query.maxUses ?? TOKENS_USES_MAX_DEFAULT;
  const tokens = defs
    .filter(([, def]) => query.type === undefined || def.type === query.type)
    .map(([name, def]) => {
      // Dokumen tanpa mode: satu entri default supaya konsumen tidak perlu cabang khusus.
      const effective = modes.length
        ? Object.fromEntries(modes.map((m) => [m, tokenValueAt(def, m)]))
        : { default: def.value };
      const base: Record<string, unknown> = { name, type: def.type, value: def.value, effective };
      if (uses) {
        const list = uses.get(name) ?? [];
        base.uses = { count: list.length, truncated: list.length > maxUses, nodes: list.slice(0, maxUses) };
      }
      return base;
    });
  return { modes, count: tokens.length, tokens };
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

const parse = <S extends z.ZodType>(schema: S, body: unknown, hint: string): z.output<S> => {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint });
  return r.data;
};

const ok = (reply: FastifyReply, data: unknown) => reply.code(200).send({ ok: true, data });

export type PerceptionRoutesOptions = {
  docs: Map<string, LakarDocument>;
  activeDoc: ActiveDoc;
  rooms?: { doc(slug: string): LakarDocument | undefined };
  render: RenderPort<ResolvedDocument>;
  /** Ikon board yang tidak dikenal katalog → ICON_UNKNOWN sebelum render (sama seperti inspect). */
  assertIcons: (doc: ResolvedDocument, board: ResolvedDocument['pages'][number]['children'][number]) => void;
  /** Cache tinggi board hug: measure ikut merekam seperti inspect (opsional untuk tes). */
  hugs?: HugHeights;
};

export function registerPerceptionRoutes(app: FastifyInstance, { docs, activeDoc, rooms, render, assertIcons, hugs }: PerceptionRoutesOptions): void {
  const docAt = (slug: string): LakarDocument | undefined => docs.get(slug) ?? rooms?.doc(slug);

  /** Ukur setiap board sekali per batch; hasil digabung ke satu peta alamat → bounds. Error diteruskan (seperti inspect). */
  const measureBoards = async (ctx: PerceptionContext, boardIds: ReadonlySet<string>): Promise<Map<string, BoundsTuple>> => {
    const out = new Map<string, BoundsTuple>();
    for (const boardId of boardIds) {
      const root = ctx.resolved.pages.flatMap((p) => p.children).find((b) => b.id === boardId);
      if (!root) continue;
      const board = boardLike(root);
      assertIcons(ctx.resolved, board);
      const m = await render.measure(ctx.resolved, boardId, { allowGlyphs: glyphScan(board).allowGlyphs });
      hugs?.record(ctx.resolved, new Map([[boardId, m]]));
      for (const [id, b] of boundsMap(boardId, m)) out.set(id, b);
    }
    return out;
  };

  // get_computed_styles (P0): nilai efektif node sesudah ekspansi instance + resolusi token, dengan provenance.
  app.post('/viewer/computed-styles', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(ComputedStylesBody, req.body, COMPUTED_STYLES_HINT);
    const stored = docAt(slug)!;
    const ctx = perceptionContext(stored, body.mode !== undefined ? { mode: body.mode } : {});
    const walked = walkResolved(ctx);
    const byAddress = new Map(walked.map((w) => [w.address, w]));
    const found: { requestedId: string; entry: ComputedEntry }[] = [];
    const missing: { requestedId: string; reason: string }[] = [];
    for (const id of body.ids) {
      const w = byAddress.get(id);
      if (!w) missing.push({ requestedId: id, reason: 'NOT_FOUND' });
      else found.push({ requestedId: id, entry: computedEntry(ctx, w) });
    }
    if (!found.length) {
      throw new LakarError('NOT_FOUND', `tidak satu pun id ada di dokumen ${slug}: ${body.ids.join(', ')}`, {
        hint: 'pakai id dari get_page_tree / list_boards / find_nodes; isi instance lewat alamat komposit <instanceId>/<idNodeMaster>',
      });
    }
    // Bounds: satu measure per board yang dirujuk batch (bukan per node); includeBounds:false = tanpa render.
    const bounds = body.includeBounds === false ? new Map<string, BoundsTuple>() : await measureBoards(ctx, new Set(found.map((f) => f.entry.walked.boardId)));
    const entries = found.map(({ requestedId, entry }) => ({ address: entry.walked.address, json: entryJson(entry, requestedId, bounds.get(entry.walked.address)) }));
    const baseBody = (): Record<string, unknown> => ({
      docId: stored.id,
      slug,
      rev: stored.rev,
      ...(body.mode !== undefined ? { requestedMode: body.mode } : {}),
      nodes: entries.map((e) => e.json),
      ...(missing.length ? { missing } : {}),
    });
    const truncatedFields = truncateComputedPayloads(entries, () => Buffer.byteLength(JSON.stringify(baseBody())));
    const data = baseBody();
    if (truncatedFields.length) {
      data.truncated = true;
      data.truncatedFields = truncatedFields;
    }
    return ok(reply, data);
  });

  // find_nodes (P0): query read-only lintas dokumen aktif by tipe/nama/teks/token/props/styles.
  app.post('/viewer/find-nodes', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(FindNodesBody, req.body, FIND_NODES_HINT);
    // Minimal satu kriteria — query kosong berarti "cocokkan semuanya", hampir pasti kesalahan pemanggil.
    if (body.type === undefined && body.name === undefined && body.text === undefined && body.token === undefined && body.props === undefined && body.styles === undefined) {
      throw new LakarError('SCHEMA_INVALID', 'find_nodes butuh minimal satu kriteria (type/name/text/token/props/styles)', { hint: FIND_NODES_HINT });
    }
    const stored = docAt(slug)!;
    const ctx = perceptionContext(stored);
    const { matches } = runFindNodes(ctx, body, slug);
    const limit = body.limit ?? FIND_LIMIT_DEFAULT;
    const shown = matches.slice(0, limit);
    const bounds = body.includeBounds === true ? await measureBoards(ctx, new Set(shown.map((m) => m.walked.boardId))) : new Map<string, BoundsTuple>();
    const nodes = shown.map((m) => {
      const w = m.walked;
      const content = w.node.content;
      return {
        address: w.address,
        id: lastSegment(w.address),
        type: w.node.type,
        name: w.node.name,
        pageId: w.pageId,
        boardId: w.boardId,
        mode: w.mode ?? null,
        path: w.path,
        ...(w.virtual ? { virtual: true } : {}),
        matched: m.matched,
        ...(typeof content === 'string' ? { preview: content.length > FIND_PREVIEW_MAX ? `${content.slice(0, FIND_PREVIEW_MAX)}…` : content } : {}),
        ...(body.includeBounds === true && bounds.get(w.address) ? { bounds: bounds.get(w.address) } : {}),
      };
    });
    const query = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    return ok(reply, {
      docId: stored.id,
      slug,
      rev: stored.rev,
      query,
      total: matches.length,
      truncated: matches.length > shown.length,
      nodes,
    });
  });

  // list_tokens (P1): introspeksi token + mode + usage opsional. includeUses:false = tanpa scan (sangat murah).
  app.post('/viewer/tokens', async (req, reply) => {
    const { slug } = activeDoc(req.headers[SESSION_HEADER]);
    const body = parse(TokensBody, req.body, TOKENS_HINT);
    const stored = docAt(slug)!;
    return ok(reply, { docId: stored.id, slug, rev: stored.rev, ...listTokensPayload(stored, body) });
  });
}
