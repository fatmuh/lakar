// Server MCP Lakar: tool → HTTP lakard. Daftar lengkap dipaku di tests (daftar tool + anotasi read/write).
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

/** Hasil tool dari respons daemon: error AD-11 → teks error terformat; sukses → `content(data)`. */
function asResult<T>(r: ApiResult<T>, content: (data: T) => CallToolResult['content']): CallToolResult {
  if (!r.ok) return errorResult(formatError(r.error));
  return { content: content(r.data) };
}

/** Seperti `asResult` dengan satu blok teks `format(data)` (default JSON). */
function asText<T>(r: ApiResult<T>, format: (data: T) => string = JSON.stringify): CallToolResult {
  return asResult(r, (data) => [{ type: 'text', text: format(data) }]);
}

/** Awalan baris link viewer di hasil tool tulis (AD-C6). */
export const OPEN_IN_LAKAR_PREFIX = 'Open in Lakar: ';

/**
 * Baris `Open in Lakar: <url>` untuk data respons tulis daemon: slug dari `target.slug` (dokumen yang benar-benar
 * diubah) lalu `slug`. Tanpa origin publik (lakard lokal, `--file`), tanpa slug, atau dryRun → undefined (output tidak berubah).
 */
export function openInLakarLine(origin: string | undefined, data: unknown): string | undefined {
  if (!origin || typeof data !== 'object' || data === null) return undefined;
  const d = data as { slug?: unknown; dryRun?: unknown; target?: { slug?: unknown } };
  // Pratinjau execute dryRun tidak mengubah apa pun: tanpa link supaya agen tidak menyiratkan ada perubahan.
  if (d.dryRun === true) return undefined;
  const slug = typeof d.target?.slug === 'string' ? d.target.slug : typeof d.slug === 'string' ? d.slug : undefined;
  return slug ? `${OPEN_IN_LAKAR_PREFIX}${viewerDocUrl(origin, slug)}` : undefined;
}

/** Batas baris temuan di output MCP. */
export const EXECUTE_FINDING_LINES = 20;
export const LAYOUT_CHECK_FINDING_LINES = 60;

/** Baris temuan (format ringkas) dengan batas `max` + baris sisa. */
export function findingLines(findings: readonly Finding[], max: number): string[] {
  const lines = findings.slice(0, max).map(findingLine);
  if (findings.length > max) lines.push(`… ${findings.length - max} temuan lagi (layout_check untuk daftar penuh)`);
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

/** Maks entri per daftar changes di output execute (sisanya satu baris "… N lagi"). */
const EXECUTE_CHANGE_LINES = 10;

const refText = (r: ChangeRef): string => `${r.type}${r.name ? ` ${r.name}` : ''} (${r.id})${r.props?.length ? `: ${r.props.join(', ')}` : ''}`;
const changeLines = (sign: string, items: readonly ChangeRef[] | undefined): string[] => {
  if (!items?.length) return [];
  const lines = items.slice(0, EXECUTE_CHANGE_LINES).map((r) => `  ${sign} ${refText(r)}`);
  if (items.length > EXECUTE_CHANGE_LINES) lines.push(`  … ${items.length - EXECUTE_CHANGE_LINES} lagi`);
  return lines;
};

/** Output execute: field lain sebagai JSON, lalu ringkasan changes (dry-run) + ringkasan check + baris temuan (maks 20). */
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
  if (check) lines.push(check.boards.length ? `check board ${check.boards.join(', ')}: ${summaryText(check.summary)}` : 'check: tidak ada board tersentuh', ...findingLines(check.findings, EXECUTE_FINDING_LINES));
  return lines.join('\n');
}

/**
 * Mulai ke-N ini, baris jumlah execute membawa pengingat batas skill (pada error juga). Semua jenis layar dibangun
 * kerangka dulu lalu satu blok per execute (spec-fast-first-paint), jadi pengingat dua tingkat: mobile/app
 * (±5–7 blok + perbaikan) dulu, landing mulai `EXECUTE_LANDING_REMINDER_FROM`.
 */
export const EXECUTE_REMINDER_FROM = 11;
/**
 * Mulai ke-N ini pengingat juga berlaku untuk landing: navbar + 2 blok hero + ±6 seksi × 2–3 blok (header,
 * baris kartu) + footer + penutup ≈ 20–25 execute kecil.
 */
export const EXECUTE_LANDING_REMINDER_FROM = 26;

/** Baris jumlah execute sesi MCP ini (pengingat saja; pemanggilan tidak pernah diblokir). */
export function executeCountLine(n: number): string {
  const head = `execute ke-${n} di sesi ini`;
  if (n < EXECUTE_REMINDER_FROM) return head;
  if (n < EXECUTE_LANDING_REMINDER_FROM) {
    return `${head} · satu layar mobile/app biasanya selesai ≤ 10 execute termasuk perbaikan: bila semua blok terisi, lanjut review/export; landing atau layar berikutnya: lanjut satu blok per execute`;
  }
  return `${head} · melewati jumlah wajar satu layar (mobile/app 10, landing 25) — hentikan perbaikan kecil, lanjut review/export`;
}

/** Tambahkan baris jumlah execute ke hasil tool: selalu pada sukses, pada error hanya mulai `EXECUTE_REMINDER_FROM`. */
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

/** Output layout_check: satu baris ringkasan lalu baris temuan (maks 60). */
export function formatLayoutCheck(data: LayoutCheckData): string {
  const ids = data.boards.map((b) => b.id).join(', ');
  const head = `layout_check rev ${data.rev}, ${data.boards.length} board${ids ? ` (${ids})` : ''}: ${summaryText(data.summary)}`;
  return [head, ...findingLines(data.findings, LAYOUT_CHECK_FINDING_LINES)].join('\n');
}

/** Bentuk `GET /status` lakard yang dipakai formatter. */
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
  /** Mode `lakar --file` / `--server`: nama transport + detailnya (file: berkas/slug/rev; server: url/room/peer). */
  transport?: string;
  file?: string;
  slug?: string;
  rev?: number;
  /** Mode `lakar --server`: URL `@lakar/sync`, capability token room, status koneksi WS, jumlah peer. */
  server?: string;
  room?: string;
  connected?: boolean;
  peers?: number;
  hint?: string;
  /** Workspace cloud (AD-C6): origin publik dasar link viewer. */
  publicOrigin?: string;
};

const uptime = (sec: number) => (sec < 60 ? `${sec}d` : sec < 3600 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 3600)}j ${Math.floor((sec % 3600) / 60)}m`);

/** Teks ringkas tool `status` (beberapa baris). */
export function formatStatus(st: StatusData): string {
  const match = st.version === SERVER_VERSION && st.schemaVersion === SCHEMA_VERSION;
  const head =
    `lakard ${st.version ?? '?'} (schema ${st.schemaVersion ?? '?'}, node ${st.node ?? '?'}, pid ${st.pid ?? '?'}, uptime ${uptime(st.uptimeSec ?? 0)}) · ` +
    `mcp ${SERVER_VERSION}: ${match ? 'cocok' : `TIDAK cocok (VERSION_MISMATCH; ${VERSION_HINT})`}`;
  const p = st.pool;
  const pool = p
    ? `pool: ${p.size} halaman · ${p.ready} siap · ${p.busy} sibuk · ${p.waiting} antre · dibuat ulang ${p.recreated}× · chromium ${p.browserVersion ?? '-'}` +
      (p.lastError ? `\npool error terakhir: ${p.lastError}` : '')
    : 'pool: -';
  const fonts = st.fonts ? `font: ${st.fonts.families.length} keluarga, hilang: ${st.fonts.missing.length ? st.fonts.missing.join(', ') : '-'}` : 'font: -';
  const icons = st.icons ? `ikon: ${Object.entries(st.icons).map(([lib, v]) => `${lib} ${v}`).join(', ')}` : 'ikon: -';
  const photos = st.photos ? `foto: ${st.photos.provider} (file key ${st.photos.keyFile}), terimpor ${st.photos.imported}` : 'foto: -';
  const ss = st.sessions;
  const sessions = ss
    ? `sesi: ${ss.count}${ss.active.length ? ` (${ss.active.map((a) => `${a.id} ${a.activeSlug ?? '-'}, ${a.executes} execute`).join('; ')})` : ''}`
    : 'sesi: -';
  const fileLine = st.transport === 'file' ? `lakar file: ${st.slug ?? '?'} (rev ${st.rev ?? '?'})${st.file ? ` · ${st.file}` : ''}` : undefined;
  const serverLine =
    st.transport === 'server'
      ? `lakar server: ${st.server ?? '?'} room ${st.room ?? '?'} · koneksi ${st.connected === true ? 'hidup' : 'putus/menyambung ulang'} · rev ${st.rev ?? '?'} · ${st.peers ?? 0} peer`
      : undefined;
  return [head, ...(fileLine ? [fileLine] : []), ...(serverLine ? [serverLine] : []), pool, fonts, icons, photos, sessions, ...(st.hint ? [`hint: ${st.hint}`] : [])].join('\n');
}

/** Teks ringkas tool `list_fonts`: satu baris per keluarga berisi weight/style yang valid. */
export function formatFonts(st: StatusData): string {
  const f = st.fonts;
  if (!f) return 'font: -';
  const rows = f.entries?.length ? f.entries.map((e) => `${e.family} — weight ${e.weights.join('/')} · style ${e.styles.join('/')}`) : f.families.map((n) => n);
  return [...rows, `paket hilang: ${f.missing.length ? f.missing.join(', ') : '-'}`].join('\n');
}

/** Deskripsi tool `list_fonts`. */
export const LIST_FONTS_DESCRIPTION =
  'Font terpasang di lakard: satu baris per keluarga — "<family> — weight w/w/w · style s/s". ' +
  'Hanya nama di sini yang valid untuk `family` pada node text (atau nilai token fontFamily); nama lain → FONT_MISSING saat check/screenshot. ' +
  'Baris "paket hilang" = paket font yang gagal dimuat daemon. Pakai sebelum memilih tipografi.';

/** Deskripsi tool `status`. */
export const STATUS_DESCRIPTION =
  'Status lakard: versi daemon dan mcp (cocok/tidak), pool render (halaman siap/sibuk/antre, dibuat ulang), font hilang, versi ikon, ' +
  'penyedia foto stok (unsplash/wikimedia/openverse, status file key Unsplash, jumlah foto terimpor), sesi aktif. ' +
  'Tetap bekerja walau versi tidak cocok. Daemon mati → error berisi cara menjalankan service (systemctl --user start lakard).';

/** Deskripsi tool `read_skill`. */
export const READ_SKILL_DESCRIPTION =
  'Baca panduan skill Lakar (Markdown). Layar baru: create_board dulu, baru skill. Baca design-process sekali per sesi sebelum pekerjaan desain pertama (brief, langkah kecil, review berjalan, perbaiki di tempat) + ' +
  'core (alur kerja, prelude helper, token, konvensi) + delapan skill domain ' +
  '(layout, typography, color, accessibility, ui, interface, writing, review) + skill jenis layar (landing, mobile, atau webapp; ' +
  'aplikasi desktop/dashboard → webapp; berisi contoh teruji) di giliran yang sama (11 panggilan paralel); icons bila ragu nama ikon; api hanya untuk referensi lengkap; ' +
  'selection bila permintaan merujuk node yang dipilih pengguna di viewer (varian responsif, cek konsistensi); ' +
  'opsional: break-ui bila diminta uji data terburuk/edge case, variants bila diminta beberapa variasi/alternatif beda arah, ' +
  'export-code bila diminta mengimplementasikan desain sebagai kode/proyek (design → code, Next.js/React) atau mengekspor token, ' +
  'motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site. ' +
  'Tanpa name → daftar {skills:[{name, available}]}; dengan name → isi skill. ' +
  'Nama: core, design-process, landing, mobile, webapp, layout, typography, color, accessibility, ui, interface, writing, review, icons, api, selection, break-ui, variants, export-code, motion. ' +
  'Nama lain atau skill yang belum tersedia → NOT_FOUND dengan daftar yang tersedia (polish sudah dipecah ke delapan skill domain).';

/** Instruksi server MCP (dikirim saat initialize): urutan kerja singkat. */
export const SERVER_INSTRUCTIONS =
  'Lakar: canvas desain lewat kode. Prompt singkat (mis. "buatkan landing page menggunakan lakar") cukup: jalankan alur lengkap ini tanpa bertanya. ' +
  'Layar baru apa pun (landing, dashboard, aplikasi desktop/tablet/HP, slide, poster; ukuran bebas lewat width/height): panggilan tool PERTAMA = create_board {kind, name, sections} dari permintaan pengguna, satu panggilan per layar (membuka dokumen sendiri, kerangka langsung terlihat), sebelum skill dan rencana. ' +
  'Di giliran yang sama, sesudahnya, paralel: read_skill design-process (sekali per sesi) + core + layout + typography + color + accessibility + ui + interface + writing + review ' +
  '+ landing/mobile/webapp; aplikasi desktop/dashboard → webapp. ' +
  'Mengubah desain yang ada: tanpa create_board; open_doc {} tanpa slug (dokumen yang terbuka di aplikasi Lakar) + get_selection, lalu ubah hanya yang diminta; ' +
  'open_doc {slug} (atau slug di create_board) hanya bila pengguna meminta file tertentu atau file baru. ' +
  'Lalu brief desain pendek dan langsung execute blok pertama di giliran yang sama (photo_search bila perlu foto: sesudah execute itu, di giliran yang sama, maks 2 panggilan per layar; gagal → ikon/bidang warna, jangan diulang); rincian blok berikutnya dipikirkan saat gilirannya, bukan di depan. ' +
  'Satu blok kecil per execute dari atas (navbar/header, teks hero, visual hero, header seksi, satu baris kartu, satu daftar) yang mengisi placeholder di tempat lewat Build(keep.s.<key>), ' +
  "untuk semua jenis dan ukuran layar (board landing dan mobile height:'hug' mengikuti isi, jangan isi atau naikkan tingginya; [WIP] sampai execute penutup); " +
  'helper prelude skill core sudah bawaan di setiap execute: jangan ditulis ulang, palet arketipe sekali per dokumen lewat Palette(c, font); ' +
  'baca check di respons execute; fix aman temuan check: fix_check (satu rev, saran dinilai sendiri); perbaiki sisanya dengan editId/edits atau update; ' +
  'akhiri dengan satu screenshot board + satu screenshot zoom (nodeId, scale 2) area terpadat (skill review), satu execute perbaikan, ' +
  'visual_diff untuk memastikan hanya area yang dimaksud berubah, lalu export PNG. ' +
  'Langkah sendiri yang salah (execute/paste/fix_check): undo {steps?} (redo mengulang); ditolak bila ada edit lain sesudahnya, maka perbaiki maju lewat execute. ' +
  'Optional: read_skill break-ui when asked to test worst-case data/edge cases; variants when asked for several variations/alternatives; ' +
  'export-code when asked to implement the design as code/a project (design → code) or to export tokens; ' +
  'motion when the user wants animation, hover, scroll or pointer effects, or a playable copy of a site. ' +
  'Bila hasil tool memuat baris "Open in Lakar: <url>" (workspace cloud), bagikan link itu ke pengguna setelah perubahan.';

/** Deskripsi tool `list_boards`. */
export const LIST_BOARDS_DESCRIPTION =
  'Daftar board dokumen aktif: {docId, slug, rev, boards:[{id, name, page, screen, x, y, width, height, heightMode?, expectedSize?, wip, childCount}]}. ' +
  "heightMode 'hug' = board height:'hug': height = tinggi terukur render terakhir. " +
  "wip = nama diawali '[WIP] '. Pakai id untuk screenshot, inspect, export, layout_check.";

/** Deskripsi tool `inspect`. */
export const INSPECT_DESCRIPTION =
  'Lihat satu board/node dokumen aktif: {docId, rev, boardId, node}. node = properti tersimpan (token apa adanya, mis. {$token:...}) ' +
  '+ bounds [x,y,w,h] hasil render (dibulatkan, relatif board) + commentCount (thread komentar terbuka, bila ada) + children bersarang sampai depth (default 2, 0–6; lebih dalam → childCount). ' +
  'Bila JSON > 32 KB depth diturunkan sampai muat dan truncated:true. ID tidak ada → NOT_FOUND; dokumen yang tidak bisa dirender → error yang sama dengan screenshot.';

/** Deskripsi tool `export`. */
export const EXPORT_DESCRIPTION =
  'Ekspor board/node dokumen aktif ke file PNG atau video di disk daemon: <dataDir>/exports/<slug>/<id>-r<rev>@<scale>x.<png|mp4|webm>. ' +
  'id = board atau node (default board pertama); scale 1 atau 2 (default 1; 2 = render asli 2× piksel). ' +
  "Default tetap PNG. type:'video' + format mp4/webm membuat video frame-stepped deterministik dari animasi: durasi default 10 detik (1–150), fps default 30 (1–60); mp4 = H.264 opaque, webm = VP9 alpha. " +
  'Dokumen tanpa animasi menghasilkan video statis. Mengembalikan {path, id, name, rev, scale, width, height, bytes} plus metadata video bila diminta. Gagal menulis/encode → EXPORT_FAILED.';

/** Deskripsi tool `export_code` (epic kode story 5). */
export const EXPORT_CODE_DESCRIPTION =
  'Ekspor board/node dokumen aktif menjadi kode React (generator yang sama dengan dialog Export code di viewer; berkas identik). ' +
  "target 'react-tailwind' (default: <Nama>.tsx, components/*.tsx, tokens.css, theme.css Tailwind v4) atau 'react-css' (+ *.module.css), atau 'dtcg' (seluruh token dokumen → satu tokens.json W3C DTCG; tanpa id), " +
  "atau 'flutter' (aplikasi Flutter stable 3.50+: <nama>.dart StatelessWidget, lakar_tokens.dart LakarTokens per mode + InheritedWidget LakarTheme, lakar_support.dart bila perlu; master → components/<nama>.dart StatelessWidget berparameter, instance setara → pemakaiannya; path/ikon lewat flutter_svg). " +
  'Token menjadi var(--nama) dan master komponen menjadi components/<Nama>.tsx dengan props bertipe; instance menjadi pemakaiannya. ' +
  'components:false = semua di-inline; tokens:false = tanpa tokens.css; typescript:false = .jsx tanpa tipe. ' +
  'Animations become CSS; motion that follows the cursor or smooths scrolling adds a small lakar-motion.ts that the main component starts. ' +
  "Target 'flutter' juga menulis bundel di disk berisi font registry yang dipakai (TTF subset latin) dan gambar yang dirujuk; respons menambah bundle {dir, fonts:[{family, weight, style, path}], assets:[{id, path}], pubspec}: salin <dir>/fonts dan <dir>/assets ke akar proyek Flutter dan gabungkan potongan pubspec. " +
  "When the design uses fonts of its own, the React targets add fonts.css and bundle {dir, fonts:[{family, weight, style, path}]}: copy <dir>/fonts next to fonts.css and import fonts.css once. A font-license warning means the user should check that they may use that font. " +
  'id prototype kode (read_prototype) → satu komponen <Nama>.tsx siap pakai: markup JSX, CSS yang dibatasi ke komponen, dan skrip yang dibersihkan saat komponen dilepas; opsi lain diabaikan. Pakai ini untuk memasang prototype yang sudah disetujui ke proyek React. ' +
  'Mengembalikan blok JSON {docId, slug, rev, id, name, target, files:[{path, bytes}], warnings, bundle?} lalu satu blok teks per berkas.';

/** Teks `export_code`: ringkasan JSON (tanpa isi berkas) lalu satu blok per berkas `----- path -----`. */
export type ExportCodeData = { files: { path: string; contents: string; bytes: number }[] } & Record<string, unknown>;
export function formatExportCode(data: ExportCodeData): CallToolResult['content'] {
  const { files, ...rest } = data;
  const head = { ...rest, files: files.map((f) => ({ path: f.path, bytes: f.bytes })) };
  return [{ type: 'text', text: JSON.stringify(head) }, ...files.map((f) => ({ type: 'text' as const, text: `----- ${f.path} -----\n${f.contents}` }))];
}

/** Deskripsi tool `export_svg`. */
export const EXPORT_SVG_DESCRIPTION =
  'Ekspor board/node dokumen aktif menjadi dokumen SVG vektor mandiri (emitter yang sama dengan Export file di viewer). ' +
  'id = board atau node (default board pertama); yang bisa diekspor utuh: path, frame, board — alamat komposit isi instance (<instanceId>/<idNodeMaster>) dikenali. ' +
  'Fill/stroke solid, stroke inside/center/outside, radius, opacity, dan transformasi vektor dipetakan; yang tidak punya padanan SVG ' +
  '(gradien non-solid, efek bayangan/blur, teks, ikon katalog) dilaporkan di dropped sebagai "<nodeId>.<prop>" — pakai export/screenshot untuk hasil piksel penuh. ' +
  'Mengembalikan blok JSON {docId, slug, rev, id, name, type, bytes, dropped} lalu satu blok markup <svg>…</svg>.';

/** Teks `export_svg`: ringkasan JSON (tanpa markup) lalu satu blok SVG. */
export type ExportSvgResult = { svg: string } & Record<string, unknown>;
export function formatExportSvg(data: ExportSvgResult): CallToolResult['content'] {
  const { svg, ...rest } = data;
  return [{ type: 'text', text: JSON.stringify(rest) }, { type: 'text', text: svg }];
}

/** Deskripsi tool `paste` (epic paste-vektor story 3–4, AD-15). */
export const PASTE_DESCRIPTION =
  'Tempel SVG, HTML, atau clipboard tool desain ke board/frame dokumen aktif sebagai layer yang bisa diedit (importer yang sama dengan Ctrl+V di viewer; hasil identik). ' +
  'content = dokumen SVG utuh berakar <svg> (kind "svg", default); potongan HTML (kind "html"); HTML envelope clipboard Figma atau base64 buffer fig-kiwi (kind "figma" — mencakup OpenPencil dan tool kompatibel); JSON pohon node .pen (kind "pen"); atau envelope clipboard internal {"$lakar":1,"nodes":[…]} (kind "lakar" — format yang ditulis Ctrl+C viewer); atau envelope raster {"images":[{"name?,type?,dataBase64}]} (kind "image" — PNG/JPEG/WebP/GIF, total maks 20 MB; banyak image menjadi banyak layer dalam satu rev); parentId = ID board/frame tujuan, atau ID halaman untuk menaruh konten sebagai board top-level baru; x/y opsional (default: tengah parent; parent auto layout → ditambahkan di akhir tanpa x/y; di halaman = koordinat halaman, default kanan board terakhir atau 0,0 di halaman kosong); ' +
  'name opsional (nama layer akar); description opsional (label riwayat, default "Paste SVG"/"Paste HTML"); width opsional (lebar viewport HTML, default lebar tujuan). ' +
  'HTML dirender di Chromium terisolasi (JavaScript mati, jaringan diblokir; gambar hanya data URI): flex/grid → auto layout, teks → text, <img> data → rect gambar, <svg> → path, tag semantik (nav, h1, p, button, …) → tag; ' +
  'computed style dipetakan ke properti Lakar; HTML/CSS mentah tidak disimpan. Report HTML: {kind:"html", layers, autoLayout, texts, images, vectors, dropped:[{kind: element|attribute|request|property|value|font|layout, name, count}]}. ' +
  'Satu bentuk → node path; beberapa bentuk → frame berisi path (path, rect, circle, ellipse, line, polyline, polygon; <g> diratakan, transform dipanggang ke d). ' +
  'fill/stroke solid, stroke-width, fill-rule, stroke-linecap/linejoin/miterlimit/dasharray/dashoffset, fill/stroke-opacity, paint-order, shape-rendering, opacity dipetakan ke properti path; ' +
  'yang lain (filter, mask, clip-path, gradien url(), <text>, <image>, <use>, <style>, <script>, …) dibuang dan dilaporkan. Satu paste = satu rev. ' +
  'Mengembalikan {docId, slug, rev, created, nodeId, boards, report:{kind, paths, kept:[atribut], dropped:[{kind: element|attribute|value, name, count}]}}. ' +
  'SVG rusak/tanpa bentuk, HTML tanpa isi terlihat, atau parent bukan board/frame → SCHEMA_INVALID; ID tidak ada → NOT_FOUND; belum open_doc → NO_ACTIVE_DOC; daemon tanpa Chromium (HTML) → RENDER_FAILED.';


/** Deskripsi tool `write_html` (spec-write-html). */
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

/** Deskripsi tool `write_prototype` (spec-code-prototype). */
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
  'With motion the report adds motion: {exact, approximated, skipped: [{name, reason, count}]} and live: [{nodeId, kind: "canvas"|"webgl"|"video", x, y, width, height}] = drawings that are still pictures here, relative to the board. ' +
  'Returns {docId, slug, rev, created, nodeId, boardId, boards, report: {kind: "html", …} as for paste, page: {url, finalUrl, title?}, target}. report.fonts lists the fonts added; license "check" means the user must make sure they may use it. ' +
  'Above 1000 layers, created holds only the first 200, with createdTotal. One import = one revision (undo takes it back, fonts included). Bad URL, not http(s), non-public address or not an HTML page → SCHEMA_INVALID; ' +
  'timeout, network trouble or HTTP 5xx/429 → EXEC_ERROR (retryable); no document opened with open_doc → NO_ACTIVE_DOC; daemon without Chromium → RENDER_FAILED.';

/** Deskripsi tool `layout_check` (aturan gerbang G0). */
export const LAYOUT_CHECK_DESCRIPTION =
  'Check gerbang G0 pada board dokumen aktif (tanpa boardId = semua board). Board dirender lalu diperiksa: ' +
  'LC-01a emoji di teks; LC-01b glyph Unicode sebagai ikon (★☆✓✔✗→←↑↓↗↘▶◀• di awal teks; pakai node icon); ' +
  "LC-02a node terpotong clip board/frame (pengecualian: isi frame 'Crop / …' maks 2 per board, sumbu vertikal frame 'Scroll / …', node berotasi); " +
  'LC-05 teks lebih kecil dari 12px; ' +
  "LC-20 konten tertutup zona bawah (bar 'Overlay / …' atau frame/rect absolut ber-fill yang menempel bawah atau mengambang, termasuk kapsul ber-fill di dalam pembungkus absolut transparan, ditumpuk): " +
  'konten terakhir posisi akhir scroll berakhir ≤ y zona − 8, tidak ada kartu/teks/gambar terpotong di tepi atas zona, ' +
  'tidak ada judul seksi yang isinya tertutup zona, dan tidak ada konten terlihat terpotong di celah di bawah bar mengambang atau mengintip di celah antar-bar bertumpuk; ' +
  "LC-02b teks (ink terukur) meluap dari isi induk dan menabrak tepi/saudara (< 4px); " +
  'LC-02c non-teks (frame, rect, ikon, gambar) anak flow meluap dari isi induk ke padding/tepi wadah ber-cat terdekat dengan sisa < min(8, padding/2) atau tumpah keluar; ' +
  'LC-31 kartu ber-cat berisi teks terpotong atau rata di tepi bawah seksi/board (mockup di Crop, kartu tanpa ruang bawah), dan baris terakhir daftar/tabel rata di tepi bawah kartunya tanpa ruang bawah padahal ada ruang atas; ' +
  "LC-11 saudara tumpang tindih sebagian (kecuali 'Overlay / …', 'Crop / …', gap negatif); " +
  `LC-04 kontras teks setelah komposit < ${CONTRAST_MIN.text}:1 (teks ≥ ${LARGE_TEXT.size} atau ≥ ${LARGE_TEXT.boldSize} berat ≥ ${LARGE_TEXT.boldWeight}: < ${CONTRAST_MIN.large}:1; layer 'Placeholder' selalu ${CONTRAST_MIN.placeholder}:1; di atas gradien/opacity/blend = warning, di atas foto/noise/mesh dilewati), ` +
  `batas kontrol ${CONTROL_PREFIXES.map((p) => `'${p} …'`).join('/')} (stroke/fill, atau keturunan bercat) < ${CONTRAST_MIN.nonText}:1 terhadap latar, ` +
  `ikon tanpa label teks (di komponen tanpa teks, atau deretan ikon seperti bintang rating tanpa nilai) < ${CONTRAST_MIN.nonText}:1, ` +
  `dan warning scrim: teks di atas foto/gradien multi-hue/efek blur tanpa fill solid opacity ≥ ${String(SCRIM_MIN_ALPHA).replace('.', ',')} di antaranya; ` +
  'LC-12 (warning) ukuran board (mobile 390×844, app 1440×900 atau 1440×1024, landing lebar 1440, atau expectedSize), tinggi pas board mobile panjang dan board landing tanpa [WIP] (ruang kosong di bawah isi > 8 px → update tinggi; board height hug tidak dinilai), dan tabrakan antarboard (pakai place). ' +
  'Warning polesan: LC-18 kartu bersarang, LC-23 celah teks ↔ badge/tombol/ikon < 8, LC-24 proporsi badge di baris, LC-25 radius tidak konsentris, ' +
  'LC-26 ruang di atas judul ≤ bawah, LC-27 > 6 ukuran huruf, LC-28 baris > 80 karakter, LC-29 bobot < 400 di < 18px, LC-30 tanda baca (... dan tanda hubung rentang), ' +
  "LC-34 saudara konten tumpang tindih tanpa sengaja di luar LC-11 (ikon/gambar absolut menimpa teks atau grup; lencana kecil, bentuk dekoratif, 'Overlay / …', 'Crop / …' dan 'Chart / …' dikecualikan; detail memuat irisan [x,y,w,h]), " +
  "LC-35 teks keluar > 1px dari frame induk tanpa clip (detail: sisi, px, bounds teks dan frame; saran Wrap text width:'fill' + wrap:'wrap'). " +
  `Warning tipografi/spacing (token DESIGN.md): LC-03 teks wrap 'fixed' ≥ 2 baris atau teks melewati kotaknya, LC-06 paragraf (≥ 2 baris, ≥ 6 kata) < ${PARAGRAPH_MIN.landing}px di landing/mobile, < ${PARAGRAPH_MIN.app}px di app, < ${PARAGRAPH_MIN_IN_CARD}px di kartu ber-cat, ` +
  `LC-07 gap/padding di luar ${[...SPACING_VALUES].sort((a, b) => a - b).join('/')} (padding bawah ${HOME_INDICATOR_INSET} sah) dan tinggi komponen di luar token atau ${COMPONENT_SIZES.join('/')}, ` +
  `LC-08 ukuran di luar skala tipe atau line-height tak cocok token (KPI / Value ${KPI_SIZES.join('/')} dengan line-height × ${KPI_LINE_HEIGHT_RATIO} atau token, 'Display / …' ${DISPLAY_SIZES.join('/')}; < 12px = LC-05), LC-09 > 2 keluarga font (mono tidak dihitung), LC-10 target sentuh < ${TOUCH_MIN}×${TOUCH_MIN} di board mobile. ` +
  `Warning konten/seksi: LC-17 struktur seksi mirip (pasangan 'Section / …', atau anak tumpukan utama kolom, dengan multiset tipe node + ukuran font Jaccard ≥ 0,9; variasikan komposisi), ` +
  `LC-19 frasa terlarang (kata utuh, tanpa beda huruf; kecuali di 'Input / …' dan layer 'Label'): ${[...FORBIDDEN_PHRASES.id, ...FORBIDDEN_PHRASES.en].map((p) => `"${p}"`).join(', ')}. ` +
  "Struktural: LC-16 (error bukan gerbang) path ≤ 32×32 sebagai ikon (pakai node icon; bentuk sengaja 'Shape / …', grafik 'Chart / …'); " +
  "warning LC-14 absolut di dalam flex tanpa 'Overlay / …', LC-15 > 1 pustaka ikon UI, LC-21 radius > 3 nilai / spacer kosong / padding ganda mobile / teks langsung di baris tabel / > 1 bidang efek; " +
  'info (hanya di layout_check, tidak di execute) LC-13 nama layer default, LC-22 jumlah node Crop/Overlay/Scroll/Extra (dilaporkan sebagai Ekstra). ' +
  "Placeholder '[Skeleton] …' (dan isinya) tidak dinilai aturan mana pun; LC-33 (warning) placeholder skeleton tersisa di board tanpa [WIP] (isi dengan Build(id,{…}) atau remove). " +
  'Warning dan info maks 3 per aturan per board. ' +
  'Selesai bila 0 error gerbang. Output: satu baris ringkasan lalu satu baris per temuan ' +
  "'<level>[·gerbang] · <aturan> · <nama node> (<id>) · <terukur> · <seharusnya>' (maks 60 baris). " +
  'Board tidak ada → NOT_FOUND; dokumen yang tidak bisa dirender → error yang sama dengan screenshot.';

/** Deskripsi tool `execute`: harus menyebut setiap fungsi API exec (dites di tests/execute-description.test.ts). */
export const EXECUTE_DESCRIPTION =
  'Jalankan snippet JavaScript sinkron (sandbox QuickJS, tanpa fs/jaringan/import/await, batas 2 detik, maks 5000 op mutasi) terhadap dokumen aktif dalam satu transaksi: ' +
  'sukses = commit (rev +1), error tak tertangkap = rollback penuh. description WAJIB: label riwayat 3–8 kata. ' +
  'Fungsi global (ID = string 8 karakter, langsung bisa dipakai): ' +
  'add(parentId|null, node) → id (null = board di halaman; anak satu per satu, tanpa children bersarang); ' +
  'update(id, patch) merge dangkal, null menghapus properti opsional; ' +
  'replace(id, node) ganti semua properti (boleh ganti tipe), ID/posisi tetap; ' +
  'move(id, parentId|null, index?) pindah ke board/frame (null = urutan board); ' +
  'duplicate(id, patch?) → id salinan subtree tepat setelah asal; ' +
  'remove(id) hapus subtree; ' +
  "arrange(ids, {mode:'align', align:'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'} | {mode:'spread', axis:'x'|'y', gap?} | {mode:'grid', cols, gap?}) → {moved} rapikan posisi node absolut/board (selaraskan tepi/tengah, jarak merata, atau grid; anak layout auto → atur lewat gap/order parent); " +
  "komponen: setComponent(id, {props, slots}?) jadikan master (null melepas), add(parent, {type:'instance', name, componentId, props?}) sisip instance, " +
  "update('<instanceId>/<idNodeMaster>', patch) override isi instance, resetOverride(alamat, props?) kembali ke master, add('<instanceId>/<idFrameSlot>', node) isi slot, " +
  'detach(instanceId) → id node biasa, get(alamat) node efektif; hapus master men-detach instancenya; ' +
  "setTokens({'colors.primary':'#0F62FE','spacing.4':16}) merge token, null menghapus (bertipe: {type, value, modes?}); " +
  "setTokenModes(['light','dark']) mode tema, board themeMode; " +
  "setFlows([{id, name, startBoardId}]|null) daftar flow prototipe (titik masuk Present), null menghapus; setInteractions(id, interactions|null) ganti interaksi node/board (trigger click/hover/press/afterDelay/key; tap/drag alias lama; transition smartAnimate/moveIn/moveOut/push/slideIn/slideOut/dissolve/instant), getInteractions(id?) baca interaksi, listFlows() analisis starting point/reachable/dead end/cycle; update(id,{interactions:[...]}) lama tetap valid; " +
  'getTokens() → {tokens, modes} baca token dan mode; renameToken(from, to) ganti nama token + semua ref; ' +
  'animation: getKeyframes() reads named keyframes, setKeyframes({name:{steps:[{offset,props,easing?}]}}) writes or deletes (null), renameKeyframe(from, to) renames with every keyframesRef; put them on a layer with update(id,{animations:[{presetId:\'fade\'}|{keyframesRef:\'name\', trigger?:\'load\'|\'inView\'|\'hover\'|\'scroll\'|\'pointer\'}]}); ' +
  "getFonts() lists the file's own fonts (from import_url; use the name as family), setFonts({name: {license, faces}|null}) adds, replaces or removes them; " +
  'importCssVariables(css) → {tokens, modes, skipped} token bertipe dari isi file CSS variables (:root + [data-theme="dark"]); ' +
  'importDtcgTokens(json) → {tokens, modes, skipped} token bertipe dari JSON W3C DTCG (grup bersarang = nama dipisah ".", mode di $extensions.mode, alias "{a.b}"); ' +
  'get(id) → NodeView; find({type?, name?: string|RegExp, within?}) → NodeView[] urutan dokumen; children(id|null) → NodeView[] anak langsung (null = board); ' +
  'analyze({scope?, limit?, minCluster?}?) → {nodes, colors, literalColors, tokenColors, typography, spacing:{gaps,paddings}, clusters:{shape,count,ids}} audit konsistensi dokumen: frekuensi warna literal vs token, tipografi, gap/padding, struktur berulang (kandidat komponen) — jalankan sebelum melapor selesai; ' +
  'diff({scope?, limit?}?) → {added, removed, changed (per properti {from,to}), moved (parent/urutan), docChanged, summary} perubahan struktural snippet ini terhadap dokumen awal — jalankan di akhir untuk verifikasi sebelum commit; ' +
  "NodeView = properti tersimpan (token apa adanya) + parentId, path, childIds, measuredHeight (board height:'hug') (hanya-baca: jangan kirim balik ke update/add); " +
  "place(w, h|'hug', {near?, gap?}) → {x,y} posisi board baru yang tidak tumpang tindih (gap default 80); " +
  "iconSearch(query, {lib?:'lucide'|'simple-icons'|'custom', limit?}) → [{lib, icon, tags?, title?, aliasOf?}] cari ikon (default 10, maks 50; sama dengan tool icon_search). " +
  "photo('<ref>') → {assetId, width, height, credit, license, creator, sourcePageUrl} foto stok untuk ref dari tool photo_search; tulis ref sebagai literal string " +
  "(daemon mengimpornya sekali sebelum snippet berjalan; ref dari variabel → NOT_FOUND), pakai di fills [{type:'image', assetId:p.assetId, fit:'cover'}]; credit untuk ringkasan akhir, bukan node UI kecuali diminta. " +
  'keep: objek JSON per sesi yang bertahan antar-execute bila sukses (mis. keep.hero = add(...); lalu get(keep.hero)). ' +
  "Helper desain bawaan (prelude skill core, sudah ada di setiap snippet; deklarasi ulang tetap sah): C/FONT (palet; dipulihkan dari keep.C/keep.FONT, dihapus saat open_doc pindah dokumen), Palette(c, font) palet utuh dari nilai bawaan + simpan di keep, R, TY, HEAD, fill, line, F, Row, T, I, Btn, Badge, " +
  "Skel(parent, nama, minHeight) placeholder '[Skeleton] nama', Build(id, patch) isi placeholder di tempat (placeholder: lepas prefiks + minHeight). " +
  'console.log(...) → data.logs. Nilai ekspresi terakhir → data.value (JSON; dipotong di 32 KB dengan valueTruncated). ' +
  "Katalog node v1 (tertutup): board (parent null) {type:'board', name, x, y, width, height (angka | 'hug' = ikut isi), screen:'landing'|'app'|'mobile', expectedSize?:{width,height}, fills?}; " +
  "frame {layout?:'none'|'row'|'column', gap? (boleh negatif), padding?: n|[v,h]|[t,r,b,l], align?:'start'|'center'|'end'|'stretch', justify?:'start'|'center'|'end'|'space-between', clip?, scrollY?}; " +
  "text {content, size, family?, weight? (1–1000), style?:'normal'|'italic', lineHeight? px, letterSpacing? em, align?:'left'|'center'|'right'|'justify', wrap?:'auto'|'wrap'|'fixed', numeric?:'proportional'|'tabular', color?, fills? (gradient text, instead of color), maxLines?, wrapStyle?:'balance'|'pretty', indent? px, fallback?:'system', textStroke?:{color,width}, runs?:[{start,length,style}] (style also takes background, backgroundPadding, backgroundRadius, fills)}; " +
  "rect {}; ellipse {startDeg?, sweepDeg? (-360..360), inner? [0,1)}; path {d, viewBox:[x,y,w,h]}; icon {lib:'lucide'|'simple-icons'|'custom', icon (nama kanonik, mis. 'arrow-right'), size, color?, strokeWidth?, filled?}. " +
  "Icon: lucide = ikon UI, simple-icons = khusus logo brand; jangan pakai emoji/karakter sebagai ikon. Alias dikonversi otomatis ke nama kanonik (lucide 'home' → 'house'); " +
  "name default 'Icon / <lib> / <icon>'; version diisi otomatis (jangan dikirim). Lucide: stroke = color (default #000000), strokeWidth dalam unit grid 24 (default 2), " +
  'filled:true mengisi bentuk dengan color; simple-icons: fill = color (default warna brand), strokeWidth/filled diabaikan; kotak = size×size. ' +
  'Nama tidak dikenal → ICON_UNKNOWN dengan 3 saran nama kanonik (cari dulu dengan iconSearch atau tool icon_search). ' +
  "Semua node anak wajib name; sizing width/height: angka | 'hug' | 'fill' (+ minWidth/maxWidth/minHeight/maxHeight). " +
  "Efek (semua node anak, termasuk text dan icon): shadows[] {x,y,blur,spread?,color,type?:'drop'|'inner'}, opacity 0..1, blend, blur, backdropBlur, rotation. " +
  "Same as their CSS properties (details: api skill, 'Web page styles'): filters[]/backdropFilters[] {type:'brightness'|'contrast'|'saturate'|'grayscale'|'sepia'|'invert'|'opacity'|'hueRotate'|'blur', value} | {type:'dropShadow',x,y,blur,color}, mask {layers:[gradient or image fills], composite?}, clipPath {type:'inset'|'ellipse'|'polygon'|'path', …}, transform {matrix (6 or 16 numbers), origin?} (looks only, layout stays). " +
  "Cat (frame/rect/ellipse/path; radius hanya frame/rect): fills[] ({type:'solid',color} | {type:'linear',angle,stops} | {type:'radial',center?,radius?,stops} | {type:'conic',angle?,center?,stops} | {type:'noise',opacity,size?,seed?,blend?,mono?} | {type:'mesh',columns,rows,colors (= columns×rows),points?} | {type:'image',assetId,fit}; gradients and images also take placement {size?,position?,repeat?}, gradients repeating and space), " +
  "stroke {color, width, align:'inside'|'center'|'outside', sides?, style?:'dashed'|'dotted'}, radius (n atau [tl,tr,br,bl]). " +
  "Warna: '#RRGGBB' atau '#RRGGBBAA'. Nilai boleh referensi token {$token:'colors.nama'} (token harus ada di dokumen). " +
  "x/y hanya untuk board, node anak dengan position:'absolute', atau anak frame layout:'none' (position:'absolute' ditambahkan otomatis). Kunci di luar skema ditolak (SCHEMA_INVALID). " +
  'Mengembalikan {docId, rev, created:[{id,name,path}], value?, valueTruncated?, logs?, check?, bounds?, ignoredStyles?}: path = list nama dari board ke node (mis. [\'Home\',\'Hero / Card\',\'Judul\']), hanya untuk dibaca; alamati node lewat id. ' +
  'Snippet tanpa op yang sukses tidak menambah rev (tanpa check/bounds). ' +
  'Setelah snippet sukses, board yang tersentuh dirender dan dicek gerbang G0 sebelum commit (aturan: lihat tool layout_check): ' +
  'check {boards, summary:{error, warning, gate, info (selalu 0: temuan info hanya di layout_check)}, findings:[{level, rule, nodeId, nodeName, detail, expected}]} ditampilkan sebagai baris ringkas (maks 20), ' +
  'bounds {id:[x,y,w,h]} dibulatkan relatif board (board tersentuh, node baru, node berubah; maks 60, sisanya boundsTruncated). ' +
  'Temuan tidak membatalkan commit; perbaiki lalu execute lagi (daftar penuh: layout_check). ' +
  'ignoredStyles (bila ada) = [{nodeId, property, reason, hint}] kunci update yang pasti tidak berpengaruh dalam konteks layout akhir; baca hint dan perbaiki pendekatan layoutnya, jangan mengulang patch yang sama. ' +
  'Board tersentuh yang tidak bisa dirender (FONT_MISSING: keluarga tak terdaftar atau karakter di luar font; aset NOT_FOUND; ICON_UNKNOWN) → dokumen tidak di-commit, error membawa editId. ' +
  'Error menyebut baris:kolom snippet dan membawa editId: perbaiki tanpa mengirim ulang kode dengan execute({editId, edits:[{find, replace}]}) ' +
  '(find harus muncul tepat sekali; description diwarisi; edits kosong = jalankan ulang; editId hilang saat daemon restart → kirim code lengkap). ' +
  'dryRun:true = pratinjau tanpa commit: ops dijalankan pada salinan, respons berisi changes {added, updated:{id,props}, deleted, moved, other, counts} per node+board ' +
  'dan temuan check yang sama seperti commit sungguhan; rev, riwayat, undo, dan keep tidak berubah. ' +
  'other berisi perubahan non-node (tokens, comments, pages). ID pada added/created hanya berlaku untuk pratinjau ini — commit sungguhan mencetak ID baru. ' +
  'Pakai untuk memverifikasi dampak sebelum menerapkan.';

/** Deskripsi tool `add_icons` (spec-custom-icons). */
export const ADD_ICONS_DESCRIPTION =
  'Tambah ikon milik pengguna (SVG) ke dokumen aktif, mis. ikon dari project atau logo produk. Sesudahnya pakai seperti ikon biasa: ' +
  "node {type:'icon', lib:'custom', icon:<nama>, size, color?}. SVG satu warna mengikuti `color` node (recolorable:true); SVG multiwarna memakai warnanya sendiri. " +
  'Gradien, filter, gambar, dan teks di SVG tidak didukung dan dilaporkan di `dropped`. Satu SVG gagal → tidak ada yang ditambahkan. ' +
  "Nama yang sudah ada → CONFLICT, kecuali replace:true. Lihat ikon yang sudah ada: icon_search {lib:'custom', query:'*'}.";

/** Deskripsi tool `icon_search` (AD-9). */
export const ICON_SEARCH_DESCRIPTION =
  'Cari ikon untuk node icon di execute. Pustaka: lucide (ikon UI) dan simple-icons (KHUSUS logo brand, mis. github, whatsapp). Ikon milik dokumen aktif (lib custom, dari add_icons) muncul lebih dulu. ' +
  'Mengembalikan {query, results:[{lib, icon, tags?, title?, aliasOf?}]} urut relevansi: nama persis > awalan nama/alias > token nama > tag persis > tag sebagian (default 10, maks 50). ' +
  "Pakai lib + icon hasilnya apa adanya: add(b, {type:'icon', lib, icon, size}). icon = nama kanonik; alias (aliasOf ada) juga diterima dan otomatis disimpan sebagai nama kanonik. " +
  'Di dalam snippet execute, fungsi yang sama tersedia sebagai iconSearch(query, {lib?, limit?}).';

/** Maks thumbnail (image content) di hasil `photo_search`. */
export const PHOTO_THUMBNAILS_MAX = 6;

/** Deskripsi tool `photo_search`. */
export const PHOTO_SEARCH_DESCRIPTION =
  'Cari foto stok nyata untuk gambar di desain (sampul, kartu, hero, avatar orang/tempat, makanan, produk; bukan ikon fitur). Photos provided by Unsplash bila key Unsplash terpasang; ' +
  'selain itu Wikimedia Commons (foto CC0/Public Domain, CC BY, CC BY-SA; tersaring dan terurut mutu), cadangan Openverse (CC0, Public Domain Mark, CC BY). ' +
  'Mengembalikan teks JSON {provider, fallbackReason?, query, tried, results:[{ref, width, height, alt, avgColor?, creator, license, sourcePageUrl, credit}], previews} ' +
  `lalu thumbnail pratinjau (maks ${PHOTO_THUMBNAILS_MAX} gambar; previews:[ref] di JSON = urutan gambar). ` +
  "Pakai di execute: const p = photo('<ref>'); lalu fills:[{type:'image', assetId:p.assetId, fit:'cover'}] pada frame/rect bernama 'Image / …'. " +
  'Ref ditulis literal di kode; foto diimpor sekali saat execute (maks 6 foto baru per execute); halaman render tidak memakai jaringan (foto Unsplash disajikan daemon dari cache). ' +
  'Pilih kandidat dengan subjek jelas dan berwarna. ' +
  'credit = baris kredit siap pakai; atribusi (pembuat, lisensi, sumber) tercatat di metadata aset, jadi kredit tidak ditampilkan di UI kecuali pengguna memintanya; sebut kredit di ringkasan akhir. ' +
  "Kata kunci: 2–3 kata benda Inggris yang visual (tempat/objek/suasana); orang = '<peran> portrait' (mis. 'chef portrait'). orientation: landscape | portrait | square. " +
  'Bila kosong, daemon menyederhanakan kata kunci sendiri (query = yang dipakai, tried = yang dicoba): jangan mengulang pencarian. ' +
  'Cari di awal (maks 2 pencarian per desain, paralel, sebelum execute pertama). Tidak ada hasil → NOT_FOUND; penyedia sibuk/gagal → EXEC_ERROR (retryable): satu percobaan saja, lalu pakai blok gambar pengganti.';

/** Deskripsi tool `import_image`. */
export const IMPORT_IMAGE_DESCRIPTION =
  'Impor gambar milik agen (hasil render/sendiri/logo klien) ke store aset daemon: {path} file lokal di mesin daemon ATAU {dataBase64} byte gambar base64 — tepat satu; ' +
  'raster PNG/JPEG/WebP/GIF ≤ 12 MB. Mengembalikan {assetId, mime, bytes, width?, height?}; pakai assetId di fills node: fills:[{type:\'image\', assetId, fit:\'cover\'}]. ' +
  'Untuk foto stok beratribusi tetap pakai photo_search + photo(\'<ref>\').';

/** Teks ringkas tool `import_image`. */
export const formatImportImage = (d: { assetId: string; mime: string; bytes: number; width?: number; height?: number }) =>
  `gambar terimpor: assetId ${d.assetId} (${d.mime}, ${d.width ?? '?'}×${d.height ?? '?'}, ${Math.round(d.bytes / 1024)} KB)\n` +
  `pakai di fills: {type:'image', assetId:'${d.assetId}', fit:'cover'|'contain'|'fill'|'tile'}`;

/** Deskripsi tool `get_selection` (AD-9). */
export const GET_SELECTION_DESCRIPTION =
  'Baca node yang sedang dipilih pengguna di canvas viewer Lakar (seleksi hidup, hanya di memori daemon; tidak ada di dokumen maupun riwayat). ' +
  'Tanpa slug → dokumen aktif sesi; belum open_doc → dokumen yang terbuka di aplikasi, lalu dokumen yang seleksinya terakhir berubah. ' +
  'Mengembalikan {slug, rev, addresses, nodes:[{address, id, type, name, boardId, bounds?}], missing?, unmeasured?, updatedAt?}: ' +
  'addresses = urutan pilihan pengguna (ID atau alamat komposit id/id); bounds [x,y,w,h] hasil render, dibulatkan, relatif board (board = [0,0,w,h]); ' +
  'missing = alamat yang tidak ada lagi di dokumen; unmeasured = board yang gagal dirender (node tetap tercantum tanpa bounds). ' +
  'addresses kosong = pengguna belum memilih apa pun. Pakai id untuk inspect, execute (get/update), atau open_doc {slug} dulu bila slug bukan dokumen aktif. ' +
  'Tanpa dokumen aktif, tanpa dokumen terbuka, dan tanpa seleksi → NO_ACTIVE_DOC. Alur varian responsif dan cek konsistensi atas seleksi: read_skill selection.';

/** Deskripsi tool `set_selection`. */
export const SET_SELECTION_DESCRIPTION =
  'Atur seleksi canvas viewer (node yang tersorot untuk pengguna; state sesi di memori — bukan dokumen, rev, maupun riwayat). ' +
  '{addresses:[id, …], slug?}: id = ID node 8 karakter; isi instance lewat alamat komposit <instanceId>/<idNodeMaster>. slug kosong = dokumen aktif sesi. ' +
  'Alamat yang tidak ada di dokumen → NOT_FOUND. Pengguna tetap bisa menimpa/mengosongkan seleksi seperti biasa. ' +
  'Pakai untuk menyorot node yang baru dibuat/diubah oleh execute agar pengguna langsung melihat hasilnya. ' +
  'Mengembalikan {slug, rev, addresses, changed}.';

/** Deskripsi tool `open_doc` (spec-agent-open-doc). */
export const OPEN_DOC_DESCRIPTION =
  'Pilih dokumen kerja sesi ini; dokumen dipaku sampai open_doc berikutnya (pengguna pindah tab di aplikasi tidak memindahkannya). ' +
  'Tanpa argumen → dokumen yang sedang terbuka di aplikasi Lakar (source "viewer"); tidak ada dokumen terbuka → dokumen baru dibuat ' +
  '(nama dari name, default "Untitled") dan aplikasi membukanya sebagai tab (source "created"). ' +
  'slug → buka atau buat file tertentu (source "slug"); pakai hanya bila pengguna meminta file tertentu atau file baru. ' +
  'Slug: huruf kecil/angka/tanda hubung, cocok ^[a-z0-9][a-z0-9-]{0,63}$. ' +
  'Mengembalikan {docId, slug, rev, created, source, target:{slug, name, boardIds}, viewerOpen, hint?}; viewerOpen false = aplikasi Lakar tidak terbuka: sampaikan hint ke pengguna.';

/** Deskripsi tool `list_documents` (spec-agent-open-doc). */
export const LIST_DOCUMENTS_DESCRIPTION =
  'Daftar dokumen Lakar (bukan arsip), terbaru dulu: {documents:[{slug, name, title?, folder?, rev, updatedAt, open, focused, active?}], folders:[{id, name, documents}], focused, active?}. ' +
  'title = nama yang dilihat pengguna (bila beda dari slug); folder = nama folder (tanpa folder = halaman Files). ' +
  'open = tampil di jendela aplikasi; focused = dokumen yang terakhir difokuskan pengguna (dipakai open_doc tanpa slug); active = dokumen kerja sesi ini. ' +
  'Pakai slug untuk open_doc {slug} bila pengguna menyebut file tertentu.';

/** Deskripsi tool kelola file (spec-mcp-file-tools). */
export const RENAME_DOCUMENT_DESCRIPTION =
  'Ganti nama file: {name, slug?} (default dokumen aktif sesi). Slug ikut berubah mengikuti nama; sesi dan jendela yang membuka file itu ikut pindah. ' +
  'Mengembalikan {slug, from, name}: pakai slug baru sesudahnya. Nama sudah dipakai → CONFLICT. File tim/room → NOT_SUPPORTED (ganti nama dari aplikasi).';
export const MOVE_DOCUMENTS_DESCRIPTION =
  'Pindahkan file ke folder: {slugs:[1–100 slug dari list_documents], folder}. folder = nama atau id; null = keluar dari folder. ' +
  'Folder harus sudah ada (create_folder). Semua atau tidak sama sekali: satu slug tidak ada → tidak ada yang dipindah. Mengembalikan {slugs, folder}.';
export const CREATE_FOLDER_DESCRIPTION =
  'Buat folder untuk mengelompokkan file: {name} (1–60 karakter). Nama yang sudah ada → folder itu dikembalikan (created:false). Folder tidak bersarang. ' +
  'Mengembalikan {folder:{id, name}, created}; isi lewat move_documents. Rapikan file pengguna hanya bila diminta.';
export const RENAME_FOLDER_DESCRIPTION = 'Ganti nama folder: {folder: nama atau id, name}. Isinya tetap. Mengembalikan {folder:{id, name}, from}.';

/** Deskripsi tool `list_pages` (story 9.2). */
export const LIST_PAGES_DESCRIPTION =
  'Daftar halaman dokumen aktif sesi: {pages:[{id, name, index, boards}], active:{id, name, index, boards}, docId, rev}. ' +
  'index = urutan halaman; boards = jumlah board di halaman itu. Halaman aktif menentukan target add(null,…), children(null), dan place() di execute.';

/** Deskripsi tool `get_current_page` (story 9.2). */
export const GET_CURRENT_PAGE_DESCRIPTION =
  'Halaman aktif sesi sekarang: {id, name, index, boards}. Default halaman pertama sampai switch_page dipanggil. ' +
  'Target execute (add(null,…), children(null), place()) mengikuti halaman ini.';

/** Deskripsi tool `switch_page` (story 9.2). */
export const SWITCH_PAGE_DESCRIPTION =
  'Pindah halaman aktif sesi ke {page} — nama ATAU id halaman dari list_pages (nama tidak unik → pakai id). ' +
  'Hanya state sesi: tanpa rev, tanpa riwayat, dan tidak memindahkan tab/halaman yang dilihat pengguna di aplikasi. ' +
  'Sesudahnya execute menulis di halaman ini (add(null,…)), dan children(null)/place() membaca halaman ini. ' +
  'Mengembalikan {page:{id, name, index, boards}, previous:{id}}.';

/** Deskripsi tool `create_page` (story 9.2). */
export const CREATE_PAGE_DESCRIPTION =
  'Buat halaman baru di akhir dokumen aktif sesi dan jadikan halaman aktif sesi. ' +
  'name opsional (1–100 karakter; default "Page N"). Tercatat di riwayat atas nama sesi ini; bisa dikembalikan lewat Restore di aplikasi. ' +
  'Mengembalikan {slug, rev, page:{id, name, index, boards}}.';

/** Deskripsi tool `get_page_tree` (story 9.2). */
export const PAGE_TREE_DESCRIPTION =
  'Outline ringkas pohon node sebuah halaman (default halaman aktif sesi; page = nama/id): per node {id, type, name, x?, y?, width?, height?, content?, commentCount?} ' +
  `lalu children sampai depth (0–6, default 2); lebih dalam → childCount + truncated:true. Lebih hemat token daripada inspect per board — ` +
  'pakai untuk melihat struktur halaman, lalu inspect/screenshot board tertentu untuk detail. commentCount = thread komentar terbuka di node (list_comments). ' +
  'Ekspansi instance terlihat: root instance diberi instance:{componentId, componentName?, variant?, propCount?} dan node hasil ekspansi virtual:true. ' +
  "format:'outline' (pilihan) menghasilkan teks indentasi dua spasi yang jauh lebih hemat token — pakai untuk orientasi cepat; " +
  'maxNodes (1–5000, default 1000) membatasi emisi depth-first dengan truncatedReasons; stats selalu menyertakan total nodeCount.';

/** Deskripsi tool `get_computed_styles` (spec-perceptual-parity P0). */
export const GET_COMPUTED_STYLES_DESCRIPTION =
  'Nilai efektif (computed) 1–20 node sekaligus setelah ekspansi instance (props/overrides/slot) dan resolusi token: ' +
  '{docId, slug, rev, nodes:[{requestedId, address, id, type, name, pageId, boardId, mode, path, virtual?, bounds?, node, tokenSources?, component?}], missing?, truncated?, truncatedFields?}. ' +
  'tokenSources = provenance per properti: token + nilai mentah per mode, sehingga agen tidak perlu menebak token apa yang dipakai node. ' +
  'ids menerima alamat komposit <instanceId>/<idNodeMaster> untuk isi instance; mode opsional memaksa satu mode token. ' +
  'includeBounds:false = tanpa render-measure (jauh lebih cepat) — pakai saat hanya butuh style/warna/font, bukan geometri terukur. ' +
  'id yang tidak ada masuk missing (bukan error); error hanya bila semua id tidak ada.';

/** Deskripsi tool `find_nodes` (spec-perceptual-parity P0). */
export const FIND_NODES_DESCRIPTION =
  'Cari node di seluruh dokumen aktif (atau dalam scope within) berdasarkan kombinasi kriteria AND: type, name, text (substring case-insensitive), ' +
  'token (nama token yang direferensikan), props (dot-path → nilai eksak pada node terekspansi sebelum token di-resolve — {$token} terlihat), ' +
  'styles (dot-path → nilai eksak pada nilai efektif setelah token di-resolve). ' +
  'Hasil: {docId, slug, rev, query, total, truncated, nodes:[{address, id, type, name, pageId, boardId, mode, path, virtual?, matched, preview?, bounds?}]} — ' +
  'total = jumlah penuh walau limit memotong (truncated:true). Tanpa kriteria apa pun → error VALIDATION. ' +
  'Bedanya dari execute("find(...)"): lintas halaman, lintas board, alamat komposit instance, dan kriteria token/style — execute.find tetap untuk kueri in-page cepat.';

/** Deskripsi tool `list_tokens` (spec-perceptual-parity P1). */
export const LIST_TOKENS_DESCRIPTION =
  'Introspeksi token desain dokumen aktif: {docId, slug, rev, modes, count, tokens:[{name, type, value, effective, uses?}]}. ' +
  'value = nilai mentah per mode (modes = daftar mode dokumen; effective = nilai mode pertama — pembanding cepat). ' +
  'includeUses:true menambah uses:{count, nodes:[{id, type, name, props, virtual?}]} — node yang mereferensikan token lewat properti, override instance, props, atau isi slot; ' +
  'token tak terpakai tetap muncul dengan count 0. Pakai untuk audit konsistensi desain dan menemukan token yatim sebelum refactor.';



/** Deskripsi tool `list_comments` (story 9.3). */
export const LIST_COMMENTS_DESCRIPTION =
  'Daftar thread komentar di dokumen aktif sesi: {total, open, threads:[{id, pageId, nodeId?, prototype?, x, y, status, resolvedAt?, fixRequest?, messages:[{author:{kind,name}, text, at}]}]}. ' +
  'Filter opsional: status open/resolved/all, pageId, kind (penulis pembuka thread: user/agent). Pin nodeId = di layer; prototype {id, selector?, label?, path?} = di elemen prototype kode (selector CSS di html-nya, ubah lewat write_prototype; path = halaman aplikasi berjalan); tanpa keduanya = titik bebas di x,y (koordinat halaman). ' +
  'fixRequest = mailbox fix (spec-comment-to-fix): {status open/done/failed/cancelled, agent?, at} — pengguna memintanya dari aplikasi (Ask agent to fix); ' +
  'thread ber-fixRequest open adalah antrean kerja untuk agen: kerjakan, kabari lewat reply_to_comment, lalu tutup dengan fix_comment.';

/** Deskripsi tool `add_comment` (story 9.3). */
export const ADD_COMMENT_DESCRIPTION =
  'Buat thread komentar baru di dokumen aktif — untuk catatan review, pertanyaan ke pengguna, atau penanda hasil execute. ' +
  'Pin di layer: {text, nodeId} (x,y opsional; default posisi node). Pin di prototype kode: {text, prototype:{id, selector?}}. Titik bebas: {text, x, y, pageId?} (default halaman aktif sesi). ' +
  'Menambah rev (riwayat + snapshot); penulis tercatat sebagai agen sesi ini.';

/** Deskripsi tool `reply_to_comment` (story 9.3). */
export const REPLY_COMMENT_DESCRIPTION = 'Balas thread komentar: {threadId, text}. Pesan ditambah ke thread; menambah rev.';

/** Deskripsi tool `resolve_comment` (story 9.3). */
export const RESOLVE_COMMENT_DESCRIPTION =
  'Tandai thread komentar resolved atau buka kembali: {threadId, resolved?} (default true; false = buka kembali). ' +
  'Resolve menetapkan resolvedAt. Idempoten — status sudah sama → tanpa rev baru.';

/** Deskripsi tool `delete_comment` (story 9.4 lanjutan). */
export const DELETE_COMMENT_DESCRIPTION =
  'Hapus thread komentar permanen dari dokumen aktif: {threadId}. Berbeda dengan resolve — dokumen kehilangan threadnya ' +
  '(pulihkan lewat History/restore di aplikasi). Menambah rev; threadId dari list_comments.';

/** Deskripsi tool `fix_comment` (spec-comment-to-fix): menutup mailbox permintaan fix dari aplikasi. */
export const FIX_COMMENT_DESCRIPTION =
  'Tutup permintaan fix (mailbox komentar) pada thread: {threadId, outcome:"done"|"failed", note?, slug?} — hanya thread ber-fixRequest open ' +
  '(dibuat pengguna lewat "Ask agent to fix"; lihat list_comments). `note` tersimpan di fixRequest dan di-append sebagai pesan hasil berauthor agen ' +
  '(default "Fix done."/"Fix failed."); fixRequest.agent diisi harness sesi ini (chip "fixed by" di aplikasi). ' +
  'slug opsional — default dokumen aktif sesi; dengan slug, permintaan bisa ditutup tanpa open_doc dulu. Menambah rev.';

/** Deskripsi tool `visual_diff` (spec-agent-visual-diff). */
export const VISUAL_DIFF_DESCRIPTION =
  'Bandingkan render board/node dokumen aktif di dua rev (snapshot History) untuk memastikan edit hanya mengubah area yang dimaksud. ' +
  "Tanpa fromRev → rev sebelum tulis terakhir sesi ini (execute/paste) di dokumen ini (base lastWrite); since 'session' → sebelum tulis pertama sesi (sessionStart); " +
  'sesi belum menulis → rev sebelumnya (previousRev). toRev default rev kini. Kirim boardId ATAU nodeId (default board pertama); nodeId → hanya bounds node (gabungan kedua rev). ' +
  'Mengembalikan gambar overlay (piksel berubah merah di atas "sesudah" yang dipudarkan, wilayah berbingkai biru) lalu JSON ' +
  '{boardId, nodeId?, fromRev, toRev, base, area:[x,y,w,h], size:{from,to}, sizeDelta?, missing?, changedPixels, changedRatio, regions:[{bounds:[x,y,w,h], pixels, nodes:[{id, name, state?}]}], regionsTruncated?}. ' +
  'Koordinat board; ukuran beda (board hug) disejajarkan kiri-atas dan selisihnya dihitung berubah; antialiasing diabaikan; board > 4 MP dibandingkan pada skala turun (scale), overlay maks 4096 px per sisi (overlayScale). ' +
  'regions[].nodes = node paling spesifik yang bersinggungan (state added/removed): node di luar rencana edit berarti ikut berubah. ' +
  "Rev tanpa snapshot atau board/node tidak ada di kedua rev → NOT_FOUND; board/node hanya ada di satu rev → missing 'from'|'to'.";

/** Kebijakan tool: 'all' (default) atau 'readonly' — hanya tool ber-efek `read` (TOOL_EFFECTS) yang terdaftar. */
export type ToolPolicy = 'all' | 'readonly';

export type LakarMcpOptions = {
  /**
   * 'readonly' menyembunyikan semua tool tulis/destruktif dari tools/list dan tools/call — untuk harness
   * review/bench yang tidak boleh mengubah dokumen. Diatur lewat env `LAKAR_MCP_TOOLS` di main.ts.
   */
  tools?: ToolPolicy;
};

/** Argumen tool tanpa kunci `undefined`. */
const compact = (args: object): Record<string, unknown> => Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));

/**
 * Rakit server MCP lakar. `backend` = URL lakard (`DaemonClient`, default) atau `LakarTransport` jadi
 * (mis. `FileClient` dari `lakar --file`). Daftar tool dan routing route tidak berubah.
 */
export function createLakarMcpServer(backend: string | LakarTransport, opts: LakarMcpOptions = {}): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: SERVER_INSTRUCTIONS,
      // capabilities.experimental: namespace vendor untuk discovery — harness bisa membaca schemaVersion dokumen
      // dan mode tool ('all'|'readonly') dari hasil initialize tanpa menebak dari serverInfo.
      capabilities: { experimental: { lakar: { schemaVersion: SCHEMA_VERSION, tools: opts.tools ?? 'all' } } },
    },
  );
  if (opts.tools === 'readonly') {
    // Saring di satu titik: tool tanpa entri 'read' di TOOL_EFFECTS (termasuk tool baru yang belum dipetakan)
    // tidak terdaftar → panggilan mendapat error MCP standar "tool not found".
    const reg = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
    server.registerTool = ((name: string, ...rest: unknown[]) => (TOOL_EFFECTS[name as ToolName] === 'read' ? reg(name, ...rest) : undefined)) as McpServer['registerTool'];
  }
  // clientInfo harness (Claude Code, Codex, …) baru ada sesudah initialize; sesi daemon dibuat malas pada tool pertama.
  const client: LakarTransport = typeof backend === 'string' ? new DaemonClient(backend) : backend;
  client.setAgent(() => server.server.getClientVersion());
  let executes = 0;
  /** Seperti `asText`, plus baris `Open in Lakar: <url>` bila backend punya origin publik (AD-C6). */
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
      inputSchema: z.object({ name: z.string().optional().describe('core | design-process | landing | mobile | webapp | layout | typography | color | accessibility | ui | interface | writing | review | icons | api | selection | break-ui | variants | export-code; kosongkan untuk daftar') }).strict(),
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
        'Buat breakpoint board baru untuk base board di dokumen aktif. Breakpoint tidak menggandakan layer: isi base digambar live pada width ini dan perubahan di dalamnya disimpan sebagai override. ' +
        'width wajib dan unik per base; height default mengikuti base (angka atau "hug"); name default "<base> · <width>px"; x/y default place() di dekat base; page opsional = ID halaman tujuan. ' +
        'Mengembalikan respons execute dengan created[] berisi board breakpoint baru. Cascade bersifat desktop-first (max-width): breakpoint lebih sempit mewarisi override breakpoint lebih lebar per properti.',
      inputSchema: z
        .object({
          baseId: z.string().describe('ID base board biasa (bukan breakpoint)'),
          width: z.number().positive().describe('lebar breakpoint sekaligus ambang max-width'),
          height: z.union([z.number().nonnegative(), z.literal('hug')]).optional().describe('tinggi board; default mengikuti base'),
          name: z.string().optional().describe('nama board; default "<base> · <width>px"'),
          screen: z.enum(['landing', 'app', 'mobile']).optional().describe('screen board; default mengikuti base'),
          x: z.number().optional().describe('posisi x eksplisit'),
          y: z.number().optional().describe('posisi y eksplisit'),
          page: z.string().optional().describe('ID halaman tujuan; default halaman aktif'),
        })
        .strict(),
    },
    (args) =>
      guarded(async () => {
        const js = JSON.stringify;
        const code =
          `const baseId=${js(args.baseId)}; const base=get(baseId);` +
          `if (!base || base.type !== 'board') throw new Error('baseId harus ID board');` +
          `if (base.breakpoint) throw new Error('base breakpoint harus board biasa, bukan breakpoint');` +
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
        'Tulis override breakpoint pada board yang sudah ada. overrides berbentuk {layerBase: {properti: nilai|null}} memakai ID layer base efektif (mis. Hero0001 atau Inst0001/Txt00001); null menghapus properti base. ' +
        'merge true (default) menggabung per layer+properti dengan map lama; false mengganti seluruh map. Untuk menghapus satu properti override kirim properti itu lalu gunakan resetOverride lewat execute bila perlu. ' +
        'Struktur layer tidak bisa diubah di breakpoint; tambah/pindah/hapus dilakukan di base board.',
      inputSchema: z
        .object({
          boardId: z.string().describe('ID breakpoint board'),
          overrides: z.record(z.string(), z.record(z.string(), z.unknown())).describe('map override nested'),
          merge: z.boolean().optional().describe('gabung per layer+properti (default true); false mengganti seluruh map'),
        })
        .strict(),
    },
    (args) =>
      guarded(async () => {
        const code =
          `const boardId=${JSON.stringify(args.boardId)}; const b=get(boardId);` +
          `if (!b || b.type !== 'board' || !b.breakpoint) throw new Error('boardId harus breakpoint board');` +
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
        'Daftar breakpoint board dokumen aktif: id, nama, page, width/height, baseId/baseName, jumlah override milik sendiri, jumlah override warisan wider, dan cascade width yang berlaku. ' +
        'Kosong berarti dokumen belum punya breakpoint. Ini adalah tampilan ringkas dari field breakpoint aditif list_boards.',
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
              // Properti yang dioverride lokal tidak lagi diwarisi, walau wider juga menulis properti yang sama.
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
        id: z.string().describe('ID board atau node'),
        depth: z.number().int().optional().describe('kedalaman children 0–6 (default 2)'),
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
        id: z.string().optional().describe('ID board/node; kosongkan untuk board pertama'),
        scale: z.number().int().optional().describe('1 atau 2 (default 1)'),
        type: z.enum(['image', 'video']).optional().describe("'image' PNG (default) atau 'video' frame-stepped"),
        format: z.enum(['png', 'mp4', 'webm']).optional().describe("png untuk image; mp4/webm untuk video (default video mp4)"),
        durationSeconds: z.number().optional().describe('durasi video 1–150 detik (default 10)'),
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
        id: z.string().optional().describe('ID board/node atau prototype kode; kosongkan untuk board pertama (diabaikan untuk target dtcg)'),
        target: z.enum(['react-tailwind', 'react-css', 'dtcg', 'flutter']).optional().describe("'react-tailwind' (default), 'react-css', 'flutter' (widget Dart + lakar_tokens.dart), atau 'dtcg' (token dokumen → tokens.json W3C DTCG)"),
        components: z.boolean().optional().describe('master sebagai berkas komponen terpisah (default true)'),
        tokens: z.boolean().optional().describe('sertakan tokens.css (default true)'),
        typescript: z.boolean().optional().describe('TSX bertipe (default true); false = JSX; diabaikan untuk flutter'),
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
        id: z.string().optional().describe('ID board/node vektor; kosongkan untuk board pertama; isi instance lewat <instanceId>/<idNodeMaster>'),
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
        content: z.string().describe('dokumen SVG utuh (<svg …>…</svg>) atau potongan HTML (kind html)'),
        parentId: z.string().describe('ID board/frame tujuan, atau ID halaman untuk board top-level baru'),
        x: z.number().optional().describe('posisi x di parent (default tengah)'),
        y: z.number().optional().describe('posisi y di parent (default tengah)'),
        name: z.string().optional().describe('nama layer akar (default <title> SVG atau "SVG"; HTML: aria-label/id/kelas/tag akar)'),
        description: z.string().optional().describe('label riwayat (default "Paste SVG"/"Paste HTML")'),
        kind: z.enum(['svg', 'html', 'figma', 'pen', 'lakar', 'image']).optional().describe("jenis isi: 'svg' (default), 'html', 'figma' (clipboard Figma/OpenPencil), 'pen' (JSON .pen), 'lakar' (envelope clipboard internal $lakar), atau 'image' (envelope raster base64)"),
        width: z.number().optional().describe('HTML: lebar viewport px (default lebar board/frame tujuan)'),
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
        url: z.string().describe('URL halaman web publik (http/https)'),
        pageId: z.string().optional().describe('ID halaman tujuan board baru (default halaman pertama)'),
        width: z.number().optional().describe('lebar board+viewport px (default 1440; preset umum 1440/768/375)'),
        height: z.number().optional().describe('window height in px while the page loads, e.g. the user\'s screen (default 900)'),
        colorScheme: z.enum(['light', 'dark']).optional().describe('theme the site is read in (default light)'),
        name: z.string().optional().describe('nama board (default <title> halaman, lalu host)'),
        screen: z.enum(['landing', 'app', 'mobile']).optional().describe('jenis layar board (default dari lebar)'),
        motion: z.enum(['static', 'playable', 'both']).optional().describe('what to keep of the site\'s motion (default static)'),
        x: z.number().optional().describe('posisi x board di halaman (default kanan board terakhir + 80)'),
        y: z.number().optional().describe('posisi y board (default mengikuti board terakhir)'),
        description: z.string().optional().describe('label riwayat (default "Import page <title>")'),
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
        slug: z.string().optional().describe('slug file tertentu, mis. "landing-kopi"; kosongkan untuk dokumen yang terbuka di aplikasi Lakar'),
        name: z.string().optional().describe('nama dokumen baru bila tidak ada dokumen terbuka (default "Untitled"); diabaikan bila ada'),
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
      inputSchema: z.object({ name: z.string().describe('nama baru, mis. "Landing Kopi"'), slug: z.string().optional().describe('slug file; kosongkan untuk dokumen aktif') }).strict(),
    },
    (args) => guarded(async () => asLinkedText(await client.call('/viewer/documents/rename', compact(args)))),
  );

  server.registerTool(
    'move_documents',
    {
      annotations: toolAnnotations('move_documents'),
      description: MOVE_DOCUMENTS_DESCRIPTION,
      inputSchema: z.object({ slugs: z.array(z.string()).min(1).max(100).describe('slug file dari list_documents'), folder: z.string().nullable().describe('nama atau id folder; null = keluar dari folder') }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/move', args))),
  );

  server.registerTool(
    'create_folder',
    { annotations: toolAnnotations('create_folder'), description: CREATE_FOLDER_DESCRIPTION, inputSchema: z.object({ name: z.string().describe('nama folder, mis. "Client work"') }).strict() },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/folders', args))),
  );

  server.registerTool(
    'rename_folder',
    {
      annotations: toolAnnotations('rename_folder'),
      description: RENAME_FOLDER_DESCRIPTION,
      inputSchema: z.object({ folder: z.string().describe('nama atau id folder'), name: z.string().describe('nama baru (1–60 karakter)') }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/viewer/documents/folders/rename', args))),
  );

  // Halaman (story 9.2): halaman aktif sesi + outline. Route agen `/pages*`, bukan `/viewer/*`.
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
      inputSchema: z.object({ page: z.string().describe('nama atau id halaman dari list_pages') }).strict(),
    },
    ({ page }) => guarded(async () => asText(await client.call('/pages/switch', { page }))),
  );

  server.registerTool(
    'create_page',
    {
      annotations: toolAnnotations('create_page'),
      description: CREATE_PAGE_DESCRIPTION,
      inputSchema: z.object({ name: z.string().optional().describe('nama halaman (1–100 karakter; default "Page N")') }).strict(),
    },
    ({ name }) => guarded(async () => asText(await client.call('/pages/create', name !== undefined ? { name } : {}))),
  );

  server.registerTool(
    'get_page_tree',
    {
      annotations: toolAnnotations('get_page_tree'),
      description: PAGE_TREE_DESCRIPTION,
      inputSchema: z.object({
        page: z.string().optional().describe('nama atau id halaman; kosongkan untuk halaman aktif sesi'),
        depth: z.number().int().min(0).max(6).optional().describe('kedalaman anak 0–6 (default 2)'),
        format: z.enum(['json', 'outline']).optional().describe("json (default) atau 'outline' — teks indentasi hemat token untuk orientasi cepat"),
        maxNodes: z.number().int().min(1).max(5000).optional().describe('budget node depth-first 1–5000 (default 1000); sisanya truncated dengan truncatedReasons'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        type TreeData = { outline?: string } & Record<string, unknown>;
        const r = await client.call<TreeData>('/pages/tree', body);
        // Format outline: JSON meta (tanpa field outline) lalu teks outline mentah — indentasi tetap terbaca.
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

  // Persepsi baca-saja (spec-perceptual-parity): nilai efektif node, query, dan introspeksi token.
  server.registerTool(
    'get_computed_styles',
    {
      annotations: toolAnnotations('get_computed_styles'),
      description: GET_COMPUTED_STYLES_DESCRIPTION,
      inputSchema: z.object({
        ids: z.array(z.string()).min(1).max(20).describe('1–20 id node/board atau alamat komposit <instanceId>/<idNodeMaster>'),
        mode: z.string().optional().describe('paksa satu mode token untuk semua hasil (default themeMode board / mode pertama dokumen)'),
        includeBounds: z.boolean().optional().describe('false = tanpa render-measure: hanya style statis, jauh lebih cepat (default true)'),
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
        type: z.union([z.enum(['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance']), z.array(z.enum(['board', 'frame', 'text', 'rect', 'ellipse', 'path', 'icon', 'instance'])).min(1)]).optional().describe('tipe node (atau array); instance cocok dengan root instance'),
        name: z.string().optional().describe('substring nama node, case-insensitive'),
        text: z.string().optional().describe('substring text content, case-insensitive'),
        token: z.string().optional().describe('nama token, mis. colors.brand — node yang mereferensikannya (matched menyebut propertinya)'),
        props: z.record(z.string(), z.unknown()).optional().describe('dot-path → nilai eksak pada node setelah ekspansi instance SEBELUM token di-resolve ({$token} terlihat)'),
        styles: z.record(z.string(), z.unknown()).optional().describe('dot-path → nilai eksak pada nilai resolved/effective, mis. {"fills.0.color":"#0057FF"}'),
        within: z.string().optional().describe('id page/board/node atau alamat instance; default seluruh dokumen aktif'),
        includeBounds: z.boolean().optional().describe('true = ukur bounds (measure sekali per board); default false tetap murah'),
        limit: z.number().int().min(1).max(200).optional().describe('maks hasil 1–200 (default 50); total tetap jumlah penuh'),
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
        type: z.enum(['color', 'radius', 'spacing', 'container', 'breakpoint', 'fontFamily', 'fontWeight', 'fontSize', 'lineHeight', 'letterSpacing']).optional().describe('batasi satu tipe token'),
        includeUses: z.boolean().optional().describe('true = scan usage token → node/properti (default false: sangat murah)'),
        maxUses: z.number().int().min(1).max(100).optional().describe('maks entri uses.nodes per token 1–100 (default 20; count tetap total)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/viewer/tokens', body));
      }),
  );

  // Komentar canvas (story 9.3): thread komentar di dokumen aktif. Route agen `/comments*`.
  server.registerTool(
    'list_comments',
    {
      annotations: toolAnnotations('list_comments'),
      description: LIST_COMMENTS_DESCRIPTION,
      inputSchema: z.object({
        status: z.enum(['open', 'resolved', 'all']).optional().describe('filter status thread (default semua)'),
        pageId: z.string().optional().describe('filter halaman (id dari list_pages)'),
        kind: z.enum(['user', 'agent']).optional().describe('filter penulis pembuka thread'),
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
        text: z.string().min(1).max(4000).describe('isi komentar (1–4000 karakter)'),
        nodeId: z.string().optional().describe('pin di layer ini (id dari inspect/get_page_tree); pin mengikuti layer di viewer'),
        prototype: z
          .object({ id: z.string().describe('id dari read_prototype'), selector: z.string().min(1).max(500).optional().describe('selector CSS elemen di html prototype') })
          .strict()
          .optional()
          .describe('pin di prototype kode; tidak bersama nodeId'),
        x: z.number().optional().describe('posisi X pin (koordinat halaman); wajib dengan y bila tanpa nodeId dan prototype'),
        y: z.number().optional().describe('posisi Y pin (koordinat halaman); wajib dengan x bila tanpa nodeId dan prototype'),
        pageId: z.string().optional().describe('halaman tujuan titik bebas (id dari list_pages; default halaman aktif sesi)'),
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
        threadId: z.string().describe('id thread dari list_comments'),
        text: z.string().min(1).max(4000).describe('isi balasan (1–4000 karakter)'),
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
        threadId: z.string().describe('id thread dari list_comments'),
        resolved: z.boolean().optional().describe('true = tandai selesai (default), false = buka kembali'),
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
        threadId: z.string().describe('id thread dari list_comments'),
      }).strict(),
    },
    ({ threadId }) => guarded(async () => asText(await client.call('/comments/delete', { threadId }))),
  );

  // Mailbox fix (spec-comment-to-fix): agen menutup permintaan fix yang dibuat pengguna dari aplikasi.
  server.registerTool(
    'fix_comment',
    {
      annotations: toolAnnotations('fix_comment'),
      description: FIX_COMMENT_DESCRIPTION,
      inputSchema: z.object({
        threadId: z.string().describe('id thread dari list_comments (harus ber-fixRequest open)'),
        outcome: z.enum(['done', 'failed']).describe('hasil fix: done = perbaikan diterapkan, failed = tidak bisa digarap'),
        note: z.string().min(1).max(4000).optional().describe('catatan hasil (jadi pesan di thread; default "Fix done."/"Fix failed.")'),
        slug: z.string().optional().describe('slug dokumen (default dokumen aktif sesi; dengan slug tak perlu open_doc)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/comments/fix', body));
      }),
  );

  // Audit desain (story 9.6): baca-saja, dihitung pada dokumen tersimpan sesi. Route agen `/analyze/*`.
  server.registerTool(
    'analyze_colors',
    {
      annotations: toolAnnotations('analyze_colors'),
      description:
        'Frekuensi warna di dokumen/board aktif: {colors:[{value, count, bound, token?, candidates?, uses:[{nodeId, prop}], totalUses}]} terurut pakai terbanyak. ' +
        'value hex = literal tak terikat (candidates = ≤3 token color terdekat per jarak RGB); value "{$token:nama}" = terikat. ' +
        'Pakai untuk mengikat literal ke token: setTokens + update nodeId di uses.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('batasi satu board (id dari list_boards; default seluruh dokumen)'),
      }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/analyze/colors', args.boardId !== undefined ? { boardId: args.boardId } : {}))),
  );

  server.registerTool(
    'analyze_typography',
    {
      annotations: toolAnnotations('analyze_typography'),
      description:
        'Frekuensi gaya teks (node text) di dokumen/board aktif: {styles:[{family?, size?, weight?, style?, lineHeight?, count, nodeIds[], offScale?, suggestedSize?}]} ' +
        'terurut pakai terbanyak. offScale = size literal di luar skala DESIGN.md (suggestedSize = skala terdekat); prop token-bound tampil sebagai "{$token:nama}".',
      inputSchema: z.object({
        boardId: z.string().optional().describe('batasi satu board (id dari list_boards; default seluruh dokumen)'),
      }).strict(),
    },
    (args) => guarded(async () => asText(await client.call('/analyze/typography', args.boardId !== undefined ? { boardId: args.boardId } : {}))),
  );

  server.registerTool(
    'analyze_clusters',
    {
      annotations: toolAnnotations('analyze_clusters'),
      description:
        'Struktur kontainer berulang (kandidat komponen) di dokumen/board aktif: {clusters:[{shape, count, example, nodeIds[], totalNodes}]} ' +
        'untuk grup signature identik (tipe + nama-prop + struktur anak; konten diabaikan) yang muncul ≥ min (default 3). ' +
        'Pakai nodeIds dengan setComponent + instance untuk mengganti pengulangan menjadi komponen.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('batasi satu board (id dari list_boards; default seluruh dokumen)'),
        min: z.number().int().min(2).max(50).optional().describe('batas minimal pengulangan 2–50 (default 3)'),
      }).strict(),
    },
    (args) =>
      guarded(async () => {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        return asText(await client.call('/analyze/clusters', body));
      }),
  );

  // undo/redo agen (spec-agent-undo): hanya langkah execute/paste sesi ini; edit pengguna/agen lain sesudahnya → ditolak.
  for (const dir of ['undo', 'redo'] as const) {
    server.registerTool(
      dir,
      {
        annotations: toolAnnotations(dir),
        description:
          dir === 'undo'
            ? 'Batalkan langkah terakhir SESI INI di dokumen aktif (satu langkah = satu execute/paste yang meng-commit; default 1, steps maks 50). ' +
              'Setiap undo menjadi rev baru di riwayat ("Undo: <description>") dan tampil live di aplikasi. Tidak pernah membatalkan edit pengguna atau agen lain: ' +
              'ada rev lain sesudah langkah sesi ini → CONFLICT (inspect lalu perbaiki maju lewat execute). Tidak ada langkah (sesi baru, daemon restart, dokumen lain) → NOT_FOUND. ' +
              'Mengembalikan {docId, slug, rev, undone:[{description, rev}], boards, available:{undo, redo}, target}.'
            : 'Ulangi langkah yang baru di-undo sesi ini (default 1). Hanya bila tidak ada rev lain sesudah undo; execute/paste baru mengosongkan redo. ' +
              'Penolakan sama dengan undo (CONFLICT/NOT_FOUND). Mengembalikan {docId, slug, rev, redone:[{description, rev}], boards, available:{undo, redo}, target}.',
        inputSchema: z.object({ steps: z.number().int().optional().describe('jumlah langkah 1–50 (default 1)') }).strict(),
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
        code: z.string().optional().describe('snippet JavaScript (kosongkan bila memperbaiki lewat editId)'),
        description: z.string().optional().describe('WAJIB untuk snippet baru: label riwayat 3–8 kata, mis. "tambah hero landing kopi"; diwarisi saat perbaikan editId'),
        editId: z.string().optional().describe('editId dari error execute sebelumnya (sesi yang sama); jangan dikirim bersama code'),
        edits: z
          .array(z.object({ find: z.string().describe('potongan teks persis yang muncul tepat sekali'), replace: z.string() }))
          .optional()
          .describe('edit find/replace berurutan terhadap snippet editId; kosong = jalankan ulang'),
        dryRun: z.boolean().optional().describe('true = pratinjau: jalankan ops pada salinan, kembalikan changes (added/updated/deleted/moved per node+board, other untuk tokens/halaman) + temuan check tanpa commit/rev/riwayat; ID added/created sekali-pakai'),
      }).strict(),
    },
    async ({ code, description, editId, edits, dryRun }) => {
      // Dihitung per instance server (= satu sesi agen), sukses maupun error.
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
      description: 'Daftar 12 preset animasi typed v17 (id, label, timing default, langkah keyframes). Preset immutable; pakai id di set_animation atau properti animations node.',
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
      if (!parts.length) throw new Error('kirim set dan/atau rename');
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
      if ((animations !== undefined) === (presetId !== undefined)) throw new Error('kirim tepat satu: animations ATAU presetId');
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
      description: 'Ganti daftar interactions prototype pada satu node/board. Trigger: click/hover/press/afterDelay/key (tap/drag alias lama). Untuk smartAnimate, beri layer nama konsisten antar-screen karena matching memakai name-path.',
      inputSchema: z.object({ id: z.string().min(1), interactions: z.array(InteractionInput).nullable() }).strict(),
    },
    ({ id, interactions }) => guarded(async () => asText(await client.call('/execute', { code: `setInteractions(${JSON.stringify(id)}, ${JSON.stringify(interactions)});`, description: 'set prototype interactions' }))),
  );

  server.registerTool(
    'get_interactions',
    {
      annotations: toolAnnotations('get_interactions'),
      description: 'Baca interactions prototype pada satu node/board, atau semua pemilik interactions bila id dikosongkan.',
      inputSchema: z.object({ id: z.string().min(1).optional() }).strict(),
    },
    ({ id }) => guarded(async () => asText(await client.call('/execute', { code: `getInteractions(${id === undefined ? '' : JSON.stringify(id)});`, description: 'read prototype interactions' }))),
  );

  server.registerTool(
    'list_flows',
    {
      annotations: toolAnnotations('list_flows'),
      description: 'Analisis graf prototype: starting points, reachable/unreachable frames, dead ends, cycles (SCC), dan target navigate yang hilang. Pakai untuk memeriksa flow setelah set_interactions.',
      inputSchema: z.object({}).strict(),
    },
    () => guarded(async () => asText(await client.call('/execute', { code: 'listFlows();', description: 'analyze prototype flows' }))),
  );

  server.registerTool(
    'screenshot',
    {
      annotations: toolAnnotations('screenshot'),
      description:
        'Render board dokumen aktif ke PNG (default skala 1). Tanpa argumen → board pertama di halaman pertama. ' +
        'nodeId → potret satu node saja (ukuran bounds node). Kirim boardId ATAU nodeId, bukan keduanya (SCHEMA_INVALID). ' +
        'scale 2 → PNG 2× piksel untuk zoom review area terpadat (skill review); scale lain → SCHEMA_INVALID.',
      inputSchema: z.object({
        boardId: z.string().optional().describe('ID board dari created[] execute atau list_boards'),
        nodeId: z.string().optional().describe('ID node yang dipotret sendiri (bukan bersama boardId)'),
        scale: z.number().int().optional().describe('1 (default) atau 2 (zoom review: 2× piksel)'),
        time: z.number().finite().min(0).max(600000).optional().describe('seek animasi ms; tanpa nilai = poster default akhir animasi'),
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
        query: z.string().describe('kata kunci, mis. "dumbbell", "arrow right", "github"'),
        lib: z.enum(['lucide', 'simple-icons', 'custom']).optional().describe('batasi pustaka: lucide (ikon UI), simple-icons (logo brand), atau custom (ikon milik dokumen aktif; query "*" = semua)'),
        limit: z.number().int().optional().describe('jumlah hasil 1–50 (default 10)'),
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
              name: z.string().optional().describe('nama ikon: huruf kecil/angka/tanda hubung, mis. "logo-kopi"; kosong → dari judul SVG'),
              svg: z.string().describe('isi file SVG utuh, mulai dari <svg …>'),
            }).strict(),
          )
          .describe('1–50 ikon'),
        replace: z.boolean().optional().describe('true → ikon dengan nama yang sama diganti gambarnya, dan semua layer yang memakainya ikut berubah'),
        description: z.string().optional().describe('ringkasan untuk riwayat'),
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
        query: z.string().describe('kata kunci foto, mis. "kamar hotel" atau "hotel room"'),
        orientation: z.enum(['landscape', 'portrait', 'square']).optional().describe('orientasi foto'),
        limit: z.number().int().optional().describe('jumlah hasil 1–12 (default 6)'),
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
        path: z.string().optional().describe('path file gambar lokal di mesin daemon (PNG/JPEG/WebP/GIF, ≤12 MB)'),
        dataBase64: z.string().optional().describe('byte gambar sebagai base64 (alternatif path; kirim tepat satu)'),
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
      inputSchema: z.object({ slug: z.string().optional().describe('slug dokumen; kosongkan untuk dokumen aktif sesi (atau dokumen dengan seleksi terakhir)') }).strict(),
    },
    ({ slug }) => guarded(async () => asText(await client.call('/viewer/selection', slug !== undefined ? { slug } : {}))),
  );

  server.registerTool(
    'set_selection',
    {
      annotations: toolAnnotations('set_selection'),
      description: SET_SELECTION_DESCRIPTION,
      inputSchema: z.object({
        addresses: z.array(z.string()).describe('alamat node (ID 8 karakter atau komposit id/id; 0–500; [] = kosongkan seleksi)'),
        slug: z.string().optional().describe('slug dokumen (kosongkan = dokumen aktif sesi)'),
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
        boardId: z.string().optional().describe('ID board; kosongkan untuk board pertama'),
        nodeId: z.string().optional().describe('ID node: bandingkan hanya bounds node ini (bukan bersama boardId)'),
        fromRev: z.number().int().optional().describe('rev "sebelum"; kosongkan untuk rev sebelum tulis terakhir sesi ini'),
        toRev: z.number().int().optional().describe('rev "sesudah" (default rev kini)'),
        since: z.enum(['last', 'session']).optional().describe("tanpa fromRev: 'last' (default) = sebelum tulis terakhir sesi, 'session' = sebelum tulis pertama sesi"),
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
      inputSchema: z.object({ boardId: z.string().optional().describe('ID board; kosongkan untuk semua board dokumen aktif') }).strict(),
    },
    ({ boardId }) =>
      guarded(async () => {
        return asText(await client.call<LayoutCheckData>('/layout-check', boardId ? { boardId } : {}), formatLayoutCheck);
      }),
  );

  // spec-check-autofix: fix_check (deskripsi, format, dan registrasi di fix-check.ts).
  registerFixCheckTool(server, client);

  return server;
}
