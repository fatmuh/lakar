// Lakar MCP server: tool → lakard HTTP. The full list is pinned in tests (tool list + read/write annotations).
// import_url, undo, redo, visual_diff, fix_check.
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  COMPONENT_SIZES,
  CONTRAST_MIN,
  CONTROL_PREFIXES,
  DISPLAY_SIZES,
  FORBIDDEN_PHRASES,
  HOME_INDICATOR_INSET,
  KPI_LINE_HEIGHT_RATIO,
  KPI_SIZES,
  LARGE_TEXT,
  PARAGRAPH_MIN,
  PARAGRAPH_MIN_IN_CARD,
  SCRIM_MIN_ALPHA,
  SPACING_VALUES,
  TOUCH_MIN,
  ANIMATION_PRESETS,
  AnimationPointer, AnimationScroll, CODE_PROTOTYPE_HOSTS, HOVER_UP_MAX, LAKAR_VERSION, LAYER_ANIMATIONS_MAX, LayerAnimation, SCHEMA_VERSION, VERSION_HINT, errorMessage, findingLine, summaryText, viewerDocUrl, type ApiResult, type Finding, type FindingSummary } from '@lakar/schema';
import { DaemonClient, formatError, type LakarTransport } from './client.js';
import { registerCreateBoardTool } from './create-board.js';
import { registerFixCheckTool } from './fix-check.js';
import { TOOL_EFFECTS, toolAnnotations, type ToolName } from './annotations.js';

export const SERVER_NAME = 'lakar';
export const SERVER_VERSION = LAKAR_VERSION;

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

async function guarded(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    return errorResult(errorMessage(e));
  }
}

/** Tool result from a daemon response: AD-11 error → formatted error text; success → `content(data)`. */
function asResult<T>(r: ApiResult<T>, content: (data: T) => CallToolResult['content']): CallToolResult {
  if (!r.ok) return errorResult(formatError(r.error));
  return { content: content(r.data) };
}

/** Like `asResult` with one text block `format(data)` (default JSON). */
function asText<T>(r: ApiResult<T>, format: (data: T) => string = JSON.stringify): CallToolResult {
  return asResult(r, (data) => [{ type: 'text', text: format(data) }]);
}

/** Prefix of the viewer link line in write tool results (AD-C6). */
export const OPEN_IN_LAKAR_PREFIX = 'Open in Lakar: ';

/**
 * The `Open in Lakar: <url>` line for daemon write response data: slug from `target.slug` (the document actually
 * changed) then `slug`. Without a public origin (local lakard, `--file`), without a slug, or on dryRun → undefined (output unchanged).
 */
export function openInLakarLine(origin: string | undefined, data: unknown): string | undefined {
  if (!origin || typeof data !== 'object' || data === null) return undefined;
  const d = data as { slug?: unknown; dryRun?: unknown; target?: { slug?: unknown } };
  // A dryRun execute preview changes nothing: no link, so the agent does not imply there was a change.
  if (d.dryRun === true) return undefined;
  const slug = typeof d.target?.slug === 'string' ? d.target.slug : typeof d.slug === 'string' ? d.slug : undefined;
  return slug ? `${OPEN_IN_LAKAR_PREFIX}${viewerDocUrl(origin, slug)}` : undefined;
}

/** Limits of finding lines in MCP output. */
export const EXECUTE_FINDING_LINES = 20;
export const LAYOUT_CHECK_FINDING_LINES = 60;

/** Finding lines (compact format) limited to `max` + a line for the rest. */
export function findingLines(findings: readonly Finding[], max: number): string[] {
  const lines = findings.slice(0, max).map(findingLine);
  if (findings.length > max) lines.push(`… ${findings.length - max} more findings (layout_check for the full list)`);
  return lines;
}

type ChangeRef = { id: string; type: string; name?: string; props?: string[] };
type ExecuteChanges = { added: ChangeRef[]; updated: ChangeRef[]; deleted: ChangeRef[]; moved?: ChangeRef[]; other?: string[]; counts: { added: number; updated: number; deleted: number; moved?: number } };
type IgnoredStyleLine = { nodeId: string; property: string; reason: string; hint: string };
type ExecuteData = {
  check?: { boards: string[]; summary: FindingSummary; findings: Finding[] };
  changes?: ExecuteChanges;
  ignoredStyles?: IgnoredStyleLine[];
} & Record<string, unknown>;

/** Max entries per changes list in execute output (the rest is one line "… N more"). */
const EXECUTE_CHANGE_LINES = 10;

const refText = (r: ChangeRef): string => `${r.type}${r.name ? ` ${r.name}` : ''} (${r.id})${r.props?.length ? `: ${r.props.join(', ')}` : ''}`;
const changeLines = (sign: string, items: readonly ChangeRef[] | undefined): string[] => {
  if (!items?.length) return [];
  const lines = items.slice(0, EXECUTE_CHANGE_LINES).map((r) => `  ${sign} ${refText(r)}`);
  if (items.length > EXECUTE_CHANGE_LINES) lines.push(`  … ${items.length - EXECUTE_CHANGE_LINES} more`);
  return lines;
};

/** Execute output: other fields as JSON, then the changes summary (dry-run) + check summary + finding lines (max 20). */
export function formatExecute(data: ExecuteData): string {
  const { check, changes, ...rest } = data;
  const ignored = Array.isArray(data.ignoredStyles) ? data.ignoredStyles : [];
  if (!check && !changes && !ignored.length) return JSON.stringify(data);
  const lines = [JSON.stringify(rest)];
  if (ignored.length) lines.push('ignoredStyles:', ...ignored.map((i) => `- ${i.hint} (${i.nodeId}, ${i.reason})`));
  if (changes) {
    const c = changes.counts;
    lines.push(`changes: +${c.added} ~${c.updated} -${c.deleted}${c.moved ? ` →${c.moved}` : ''}${changes.other?.length ? ` · ${changes.other.join(', ')}` : ''}`);
    lines.push(...changeLines('+', changes.added), ...changeLines('~', changes.updated), ...changeLines('-', changes.deleted), ...changeLines('→', changes.moved));
  }
  if (check) lines.push(check.boards.length ? `check board ${check.boards.join(', ')}: ${summaryText(check.summary)}` : 'check: no board touched', ...findingLines(check.findings, EXECUTE_FINDING_LINES));
  return lines.join('\n');
}

/**
 * From this N on, the execute count line carries a reminder of the skill limit (on errors too). Every screen type builds
 * the skeleton first and then one block per execute (spec-fast-first-paint), so the reminder has two levels: mobile/app
 * (±5–7 blocks + fixes) first, landing from `EXECUTE_LANDING_REMINDER_FROM`.
 */
export const EXECUTE_REMINDER_FROM = 11;
/**
 * From this N on the reminder applies to landing too: navbar + 2 hero blocks + ±6 sections × 2–3 blocks (header,
 * card row) + footer + closing ≈ 20–25 small executes.
 */
export const EXECUTE_LANDING_REMINDER_FROM = 26;

/** Execute count line of this MCP session (a reminder only; calls are never blocked). */
export function executeCountLine(n: number): string {
  const head = `execute #${n} in this session`;
  if (n < EXECUTE_REMINDER_FROM) return head;
  if (n < EXECUTE_LANDING_REMINDER_FROM) {
    return `${head} · one mobile/app screen is usually done in ≤ 10 executes including fixes: when all blocks are filled, continue to review/export; landing or the next screen: continue one block per execute`;
  }
  return `${head} · past the reasonable count for one screen (mobile/app 10, landing 25) — stop small fixes, continue to review/export`;
}

/** Add the execute count line to a tool result: always on success, on errors only from `EXECUTE_REMINDER_FROM`. */
export function withExecuteCount(result: CallToolResult, n: number): CallToolResult {
  if (result.isError && n < EXECUTE_REMINDER_FROM) return result;
  const content = [...(result.content ?? [])];
  const i = content.findLastIndex((c) => c.type === 'text');
  const line = executeCountLine(n);
  if (i >= 0) {
    const last = content[i] as { type: 'text'; text: string };
    content[i] = { ...last, text: `${last.text}\n${line}` };
  } else content.push({ type: 'text', text: line });
  return { ...result, content };
}

type LayoutCheckData = { docId: string; rev: number; boards: { id: string; name: string; summary: FindingSummary }[]; summary: FindingSummary; findings: Finding[] };

/** layout_check output: one summary line then finding lines (max 60). */
export function formatLayoutCheck(data: LayoutCheckData): string {
  const ids = data.boards.map((b) => b.id).join(', ');
  const head = `layout_check rev ${data.rev}, ${data.boards.length} board${ids ? ` (${ids})` : ''}: ${summaryText(data.summary)}`;
  return [head, ...findingLines(data.findings, LAYOUT_CHECK_FINDING_LINES)].join('\n');
}

/** Shape of lakard `GET /status` used by the formatter. */
export type StatusData = {
  version?: string;
  schemaVersion?: number;
  node?: string;
  pid?: number;
  uptimeSec?: number;
  pool?: { size: number; ready: number; busy: number; waiting: number; recreated: number; browserVersion?: string; lastError?: string } | null;
  fonts?: { families: string[]; entries?: { family: string; weights: number[]; styles: string[] }[]; missing: string[] };
  icons?: Record<string, string>;
  photos?: { provider: string; keyFile: string; imported: number };
  sessions?: { count: number; active: { id: string; activeSlug?: string; executes: number }[] };
  /** `lakar --file` / `--server` mode: transport name + its detail (file: file/slug/rev; server: url/room/peer). */
  transport?: string;
  file?: string;
  slug?: string;
  rev?: number;
  /** `lakar --server` mode: `@lakar/sync` URL, room capability token, WS connection status, peer count. */
  server?: string;
  room?: string;
  connected?: boolean;
  peers?: number;
  hint?: string;
  /** Cloud workspace (AD-C6): public origin that viewer links are based on. */
  publicOrigin?: string;
};

const uptime = (sec: number) => (sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`);

/** Compact text of the `status` tool (a few lines). */
export function formatStatus(st: StatusData): string {
  const match = st.version === SERVER_VERSION && st.schemaVersion === SCHEMA_VERSION;
  const head =
    `lakard ${st.version ?? '?'} (schema ${st.schemaVersion ?? '?'}, node ${st.node ?? '?'}, pid ${st.pid ?? '?'}, uptime ${uptime(st.uptimeSec ?? 0)}) · ` +
    `mcp ${SERVER_VERSION}: ${match ? 'matches' : `does NOT match (VERSION_MISMATCH; ${VERSION_HINT})`}`;
  const p = st.pool;
  const pool = p
    ? `pool: ${p.size} pages · ${p.ready} ready · ${p.busy} busy · ${p.waiting} queued · recreated ${p.recreated}× · chromium ${p.browserVersion ?? '-'}` +
      (p.lastError ? `\nlast pool error: ${p.lastError}` : '')
    : 'pool: -';
  const fonts = st.fonts ? `font: ${st.fonts.families.length} families, missing: ${st.fonts.missing.length ? st.fonts.missing.join(', ') : '-'}` : 'font: -';
  const icons = st.icons ? `icons: ${Object.entries(st.icons).map(([lib, v]) => `${lib} ${v}`).join(', ')}` : 'icons: -';
  const photos = st.photos ? `photos: ${st.photos.provider} (file key ${st.photos.keyFile}), imported ${st.photos.imported}` : 'photos: -';
  const ss = st.sessions;
  const sessions = ss
    ? `sessions: ${ss.count}${ss.active.length ? ` (${ss.active.map((a) => `${a.id} ${a.activeSlug ?? '-'}, ${a.executes} execute`).join('; ')})` : ''}`
    : 'sessions: -';
  const fileLine = st.transport === 'file' ? `lakar file: ${st.slug ?? '?'} (rev ${st.rev ?? '?'})${st.file ? ` · ${st.file}` : ''}` : undefined;
  const serverLine =
    st.transport === 'server'
      ? `lakar server: ${st.server ?? '?'} room ${st.room ?? '?'} · connection ${st.connected === true ? 'live' : 'down/reconnecting'} · rev ${st.rev ?? '?'} · ${st.peers ?? 0} peer`
      : undefined;
  return [head, ...(fileLine ? [fileLine] : []), ...(serverLine ? [serverLine] : []), pool, fonts, icons, photos, sessions, ...(st.hint ? [`hint: ${st.hint}`] : [])].join('\n');
}

/** Compact text of the `list_fonts` tool: one line per family with the valid weights/styles. */
export function formatFonts(st: StatusData): string {
  const f = st.fonts;
  if (!f) return 'font: -';
  const rows = f.entries?.length ? f.entries.map((e) => `${e.family} — weight ${e.weights.join('/')} · style ${e.styles.join('/')}`) : f.families.map((n) => n);
  return [...rows, `missing packages: ${f.missing.length ? f.missing.join(', ') : '-'}`].join('\n');
}

/** Description of the `list_fonts` tool. */
export const LIST_FONTS_DESCRIPTION =
  'Fonts installed in lakard: one line per family — "<family> — weight w/w/w · style s/s". ' +
  'Only the names here are valid for `family` on a text node (or a fontFamily token value); other names → FONT_MISSING on check/screenshot. ' +
  'The "missing packages" line = font packages the daemon failed to load. Use before choosing typography.';

/** Description of the `status` tool. */
export const STATUS_DESCRIPTION =
  'lakard status: daemon and mcp versions (matching or not), render pool (ready/busy/queued pages, recreated), missing fonts, icon versions, ' +
  'stock photo providers (unsplash/wikimedia/openverse, Unsplash key file status, number of imported photos), active sessions. ' +
  'Keeps working when the versions do not match. Daemon down → the error explains how to start the service (systemctl --user start lakard).';

/** Description of the `read_skill` tool. */
export const READ_SKILL_DESCRIPTION =
  'Read a Lakar skill guide (Markdown). New screen: create_board first, then skills. Read design-process once per session before the first design work (brief, small steps, running review, fix in place) + ' +
  'core (workflow, prelude helpers, tokens, conventions) + the eight domain skills ' +
  '(layout, typography, color, accessibility, ui, interface, writing, review) + the screen type skill (landing, mobile, or webapp; ' +
  'desktop app/dashboard → webapp; holds tested examples) in the same turn (11 parallel calls); icons when unsure of icon names; api only for the full reference; ' +
  'selection when the request refers to nodes the user selected in the viewer (responsive variants, consistency check); ' +
  'optional: break-ui when asked to test worst-case data/edge cases, variants when asked for several variations/alternative directions, ' +
  'export-code when asked to implement the design as code/a project (design → code, Next.js/React) or to export tokens, ' +
  'motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site; ' +
  'states when something must change on a click without leaving the board (carousel, tabs, accordion, menu, toggle). ' +
  'Without name → list {skills:[{name, available}]}; with name → the skill content. ' +
  'Names: core, design-process, landing, mobile, webapp, layout, typography, color, accessibility, ui, interface, writing, review, icons, api, selection, break-ui, variants, export-code, motion, states. ' +
  'Other names or skills not yet available → NOT_FOUND with the list of available ones (polish has been split into the eight domain skills).';

/** MCP server instructions (sent on initialize): the short working order. */
export const SERVER_INSTRUCTIONS =
  'Lakar: a design canvas driven by code. A short prompt (e.g. "build a landing page with lakar") is enough: run this whole flow without asking. ' +
  'Any new screen (landing, dashboard, desktop/tablet/phone app, slide, poster; any size through width/height): the FIRST tool call = create_board {kind, name, sections} from the user request, one call per screen (it opens the document itself, the skeleton shows right away), before skills and a plan. ' +
  'In the same turn, right after, in parallel: read_skill design-process (once per session) + core + layout + typography + color + accessibility + ui + interface + writing + review ' +
  '+ landing/mobile/webapp; desktop app/dashboard → webapp. ' +
  'Changing an existing design: no create_board; open_doc {} without slug (the document open in the Lakar app) + get_selection, then change only what was asked; ' +
  'open_doc {slug} (or slug in create_board) only when the user asks for a specific or a new file. ' +
  'Then a short design brief and directly execute the first block in the same turn (photo_search when photos are needed: after that execute, in the same turn, at most 2 calls per screen; failure → icons/color areas, do not retry); think about the details of the next block when its turn comes, not up front. ' +
  'One small block per execute from the top (navbar/header, hero text, hero visual, section header, one card row, one list) that fills the placeholder in place through Build(keep.s.<key>), ' +
  "for every screen type and size (landing and mobile boards with height:'hug' follow content, do not set or raise their height; [WIP] until the closing execute); " +
  'skill core prelude helpers are built into every execute: do not rewrite them, the archetype palette once per document through Palette(c, font); ' +
  'read check in the execute response; safe fixes for check findings: fix_check (one rev, judge suggestions yourself); fix the rest with editId/edits or update; ' +
  'finish with one board screenshot + one zoom screenshot (nodeId, scale 2) of the densest area (review skill), one fix execute, ' +
  'visual_diff to make sure only the intended area changed, then export PNG. ' +
  'Your own wrong step (execute/paste/fix_check): undo {steps?} (redo repeats it); rejected when there are other edits after it, then fix forward through execute. ' +
  'Optional: read_skill break-ui when asked to test worst-case data/edge cases; variants when asked for several variations/alternatives; ' +
  'export-code when asked to implement the design as code/a project (design → code) or to export tokens; ' +
  'motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site; ' +
  'states when something must change on a click without leaving the board (carousel, tabs, accordion, menu, toggle). ' +
  'When a tool result contains an "Open in Lakar: <url>" line (cloud workspace), share that link with the user after the change.';

/** Description of the `list_boards` tool. */
export const LIST_BOARDS_DESCRIPTION =
  'Boards of the active document: {docId, slug, rev, boards:[{id, name, page, screen, x, y, width, height, heightMode?, expectedSize?, wip, childCount}]}. ' +
  "heightMode 'hug' = a height:'hug' board: height = measured height of the last render. " +
  "wip = name starts with '[WIP] '. Use the id for screenshot, inspect, export, layout_check.";

/** Description of the `inspect` tool. */
export const INSPECT_DESCRIPTION =
  'Look at one board/node of the active document: {docId, rev, boardId, node}. node = stored properties (tokens as they are, e.g. {$token:...}) ' +
  '+ rendered bounds [x,y,w,h] (rounded, board relative) + commentCount (open comment threads, if any) + nested children down to depth (default 2, 0–6; deeper → childCount). ' +
  'When the JSON > 32 KB the depth is lowered until it fits and truncated:true. Missing ID → NOT_FOUND; a document that cannot be rendered → the same error as screenshot.';

/** Description of the `export` tool. */
export const EXPORT_DESCRIPTION =
  'Export a board/node of the active document to a PNG or video file on the daemon disk: <dataDir>/exports/<slug>/<id>-r<rev>@<scale>x.<png|mp4|webm>. ' +
  'id = board or node (default first board); scale 1 or 2 (default 1; 2 = true render at 2× pixels). ' +
  "PNG stays the default. type:'video' + format mp4/webm makes a deterministic frame stepped video of the animations: default duration 10 seconds (1–150), default fps 30 (1–60); mp4 = opaque H.264, webm = VP9 with alpha. " +
  'A document without animations produces a static video. Returns {path, id, name, rev, scale, width, height, bytes} plus video metadata when requested. Write/encode failure → EXPORT_FAILED.';

/** Description of the `export_code` tool (code epic story 5). */
export const EXPORT_CODE_DESCRIPTION =
  'Export a board/node of the active document as React code (the same generator as the Export code dialog in the viewer; identical files). ' +
  "target 'react-tailwind' (default: <Name>.tsx, components/*.tsx, tokens.css, Tailwind v4 theme.css) or 'react-css' (+ *.module.css), or 'dtcg' (all document tokens → one W3C DTCG tokens.json; without id), " +
  "or 'flutter' (Flutter stable 3.50+ app: <name>.dart StatelessWidget, lakar_tokens.dart LakarTokens per mode + InheritedWidget LakarTheme, lakar_support.dart when needed; masters → components/<name>.dart StatelessWidget with parameters, equal instances → their uses; path/icon through flutter_svg). " +
  'Tokens become var(--name) and component masters become components/<Name>.tsx with typed props; instances become their uses. ' +
  'components:false = everything inlined; tokens:false = no tokens.css; typescript:false = .jsx without types. ' +
  'Animations become CSS; motion that follows the cursor or smooths scrolling adds a small lakar-motion.ts that the main component starts. ' +
  "Target 'flutter' also writes a bundle on disk with the registry fonts used (latin subset TTF) and the referenced images; the response adds bundle {dir, fonts:[{family, weight, style, path}], assets:[{id, path}], pubspec}: copy <dir>/fonts and <dir>/assets to the Flutter project root and merge the pubspec snippet. " +
  "When the design uses fonts of its own, the React targets add fonts.css and bundle {dir, fonts:[{family, weight, style, path}]}: copy <dir>/fonts next to fonts.css and import fonts.css once. A font-license warning means the user should check that they may use that font. " +
  'a code prototype id (read_prototype) → one ready to use <Name>.tsx component: JSX markup, CSS scoped to the component, and the script cleaned up when the component unmounts; other options are ignored. Use this to put an approved prototype into a React project. ' +
  'Returns a JSON block {docId, slug, rev, id, name, target, files:[{path, bytes}], warnings, bundle?} then one text block per file.';

/** `export_code` text: JSON summary (without file contents) then one block per file `----- path -----`. */
export type ExportCodeData = { files: { path: string; contents: string; bytes: number }[] } & Record<string, unknown>;
export function formatExportCode(data: ExportCodeData): CallToolResult['content'] {
  const { files, ...rest } = data;
  const head = { ...rest, files: files.map((f) => ({ path: f.path, bytes: f.bytes })) };
  return [{ type: 'text', text: JSON.stringify(head) }, ...files.map((f) => ({ type: 'text' as const, text: `----- ${f.path} -----\n${f.contents}` }))];
}

/** Description of the `export_svg` tool. */
export const EXPORT_SVG_DESCRIPTION =
  'Export a board/node of the active document as a standalone vector SVG document (the same emitter as Export file in the viewer). ' +
  'id = board or node (default first board); fully exportable: path, frame, board — composite addresses of instance content (<instanceId>/<masterNodeId>) are recognized. ' +
  'Solid fill/stroke, stroke inside/center/outside, radius, opacity, and vector transforms are mapped; what has no SVG equivalent ' +
  '(non solid gradients, shadow/blur effects, text, catalog icons) is reported in dropped as "<nodeId>.<prop>" — use export/screenshot for a full pixel result. ' +
  'Returns a JSON block {docId, slug, rev, id, name, type, bytes, dropped} then one <svg>…</svg> markup block.';

/** `export_svg` text: JSON summary (without markup) then one SVG block. */
export type ExportSvgResult = { svg: string } & Record<string, unknown>;
export function formatExportSvg(data: ExportSvgResult): CallToolResult['content'] {
  const { svg, ...rest } = data;
  return [{ type: 'text', text: JSON.stringify(rest) }, { type: 'text', text: svg }];
}

/** Description of the `paste` tool (paste-vector epic story 3–4, AD-15). */
export const PASTE_DESCRIPTION =
  'Paste SVG, HTML, or a design tool clipboard into a board/frame of the active document as editable layers (the same importer as Ctrl+V in the viewer; identical result). ' +
  'content = a whole SVG document rooted at <svg> (kind "svg", default); an HTML fragment (kind "html"); a Figma clipboard HTML envelope or a base64 fig-kiwi buffer (kind "figma" — covers OpenPencil and compatible tools); a .pen node tree JSON (kind "pen"); or the internal clipboard envelope {"$lakar":1,"nodes":[…]} (kind "lakar" — the format the viewer writes on Ctrl+C); or a raster envelope {"images":[{"name?,type?,dataBase64}]} (kind "image" — PNG/JPEG/WebP/GIF, max 20 MB in total; several images become several layers in one rev); parentId = target board/frame ID, or a page ID to place the content as a new top level board; x/y optional (default: center of the parent; auto layout parent → appended at the end without x/y; on a page = page coordinates, default right of the last board or 0,0 on an empty page); ' +
  'name optional (root layer name); description optional (history label, default "Paste SVG"/"Paste HTML"); width optional (HTML viewport width, default the target width). ' +
  'HTML is rendered in an isolated Chromium (JavaScript off, network blocked; images only data URIs): flex/grid → auto layout, text → text, data <img> → image rect, <svg> → path, semantic tags (nav, h1, p, button, …) → tag; ' +
  'computed styles are mapped to Lakar properties; raw HTML/CSS is not stored. HTML report: {kind:"html", layers, autoLayout, texts, images, vectors, dropped:[{kind: element|attribute|request|property|value|font|layout, name, count}]}. ' +
  'One shape → a path node; several shapes → a frame of paths (path, rect, circle, ellipse, line, polyline, polygon; <g> flattened, transforms baked into d). ' +
  'solid fill/stroke, stroke-width, fill-rule, stroke-linecap/linejoin/miterlimit/dasharray/dashoffset, fill/stroke-opacity, paint-order, shape-rendering, opacity are mapped to path properties; ' +
  'others (filter, mask, clip-path, url() gradients, <text>, <image>, <use>, <style>, <script>, …) are dropped and reported. One paste = one rev. ' +
  'Returns {docId, slug, rev, created, nodeId, boards, report:{kind, paths, kept:[attributes], dropped:[{kind: element|attribute|value, name, count}]}}. ' +
  'Broken SVG/no shapes, HTML without visible content, or a parent that is not a board/frame → SCHEMA_INVALID; missing ID → NOT_FOUND; no open_doc yet → NO_ACTIVE_DOC; daemon without Chromium (HTML) → RENDER_FAILED.';


/** Description of the `write_html` tool (spec-write-html). */
export const WRITE_HTML_DESCRIPTION =
  'Write agent-authored HTML with inline styles into the active document as real editable Lakar layers — the lowest-friction way to build UI. ' +
  'html is a forgiving HTML fragment (full documents are also accepted); JavaScript never runs, network is never fetched, and no raw HTML/CSS is stored. ' +
  'targetId omitted/document/page creates a new board (name/x/y/width/height/screen apply; defaults width 1440 or the single root width, height hug, placed right of existing boards). ' +
  'targetId board/frame with mode children (default) appends the HTML roots inside it. targetId child node with mode replace atomically replaces that node at its old index. ' +
  'Supported v1 CSS: flex/grid basics (direction, gap, align-items, justify-content, wrap, numeric grid tracks/placement), block containers as column layout, absolute left/top, padding, width/height/min/max, colors, simple gradients, data-URI image fills, solid borders/radius/shadows, typography and inline rich text, opacity, rotation, limited absolute px translate, overflow clipping. ' +
  'Use var(--token-name) to reference existing document tokens (CSS variable name = token dots replaced by dashes). ' +
  'Use <x-lakar-clone node-id="abcdefgh" style="…" layer-name="…"> to duplicate an existing node subtree and optionally patch the clone root. ' +
  'Everything unsupported is returned explicitly in report.dropped[] as {kind, name, value?, path?, reason}; nothing is silently dropped. Margins are only translated when the whole sibling pattern safely becomes parent gap, otherwise reported. Scripts/iframes are refused, style blocks/class selectors are not applied, tables/forms/media controls/fixed/sticky/floats/scale/skew transforms are reported. ' +
  'Returns {docId, slug, rev, created, rootIds, createdNodes, boardId?, boards, report, target}. createdNodes is the input-shaped tree of real IDs for follow-up execute/update calls. One call = one undoable revision. Empty/unimportable HTML or a missing clone source fails atomically with no commit.';

/** Description of the `write_prototype` tool (spec-code-prototype). */
export const WRITE_PROTOTYPE_DESCRIPTION =
  'Create or update a live code prototype on the canvas: a real web page (HTML, CSS, JavaScript) that the user plays, scrolls and clicks in place, next to the design. ' +
  'Use it for real interaction: scroll reveals, accordions, tabs, forms, carousels, drag, canvas/WebGL. Use write_html or execute instead for editable design layers; the prototype itself is not editable as layers. ' +
  'To prototype an existing design, first read it (export_code or inspect, plus screenshot) and match its layout, copy, colors, fonts and images; pass its board ID as sourceId so the prototype is placed beside it at the same width. ' +
  'New: {html, name?, sourceId?, x?, y?, width?, height?}. html is one self-contained document (max 400,000 UTF-8 bytes) with inline <style> and <script>; width/height are the visible screen, content taller than height scrolls. ' +
  'Update: {id, html} rewrites everything; {id, edits:[{oldText, newText}]} changes parts (each oldText must match exactly once, all or nothing); {id, name|x|y|width|height|sourceId} changes only those. Other fields are kept. ' +
  'Running app instead of HTML: {url} shows the user\'s own app from its address (for example http://localhost:3000) next to the design, so they can compare and use it; the user confirms once before it loads. Change its code in the project, not here, and check it with your own browser tools. ' +
  'For html: network is limited to these CDNs: ' + CODE_PROTOTYPE_HOSTS.map((h) => h.slice(8)).join(', ') + ' (load GSAP, Three.js, React or Google Fonts from them). Document images work as /assets/<assetId>. Everything else is blocked. ' +
  'It runs in an isolated frame: no cookies, popups or navigation, #anchor links scroll, localStorage lasts until reload. The user can switch it to a 390px phone width, so make it responsive, and respect prefers-reduced-motion. ' +
  'Afterwards check it with screenshot_prototype, including after clicks. To use an approved prototype in a React project, call export_code with its id. Returns {docId, slug, rev, created, prototype}. One call = one undoable revision.';

/** Description of the `import_url` tool. */
export const IMPORT_URL_DESCRIPTION =
  'Import a web page from a URL as a new board of editable layers, as close to the original as possible: site fonts are added to the document, and highlights, gradients, masks, transforms and canvases are kept. ' +
  'The daemon fetches the page once for this request: public http(s) only (loopback, private and link-local addresses are refused, up to 3 redirects, each checked again, ' +
  'at most 15 seconds and 10 MB), with its styles, images and fonts through the same guard. The page\'s scripts run only where this computer can isolate them, in a browser without network access; otherwise parts made by scripts are left out. At most 10,000 layers. ' +
  'The board goes on page pageId (default: the first page). width = board and window width (default 1440; common 1440/768/375), height = window height while the page loads (default 900; the board is as tall as the content), ' +
  'colorScheme = theme the site is read in (default light), name optional (default <title>, then the host), screen optional (default from width), ' +
  'x/y optional (default: right of the last board + 80), description optional (history label, default "Import page <title>"). ' +
  'motion = "static" (default, a still board), "playable" (the layers carry the site\'s motion: opening, reveals, hover, scroll, pointer, loops) or "both" (a still board and, to its right, a playable one named "<name> – Playable"; playableBoardId); playing the page takes up to 90 seconds. ' +
  'The playable board also does what the site\'s safe controls do: each is clicked once or more in the isolated browser, and carousels, tabs, accordions and menus become switches (board.switches, stateStyles, setSwitch), links to a place on the page scrollTo, other links openLink. Anything that could buy, send, sign in or out or delete is never clicked. report.controls: {working, links, skipped: [{name, reason, count}]}. ' +
  'With motion the report adds motion: {exact, approximated, skipped: [{name, reason, count}]} and live: [{nodeId, kind: "canvas"|"webgl"|"video", x, y, width, height}] = drawings that are still pictures here, relative to the board. ' +
  'Repeated parts (cards, list rows, buttons) become component masters with instances, counted in report.components {masters, instances}; components: false keeps every part as its own layers. ' +
  'Returns {docId, slug, rev, created, nodeId, boardId, boards, report: {kind: "html", …} as for paste, page: {url, finalUrl, title?}, target}. report.fonts lists the fonts added; license "check" means the user must make sure they may use it. ' +
  'Above 1000 layers, created holds only the first 200, with createdTotal. One import = one revision (undo takes it back, fonts included). Bad URL, not http(s), non-public address or not an HTML page → SCHEMA_INVALID; ' +
  'timeout, network trouble or HTTP 5xx/429 → EXEC_ERROR (retryable); no document opened with open_doc → NO_ACTIVE_DOC; daemon without Chromium → RENDER_FAILED.';

/** Description of the `layout_check` tool (G0 gate rules). */
export const LAYOUT_CHECK_DESCRIPTION =
  'Check the G0 gate on boards of the active document (without boardId = all boards). The board is rendered and then examined: ' +
  'LC-01a emoji in text; LC-01b Unicode glyphs as icons (★☆✓✔✗→←↑↓↗↘▶◀• at the start of text; use an icon node); ' +
  "LC-02a node cut by a board/frame clip (exceptions: content of a 'Crop / …' frame max 2 per board, vertical axis of a 'Scroll / …' frame, rotated nodes); " +
  'LC-05 text smaller than 12px; ' +
  "LC-20 content covered by a bottom zone (an 'Overlay / …' bar or an absolute frame/rect with fill stuck to the bottom or floating, including a filled capsule inside a transparent absolute wrapper, stacked): " +
  'the last content at the end of the scroll ends ≤ zone y − 8, no card/text/image is cut at the top edge of the zone, ' +
  'no section title has its content covered by the zone, and no visible content is cut in the gap under a floating bar or peeking through the gap between stacked bars; ' +
  "LC-02b text (measured ink) overflows the parent content box and hits an edge/sibling (< 4px); " +
  'LC-02c non text (frame, rect, icon, image) flow child overflows the parent content box into padding/the edge of the nearest painted container with less than min(8, padding/2) left or spills out; ' +
  'LC-31 painted card holding text cut or flush with the bottom edge of a section/board (mockup in Crop, card without space below), and the last row of a list/table flush with the bottom of its card without space below although there is space above; ' +
  "LC-11 siblings partly overlapping (except 'Overlay / …', 'Crop / …', negative gap); " +
  `LC-04 text contrast after compositing < ${CONTRAST_MIN.text}:1 (text ≥ ${LARGE_TEXT.size} or ≥ ${LARGE_TEXT.boldSize} weight ≥ ${LARGE_TEXT.boldWeight}: < ${CONTRAST_MIN.large}:1; 'Placeholder' layers always ${CONTRAST_MIN.placeholder}:1; over gradient/opacity/blend = warning, over photo/noise/mesh skipped), ` +
  `control boundary ${CONTROL_PREFIXES.map((p) => `'${p} …'`).join('/')} (stroke/fill, or painted descendants) < ${CONTRAST_MIN.nonText}:1 against the background, ` +
  `an icon without a text label (in a component without text, or a row of icons such as star ratings without a value) < ${CONTRAST_MIN.nonText}:1, ` +
  `and a scrim warning: text over a photo/multi hue gradient/blur effect without a solid fill with opacity ≥ ${String(SCRIM_MIN_ALPHA)} in between; ` +
  'LC-12 (warning) board size (mobile 390×844, app 1440×900 or 1440×1024, landing width 1440, or expectedSize), exact height of long mobile boards and of landing boards without [WIP] (empty space below the content > 8 px → update height; height hug boards are not judged), and collisions between boards (use place). ' +
  'Polish warnings: LC-18 nested cards, LC-23 gap between text ↔ badge/button/icon < 8, LC-24 badge proportion in a row, LC-25 non concentric radius, ' +
  'LC-26 space above a title ≤ below, LC-27 > 6 font sizes, LC-28 line > 80 characters, LC-29 weight < 400 at < 18px, LC-30 punctuation (... and range hyphen), ' +
  "LC-34 content siblings overlapping by accident outside LC-11 (absolute icon/image over text or a group; small badges, decorative shapes, 'Overlay / …', 'Crop / …' and 'Chart / …' are exempt; detail holds the intersection [x,y,w,h]), " +
  "LC-35 text spills > 1px out of its parent frame without clip (detail: side, px, text and frame bounds; suggestion Wrap text width:'fill' + wrap:'wrap'). " +
  `Typography/spacing warnings (DESIGN.md tokens): LC-03 'fixed' wrap text ≥ 2 lines or text exceeding its box, LC-06 paragraph (≥ 2 lines, ≥ 6 words) < ${PARAGRAPH_MIN.landing}px on landing/mobile, < ${PARAGRAPH_MIN.app}px on app, < ${PARAGRAPH_MIN_IN_CARD}px in painted cards, ` +
  `LC-07 gap/padding outside ${[...SPACING_VALUES].sort((a, b) => a - b).join('/')} (bottom padding ${HOME_INDICATOR_INSET} is valid) and component height outside tokens or ${COMPONENT_SIZES.join('/')}, ` +
  `LC-08 size outside the type scale or line-height not matching the token (KPI / Value ${KPI_SIZES.join('/')} with line-height × ${KPI_LINE_HEIGHT_RATIO} or token, 'Display / …' ${DISPLAY_SIZES.join('/')}; < 12px = LC-05), LC-09 > 2 font families (mono not counted), LC-10 touch target < ${TOUCH_MIN}×${TOUCH_MIN} on mobile boards. ` +
  `Content/section warnings: LC-17 similar section structure ('Section / …' pairs, or children of the main column stack, with a node type + font size multiset Jaccard ≥ 0.9; vary the composition), ` +
  `LC-19 banned phrases (whole words, case insensitive; except in 'Input / …' and 'Label' layers): ${[...FORBIDDEN_PHRASES.id, ...FORBIDDEN_PHRASES.en].map((p) => `"${p}"`).join(', ')}. ` +
  "Structural: LC-16 (error, not a gate) path ≤ 32×32 as an icon (use an icon node; intended shape 'Shape / …', graphic 'Chart / …'); " +
  "warning LC-14 absolute inside flex without 'Overlay / …', LC-15 > 1 UI icon library, LC-21 radius > 3 values / empty spacer / double padding on mobile / text directly in a table row / > 1 effect area; " +
  'info (layout_check only, not in execute) LC-13 default layer names, LC-22 number of Crop/Overlay/Scroll/Extra nodes (reported as Extras). ' +
  "'[Skeleton] …' placeholders (and their content) are not judged by any rule; LC-33 (warning) skeleton placeholder left on a board without [WIP] (fill it with Build(id,{…}) or remove it). " +
  'Warnings and info at most 3 per rule per board. ' +
  'Done when there are 0 gate errors. Output: one summary line then one line per finding ' +
  "'<level>[·gate] · <rule> · <node name> (<id>) · <measured> · <expected>' (max 60 lines). " +
  'Missing board → NOT_FOUND; a document that cannot be rendered → the same error as screenshot.';

/** Description of the `execute` tool: it must mention every exec API function (tested in tests/execute-description.test.ts). */
export const EXECUTE_DESCRIPTION =
  'Run a synchronous JavaScript snippet (QuickJS sandbox, without fs/network/import/await, 2 second limit, max 5000 mutation ops) on the active document in one transaction: ' +
  'success = commit (rev +1), uncaught error = full rollback. description REQUIRED: history label of 3–8 words. ' +
  'Global functions (ID = 8 character string, usable at once): ' +
  'add(parentId|null, node) → id (null = board on the page; children one by one, no nested children); ' +
  'update(id, patch) shallow merge, null removes an optional property; ' +
  'replace(id, node) replaces all properties (type may change), ID/position stay; ' +
  'move(id, parentId|null, index?) moves to a board/frame (null = board order); ' +
  'duplicate(id, patch?) → id of the subtree copy right after the source; ' +
  'remove(id) removes the subtree; ' +
  "arrange(ids, {mode:'align', align:'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'} | {mode:'spread', axis:'x'|'y', gap?} | {mode:'grid', cols, gap?}) → {moved} tidies positions of absolute nodes/boards (align edges/centers, even spacing, or grid; auto layout children → use the parent gap/order); " +
  "components: setComponent(id, {props, slots}?) makes a master (null drops it), add(parent, {type:'instance', name, componentId, props?}) inserts an instance, " +
  "update('<instanceId>/<masterNodeId>', patch) overrides instance content, resetOverride(address, props?) returns to the master, add('<instanceId>/<frameSlotId>', node) fills a slot, " +
  'detach(instanceId) → id of an ordinary node, get(address) effective node; removing a master detaches its instances; ' +
  "setTokens({'colors.primary':'#0F62FE','spacing.4':16}) merges tokens, null removes (typed: {type, value, modes?}); " +
  "setTokenModes(['light','dark']) theme modes, board themeMode; " +
  "setFlows([{id, name, startBoardId}]|null) list of prototype flows (Present entry points), null removes; setInteractions(id, interactions|null) replaces node/board interactions (trigger click/hover/press/afterDelay/key; tap/drag old aliases; transition smartAnimate/moveIn/moveOut/push/slideIn/slideOut/dissolve/instant; action navigate/back/openLink, or on the board itself {kind:'setSwitch', switchId, to|step:'next'|'previous'} and {kind:'scrollTo', nodeId}), getInteractions(id?) reads interactions, listFlows() analyzes starting point/reachable/dead end/cycle; the old update(id,{interactions:[...]}) stays valid; " +
  "switches (carousel, tabs, accordion, menu; skill states): update(board,{switches:[{id, name, states:['A','B'], initial?, loop?, autoMs?}]}), and on a layer update(id,{stateStyles:[{switch, states, props?, hidden?:true, durationMs?, delayMs?, easing?}]}) = its look in those states; still images show the initial states; " +
  'getTokens() → {tokens, modes} reads tokens and modes; renameToken(from, to) renames a token + all refs; ' +
  'animation: getKeyframes() reads named keyframes, setKeyframes({name:{steps:[{offset,props,easing?}]}}) writes or deletes (null), renameKeyframe(from, to) renames with every keyframesRef; put them on a layer with update(id,{animations:[{presetId:\'fade\'}|{keyframesRef:\'name\', trigger?:\'load\'|\'inView\'|\'hover\'|\'scroll\'|\'pointer\'}]}); ' +
  "getFonts() lists the file's own fonts (from import_url; use the name as family), setFonts({name: {license, faces}|null}) adds, replaces or removes them; " +
  'importCssVariables(css) → {tokens, modes, skipped} typed tokens from the content of a CSS variables file (:root + [data-theme="dark"]); ' +
  'importDtcgTokens(json) → {tokens, modes, skipped} typed tokens from W3C DTCG JSON (nested groups = names joined with ".", modes in $extensions.mode, alias "{a.b}"); ' +
  'get(id) → NodeView; find({type?, name?: string|RegExp, within?}) → NodeView[] in document order; children(id|null) → NodeView[] direct children (null = boards); ' +
  'analyze({scope?, limit?, minCluster?}?) → {nodes, colors, literalColors, tokenColors, typography, spacing:{gaps,paddings}, clusters:{shape,count,ids}} audits document consistency: literal vs token color frequency, typography, gap/padding, repeated structures (component candidates) — run before reporting done; ' +
  'diff({scope?, limit?}?) → {added, removed, changed (per property {from,to}), moved (parent/order), docChanged, summary} structural changes of this snippet against the initial document — run at the end to verify before commit; ' +
  "NodeView = stored properties (tokens as they are) + parentId, path, childIds, measuredHeight (height:'hug' board) (read-only: do not send back to update/add); " +
  "place(w, h|'hug', {near?, gap?}) → {x,y} a non overlapping position for a new board (default gap 80); " +
  "iconSearch(query, {lib?:'lucide'|'simple-icons'|'custom', limit?}) → [{lib, icon, tags?, title?, aliasOf?}] searches icons (default 10, max 50; same as the icon_search tool). " +
  "photo('<ref>') → {assetId, width, height, credit, license, creator, sourcePageUrl} a stock photo for a ref from the photo_search tool; write the ref as a string literal " +
  "(the daemon imports it once before the snippet runs; a ref from a variable → NOT_FOUND), use in fills [{type:'image', assetId:p.assetId, fit:'cover'}]; credit is for the final summary, not a UI node unless asked. " +
  'keep: per session JSON object that persists between successful executes (e.g. keep.hero = add(...); then get(keep.hero)). ' +
  "Built-in design helpers (skill core prelude, already in every snippet; redeclaring stays valid): C/FONT (palette; restored from keep.C/keep.FONT, removed when open_doc switches documents), Palette(c, font) whole palette from the defaults + saved in keep, R, TY, HEAD, fill, line, F, Row, T, I, Btn, Badge, " +
  "Skel(parent, name, minHeight) placeholder '[Skeleton] name', Build(id, patch) fills a placeholder in place (placeholder: drop the prefix + minHeight). " +
  'console.log(...) → data.logs. The last expression value → data.value (JSON; cut at 32 KB with valueTruncated). ' +
  "Node catalog v1 (closed): board (parent null) {type:'board', name, x, y, width, height (number | 'hug' = follows content), screen:'landing'|'app'|'mobile', expectedSize?:{width,height}, fills?}; " +
  "frame {layout?:'none'|'row'|'column', gap? (may be negative), padding?: n|[v,h]|[t,r,b,l], align?:'start'|'center'|'end'|'stretch', justify?:'start'|'center'|'end'|'space-between', clip?, scrollY?}; " +
  "text {content, size, family?, weight? (1–1000), style?:'normal'|'italic', lineHeight? px, letterSpacing? em, align?:'left'|'center'|'right'|'justify', wrap?:'auto'|'wrap'|'fixed', numeric?:'proportional'|'tabular', color?, fills? (gradient text, instead of color), maxLines?, wrapStyle?:'balance'|'pretty', indent? px, fallback?:'system', textStroke?:{color,width}, runs?:[{start,length,style}] (style also takes background, backgroundPadding, backgroundRadius, fills)}; " +
  "rect {}; ellipse {startDeg?, sweepDeg? (-360..360), inner? [0,1)}; path {d, viewBox:[x,y,w,h]}; icon {lib:'lucide'|'simple-icons'|'custom', icon (canonical name, e.g. 'arrow-right'), size, color?, strokeWidth?, filled?}. " +
  "Icon: lucide = UI icons, simple-icons = brand logos only; do not use emoji/characters as icons. Aliases are converted to canonical names automatically (lucide 'home' → 'house'); " +
  "name defaults to 'Icon / <lib> / <icon>'; version is filled automatically (do not send it). Lucide: stroke = color (default #000000), strokeWidth in units of the 24 grid (default 2), " +
  'filled:true fills the shape with color; simple-icons: fill = color (default brand color), strokeWidth/filled ignored; box = size×size. ' +
  'Unknown name → ICON_UNKNOWN with 3 canonical name suggestions (search first with iconSearch or the icon_search tool). ' +
  "All child nodes need a name; sizing width/height: number | 'hug' | 'fill' (+ minWidth/maxWidth/minHeight/maxHeight). " +
  "Effects (all child nodes, text and icon included): shadows[] {x,y,blur,spread?,color,type?:'drop'|'inner'}, opacity 0..1, blend, blur, backdropBlur, rotation. " +
  "Same as their CSS properties (details: api skill, 'Web page styles'): filters[]/backdropFilters[] {type:'brightness'|'contrast'|'saturate'|'grayscale'|'sepia'|'invert'|'opacity'|'hueRotate'|'blur', value} | {type:'dropShadow',x,y,blur,color}, mask {layers:[gradient or image fills], composite?}, clipPath {type:'inset'|'ellipse'|'polygon'|'path', …}, transform {matrix (6 or 16 numbers), origin?} (looks only, layout stays). " +
  "Paint (frame/rect/ellipse/path; radius frame/rect only): fills[] ({type:'solid',color} | {type:'linear',angle,stops} | {type:'radial',center?,radius?,stops} | {type:'conic',angle?,center?,stops} | {type:'noise',opacity,size?,seed?,blend?,mono?} | {type:'mesh',columns,rows,colors (= columns×rows),points?} | {type:'image',assetId,fit}; gradients and images also take placement {size?,position?,repeat?}, gradients repeating and space), " +
  "stroke {color, width, align:'inside'|'center'|'outside', sides?, style?:'dashed'|'dotted'}, radius (n or [tl,tr,br,bl]). " +
  "Colors: '#RRGGBB' or '#RRGGBBAA'. Values may be token references {$token:'colors.name'} (the token must exist in the document). " +
  "x/y only for boards, child nodes with position:'absolute', or children of a layout:'none' frame (position:'absolute' is added automatically). Keys outside the schema are rejected (SCHEMA_INVALID). " +
  'Returns {docId, rev, created:[{id,name,path}], value?, valueTruncated?, logs?, check?, bounds?, ignoredStyles?}: path = list of names from the board to the node (e.g. [\'Home\',\'Hero / Card\',\'Title\']), for reading only; address nodes by id. ' +
  'A snippet without a successful op does not add a rev (no check/bounds). ' +
  'After a successful snippet, the touched boards are rendered and checked against the G0 gate before commit (rules: see the layout_check tool): ' +
  'check {boards, summary:{error, warning, gate, info (always 0: info findings are only in layout_check)}, findings:[{level, rule, nodeId, nodeName, detail, expected}]} shown as compact lines (max 20), ' +
  'bounds {id:[x,y,w,h]} rounded, board relative (touched boards, new nodes, changed nodes; max 60, the rest boundsTruncated). ' +
  'Findings do not cancel the commit; fix and execute again (full list: layout_check). ' +
  'ignoredStyles (if any) = [{nodeId, property, reason, hint}] update keys that certainly have no effect in the final layout context; read the hint and fix the layout approach, do not repeat the same patch. ' +
  'A touched board that cannot be rendered (FONT_MISSING: unregistered family or characters outside the font; asset NOT_FOUND; ICON_UNKNOWN) → the document is not committed, the error carries an editId. ' +
  'The error names the snippet line:column and carries an editId: fix without resending the code with execute({editId, edits:[{find, replace}]}) ' +
  '(find must appear exactly once; description is inherited; empty edits = rerun; editId is lost when the daemon restarts → send the full code). ' +
  'dryRun:true = preview without commit: ops run on a copy, the response holds changes {added, updated:{id,props}, deleted, moved, other, counts} per node+board ' +
  'and the same check findings as a real commit; rev, history, undo, and keep do not change. ' +
  'other holds non node changes (tokens, comments, pages). IDs in added/created are only valid for this preview — a real commit mints new IDs. ' +
  'Use it to verify the impact before applying.';

/** Description of the `add_icons` tool (spec-custom-icons). */
export const ADD_ICONS_DESCRIPTION =
  'Add the user\'s own icons (SVG) to the active document, e.g. icons from a project or a product logo. Then use them like any icon: ' +
  "node {type:'icon', lib:'custom', icon:<name>, size, color?}. A single color SVG follows the node `color` (recolorable:true); a multicolor SVG uses its own colors. " +
  'Gradients, filters, images, and text in the SVG are not supported and are reported in `dropped`. One SVG fails → nothing is added. ' +
  "An existing name → CONFLICT, unless replace:true. See the existing icons: icon_search {lib:'custom', query:'*'}.";

/** Description of the `icon_search` tool (AD-9). */
export const ICON_SEARCH_DESCRIPTION =
  'Search icons for icon nodes in execute. Libraries: lucide (UI icons) and simple-icons (brand logos ONLY, e.g. github, whatsapp). Icons owned by the active document (lib custom, from add_icons) come first. ' +
  'Returns {query, results:[{lib, icon, tags?, title?, aliasOf?}]} ordered by relevance: exact name > name/alias prefix > name token > exact tag > partial tag (default 10, max 50). ' +
  "Use the resulting lib + icon as they are: add(b, {type:'icon', lib, icon, size}). icon = canonical name; an alias (aliasOf present) is accepted too and stored as the canonical name automatically. " +
  'Inside an execute snippet the same function is available as iconSearch(query, {lib?, limit?}).';

/** Maximum thumbnails (image content) in the `photo_search` result. */
export const PHOTO_THUMBNAILS_MAX = 6;

/** Description of the `photo_search` tool. */
export const PHOTO_SEARCH_DESCRIPTION =
  'Search real stock photos for images in the design (covers, cards, heroes, avatars of people/places, food, products; not feature icons). Photos provided by Unsplash when an Unsplash key is set up; ' +
  'otherwise Wikimedia Commons (CC0/Public Domain, CC BY, CC BY-SA photos; filtered and ordered by quality), fallback Openverse (CC0, Public Domain Mark, CC BY). ' +
  'Returns JSON text {provider, fallbackReason?, query, tried, results:[{ref, width, height, alt, avgColor?, creator, license, sourcePageUrl, credit}], previews} ' +
  `then preview thumbnails (max ${PHOTO_THUMBNAILS_MAX} images; previews:[ref] in the JSON = image order). ` +
  "Use in execute: const p = photo('<ref>'); then fills:[{type:'image', assetId:p.assetId, fit:'cover'}] on a frame/rect named 'Image / …'. " +
  'Write the ref literally in the code; the photo is imported once on execute (max 6 new photos per execute); render pages use no network (Unsplash photos are served by the daemon from cache). ' +
  'Pick candidates with a clear, colorful subject. ' +
  'credit = ready to use credit line; attribution (creator, license, source) is recorded in the asset metadata, so do not show credits in the UI unless the user asks; mention credits in the final summary. ' +
  "Keywords: 2–3 visual English nouns (place/object/mood); people = '<role> portrait' (e.g. 'chef portrait'). orientation: landscape | portrait | square. " +
  'When empty, the daemon simplifies the keywords itself (query = the one used, tried = the ones tried): do not repeat the search. ' +
  'Search early (max 2 searches per design, in parallel, before the first execute). No results → NOT_FOUND; provider busy/failed → EXEC_ERROR (retryable): one attempt only, then use a placeholder image block.';

/** Description of the `import_image` tool. */
export const IMPORT_IMAGE_DESCRIPTION =
  'Import an image owned by the agent (rendered/own/client logo) into the daemon asset store: {path} a local file on the daemon machine OR {dataBase64} base64 image bytes — exactly one; ' +
  'raster PNG/JPEG/WebP/GIF ≤ 12 MB. Returns {assetId, mime, bytes, width?, height?}; use assetId in node fills: fills:[{type:\'image\', assetId, fit:\'cover\'}]. ' +
  'For attributed stock photos keep using photo_search + photo(\'<ref>\').';

/** Compact text of the `import_image` tool. */
export const formatImportImage = (d: { assetId: string; mime: string; bytes: number; width?: number; height?: number }) =>
  `image imported: assetId ${d.assetId} (${d.mime}, ${d.width ?? '?'}×${d.height ?? '?'}, ${Math.round(d.bytes / 1024)} KB)\n` +
  `use in fills: {type:'image', assetId:'${d.assetId}', fit:'cover'|'contain'|'fill'|'tile'}`;

/** Description of the `get_selection` tool (AD-9). */
export const GET_SELECTION_DESCRIPTION =
  'Read the nodes the user has selected on the Lakar viewer canvas (live selection, only in daemon memory; not in the document or history). ' +
  'Without slug → the active document of the session; no open_doc yet → the document open in the app, then the document whose selection changed last. ' +
  'Returns {slug, rev, addresses, nodes:[{address, id, type, name, boardId, bounds?}], missing?, unmeasured?, updatedAt?}: ' +
  'addresses = the order the user selected (ID or composite id/id address); bounds [x,y,w,h] from the render, rounded, board relative (board = [0,0,w,h]); ' +
  'missing = addresses no longer in the document; unmeasured = boards that failed to render (the node is still listed without bounds). ' +
  'Empty addresses = the user has not selected anything. Use the id for inspect, execute (get/update), or open_doc {slug} first when slug is not the active document. ' +
  'No active document, no open document, and no selection → NO_ACTIVE_DOC. Responsive variant and consistency check flow over a selection: read_skill selection.';

/** Description of the `set_selection` tool. */
export const SET_SELECTION_DESCRIPTION =
  'Set the viewer canvas selection (the nodes highlighted for the user; session state in memory — not the document, rev, or history). ' +
  '{addresses:[id, …], slug?}: id = 8 character node ID; instance content through the composite address <instanceId>/<masterNodeId>. Empty slug = the active document of the session. ' +
  'An address not in the document → NOT_FOUND. The user can still override/clear the selection as usual. ' +
  'Use it to highlight nodes just created/changed by execute so the user sees the result right away. ' +
  'Returns {slug, rev, addresses, changed}.';

/** Description of the `open_doc` tool (spec-agent-open-doc). */
export const OPEN_DOC_DESCRIPTION =
  'Pick the working document of this session; it is pinned until the next open_doc (the user switching tabs in the app does not move it). ' +
  'Without arguments → the document currently open in the Lakar app (source "viewer"); no open document → a new document is created ' +
  '(name from name, default "Untitled") and the app opens it as a tab (source "created"). ' +
  'slug → open or create a specific file (source "slug"); use it only when the user asks for a specific or a new file. ' +
  'Slug: lowercase letters/digits/hyphens, matching ^[a-z0-9][a-z0-9-]{0,63}$. ' +
  'Returns {docId, slug, rev, created, source, target:{slug, name, boardIds}, viewerOpen, hint?}; viewerOpen false = the Lakar app is not open: pass the hint on to the user.';

/** Description of the `list_documents` tool (spec-agent-open-doc). */
export const LIST_DOCUMENTS_DESCRIPTION =
  'Lakar documents (not archived), newest first: {documents:[{slug, name, title?, folder?, rev, updatedAt, open, focused, active?}], folders:[{id, name, documents}], focused, active?}. ' +
  'title = the name the user sees (when different from slug); folder = folder name (no folder = the Files page). ' +
  'open = shown in the app window; focused = the document the user focused last (used by open_doc without slug); active = the working document of this session. ' +
  'Use the slug for open_doc {slug} when the user names a specific file.';

/** Descriptions of the file management tools (spec-mcp-file-tools). */
export const RENAME_DOCUMENT_DESCRIPTION =
  'Rename a file: {name, slug?} (default the active document of the session). The slug changes with the name; sessions and windows that have the file open move along. ' +
  'Returns {slug, from, name}: use the new slug afterwards. Name already used → CONFLICT. Team/room file → NOT_SUPPORTED (rename it from the app).';
export const MOVE_DOCUMENTS_DESCRIPTION =
  'Move files into a folder: {slugs:[1–100 slugs from list_documents], folder}. folder = name or id; null = out of the folder. ' +
  'The folder must exist (create_folder). All or nothing: one slug missing → nothing is moved. Returns {slugs, folder}.';
export const CREATE_FOLDER_DESCRIPTION =
  'Create a folder to group files: {name} (1–60 characters). Existing name → that folder is returned (created:false). Folders do not nest. ' +
  'Returns {folder:{id, name}, created}; fill it with move_documents. Tidy the user\'s files only when asked.';
export const RENAME_FOLDER_DESCRIPTION = 'Rename a folder: {folder: name or id, name}. Its content stays. Returns {folder:{id, name}, from}.';

/** Description of the `list_pages` tool (story 9.2). */
export const LIST_PAGES_DESCRIPTION =
  'Pages of the active document of the session: {pages:[{id, name, index, boards}], active:{id, name, index, boards}, docId, rev}. ' +
  'index = page order; boards = number of boards on that page. The active page sets the target of add(null,…), children(null), and place() in execute.';

/** Description of the `get_current_page` tool (story 9.2). */
export const GET_CURRENT_PAGE_DESCRIPTION =
  'The current active page of the session: {id, name, index, boards}. Default the first page until switch_page is called. ' +
  'The execute targets (add(null,…), children(null), place()) follow this page.';

/** Description of the `switch_page` tool (story 9.2). */
export const SWITCH_PAGE_DESCRIPTION =
  'Switch the active page of the session to {page} — page name OR id from list_pages (non unique name → use the id). ' +
  'Session state only: no rev, no history, and it does not move the tab/page the user sees in the app. ' +
  'Afterwards execute writes on this page (add(null,…)), and children(null)/place() read this page. ' +
  'Returns {page:{id, name, index, boards}, previous:{id}}.';

/** Description of the `create_page` tool (story 9.2). */
export const CREATE_PAGE_DESCRIPTION =
  'Create a new page at the end of the active document of the session and make it the active page. ' +
  'name optional (1–100 characters; default "Page N"). Recorded in history under this session; can be undone through Restore in the app. ' +
  'Returns {slug, rev, page:{id, name, index, boards}}.';

/** Description of the `get_page_tree` tool (story 9.2). */
export const PAGE_TREE_DESCRIPTION =
  'Compact outline of a page\'s node tree (default the active page of the session; page = name/id): per node {id, type, name, x?, y?, width?, height?, content?, commentCount?} ' +
  `then children down to depth (0–6, default 2); deeper → childCount + truncated:true. Uses fewer tokens than inspect per board — ` +
  'use it to see the page structure, then inspect/screenshot a specific board for detail. commentCount = open comment threads on the node (list_comments). ' +
  'Instance expansion shows: an instance root gets instance:{componentId, componentName?, variant?, propCount?} and expanded nodes virtual:true. ' +
  "format:'outline' (optional) produces two space indented text that uses far fewer tokens — use it for quick orientation; " +
  'maxNodes (1–5000, default 1000) limits the depth first emission with truncatedReasons; stats always includes the total nodeCount.';

/** Description of the `get_computed_styles` tool (spec-perceptual-parity P0). */
export const GET_COMPUTED_STYLES_DESCRIPTION =
  'Effective (computed) values of 1–20 nodes at once after instance expansion (props/overrides/slots) and token resolution: ' +
  '{docId, slug, rev, nodes:[{requestedId, address, id, type, name, pageId, boardId, mode, path, virtual?, bounds?, node, tokenSources?, component?}], missing?, truncated?, truncatedFields?}. ' +
  'tokenSources = provenance per property: token + raw value per mode, so the agent need not guess which token a node uses. ' +
  'ids accepts composite addresses <instanceId>/<masterNodeId> for instance content; mode optionally forces one token mode. ' +
  'includeBounds:false = no render-measure (much faster) — use when only styles/colors/fonts are needed, not measured geometry. ' +
  'A missing id goes into missing (not an error); an error only when all ids are missing.';

/** Description of the `find_nodes` tool (spec-perceptual-parity P0). */
export const FIND_NODES_DESCRIPTION =
  'Find nodes in the whole active document (or within a scope) by a combination of criteria joined with AND: type, name, text (case insensitive substring), ' +
  'token (name of a referenced token), props (dot-path → exact value on the expanded node before tokens are resolved — {$token} visible), ' +
  'styles (dot-path → exact value on the effective value after tokens are resolved). ' +
  'Result: {docId, slug, rev, query, total, truncated, nodes:[{address, id, type, name, pageId, boardId, mode, path, virtual?, matched, preview?, bounds?}]} — ' +
  'total = the full count even when limit cuts (truncated:true). Without any criterion → VALIDATION error. ' +
  'Difference from execute("find(...)"): across pages, across boards, composite instance addresses, and token/style criteria — execute.find stays for quick in page queries.';

/** Description of the `list_tokens` tool (spec-perceptual-parity P1). */
export const LIST_TOKENS_DESCRIPTION =
  'Introspect the design tokens of the active document: {docId, slug, rev, modes, count, tokens:[{name, type, value, effective, uses?}]}. ' +
  'value = raw value per mode (modes = list of document modes; effective = first mode value — a quick comparison). ' +
  'includeUses:true adds uses:{count, nodes:[{id, type, name, props, virtual?}]} — nodes that reference the token through a property, instance override, props, or slot content; ' +
  'unused tokens still appear with count 0. Use it to audit design consistency and find orphan tokens before a refactor.';



/** Description of the `list_comments` tool (story 9.3). */
export const LIST_COMMENTS_DESCRIPTION =
  'Comment threads in the active document of the session: {total, open, threads:[{id, pageId, nodeId?, prototype?, x, y, status, resolvedAt?, fixRequest?, messages:[{author:{kind,name}, text, at}]}]}. ' +
  'Optional filters: status open/resolved/all, pageId, kind (author of the thread opener: user/agent). Pin nodeId = on a layer; prototype {id, selector?, label?, path?} = on a code prototype element (CSS selector in its html, change it through write_prototype; path = page of a running app); neither = a free point at x,y (page coordinates). ' +
  'fixRequest = fix mailbox (spec-comment-to-fix): {status open/done/failed/cancelled, agent?, at} — the user asked for it from the app (Ask agent to fix); ' +
  'threads with an open fixRequest are the work queue for the agent: work on it, report through reply_to_comment, then close with fix_comment.';

/** Description of the `add_comment` tool (story 9.3). */
export const ADD_COMMENT_DESCRIPTION =
  'Create a new comment thread in the active document — for review notes, questions to the user, or marking execute results. ' +
  'Pin on a layer: {text, nodeId} (x,y optional; default the node position). Pin on a code prototype: {text, prototype:{id, selector?}}. Free point: {text, x, y, pageId?} (default the active page of the session). ' +
  'Adds a rev (history + snapshot); the author is recorded as this session\'s agent.';

/** Description of the `reply_to_comment` tool (story 9.3). */
export const REPLY_COMMENT_DESCRIPTION = 'Reply to a comment thread: {threadId, text}. The message is added to the thread; adds a rev.';

/** Description of the `resolve_comment` tool (story 9.3). */
export const RESOLVE_COMMENT_DESCRIPTION =
  'Mark a comment thread resolved or reopen it: {threadId, resolved?} (default true; false = reopen). ' +
  'Resolve sets resolvedAt. Idempotent — same status already → no new rev.';

/** Description of the `delete_comment` tool (story 9.4 follow up). */
export const DELETE_COMMENT_DESCRIPTION =
  'Permanently delete a comment thread from the active document: {threadId}. Unlike resolve — the document loses the thread ' +
  '(recover it through History/restore in the app). Adds a rev; threadId from list_comments.';

/** Description of the `fix_comment` tool (spec-comment-to-fix): closes the fix request mailbox from the app. */
export const FIX_COMMENT_DESCRIPTION =
  'Close a fix request (comment mailbox) on a thread: {threadId, outcome:"done"|"failed", note?, slug?} — only threads with an open fixRequest ' +
  '(created by the user through "Ask agent to fix"; see list_comments). `note` is saved in fixRequest and appended as a result message authored by the agent ' +
  '(default "Fix done."/"Fix failed."); fixRequest.agent is filled with this session\'s harness (the "fixed by" chip in the app). ' +
  'slug optional — default the active document of the session; with slug, the request can be closed without open_doc first. Adds a rev.';

/** Description of the `visual_diff` tool (spec-agent-visual-diff). */
export const VISUAL_DIFF_DESCRIPTION =
  'Compare renders of a board/node of the active document at two revs (History snapshots) to make sure an edit only changed the intended area. ' +
  "Without fromRev → the rev before this session's last write (execute/paste) on this document (base lastWrite); since 'session' → before the session's first write (sessionStart); " +
  'session has not written → the previous rev (previousRev). toRev defaults to the current rev. Send boardId OR nodeId (default first board); nodeId → only the node bounds (union of both revs). ' +
  'Returns an overlay image (changed pixels red over a faded "after", regions framed in blue) then JSON ' +
  '{boardId, nodeId?, fromRev, toRev, base, area:[x,y,w,h], size:{from,to}, sizeDelta?, missing?, changedPixels, changedRatio, regions:[{bounds:[x,y,w,h], pixels, nodes:[{id, name, state?}]}], regionsTruncated?}. ' +
  'Board coordinates; different sizes (hug boards) are aligned top left and the difference counts as changed; antialiasing ignored; boards > 4 MP are compared at a reduced scale (scale), overlay at most 4096 px per side (overlayScale). ' +
  'regions[].nodes = the most specific intersecting nodes (state added/removed): a node outside the planned edit means it changed too. ' +
  "A rev without a snapshot or a board/node missing in both revs → NOT_FOUND; a board/node present in only one rev → missing 'from'|'to'.";

/** Tool policy: 'all' (default) or 'readonly' — only tools with a `read` effect (TOOL_EFFECTS) are registered. */
export type ToolPolicy = 'all' | 'readonly';

export type LakarMcpOptions = {
  /**
   * 'readonly' hides every write/destructive tool from tools/list and tools/call — for review/bench
   * harnesses that must not change documents. Set through env `LAKAR_MCP_TOOLS` in main.ts.
   */
  tools?: ToolPolicy;
};

/** Tool arguments without `undefined` keys. */
const compact = (args: object): Record<string, unknown> => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));

/**
 * Assemble the lakar MCP server. `backend` = lakard URL (`DaemonClient`, default) or a ready `LakarTransport`
 * (e.g. `FileClient` from `lakar --file`). The tool list and route routing do not change.
 */
export function createLakarMcpServer(backend: string | LakarTransport, opts: LakarMcpOptions = {}): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: SERVER_INSTRUCTIONS,
      // capabilities.experimental: vendor namespace for discovery — a harness can read the document schemaVersion
      // and tool mode ('all'|'readonly') from the initialize result without guessing from serverInfo.
      capabilities: { experimental: { lakar: { schemaVersion: SCHEMA_VERSION, tools: opts.tools ?? 'all' } } },
    },
  );
  if (opts.tools === 'readonly') {
    // Filter at one point: a tool without a 'read' entry in TOOL_EFFECTS (including a new tool not yet mapped)
    // is not registered → a call gets the standard MCP "tool not found" error.
    const reg = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
    server.registerTool = ((name: string, ...rest: unknown[]) => (TOOL_EFFECTS[name as ToolName] === 'read' ? reg(name, ...rest) : undefined)) as McpServer['registerTool'];
  }
  // The harness clientInfo (Claude Code, Codex, …) only exists after initialize; the daemon session is created lazily on the first tool.
  const client: LakarTransport = typeof backend === 'string' ? new DaemonClient(backend) : backend;
  client.setAgent(() => server.server.getClientVersion());
  let executes = 0;
  /** Like `asText`, plus an `Open in Lakar: <url>` line when the backend has a public origin (AD-C6). */
  const asLinkedText = <T>(r: ApiResult<T>, format: (data: T) => string = JSON.stringify): CallToolResult =>
    asText(r, (data) => {
      const line = openInLakarLine(client.publicOrigin?.(), data);
      const text = format(data);
      return line ? `${text}\n${line}` : text;
    });

  server.registerTool(
    'status',
    { annotations: toolAnnotations('status'), description: STATUS_DESCRIPTION, inputSchema: z.object({}).strict() },
    () => guarded(async () => asText(await client.status<StatusData>(), formatStatus)),
  );

  server.registerTool(
    'list_fonts',
    { annotations: toolAnnotations('list_fonts'), description: LIST_FONTS_DESCRIPTION, inputSchema: z.object({}).strict() },
    () => guarded(async () => asText(await client.status<StatusData>(), formatFonts)),
  );

  server.registerTool(
    'read_skill',
    {
      annotations: toolAnnotations('read_skill'),
      description: READ_SKILL_DESCRIPTION,
      inputSchema: z.object({ name: z.string().optional().describe('core | design-process | landing | mobile | webapp | layout | typography | color | accessibility | ui | interface | writing | review | icons | api | selection | break-ui | variants | export-code; leave empty to list them') }).strict(),
    },
    ({ name }) =>
      guarded(async () => {
        const r = await client.call<{ name: string; content: string } | { skills: { name: string; available: boolean }[] }>('/skills/read', name !== undefined ? { name } : {});
        return asText(r, (data) => ('content' in data ? data.content : JSON.stringify(data)));
      }),
  );

  server.registerTool(
    'list_boards',
    { annotations: toolAnnotations('list_boards'), description: LIST_BOARDS_DESCRIPTION, inputSchema: z.object({}).strict() },
    () => guarded(async () => asText(await client.call('/boards', {}))),
  );


  type BoardsData = { rev: number; boards: { id: string; name: string; page: string; width: number; height: number; breakpoint?: { baseId: string; overrides?: Record<string, Record<string, unknown>> } }[] };
  const flatCount = (overrides: Record<string, Record<string, unknown>> | undefined) => Object.values(overrides ?? {}).reduce((n, patch) => n + Object.keys(patch).length, 0);

  registerCreateBoardTool(server, client, asLinkedText, guarded);

  server.registerTool(
    'create_breakpoint',
    {
      annotations: toolAnnotations('create_breakpoint'),
      description:
        'Create a new breakpoint board for a base board in the active document. A breakpoint does not duplicate layers: the base content is drawn live at this width and changes made inside it are stored as overrides. ' +
        'width is required and unique per base; height defaults to that of the base (a number or "hug"); name defaults to "<base> · <width>px"; x/y default to place() near the base; page is optional = target page ID. ' +
        'Returns an execute response with created[] containing the new breakpoint board. The cascade is desktop-first (max-width): a narrower breakpoint inherits the overrides of wider breakpoints per property.',
      inputSchema: z
        .object({
          baseId: z.string().describe('ID of a normal base board (not a breakpoint)'),
          width: z.number().positive().describe('breakpoint width and also the max-width threshold'),
          height: z.union([z.number().nonnegative(), z.literal('hug')]).optional().describe('board height; defaults to that of the base'),
          name: z.string().optional().describe('board name; default "<base> · <width>px"'),
          screen: z.enum(['landing', 'app', 'mobile']).optional().describe('board screen kind; default follows the base'),
          x: z.number().optional().describe('explicit x position'),
          y: z.number().optional().describe('explicit y position'),
          page: z.string().optional().describe('target page ID; default is the active page'),
        })
        .strict(),
    },
    (args) =>
      guarded(async () => {
        const js = JSON.stringify;
        const code =
          `const baseId=${js(args.baseId)}; const base=get(baseId);` +
          `if (!base || base.type !== 'board') throw new Error('baseId must be a board ID');` +
          `if (base.breakpoint) throw new Error('the base of a breakpoint must be a normal board, not a breakpoint');` +
          `const width=${js(args.width)}; const height=${js(args.height)} ?? base.height ?? 800;` +
          `const pos=place(width, height, {near:baseId});` +
          `const node={type:'board', name:${js(args.name)} ?? (base.name + ' · ' + width + 'px'), x:${js(args.x)} ?? pos.x, y:${js(args.y)} ?? pos.y, width, height, screen:${js(args.screen)} ?? base.screen ?? 'app', breakpoint:{baseId}};` +
          `const id=add(${js(args.page)} ?? null, node);` +
          `({id, baseId, width, name:node.name})`;
        return asText(await client.call('/execute', { code, description: `Create breakpoint ${args.width}px` }));
      }),
  );

  server.registerTool(
    'set_breakpoint_overrides',
    {
      annotations: toolAnnotations('set_breakpoint_overrides'),
      description:
        'Write breakpoint overrides on an existing board. overrides has the shape {baseLayer: {property: value|null}} and uses effective base layer IDs (e.g. Hero0001 or Inst0001/Txt00001); null removes a base property. ' +
        'merge true (default) merges per layer+property with the old map; false replaces the whole map. To remove one override property, send that property and then use resetOverride through execute if needed. ' +
        'Layer structure cannot be changed in a breakpoint; add, move and delete on the base board.',
      inputSchema: z
        .object({
          boardId: z.string().describe('ID breakpoint board'),
          overrides: z.record(z.string(), z.record(z.string(), z.unknown())).describe('map override nested'),
          merge: z.boolean().optional().describe('merge per layer+property (default true); false replaces the whole map'),
        })
        .strict(),
    },
    (args) =>
      guarded(async () => {
        const code =
          `const boardId=${JSON.stringify(args.boardId)}; const b=get(boardId);` +
          `if (!b || b.type !== 'board' || !b.breakpoint) throw new Error('boardId must be a breakpoint board');` +
          `const incoming=${JSON.stringify(args.overrides)}; const merge=${args.merge === false ? 'false' : 'true'};` +
          'const meta={...b.breakpoint}; const old=meta.overrides ?? {}; const next={};' +
          'if (merge) for (const [k,p] of Object.entries(old)) next[k]={...p};' +
          'for (const [k,p] of Object.entries(incoming)) next[k]=merge ? {...(next[k] ?? {}), ...p} : {...p};' +
          'if (Object.keys(next).length) meta.overrides=next; else delete meta.overrides;' +
          'update(boardId,{breakpoint:meta}); ({boardId, keys:Object.keys(next), properties:Object.values(next).reduce((n,p)=>n+Object.keys(p).length,0)})';
        return asText(await client.call('/execute', { code, description: `Set breakpoint overrides` }));
      }),
  );

  server.registerTool(
    'list_breakpoints',
    {
      annotations: toolAnnotations('list_breakpoints'),
      description:
        'List the breakpoint boards of the active document: id, name, page, width/height, baseId/baseName, number of own overrides, number of overrides inherited from wider ones, and the cascade widths that apply. ' +
        'Empty means the document has no breakpoints yet. This is a compact view of the additive breakpoint fields of list_boards.',
      inputSchema: z.object({}).strict(),
    },
    () =>
      guarded(async () =>
        asText(await client.call<BoardsData>('/boards', {}), (data) => {
          const byId = new Map(data.boards.map((b) => [b.id, b] as const));
          const bps = data.boards.filter((b) => b.breakpoint);
          const out = bps.map((b) => {
            const width = b.width;
            const wider = bps.filter((x) => x.breakpoint!.baseId === b.breakpoint!.baseId && x.width >= width).sort((a, z) => z.width - a.width);
            const inheritedKeys = new Set<string>();
            const own = b.breakpoint?.overrides ?? {};
            for (const x of wider) {
              if (x.id === b.id) continue;
              // A property overridden locally is no longer inherited, even when a wider one writes the same property.
              for (const [layer, patch] of Object.entries(x.breakpoint?.overrides ?? {})) {
                for (const prop of Object.keys(patch)) if (!Object.hasOwn(own[layer] ?? {}, prop)) inheritedKeys.add(`${layer}|${prop}`);
              }
            }
            const inherited = inheritedKeys.size;
            return {
              id: b.id,
              name: b.name,
              page: b.page,
              width: b.width,
              height: b.height,
              baseId: b.breakpoint!.baseId,
              baseName: byId.get(b.breakpoint!.baseId)?.name,
              overrideCount: flatCount(b.breakpoint?.overrides),
              inheritedOverrideCount: inherited,
              cascade: wider.map((x) => ({ id: x.id, width: x.width })),
            };
          });
          return JSON.stringify({ docRev: data.rev, breakpoints: out });
        }),
      ),
  );

  server.registerTool(
    'inspect',
    {
      annotations: toolAnnotations('inspect'),
      description: INSPECT_DESCRIPTION,
      inputSchema: z.object({
        id: z.string().describe('board or node ID'),
        depth: z.number().int().optional().describe('depth of children 0–6 (default 2)'),
      }).strict(),
    },
    ({ id, depth }) => guarded(async () => asText(await client.call('/inspect', depth !== undefined ? { id, depth } : { id }))),
  );

  server.registerTool(
    'export',
    {
      annotations: toolAnnotations('export'),
      description: EXPORT_DESCRIPTION,
      inputSchema: z.object({
        id: z.string().optional().describe('board/node ID; leave empty for the first board'),
        scale: z.number().int().optional().describe('1 or 2 (default 1)'),
        type: z.enum(['image', 'video']).optional().describe("'image' PNG (default) or 'video' frame-stepped"),
        format: z.enum(['png', 'mp4', 'webm']).optional().describe("png for image; mp4/webm for video (default video mp4)"),
        durationSeconds: z.number().optional().describe('video duration 1–150 seconds (default 10)'),
        fps: z.number().int().optional().describe('fps video 1–60 (default 30)'),
      }).strict(),
    },
    ({ id, scale, type, format, durationSeconds, fps }) =>
      guarded(async () => {
        const body: Record<string, unknown> = {};
        if (id !== undefined) body.id = id;
        if (scale !== undefined) body.scale = scale;
        if (type !== undefined) body.type = type;
        if (format !== undefined) body.format = format;
        if (durationSeconds !== undefined) body.durationSeconds = durationSeconds;
        if (fps !== undefined) body.fps = fps;
        return asText(await client.call('/export', body));
      }),
  );

  server.registerTool(
    'export_code',
    {
      annotations: toolAnnotations('export_code'),
      description: EXPORT_CODE_DESCRIPTION,
      inputSchema: z.object({
        id: z.string().optional().describe('board/node ID or code prototype; leave empty for the first board (ignored for target dtcg)'),
        target: z.enum(['react-tailwind', 'react-css', 'dtcg', 'flutter']).optional().describe("'react-tailwind' (default), 'react-css', 'flutter' (Dart widget + lakar_tokens.dart), or 'dtcg' (document tokens → W3C DTCG tokens.json)"),
        components: z.boolean().optional().describe('masters as separate component files (default true)'),
        tokens: z.boolean().optional().describe('include tokens.css (default true)'),
        typescript: z.boolean().optional().describe('typed TSX (default true); false = JSX; ignored for flutter'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asResult(await client.call<ExportCodeData>('/viewer/export-code', body), formatExportCode);
      }),
  );

  server.registerTool(
    'export_svg',
    {
      annotations: toolAnnotations('export_svg'),
      description: EXPORT_SVG_DESCRIPTION,
      inputSchema: z.object({
        id: z.string().optional().describe('vector board/node ID; leave empty for the first board; instance content through <instanceId>/<masterNodeId>'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asResult(await client.call<ExportSvgResult>('/viewer/export-svg', body), formatExportSvg);
      }),
  );

  server.registerTool(
    'paste',
    {
      annotations: toolAnnotations('paste'),
      description: PASTE_DESCRIPTION,
      inputSchema: z.object({
        content: z.string().describe('a whole SVG document (<svg …>…</svg>) or an HTML fragment (kind html)'),
        parentId: z.string().describe('target board/frame ID, or a page ID for a new top-level board'),
        x: z.number().optional().describe('x position in the parent (default centre)'),
        y: z.number().optional().describe('y position in the parent (default centre)'),
        name: z.string().optional().describe('root layer name (default SVG <title> or "SVG"; HTML: aria-label/id/class/tag of the root)'),
        description: z.string().optional().describe('history label (default "Paste SVG"/"Paste HTML")'),
        kind: z.enum(['svg', 'html', 'figma', 'pen', 'lakar', 'image']).optional().describe("content kind: 'svg' (default), 'html', 'figma' (Figma/OpenPencil clipboard), 'pen' (.pen JSON), 'lakar' (internal clipboard envelope $lakar), or 'image' (base64 raster envelope)"),
        width: z.number().optional().describe('HTML: viewport width in px (default the width of the target board/frame)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asLinkedText(await client.call('/viewer/paste', body));
      }),
  );


  server.registerTool(
    'write_html',
    {
      annotations: toolAnnotations('write_html'),
      description: WRITE_HTML_DESCRIPTION,
      inputSchema: z.object({
        html: z.string().describe('HTML fragment or document; use inline style attributes for CSS'),
        targetId: z.string().optional().describe('ID of document/page (new board), board/frame (children), or node to replace; omitted = active page'),
        mode: z.enum(['children', 'replace']).optional().describe('children (default) inserts inside target; replace atomically replaces targetId node'),
        name: z.string().optional().describe('board name when target is a document/page'),
        x: z.number().optional().describe('board x position when creating a board'),
        y: z.number().optional().describe('board y position when creating a board'),
        width: z.number().optional().describe('board width when creating a board (default root width or 1440)'),
        height: z.union([z.number(), z.literal('hug')]).optional().describe('board height when creating a board (default root height or hug)'),
        screen: z.enum(['landing', 'app', 'mobile']).optional().describe('board screen preset when creating a board'),
        description: z.string().optional().describe('history label (default "Write HTML")'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asLinkedText(await client.call('/viewer/write-html', body));
      }),
  );

  server.registerTool(
    'write_prototype',
    {
      annotations: toolAnnotations('write_prototype'),
      description: WRITE_PROTOTYPE_DESCRIPTION,
      inputSchema: z.object({
        id: z.string().optional().describe('prototype to update; omitted = create a new one'),
        html: z.string().optional().describe('complete page source; required when creating, unless url is given'),
        url: z.string().optional().describe('address of a running app to show instead of html (http or https, no credentials)'),
        edits: z.array(z.object({ oldText: z.string(), newText: z.string() }).strict()).optional().describe('exact replacements applied in order, instead of html'),
        name: z.string().optional().describe('name shown above the prototype (1-120 characters)'),
        sourceId: z.string().optional().describe('ID of the board this prototype is based on'),
        x: z.number().optional().describe('canvas x (default: free space right of the source board)'),
        y: z.number().optional().describe('canvas y (default: same as the source board)'),
        width: z.number().optional().describe('screen width px (default: source board width or 1440)'),
        height: z.number().optional().describe('screen height px (default: one screen, 800 desktop / 844 phone)'),
        description: z.string().optional().describe('history label'),
      }).strict(),
    },
    (args) => guarded(async () => asLinkedText(await client.call('/viewer/code-prototypes/write', compact(args)))),
  );

  server.registerTool(
    'read_prototype',
    {
      annotations: toolAnnotations('read_prototype'),
      description: 'Read live code prototypes in the active document. Without id: the list (id, name, page, position, size, sourceId, htmlLength, or url for a running app). With id: that prototype including its full html. Read it before editing: the user or another agent may have changed it.',
      inputSchema: z.object({ id: z.string().optional().describe('prototype ID; omitted = list all') }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/viewer/code-prototypes/read', compact(args)))),
  );

  server.registerTool(
    'delete_prototype',
    {
      annotations: toolAnnotations('delete_prototype'),
      description: 'Delete one live code prototype from the canvas (undoable). Design boards are not touched.',
      inputSchema: z.object({ id: z.string().describe('prototype ID'), description: z.string().optional().describe('history label') }).strict(),
    },
    (args) => guarded(async () => asLinkedText(await client.call('/viewer/code-prototypes/delete', compact(args)))),
  );

  server.registerTool(
    'screenshot_prototype',
    {
      annotations: toolAnnotations('screenshot_prototype'),
      description:
        'Run a live code prototype in a fresh isolated browser and return a PNG plus its console output (JavaScript errors, warnings, blocked requests). ' +
        'click runs CSS selectors in order first (open an accordion, press a tab), then scrollY scrolls. width 390 checks the phone layout. fullPage captures the whole page. Fix every error listed in console before finishing. Not for running apps (url): open those with your own browser tools.',
      inputSchema: z.object({
        id: z.string().describe('prototype ID'),
        width: z.number().optional().describe('screen width px (default: prototype width)'),
        height: z.number().optional().describe('screen height px (default: prototype height)'),
        click: z.array(z.string()).optional().describe('CSS selectors to click in order (max 10)'),
        scrollY: z.number().optional().describe('scroll position px'),
        fullPage: z.boolean().optional().describe('capture the full page height (max 8000 px)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const r = await client.call<{ png: string; mimeType: string }>('/viewer/code-prototypes/screenshot', compact(args));
        return asResult(r, ({ png, ...meta }) => [
          { type: 'image', data: png, mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify(meta) },
        ]);
      }),
  );

  server.registerTool(
    'import_url',
    {
      annotations: toolAnnotations('import_url'),
      description: IMPORT_URL_DESCRIPTION,
      inputSchema: z.object({
        url: z.string().describe('public web page URL (http/https)'),
        pageId: z.string().optional().describe('target page ID for the new board (default: the first page)'),
        width: z.number().optional().describe('board and viewport width in px (default 1440; common presets 1440/768/375)'),
        height: z.number().optional().describe('window height in px while the page loads, e.g. the user\'s screen (default 900)'),
        colorScheme: z.enum(['light', 'dark']).optional().describe('theme the site is read in (default light)'),
        name: z.string().optional().describe('board name (default: the page <title>, then the host)'),
        screen: z.enum(['landing', 'app', 'mobile']).optional().describe('board screen kind (default from the width)'),
        motion: z.enum(['static', 'playable', 'both']).optional().describe('what to keep of the site\'s motion (default static)'),
        components: z.boolean().optional().describe('turn repeated parts into components (default true)'),
        x: z.number().optional().describe('board x position on the page (default: right of the last board + 80)'),
        y: z.number().optional().describe('board y position (default: follows the last board)'),
        description: z.string().optional().describe('history label (default "Import page <title>")'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asLinkedText(await client.call('/viewer/import-url', body));
      }),
  );

  server.registerTool(
    'open_doc',
    {
      annotations: toolAnnotations('open_doc'),
      description: OPEN_DOC_DESCRIPTION,
      inputSchema: z.object({
        slug: z.string().optional().describe('slug of a specific file, e.g. "coffee-landing"; leave empty for the document open in the Lakar app'),
        name: z.string().optional().describe('name of the new document when no document is open (default "Untitled"); ignored when one is'),
      }).strict(),
    },
    ({ slug, name }) =>
      guarded(async () => {
        const body: Record<string, unknown> = {};
        if (slug !== undefined) body.slug = slug;
        if (name !== undefined) body.name = name;
        return asLinkedText(await client.call('/docs/open', body));
      }),
  );

  server.registerTool(
    'list_documents',
    { annotations: toolAnnotations('list_documents'), description: LIST_DOCUMENTS_DESCRIPTION, inputSchema: z.object({}).strict() },
    () => guarded(async () => asText(await client.call('/viewer/documents', {}))),
  );

  server.registerTool(
    'rename_document',
    {
      annotations: toolAnnotations('rename_document'),
      description: RENAME_DOCUMENT_DESCRIPTION,
      inputSchema: z.object({ name: z.string().describe('new name, e.g. "Coffee Landing"'), slug: z.string().optional().describe('file slug; leave empty for the active document') }).strict(),
    },
    (args) => guarded(async () => asLinkedText(await client.call('/viewer/documents/rename', compact(args)))),
  );

  server.registerTool(
    'move_documents',
    {
      annotations: toolAnnotations('move_documents'),
      description: MOVE_DOCUMENTS_DESCRIPTION,
      inputSchema: z.object({ slugs: z.array(z.string()).min(1).max(100).describe('file slugs from list_documents'), folder: z.string().nullable().describe('folder name or id; null = take out of the folder') }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/move', args))),
  );

  server.registerTool(
    'create_folder',
    { annotations: toolAnnotations('create_folder'), description: CREATE_FOLDER_DESCRIPTION, inputSchema: z.object({ name: z.string().describe('folder name, e.g. "Client work"') }).strict() },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/folders', args))),
  );

  server.registerTool(
    'rename_folder',
    {
      annotations: toolAnnotations('rename_folder'),
      description: RENAME_FOLDER_DESCRIPTION,
      inputSchema: z.object({ folder: z.string().describe('folder name or id'), name: z.string().describe('new name (1–60 characters)') }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/folders/rename', args))),
  );

  // Pages (story 9.2): the session's active page + outline. Agent routes `/pages*`, not `/viewer/*`.
  server.registerTool(
    'list_pages',
    { annotations: toolAnnotations('list_pages'), description: LIST_PAGES_DESCRIPTION, inputSchema: z.object({}).strict() },
    () => guarded(async () => asText(await client.call('/pages', {}))),
  );

  server.registerTool(
    'get_current_page',
    { annotations: toolAnnotations('get_current_page'), description: GET_CURRENT_PAGE_DESCRIPTION, inputSchema: z.object({}).strict() },
    () =>
      guarded(async () => {
        const r = await client.call<{ active: Record<string, unknown> }>('/pages', {});
        return asText(r, (data) => JSON.stringify(data.active));
      }),
  );

  server.registerTool(
    'switch_page',
    {
      annotations: toolAnnotations('switch_page'),
      description: SWITCH_PAGE_DESCRIPTION,
      inputSchema: z.object({ page: z.string().describe('page name or id from list_pages') }).strict(),
    },
    ({ page }) => guarded(async () => asText(await client.call('/pages/switch', { page }))),
  );

  server.registerTool(
    'create_page',
    {
      annotations: toolAnnotations('create_page'),
      description: CREATE_PAGE_DESCRIPTION,
      inputSchema: z.object({ name: z.string().optional().describe('page name (1–100 characters; default "Page N")') }).strict(),
    },
    ({ name }) => guarded(async () => asText(await client.call('/pages/create', name !== undefined ? { name } : {}))),
  );

  server.registerTool(
    'get_page_tree',
    {
      annotations: toolAnnotations('get_page_tree'),
      description: PAGE_TREE_DESCRIPTION,
      inputSchema: z.object({
        page: z.string().optional().describe('page name or id; leave empty for the session\'s active page'),
        depth: z.number().int().min(0).max(6).optional().describe('child depth 0–6 (default 2)'),
        format: z.enum(['json', 'outline']).optional().describe("json (default) or 'outline' — token-saving indented text for quick orientation"),
        maxNodes: z.number().int().min(1).max(5000).optional().describe('depth-first node budget 1–5000 (default 1000); the rest is truncated with truncatedReasons'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        type TreeData = { outline?: string } & Record<string, unknown>;
        const r = await client.call<TreeData>('/pages/tree', body);
        // Outline format: JSON meta (without the outline field), then the raw outline text — indentation stays readable.
        return asResult(r, ({ outline, ...rest }) =>
          outline !== undefined
            ? [
                { type: 'text' as const, text: JSON.stringify(rest) },
                { type: 'text' as const, text: outline },
              ]
            : [{ type: 'text' as const, text: JSON.stringify(rest) }],
        );
      }),
  );

  // Read-only perception (spec-perceptual-parity): effective node values, queries and token introspection.
  server.registerTool(
    'get_computed_styles',
    {
      annotations: toolAnnotations('get_computed_styles'),
      description: GET_COMPUTED_STYLES_DESCRIPTION,
      inputSchema: z.object({
        ids: z.array(z.string()).min(1).max(20).describe('1–20 node/board ids or composite addresses <instanceId>/<masterNodeId>'),
        mode: z.string().optional().describe('force one token mode for all results (default the board themeMode / the first mode of the document)'),
        includeBounds: z.boolean().optional().describe('false = no render-measure: static styles only, much faster (default true)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/viewer/computed-styles', body));
      }),
  );

  server.registerTool(
    'find_nodes',
    {
      annotations: toolAnnotations('find_nodes'),
      description: FIND_NODES_DESCRIPTION,
      inputSchema: z.object({
        type: z.union([z.enum(['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance']), z.array(z.enum(['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance'])).min(1)]).optional().describe('node type (or array); instance matches instance roots'),
        name: z.string().optional().describe('substring of the node name, case-insensitive'),
        text: z.string().optional().describe('substring text content, case-insensitive'),
        token: z.string().optional().describe('token name, e.g. colors.brand — the nodes that reference it (matched names the property)'),
        props: z.record(z.string(), z.unknown()).optional().describe('dot-path → exact value on the node after instance expansion and BEFORE tokens are resolved ({$token} is visible)'),
        styles: z.record(z.string(), z.unknown()).optional().describe('dot-path → exact value on the resolved/effective value, e.g. {"fills.0.color":"#0057FF"}'),
        within: z.string().optional().describe('page/board/node id or instance address; default the whole active document'),
        includeBounds: z.boolean().optional().describe('true = measure bounds (one measure per board); the default false stays cheap'),
        limit: z.number().int().min(1).max(200).optional().describe('max results 1–200 (default 50); total is still the full count'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/viewer/find-nodes', body));
      }),
  );

  server.registerTool(
    'list_tokens',
    {
      annotations: toolAnnotations('list_tokens'),
      description: LIST_TOKENS_DESCRIPTION,
      inputSchema: z.object({
        type: z.enum(['color', 'radius', 'spacing', 'container', 'breakpoint', 'fontFamily', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing']).optional().describe('limit to one token type'),
        includeUses: z.boolean().optional().describe('true = scan token usage → node/property (default false: very cheap)'),
        maxUses: z.number().int().min(1).max(100).optional().describe('max uses.nodes entries per token 1–100 (default 20; count is still the total)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/viewer/tokens', body));
      }),
  );

  // Canvas comments (story 9.3): comment threads in the active document. Agent routes `/comments*`.
  server.registerTool(
    'list_comments',
    {
      annotations: toolAnnotations('list_comments'),
      description: LIST_COMMENTS_DESCRIPTION,
      inputSchema: z.object({
        status: z.enum(['open', 'resolved', 'all']).optional().describe('filter by thread status (default all)'),
        pageId: z.string().optional().describe('filter by page (id from list_pages)'),
        kind: z.enum(['user', 'agent']).optional().describe('filter by the author who opened the thread'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/comments', body));
      }),
  );

  server.registerTool(
    'add_comment',
    {
      annotations: toolAnnotations('add_comment'),
      description: ADD_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        text: z.string().min(1).max(4000).describe('comment text (1–4000 characters)'),
        nodeId: z.string().optional().describe('pin to this layer (id from inspect/get_page_tree); the pin follows the layer in the viewer'),
        prototype: z
          .object({ id: z.string().describe('id from read_prototype'), selector: z.string().min(1).max(500).optional().describe('CSS selector of an element in the prototype html') })
          .strict()
          .optional()
          .describe('pin to a code prototype; not together with nodeId'),
        x: z.number().optional().describe('pin X position (page coordinates); required with y when there is no nodeId or prototype'),
        y: z.number().optional().describe('pin Y position (page coordinates); required with x when there is no nodeId or prototype'),
        pageId: z.string().optional().describe('target page of a free point (id from list_pages; default the session\'s active page)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/comments/create', body));
      }),
  );

  server.registerTool(
    'reply_to_comment',
    {
      annotations: toolAnnotations('reply_to_comment'),
      description: REPLY_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        threadId: z.string().describe('thread id from list_comments'),
        text: z.string().min(1).max(4000).describe('reply text (1–4000 characters)'),
      }).strict(),
    },
    ({ threadId, text }) => guarded(async () => asText(await client.call('/comments/reply', { threadId, text }))),
  );

  server.registerTool(
    'resolve_comment',
    {
      annotations: toolAnnotations('resolve_comment'),
      description: RESOLVE_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        threadId: z.string().describe('thread id from list_comments'),
        resolved: z.boolean().optional().describe('true = mark resolved (default), false = reopen'),
      }).strict(),
    },
    ({ threadId, resolved }) => guarded(async () => asText(await client.call('/comments/resolve', resolved !== undefined ? { threadId, resolved } : { threadId }))),
  );

  server.registerTool(
    'delete_comment',
    {
      annotations: toolAnnotations('delete_comment'),
      description: DELETE_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        threadId: z.string().describe('thread id from list_comments'),
      }).strict(),
    },
    ({ threadId }) => guarded(async () => asText(await client.call('/comments/delete', { threadId }))),
  );

  // Fix mailbox (spec-comment-to-fix): the agent closes a fix request the user made from the app.
  server.registerTool(
    'fix_comment',
    {
      annotations: toolAnnotations('fix_comment'),
      description: FIX_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        threadId: z.string().describe('thread id from list_comments (must have an open fixRequest)'),
        outcome: z.enum(['done', 'failed']).describe('fix outcome: done = the fix was applied, failed = it could not be worked on'),
        note: z.string().min(1).max(4000).optional().describe('outcome note (becomes a message in the thread; default "Fix done."/"Fix failed.")'),
        slug: z.string().optional().describe('document slug (default the session\'s active document; with a slug no open_doc is needed)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/comments/fix', body));
      }),
  );

  // Design audit (story 9.6): read-only, computed on the session's saved document. Agent routes `/analyze/*`.
  server.registerTool(
    'analyze_colors',
    {
      annotations: toolAnnotations('analyze_colors'),
      description:
        'Colour frequency in the active document/board: {colors:[{value, count, bound, token?, candidates?, uses:[{nodeId, prop}], totalUses}]} ordered by most used. ' +
        'A hex value = an unbound literal (candidates = ≤3 nearest color tokens by RGB distance); value "{$token:name}" = bound. ' +
        'Use it to bind literals to tokens: setTokens + update the nodeIds in uses.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('limit to one board (id from list_boards; default the whole document)'),
      }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/analyze/colors', args.boardId !== undefined ? { boardId: args.boardId } : {}))),
  );

  server.registerTool(
    'analyze_typography',
    {
      annotations: toolAnnotations('analyze_typography'),
      description:
        'Text style frequency (text nodes) in the active document/board: {styles:[{family?, size?, weight?, style?, lineHeight?, count, nodeIds[], offScale?, suggestedSize?}]} ' +
        'ordered by most used. offScale = a literal size outside the DESIGN.md scale (suggestedSize = the nearest step); token-bound properties appear as "{$token:name}".',
      inputSchema: z.object({
        boardId: z.string().optional().describe('limit to one board (id from list_boards; default the whole document)'),
      }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/analyze/typography', args.boardId !== undefined ? { boardId: args.boardId } : {}))),
  );

  server.registerTool(
    'analyze_clusters',
    {
      annotations: toolAnnotations('analyze_clusters'),
      description:
        'Repeated container structures (component candidates) in the active document/board: {clusters:[{shape, count, example, nodeIds[], totalNodes}]} ' +
        'for groups with an identical signature (type + property names + child structure; content is ignored) that appear ≥ min (default 3) times. ' +
        'Use the nodeIds with setComponent + instance to replace the repetition with a component.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('limit to one board (id from list_boards; default the whole document)'),
        min: z.number().int().min(2).max(50).optional().describe('minimum number of repetitions 2–50 (default 3)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/analyze/clusters', body));
      }),
  );

  // Agent undo/redo (spec-agent-undo): only this session's execute/paste steps; with later user/other agent edits → refused.
  for (const dir of ['undo', 'redo'] as const) {
    server.registerTool(
      dir,
      {
        annotations: toolAnnotations(dir),
        description:
          dir === 'undo'
            ? 'Undo the last steps of THIS SESSION in the active document (one step = one committing execute/paste; default 1, steps max 50). ' +
              'Every undo becomes a new rev in history ("Undo: <description>") and shows live in the app. It never undoes edits by the user or another agent: ' +
              'another rev after this session\'s step → CONFLICT (inspect, then fix forward with execute). No step (new session, daemon restart, another document) → NOT_FOUND. ' +
              'Returns {docId, slug, rev, undone:[{description, rev}], boards, available:{undo, redo}, target}.'
            : 'Redo the steps just undone in this session (default 1). Only when there is no other rev after the undo; a new execute/paste clears redo. ' +
              'Refusals are the same as for undo (CONFLICT/NOT_FOUND). Returns {docId, slug, rev, redone:[{description, rev}], boards, available:{undo, redo}, target}.',
        inputSchema: z.object({ steps: z.number().int().optional().describe('number of steps 1–50 (default 1)') }).strict(),
      },
      ({ steps }) => guarded(async () => asText(await client.call(`/viewer/${dir}`, steps !== undefined ? { steps } : {}))),
    );
  }

  server.registerTool(
    'execute',
    {
      annotations: toolAnnotations('execute'),
      description: EXECUTE_DESCRIPTION,
      inputSchema: z.object({
        code: z.string().optional().describe('JavaScript snippet (leave empty when fixing through editId)'),
        description: z.string().optional().describe('REQUIRED for a new snippet: a 3–8 word history label, e.g. "add coffee landing hero"; inherited when fixing with editId'),
        editId: z.string().optional().describe('editId from an earlier execute error (same session); do not send together with code'),
        edits: z
          .array(z.object({ find: z.string().describe('an exact piece of text that appears exactly once'), replace: z.string() }))
          .optional()
          .describe('find/replace edits applied in order to the editId snippet; empty = run it again'),
        dryRun: z.boolean().optional().describe('true = preview: run the ops on a copy and return changes (added/updated/deleted/moved per node+board, other for tokens/pages) + check findings, with no commit/rev/history; added/created IDs are single-use'),
      }).strict(),
    },
    async ({ code, description, editId, edits, dryRun }) => {
      // Counted per server instance (= one agent session), success or error.
      const n = ++executes;
      return withExecuteCount(
        await guarded(async () => {
          const body: Record<string, unknown> = {};
          if (code !== undefined) body.code = code;
          if (description !== undefined) body.description = description;
          if (editId !== undefined) body.editId = editId;
          if (edits !== undefined) body.edits = edits;
          if (dryRun !== undefined) body.dryRun = dryRun;
          return asLinkedText(await client.call<ExecuteData>('/execute', body), formatExecute);
        }),
        n,
      );
    },
  );


  server.registerTool(
    'list_animation_presets',
    {
      annotations: toolAnnotations('list_animation_presets'),
      description: 'List of the 12 typed v17 animation presets (id, label, default timing, keyframe steps). Presets are immutable; use the id in set_animation or in a node\'s animations property.',
      inputSchema: z.object({}).strict(),
    },
    () => guarded(async () => asText({ ok: true, data: { presets: Object.values(ANIMATION_PRESETS) } } as never)),
  );

  const AnimationTiming = z.object({
    durationMs: z.number().int().min(1).max(600000).optional(),
    delayMs: z.number().int().min(0).max(600000).optional(),
    easing: z.unknown().optional(),
    iterations: z.union([z.number().finite().min(0.01).max(1000), z.literal('infinite')]).optional(),
    direction: z.enum(['normal', 'reverse', 'alternate', 'alternate-reverse']).optional(),
    fillMode: z.enum(['none', 'forwards', 'backwards', 'both']).optional(),
    trigger: z.enum(['load', 'hover', 'inView', 'prototype', 'scroll', 'pointer']).optional(),
    posterTimeMs: z.number().finite().min(0).max(600000).optional(),
    perspective: z.number().finite().positive().optional(),
    revert: z.boolean().optional().describe('hover only: return smoothly when the cursor leaves; hovering shows the last step'),
    hoverUp: z.number().int().min(1).max(HOVER_UP_MAX).optional().describe('hover only: start from the n-th ancestor (1 = parent), e.g. an icon that moves when its card is hovered'),
    scroll: AnimationScroll.optional().describe("trigger scroll only: {source:'view'|'page', range:[from,to], smoothMs?}. view (default, [0,1]): fraction of the layer's way across the screen; page ([0,800]): px scrolled"),
    pointer: AnimationPointer.optional().describe("trigger pointer, required: {axis:'x'|'y', area?:'self'|'board', smoothMs?}. Keyframes run from the start edge to the end edge; 0.5 when the cursor is away"),
    composition: z.enum(['replace', 'add']).optional().describe('add = sum with other animations of the same property, e.g. cursor x + y'),
    origin: LayerAnimation.shape.origin.describe('pivot for rotate, scale, and skew: [x,y] in px or {pct: fraction}; default is the middle'),
  }).strict();

  server.registerTool(
    'set_keyframes',
    {
      annotations: toolAnnotations('set_keyframes'),
      description:
        'Write named keyframes: set adds or replaces definitions, null deletes; the optional rename runs before set. All or nothing. ' +
        'Definition: {steps:[{offset:0–1, props, easing?}]}; easing runs from that step to the next. ' +
        'props: opacity, translate, rotate, scale, skew, matrix, blur, brightness, contrast, saturate, grayscale, hueRotate, fill, color, strokeColor, shadows, radius, width, height, clip, letterSpacing, trim, fillPosition (units: setKeyframes in the api skill).',
      inputSchema: z.object({
        set: z.record(z.string(), z.unknown()).optional().describe('map of name → keyframes definition or null'),
        rename: z.object({ from: z.string(), to: z.string() }).strict().optional(),
      }).strict(),
    },
    ({ set, rename }) => guarded(async () => {
      const parts: string[] = [];
      if (rename) parts.push(`renameKeyframe(${JSON.stringify(rename.from)},${JSON.stringify(rename.to)});`);
      if (set) parts.push(`setKeyframes(${JSON.stringify(set)});`);
      if (!parts.length) throw new Error('send set and/or rename');
      return asText(await client.call('/execute', { code: parts.join('\n'), description: 'update animation keyframes' }));
    }),
  );

  server.registerTool(
    'set_animation',
    {
      annotations: toolAnnotations('set_animation'),
      description:
        'Replace the animations of 1–100 layers: send animations (the full list, at most 16, or null) OR presetId + timing, not both. Instance addresses work. ' +
        'Each animation: {presetId | keyframesRef, trigger?, …timing}. Triggers: load, inView, hover (revert, hoverUp), scroll (scroll), pointer (pointer), prototype.',
      inputSchema: z.object({
        nodeIds: z.array(z.string().min(1)).min(1).max(100),
        animations: z.array(z.unknown()).max(LAYER_ANIMATIONS_MAX).nullable().optional(),
        presetId: z.enum(['fade','slide-up','slide-down','slide-left','slide-right','scale','spin','float','pulse','shake','flip3d','tilt3d']).optional(),
        timing: AnimationTiming.optional(),
      }).strict(),
    },
    ({ nodeIds, animations, presetId, timing }) => guarded(async () => {
      if ((animations !== undefined) === (presetId !== undefined)) throw new Error('send exactly one: animations OR presetId');
      const value = animations !== undefined ? animations : [{ presetId, ...(timing ?? {}) }];
      const code = nodeIds.map((id) => `update(${JSON.stringify(id)}, {animations:${JSON.stringify(value)}});`).join('\n');
      return asText(await client.call('/execute', { code, description: 'set layer animations' }));
    }),
  );

  const InteractionInput = z.object({
    id: z.string().length(8),
    trigger: z.enum(['click','hover','press','afterDelay','key','tap','drag']),
    action: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('navigate'), boardId: z.string().length(8) }).strict(),
      z.object({ kind: z.literal('back') }).strict(),
      z.object({ kind: z.literal('openLink'), url: z.string().min(1) }).strict(),
      z
        .object({ kind: z.literal('setSwitch'), switchId: z.string().min(1).max(32), to: z.string().min(1).max(120).optional(), step: z.enum(['next', 'previous']).optional() })
        .strict()
        .refine((a) => (a.to === undefined) !== (a.step === undefined), 'setSwitch: give either to (a state name) or step'),
      z.object({ kind: z.literal('scrollTo'), nodeId: z.string().length(8) }).strict(),
    ]),
    transition: z.object({
      kind: z.enum(['instant','dissolve','smartAnimate','moveIn','moveOut','push','slideIn','slideOut','slide']),
      direction: z.enum(['left','right','up','down']).optional(),
      durationMs: z.number().positive().optional(),
      easing: z.unknown().optional(),
    }).strict().optional(),
    delayMs: z.number().int().min(1).max(600000).optional(),
    key: z.string().min(1).max(64).optional(),
  }).strict();

  server.registerTool(
    'set_interactions',
    {
      annotations: toolAnnotations('set_interactions'),
      description: 'Replace the list of prototype interactions on one node/board. Triggers: click/hover/press/afterDelay/key (tap/drag are old aliases). For smartAnimate, give layers consistent names across screens because matching uses the name path. ' +
        "Actions: navigate, back, openLink; on the board itself setSwitch {switchId, to: state name | step:'next'|'previous'} and scrollTo {nodeId} (switches and stateStyles are set through execute: skill states).",
      inputSchema: z.object({ id: z.string().min(1), interactions: z.array(InteractionInput).nullable() }).strict(),
    },
    ({ id, interactions }) => guarded(async () => asText(await client.call('/execute', { code: `setInteractions(${JSON.stringify(id)}, ${JSON.stringify(interactions)});`, description: 'set prototype interactions' }))),
  );

  server.registerTool(
    'get_interactions',
    {
      annotations: toolAnnotations('get_interactions'),
      description: 'Read the prototype interactions on one node/board, or every owner of interactions when id is left empty.',
      inputSchema: z.object({ id: z.string().min(1).optional() }).strict(),
    },
    ({ id }) => guarded(async () => asText(await client.call('/execute', { code: `getInteractions(${id === undefined ? '' : JSON.stringify(id)});`, description: 'read prototype interactions' }))),
  );

  server.registerTool(
    'list_flows',
    {
      annotations: toolAnnotations('list_flows'),
      description: 'Analyse the prototype graph: starting points, reachable/unreachable frames, dead ends, cycles (SCC), missing navigate targets (dangling) and switches, states or layers an action names that are not on the board (missingTargets). Use it to check the flow after set_interactions.',
      inputSchema: z.object({}).strict(),
    },
    () => guarded(async () => asText(await client.call('/execute', { code: 'listFlows();', description: 'analyze prototype flows' }))),
  );

  server.registerTool(
    'screenshot',
    {
      annotations: toolAnnotations('screenshot'),
      description:
        'Render a board of the active document to PNG (default scale 1). Without arguments → the first board on the first page. ' +
        'nodeId → capture only one node (at the size of its bounds). Send boardId OR nodeId, not both (SCHEMA_INVALID). ' +
        'scale 2 → a 2× pixel PNG to zoom into the densest area (review skill); any other scale → SCHEMA_INVALID.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('board ID from execute created[] or list_boards'),
        nodeId: z.string().optional().describe('ID of a node to capture on its own (not together with boardId)'),
        scale: z.number().int().optional().describe('1 (default) or 2 (review zoom: 2× pixels)'),
        time: z.number().finite().min(0).max(600000).optional().describe('animation seek in ms; without a value = the default poster at the end of the animation'),
      }).strict(),
    },
    ({ boardId, nodeId, scale, time }) =>
      guarded(async () => {
        const body: Record<string, unknown> = {};
        if (boardId !== undefined) body.boardId = boardId;
        if (nodeId !== undefined) body.nodeId = nodeId;
        if (scale !== undefined) body.scale = scale;
        if (time !== undefined) body.time = time;
        if (time !== undefined) body.time = time;
        const r = await client.call<{ boardId: string; nodeId?: string; width: number; height: number; mimeType: string; png: string }>('/screenshot', body);
        return asResult(r, ({ png, ...meta }) => [
          { type: 'image', data: png, mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify(meta) },
        ]);
      }),
  );

  server.registerTool(
    'icon_search',
    {
      annotations: toolAnnotations('icon_search'),
      description: ICON_SEARCH_DESCRIPTION,
      inputSchema: z.object({
        query: z.string().describe('keywords, e.g. "dumbbell", "arrow right", "github"'),
        lib: z.enum(['lucide', 'simple-icons', 'custom']).optional().describe('limit the library: lucide (UI icons), simple-icons (brand logos), or custom (icons of the active document; query "*" = all)'),
        limit: z.number().int().optional().describe('number of results 1–50 (default 10)'),
      }).strict(),
    },
    ({ query, lib, limit }) =>
      guarded(async () => {
        const body: Record<string, unknown> = { query };
        if (lib !== undefined) body.lib = lib;
        if (limit !== undefined) body.limit = limit;
        return asText(await client.call('/icons/search', body));
      }),
  );

  server.registerTool(
    'add_icons',
    {
      annotations: toolAnnotations('add_icons'),
      description: ADD_ICONS_DESCRIPTION,
      inputSchema: z.object({
        icons: z
          .array(
            z.object({
              name: z.string().optional().describe('icon name: lowercase letters/digits/hyphens, e.g. "coffee-logo"; empty → from the SVG title'),
              svg: z.string().describe('the whole SVG file content, starting at <svg …>'),
            }).strict(),
          )
          .describe('1–50 icons'),
        replace: z.boolean().optional().describe('true → an icon with the same name gets the new drawing, and every layer that uses it changes too'),
        description: z.string().optional().describe('summary for history'),
      }).strict(),
    },
    ({ icons, replace, description }) =>
      guarded(async () => asText(await client.call('/viewer/icons/add', { icons, ...(replace !== undefined ? { replace } : {}), ...(description !== undefined ? { description } : {}) }))),
  );

  server.registerTool(
    'photo_search',
    {
      annotations: toolAnnotations('photo_search'),
      description: PHOTO_SEARCH_DESCRIPTION,
      inputSchema: z.object({
        query: z.string().describe('photo keywords, e.g. "hotel room"'),
        orientation: z.enum(['landscape', 'portrait', 'square']).optional().describe('photo orientation'),
        limit: z.number().int().optional().describe('number of results 1–12 (default 6)'),
      }).strict(),
    },
    ({ query, orientation, limit }) =>
      guarded(async () => {
        const body: Record<string, unknown> = { query };
        if (orientation !== undefined) body.orientation = orientation;
        if (limit !== undefined) body.limit = limit;
        type Thumb = { ref: string; mimeType: string; data: string };
        const r = await client.call<{ thumbnails?: Thumb[] } & Record<string, unknown>>('/photos/search', body);
        return asResult(r, ({ thumbnails = [], ...rest }) => {
          const shown = thumbnails.slice(0, PHOTO_THUMBNAILS_MAX);
          return [
            { type: 'text', text: JSON.stringify({ ...rest, previews: shown.map((t) => t.ref) }) },
            ...shown.map((t) => ({ type: 'image' as const, data: t.data, mimeType: t.mimeType })),
          ];
        });
      }),
  );

  server.registerTool(
    'import_image',
    {
      annotations: toolAnnotations('import_image'),
      description: IMPORT_IMAGE_DESCRIPTION,
      inputSchema: z.object({
        path: z.string().optional().describe('path of a local image file on the daemon machine (PNG/JPEG/WebP/GIF, ≤12 MB)'),
        dataBase64: z.string().optional().describe('image bytes as base64 (instead of path; send exactly one)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        const r = await client.call<{ assetId: string; mime: string; bytes: number; width?: number; height?: number }>('/photos/import', body);
        return asText(r, formatImportImage);
      }),
  );

  server.registerTool(
    'get_selection',
    {
      annotations: toolAnnotations('get_selection'),
      description: GET_SELECTION_DESCRIPTION,
      inputSchema: z.object({ slug: z.string().optional().describe('document slug; leave empty for the session\'s active document (or the document with the last selection)') }).strict(),
    },
    ({ slug }) => guarded(async () => asText(await client.call('/viewer/selection', slug !== undefined ? { slug } : {}))),
  );

  server.registerTool(
    'set_selection',
    {
      annotations: toolAnnotations('set_selection'),
      description: SET_SELECTION_DESCRIPTION,
      inputSchema: z.object({
        addresses: z.array(z.string()).describe('node addresses (8-character IDs or composite id/id; 0–500; [] = clear the selection)'),
        slug: z.string().optional().describe('document slug (empty = the session\'s active document)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body: Record<string, unknown> = { addresses: args.addresses };
        if (args.slug !== undefined) body.slug = args.slug;
        return asText(await client.call('/viewer/selection/set', body));
      }),
  );

  server.registerTool(
    'visual_diff',
    {
      annotations: toolAnnotations('visual_diff'),
      description: VISUAL_DIFF_DESCRIPTION,
      inputSchema: z.object({
        boardId: z.string().optional().describe('board ID; leave empty for the first board'),
        nodeId: z.string().optional().describe('node ID: compare only the bounds of this node (not together with boardId)'),
        fromRev: z.number().int().optional().describe('the "before" rev; leave empty for the rev before the last write of this session'),
        toRev: z.number().int().optional().describe('the "after" rev (default the current rev)'),
        since: z.enum(['last', 'session']).optional().describe("without fromRev: 'last' (default) = before the session's last write, 'session' = before the session's first write"),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        const r = await client.call<{ png: string } & Record<string, unknown>>('/viewer/visual-diff', body);
        return asResult(r, ({ png, ...meta }) => [
          { type: 'image', data: png, mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify(meta) },
        ]);
      }),
  );

  server.registerTool(
    'layout_check',
    {
      annotations: toolAnnotations('layout_check'),
      description: LAYOUT_CHECK_DESCRIPTION,
      inputSchema: z.object({ boardId: z.string().optional().describe('board ID; leave empty for all boards of the active document') }).strict(),
    },
    ({ boardId }) =>
      guarded(async () => {
        return asText(await client.call<LayoutCheckData>('/layout-check', boardId ? { boardId } : {}), formatLayoutCheck);
      }),
  );

  // spec-check-autofix: fix_check (description, format and registration are in fix-check.ts).
  registerFixCheckTool(server, client);

  return server;
}
