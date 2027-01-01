// `create_board` tool (spec-fast-first-paint): a `[WIP]` board + `[Skeleton] …` placeholders from a list of section names,
// without reading any skill. The agent calls it in its first turn, so the canvas fills before it reads the guides and
// makes a plan (about 50 seconds of empty canvas without it, measured). Everything is written through `/execute` (core
// ops), so history, undo, check and viewer events match a normal execute, also in file mode and on the sync server.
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
    kind: z.enum(CREATE_BOARD_KINDS).describe(
      'skeleton layout: app = dashboard, admin, point of sale, desktop/tablet/TV/watch app (default 1440 × 900, padded work area); landing = web page, email, slide, poster, social media post (default 1440 × hug, areas as wide as the board); mobile = phone screen (default 390, height follows content)',
    ),
    name: z.string().trim().min(1).max(120).describe('"Produk / Layar", mis. "Seduh / Beranda"'),
    sections: z
      .array(SectionInput)
      .min(1)
      .max(16)
      .describe('area names from top to bottom, e.g. ["Navbar","Hero","Features","Pricing","Footer"]; {name, height} when a height estimate matters. app: "Sidebar" = left column. mobile: "Tab bar" = bottom bar; a status bar is added automatically'),
    width: z.number().int().min(120).max(4000).optional().describe('board width when not the default, e.g. tablet 768/1024, desktop 1280/1920, phone 360/412/430, watch 198, slide 1920, post 1080'),
    height: z
      .union([z.number().int().min(120).max(10000), z.literal('hug')])
      .optional()
      .describe("fixed height (px) or 'hug' = follows content (long page/dashboard). mobile: a number = minimum screen height, the board still grows"),
    background: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('board background color #RRGGBB (default #FFFFFF); set it when the design is dark'),
    slug: z.string().optional().describe('a specific file; leave empty for the document open in the Lakar app'),
  })
  .strict();
export type CreateBoardArgs = z.infer<typeof CreateBoardInput>;

export const CREATE_BOARD_DESCRIPTION =
  'Call FIRST for any new screen (dashboard, landing, desktop/tablet/phone app, slide, poster; any size through width/height), before read_skill and before a detailed plan: one call opens the document (like open_doc {}), creates a "[WIP] …" board, and draws the skeleton of every area, ' +
  'so the user sees a filled canvas right away. No skill, colors, or fonts needed; the area names from the user request are enough. ' +
  'An empty board that is selected or on the page is reused; a board with content is never touched. ' +
  'Returns {board, sections:[{key,id,name}]}; the same ids are in keep.board and keep.s.<key>. Then fill one block per execute: Build(keep.s.<key>, {…}) and add its content. ' +
  'Several screens or sizes: one call per screen in the same turn; keep.board/keep.s = the last call, other boards use the ids from the response. ' +
  'Areas may be added (Skel), removed (remove), or moved (move) once the plan exists. Do not use it to change an existing design.';

type Section = { key: string; name: string; height: number; zone: 'flow' | 'sidebar' | 'bottom' };

/** Estimated skeleton height from the area name (English/Indonesian); only a first impression, dropped by `Build`. */
const HEIGHTS: Record<BoardKind, { rules: readonly [RegExp, number][]; other: number }> = {
  landing: {
    rules: [[/nav|header|menu/i, 72], [/hero/i, 720], [/foot/i, 320], [/logo|klien|client|partner/i, 160], [/cta|closing|penutup|ajakan/i, 360]],
    other: 560,
  },
  app: { rules: [[/header|top ?bar|toolbar|title|judul/i, 56], [/kpi|stat|summary|ringkas|metri[ck]/i, 140]], other: 280 },
  mobile: {
    rules: [[/status ?bar/i, 54], [/header|sapaan|greeting|title|judul|cari|search/i, 56], [/filter|chip|kategori|categor/i, 48], [/daftar|list|riwayat|history|menu|orders|pesanan/i, 280]],
    other: 200,
  },
};
const SIDEBAR = /^(side ?bar|left nav(igation)?|navigasi kiri|nav kiri)\b/i;
const BOTTOM = /^(overlay \/ )?(tab ?bar|bottom|bilah bawah|navigasi bawah|nav bawah)\b/i;

const isStatusBar = (s: { name: string }) => /^status ?bar\b/i.test(s.name);

/** `keep.s` key: camelCase ASCII letters/digits of the name after the last `/` (`Card / Goal` → `goal`), unique. */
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
  // Every mobile screen has a status bar outside the padded wrapper; agents often forget to list it.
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
const sum = (list: readonly Section[]) => list.reduce((a, s) => a + s.height, 0);

/** Mobile skeletons are stretched evenly so the first screen is full. The status bar and bottom bar keep their size. */
function stretchMobile(list: Section[], min: number): Section[] {
  const body = list.filter((s) => s.zone === 'flow' && !isStatusBar(s));
  // `Content` padding: 8 top, 24 bottom.
  const total = sum(list) + 8 + 24 + MOBILE_GAP * Math.max(0, body.length - 1);
  const big = body.filter((s) => s.height >= 120);
  const grow = big.length ? big : body;
  if (total >= min || !grow.length) return list;
  const extra = Math.ceil((min - total) / grow.length);
  return list.map((s) => (grow.includes(s) ? { ...s, height: s.height + extra } : s));
}

/** Fixed-height boards: estimates shrink in proportion until they fit in `room`; the last area fills the rest. */
function fitFixed(flow: Section[], room: number): Section[] {
  const last = flow.length - 1;
  const want = flow.map((s, i) => (i === last && i > 0 ? Math.min(s.height, 120) : s.height));
  const scale = Math.min(1, room / Math.max(1, want.reduce((a, h) => a + h, 0)));
  return flow.map((s, i) => ({ ...s, height: Math.max(1, Math.floor(want[i]! * scale)) }));
}

/** Board width that gets a full left column (248); narrower ones (upright tablet) use an icon rail. */
const WIDE_APP = 1000;

/** The `/execute` snippet for `create_board`; `selected` = addresses of the nodes selected in the viewer. */
export function createBoardCode(args: CreateBoardArgs, selected: readonly string[] = []): string {
  const { kind, name, background = '#FFFFFF' } = args;
  const js = JSON.stringify;
  const width = args.width ?? (kind === 'mobile' ? 390 : 1440);
  // Mobile always grows with its content; the agent locks the height in its last execute.
  const height = kind === 'mobile' ? 'hug' : (args.height ?? (kind === 'app' ? 900 : 'hug'));
  const plan = planSections(args);
  const list = kind === 'mobile' ? stretchMobile(plan, typeof args.height === 'number' ? args.height : MOBILE_MIN) : plan;
  const pad = width >= WIDE_APP ? 32 : width >= 600 ? 24 : 12;
  const gap = width >= 600 ? 24 : 8;
  const flow = list.filter((x) => x.zone === 'flow');
  // Height for the collision check of a reused board (hug boards are not measured yet).
  const tall = typeof height === 'number' ? height : sum(list) + gap * list.length + 2 * pad;
  // Custom sizes are recorded as the requested size, so check does not compare them with the default.
  const custom = typeof height === 'number' && (args.width !== undefined || args.height !== undefined);
  const skel = (parent: string, s: Section, extra = '') => `s[${js(s.key)}]=Skel(${parent},${js(s.name)},${s.height}${extra});`;
  /** Areas from top to bottom; at a fixed height the last one fills the rest. */
  const stack = (parent: string, room: number) =>
    typeof height === 'number' ? fitFixed(flow, room).map((x, i) => skel(parent, x, i === flow.length - 1 ? `,{height:'fill'}` : '')) : flow.map((x) => skel(parent, x));
  const full = typeof height === 'number' ? `,height:'fill'` : '';
  const lines = [
    `const W=${width},H=${js(height)},TALL=${tall},sel=${js(selected)};`,
    `const boards=children(null);`,
    `const bases=boards.map(x=>x.breakpoint&&x.breakpoint.baseId).filter(Boolean);`,
    `const free=x=>!x.breakpoint&&!bases.includes(x.id)&&!x.childIds.length;`,
    `const hit=boards.find(x=>sel.includes(x.id)&&free(x))||boards.find(free);`,
    `const look={name:${js(`[WIP] ${name} · ${kind}`)},width:W,height:H,screen:${js(kind)},fills:fill(${js(background.toUpperCase())})};`,
    `const size=${custom ? js({ width, height }) : 'null'};`,
    `let b;`,
    `if(hit){`,
    ` const hOf=x=>typeof x.height==='number'?x.height:(x.measuredHeight||0);`,
    ` const clash=boards.some(x=>x.id!==hit.id&&x.x<hit.x+W&&hit.x<x.x+x.width&&x.y<hit.y+TALL&&hit.y<x.y+hOf(x));`,
    ` b=hit.id; update(b,{...look,expectedSize:size,...(clash?place(W,H):{})});`,
    `}else{const p=place(W,H); b=add(null,{type:'board',x:p.x,y:p.y,...look,...(size?{expectedSize:size}:{})});}`,
    `const s={};`,
  ];
  if (kind === 'landing') {
    lines.push(`const page=F(b,'Page',{width:'fill'${full}});`, ...stack('page', Number(height)));
  } else if (kind === 'mobile') {
    lines.push(
      ...flow.filter(isStatusBar).map((x) => skel('b', x)),
      `const w=F(b,'Content',{width:'fill',padding:[8,20,24,20],gap:${MOBILE_GAP}});keep.w=w;`,
      ...flow.filter((x) => !isStatusBar(x)).map((x) => skel('w', x)),
      ...list.filter((x) => x.zone === 'bottom').map((x) => skel('b', x)),
    );
  } else {
    lines.push(
      `const app=Row(b,'App',{width:'fill'${full},align:'stretch'});`,
      ...list.filter((x) => x.zone === 'sidebar').map((x) => skel('app', { ...x, height: Math.min(x.height, tall) }, `,{width:${width >= WIDE_APP ? 248 : 72}${full}}`)),
      `const w=F(app,'Workspace',{width:'fill'${full},padding:${pad},gap:${gap}});keep.w=w;`,
      ...stack('w', Number(height) - 2 * pad - gap * Math.max(0, flow.length - 1)),
    );
  }
  lines.push(`keep.board=b;keep.s=s;`, `({board:b,reused:!!hit,sections:s})`);
  return lines.join('\n');
}

type ExecuteData = { docId?: string; slug?: string; rev?: number; target?: unknown; value?: { board: string; reused: boolean; sections: Record<string, string> } };
type SelectionData = { addresses?: string[]; nodes?: { id?: string; name?: string; boardId?: string }[] };

/** Next step per screen type; the agent has not read any skill when it gets this. */
const nextStep = (kind: BoardKind) =>
  `The user can see the skeleton already. Next: read_skill (in parallel), a short brief, then directly execute the first small block${kind === 'mobile' ? ' (palette + status bar + header)' : kind === 'app' ? ' (palette + sidebar)' : ' (palette + navbar)'}; one block per execute.`;

export function formatCreateBoard(args: CreateBoardArgs, data: ExecuteData, selection?: SelectionData): string {
  const v = data.value!;
  const sections = planSections(args).map((s) => ({ key: s.key, id: v.sections[s.key], name: s.name }));
  const picked = selection?.nodes?.find((n) => n.boardId !== v.board && n.id !== v.board);
  return [
    JSON.stringify({ docId: data.docId, slug: data.slug, rev: data.rev, board: v.board, reused: v.reused, sections, ...(picked ? { selection: picked } : {}) }),
    'keep.board and keep.s.<key> are filled.',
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
          // The selection is only a hint (an empty selected board is reused): failed or unsupported → ignored.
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
