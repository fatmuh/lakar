// Tool `create_board` (spec-fast-first-paint): board `[WIP]` + kerangka `[Skeleton] …` dari daftar nama seksi, tanpa
// perlu membaca skill. Agen memanggilnya di giliran pertama, jadi canvas terisi sebelum ia membaca panduan dan
// menyusun rencana (terukur 50-an detik kanvas kosong tanpa ini). Semua tulis lewat `/execute` (op core), sehingga
// riwayat, undo, check, dan event viewer sama dengan execute biasa, termasuk di mode file dan server sync.
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ApiResult } from '@lakar/schema';
import { toolAnnotations } from './annotations.js';
import { formatError, type LakarTransport } from './client.js';

export const CREATE_BOARD_KINDS = ['landing', 'app', 'mobile'] as const;
export type BoardKind = (typeof CREATE_BOARD_KINDS)[number];

const SectionInput = z.union([
  z.string().trim().min(1).max(80),
  z.object({ name: z.string().trim().min(1).max(80), height: z.number().int().min(8).max(4000).optional() }).strict(),
]);

export const CreateBoardInput = z
  .object({
    kind: z.enum(CREATE_BOARD_KINDS).describe('landing = 1440 × hug; app = 1440 × 900 (desktop/dashboard); mobile = 390 × hug (min 844)'),
    name: z.string().trim().min(1).max(120).describe('"Produk / Layar", mis. "Seduh / Beranda"'),
    sections: z
      .array(SectionInput)
      .min(1)
      .max(16)
      .describe('nama area dari atas ke bawah, mis. ["Navbar","Hero","Fitur","Harga","Footer"]; {name, height} bila perkiraan tinggi penting. app: "Sidebar" = kolom kiri. mobile: "Tab bar" = bilah bawah; status bar ditambahkan sendiri'),
    background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('warna latar board #RRGGBB (default #FFFFFF); isi bila desainnya gelap'),
    slug: z.string().optional().describe('file tertentu; kosongkan untuk dokumen yang terbuka di aplikasi Lakar'),
  })
  .strict();
export type CreateBoardArgs = z.infer<typeof CreateBoardInput>;

export const CREATE_BOARD_DESCRIPTION =
  'Panggil PERTAMA untuk layar baru, sebelum read_skill dan sebelum rencana rinci: dalam satu panggilan membuka dokumen (seperti open_doc {}), membuat board "[WIP] …", dan menggambar kerangka semua area, ' +
  'supaya pengguna langsung melihat canvas terisi. Tidak perlu skill, warna, atau font; cukup nama area dari permintaan pengguna. ' +
  'Board kosong yang terpilih atau ada di halaman dipakai ulang; board berisi tidak pernah disentuh. ' +
  'Mengembalikan {board, sections:[{key,id,name}]}; id yang sama ada di keep.board dan keep.s.<key>. Lalu isi satu blok per execute: Build(keep.s.<key>, {…}) dan tambahkan isinya. ' +
  'Area boleh ditambah (Skel), dihapus (remove), atau dipindah (move) sesudah rencana jadi. Jangan dipakai untuk mengubah desain yang sudah ada.';

type Section = { key: string; name: string; height: number; zone: 'flow' | 'sidebar' | 'bottom' };

/** Perkiraan tinggi kerangka dari nama area (Indonesia/Inggris); hanya kesan awal, dilepas `Build`. */
const HEIGHTS: Record<BoardKind, { rules: readonly [RegExp, number][]; other: number }> = {
  landing: {
    rules: [[/nav|header|menu/i, 72], [/hero/i, 720], [/foot/i, 320], [/logo|klien|client|partner/i, 160], [/cta|penutup|ajakan/i, 360]],
    other: 560,
  },
  app: { rules: [[/header|top ?bar|toolbar|judul/i, 56], [/kpi|stat|ringkas|metri[ck]/i, 140]], other: 280 },
  mobile: {
    rules: [[/status ?bar/i, 54], [/header|sapaan|greeting|judul|cari|search/i, 56], [/filter|chip|kategori|categor/i, 48], [/daftar|list|riwayat|history|menu|pesanan/i, 280]],
    other: 200,
  },
};
const SIDEBAR = /^(side ?bar|navigasi kiri|nav kiri)\b/i;
const BOTTOM = /^(overlay \/ )?(tab ?bar|bottom|bilah bawah|navigasi bawah|nav bawah)\b/i;

const isStatusBar = (s: { name: string }) => /^status ?bar\b/i.test(s.name);

/** Kunci `keep.s`: camelCase huruf/angka ASCII dari bagian nama sesudah `/` terakhir (`Kartu / Target` → `target`), unik. */
function keysOf(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name, i) => {
    const words = name.slice(name.lastIndexOf('/') + 1).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
    let base = words.map((w, k) => (k ? w[0]!.toUpperCase() + w.slice(1) : w)).join('');
    if (!/^[a-z]/.test(base)) base = `s${base || i + 1}`;
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}${n}`;
    used.add(key);
    return key;
  });
}

export function planSections({ kind, sections }: Pick<CreateBoardArgs, 'kind' | 'sections'>): Section[] {
  const items: { name: string; height?: number | undefined }[] = sections.map((s) => (typeof s === 'string' ? { name: s } : s));
  // Setiap layar mobile punya status bar di luar wadah ber-padding; agen sering lupa menyebutnya.
  if (kind === 'mobile' && !items.some(isStatusBar)) items.unshift({ name: 'Status bar' });
  const keys = keysOf(items.map((s) => s.name));
  const { rules, other } = HEIGHTS[kind];
  return items.map(({ name, height }, i) => {
    const zone = kind === 'app' && SIDEBAR.test(name) ? 'sidebar' : kind === 'mobile' && BOTTOM.test(name) ? 'bottom' : 'flow';
    return { key: keys[i]!, name, zone, height: height ?? (zone === 'bottom' ? 98 : (rules.find(([re]) => re.test(name))?.[1] ?? other)) };
  });
}

const MOBILE_MIN = 844;
const MOBILE_GAP = 24;

/** Kerangka mobile direntang rata supaya layar pertama (844) penuh. Status bar dan bilah bawah tetap. */
function stretchMobile(list: Section[]): Section[] {
  const body = list.filter((s) => s.zone === 'flow' && !isStatusBar(s));
  const fixed = list.filter((s) => s.zone === 'bottom' || isStatusBar(s)).reduce((a, s) => a + s.height, 0);
  // Padding `Konten`: 8 atas, 24 bawah.
  const total = fixed + 8 + 24 + body.reduce((a, s) => a + s.height, 0) + MOBILE_GAP * Math.max(0, body.length - 1);
  const big = body.filter((s) => s.height >= 120);
  const grow = big.length ? big : body;
  if (total >= MOBILE_MIN || !grow.length) return list;
  const extra = Math.ceil((MOBILE_MIN - total) / grow.length);
  return list.map((s) => (grow.includes(s) ? { ...s, height: s.height + extra } : s));
}
/** Snippet `/execute` untuk `create_board`; `selected` = alamat node terpilih di viewer. */
export function createBoardCode(args: CreateBoardArgs, selected: readonly string[] = []): string {
  const { kind, name, background = '#FFFFFF' } = args;
  const js = JSON.stringify;
  const list = kind === 'mobile' ? stretchMobile(planSections(args)) : planSections(args);
  const width = kind === 'mobile' ? 390 : 1440;
  const height = kind === 'app' ? 900 : 'hug';
  // Tinggi kerangka untuk cek tabrakan board yang dipakai ulang (board hug belum terukur).
  const tall = kind === 'app' ? 900 : list.reduce((a, s) => a + s.height, 0) + (kind === 'mobile' ? 32 + MOBILE_GAP * list.length : 0);
  const skel = (parent: string, s: Section, extra = '') => `s[${js(s.key)}]=Skel(${parent},${js(s.name)},${s.height}${extra});`;
  const lines = [
    `const W=${width},H=${js(height)},TALL=${tall},sel=${js(selected)};`,
    `const boards=children(null);`,
    `const bases=boards.map(x=>x.breakpoint&&x.breakpoint.baseId).filter(Boolean);`,
    `const free=x=>!x.breakpoint&&!bases.includes(x.id)&&!x.childIds.length;`,
    `const hit=boards.find(x=>sel.includes(x.id)&&free(x))||boards.find(free);`,
    `const look={name:${js(`[WIP] ${name} · ${kind}`)},width:W,height:H,screen:${js(kind)},fills:fill(${js(background.toUpperCase())})};`,
    `let b;`,
    `if(hit){`,
    ` const hOf=x=>typeof x.height==='number'?x.height:(x.measuredHeight||0);`,
    ` const clash=boards.some(x=>x.id!==hit.id&&x.x<hit.x+W&&hit.x<x.x+x.width&&x.y<hit.y+TALL&&hit.y<x.y+hOf(x));`,
    ` b=hit.id; update(b,{...look,expectedSize:null,...(clash?place(W,H):{})});`,
    `}else{const p=place(W,H); b=add(null,{type:'board',x:p.x,y:p.y,...look});}`,
    `const s={};`,
  ];
  const flow = list.filter((x) => x.zone === 'flow');
  if (kind === 'landing') {
    lines.push(`const page=F(b,'Halaman',{width:'fill'});`, ...flow.map((x) => skel('page', x)));
  } else if (kind === 'mobile') {
    lines.push(
      ...flow.filter(isStatusBar).map((x) => skel('b', x)),
      `const w=F(b,'Konten',{width:'fill',padding:[8,20,24,20],gap:${MOBILE_GAP}});keep.w=w;`,
      ...flow.filter((x) => !isStatusBar(x)).map((x) => skel('w', x)),
      ...list.filter((x) => x.zone === 'bottom').map((x) => skel('b', x)),
    );
  } else {
    lines.push(
      `const app=Row(b,'Aplikasi',{width:'fill',height:'fill',align:'stretch'});`,
      ...list.filter((x) => x.zone === 'sidebar').map((x) => skel('app', x, `,{width:248,height:'fill'}`)),
      `const w=F(app,'Area kerja',{width:'fill',height:'fill',padding:32,gap:24});keep.w=w;`,
      // Area terakhir mengisi sisa tinggi 900.
      ...flow.map((x, i) => skel('w', i === flow.length - 1 && i > 0 ? { ...x, height: Math.min(x.height, 120) } : x, i === flow.length - 1 ? `,{height:'fill'}` : '')),
    );
  }
  lines.push(`keep.board=b;keep.s=s;`, `({board:b,reused:!!hit,sections:s})`);
  return lines.join('\n');
}

type ExecuteData = { docId?: string; slug?: string; rev?: number; target?: unknown; value?: { board: string; reused: boolean; sections: Record<string, string> } };
type SelectionData = { addresses?: string[]; nodes?: { id?: string; name?: string; boardId?: string }[] };

/** Langkah berikut per jenis layar; agen belum membaca skill saat menerima ini. */
const nextStep = (kind: BoardKind) =>
  `Kerangka sudah terlihat pengguna. Berikutnya: read_skill (paralel), brief pendek, lalu langsung execute blok pertama yang kecil${kind === 'mobile' ? ' (palet + status bar + header)' : kind === 'app' ? ' (palet + sidebar)' : ' (palet + navbar)'}; satu blok per execute.`;

export function formatCreateBoard(args: CreateBoardArgs, data: ExecuteData, selection?: SelectionData): string {
  const v = data.value!;
  const sections = planSections(args).map((s) => ({ key: s.key, id: v.sections[s.key], name: s.name }));
  const picked = selection?.nodes?.find((n) => n.boardId !== v.board && n.id !== v.board);
  return [
    JSON.stringify({ docId: data.docId, slug: data.slug, rev: data.rev, board: v.board, reused: v.reused, sections, ...(picked ? { selection: picked } : {}) }),
    'keep.board dan keep.s.<key> sudah terisi.',
    nextStep(args.kind),
  ].join('\n');
}

export function registerCreateBoardTool(
  server: McpServer,
  client: LakarTransport,
  asLinkedText: <T>(r: ApiResult<T>, format: (data: T) => string) => CallToolResult,
  guarded: (fn: () => Promise<CallToolResult>) => Promise<CallToolResult>,
): void {
  const fail = (r: Extract<ApiResult<unknown>, { ok: false }>): CallToolResult => ({ isError: true, content: [{ type: 'text', text: formatError(r.error) }] });
  server.registerTool(
    'create_board',
    { annotations: toolAnnotations('create_board'), description: CREATE_BOARD_DESCRIPTION, inputSchema: CreateBoardInput },
    (args) =>
      guarded(async () => {
        if (args.slug !== undefined) {
          const opened = await client.call('/docs/open', { slug: args.slug });
          if (!opened.ok) return fail(opened);
        }
        const run = async () => {
          // Seleksi hanya petunjuk (board kosong terpilih dipakai ulang): gagal atau tidak didukung → diabaikan.
          const sel = await client.call<SelectionData>('/viewer/selection', {});
          const selection = sel.ok ? sel.data : undefined;
          const result = await client.call<ExecuteData>('/execute', {
            code: createBoardCode(args, selection?.addresses ?? []),
            description: `Create ${args.kind} board skeleton`,
          });
          return { result, selection };
        };
        let { result, selection } = await run();
        if (!result.ok && result.error.code === 'NO_ACTIVE_DOC') {
          const opened = await client.call('/docs/open', {});
          if (!opened.ok) return fail(opened);
          ({ result, selection } = await run());
        }
        return asLinkedText(result, (data) => formatCreateBoard(args, data, selection));
      }),
  );
}
