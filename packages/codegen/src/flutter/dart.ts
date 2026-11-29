// IR ekspresi Dart + printer deterministik untuk target Flutter (spec-flutter-codegen). Murni.
// Gaya keluaran mendekati `dart format` (tall style): panggilan yang muat satu baris (≤ 80 kolom, tanpa widget anak)
// ditulis sebaris; selain itu satu argumen per baris dengan koma penutup.

/** Panggilan konstruktor/fungsi: argumen `[nama | null, nilai]` (null = posisional). */
export type DCall = { kind: 'call'; fn: string; args: [string | null, DExpr][] };
/** Literal list bertipe (`<Widget>[…]`). */
export type DList = { kind: 'list'; type: string; items: DExpr[] };
/** `left ?? right` (slot komponen: isi dari pemakai, selain itu anak default master). */
export type DOr = { kind: 'or'; left: string; right: DExpr };
/** Ekspresi mentah (literal, akses field token, operasi aritmetika). */
export type DExpr = string | DCall | DList | DOr;

export const call = (fn: string, args: [string | null, DExpr | undefined][] = []): DCall => ({
  kind: 'call',
  fn,
  args: args.filter((a): a is [string | null, DExpr] => a[1] !== undefined),
});
export const list = (type: string, items: DExpr[]): DList => ({ kind: 'list', type, items });
export const orElse = (left: string, right: DExpr): DOr => ({ kind: 'or', left, right });

/** Teks Dart memuat widget teks (`Text`/`Text.rich`). */
export const hasText = (dart: string): boolean => /\bText(?:\.rich)?\(/.test(dart);

/**
 * Akar widget hasil ekspor yang memuat teks dibungkus gaya teks netral: `TextStyle` keluaran ber-`inherit: true`,
 * sehingga tanpa ini `DefaultTextStyle` aplikasi (mis. `bodyMedium` Material 3 dengan `letterSpacing: 0.25` di bawah
 * `Scaffold`) ikut terwarisi dan teks melebar dari desain.
 */
export const textReset = (e: DExpr): DExpr => (hasText(flat(e)) ? call('DefaultTextStyle', [['style', 'const TextStyle()'], ['child', e]]) : e);

const LINE = 80;

/** Ekspresi sebaris bila mungkin (tanpa baris baru); undefined bila memuat list atau terlalu panjang. */
function inline(e: DExpr): string | undefined {
  if (typeof e === 'string') return e.includes('\n') ? undefined : e;
  if (e.kind === 'or') {
    const r = inline(e.right);
    return r === undefined ? undefined : `${e.left} ?? ${r}`;
  }
  if (e.kind === 'list') {
    const items = e.items.map(inline);
    if (items.some((i) => i === undefined || i.includes('('))) return undefined;
    return `<${e.type}>[${items.join(', ')}]`;
  }
  const parts: string[] = [];
  for (const [k, v] of e.args) {
    const s = inline(v);
    if (s === undefined) return undefined;
    parts.push(k === null ? s : `${k}: ${s}`);
  }
  return `${e.fn}(${parts.join(', ')})`;
}

/** Satu baris tanpa batas kolom (pembanding badan: hasilnya tidak bergantung pada panjang literal di dalamnya). */
export function flat(e: DExpr): string {
  if (typeof e === 'string') return e;
  if (e.kind === 'or') return `${e.left} ?? ${flat(e.right)}`;
  if (e.kind === 'list') return `<${e.type}>[${e.items.map(flat).join(', ')}]`;
  return `${e.fn}(${e.args.map(([k, v]) => (k === null ? flat(v) : `${k}: ${flat(v)}`)).join(', ')})`;
}

/** Petakan setiap daun string (urut cetak); `f` boleh mengembalikan ekspresi baru untuk daun itu. */
export function mapLeaves(e: DExpr, f: (s: string) => DExpr): DExpr {
  if (typeof e === 'string') return f(e);
  if (e.kind === 'or') {
    const left = f(e.left);
    return { kind: 'or', left: typeof left === 'string' ? left : flat(left), right: mapLeaves(e.right, f) };
  }
  if (e.kind === 'list') return { kind: 'list', type: e.type, items: e.items.map((i) => mapLeaves(i, f)) };
  return { kind: 'call', fn: e.fn, args: e.args.map(([k, v]): [string | null, DExpr] => [k, mapLeaves(v, f)]) };
}

/** Cetak ekspresi pada indentasi `depth` (2 spasi per level); baris pertama tanpa indentasi. */
export function print(e: DExpr, depth = 0, prefix = 0): string {
  const one = inline(e);
  if (one !== undefined && depth * 2 + prefix + one.length <= LINE) return one;
  const pad = '  '.repeat(depth + 1);
  const end = '  '.repeat(depth);
  if (typeof e === 'string') return e;
  if (e.kind === 'or') return `${e.left} ?? ${print(e.right, depth, prefix + e.left.length + 4)}`;
  if (e.kind === 'list') return `<${e.type}>[\n${e.items.map((i) => `${pad}${print(i, depth + 1)},\n`).join('')}${end}]`;
  if (!e.args.length) return `${e.fn}()`;
  const lines = e.args.map(([k, v]) => {
    const head = k === null ? '' : `${k}: `;
    return `${pad}${head}${print(v, depth + 1, head.length)},\n`;
  });
  return `${e.fn}(\n${lines.join('')}${end})`;
}

/** Angka → literal Dart (tanpa eksponen, maksimal 4 desimal; -0 → 0). */
export function num(n: number): string {
  const v = +n.toFixed(4);
  return Object.is(v, -0) ? '0' : String(v);
}

/** Literal string Dart satu kutip: escape `\`, `'`, `$`, dan kontrol. */
export function str(s: string): string {
  let out = "'";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === "'") out += "\\'";
    else if (ch === '$') out += '\\$';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029) out += `\\u{${c.toString(16)}}`;
    else out += ch;
  }
  return `${out}'`;
}

/** Hex `#RRGGBB[AA]` → `Color(0xAARRGGBB)`; selain hex → undefined. */
export function colorLit(hex: unknown): string | undefined {
  if (typeof hex !== 'string') return undefined;
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex);
  if (!m) return undefined;
  return `Color(0x${(m[2] ?? 'FF').toUpperCase()}${m[1]!.toUpperCase()})`;
}

/**
 * Identifier yang tidak boleh menjadi nama field/konstanta `LakarTokens`: kata cadangan Dart (bukan built-in/kontekstual,
 * yang sah sebagai nama field) dan anggota yang sudah dipakai kelas (`ThemeExtension.type`, `copyWith`, `lerp`, …).
 */
export const DART_RESERVED = new Set([
  'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extends', 'false',
  'final', 'finally', 'for', 'if', 'in', 'is', 'new', 'null', 'rethrow', 'return', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'var', 'void', 'while', 'with', 'await', 'yield',
  'hashCode', 'runtimeType', 'toString', 'noSuchMethod', 'copyWith', 'lerp', 'of', 'modes', 'type', 't', 'other',
]);

/**
 * Nama kelas yang sudah dipakai Flutter (widgets/material/painting) atau helper Lakar: widget hasil ekspor dengan nama
 * ini mendapat sufiks `View` agar tidak membayangi impor Flutter (widgets, atau material di proyek pemakai).
 */
export const FLUTTER_TYPES = new Set([
  'Align', 'Alignment', 'AppBar', 'Badge', 'Banner', 'Border', 'BorderRadius', 'BorderSide', 'BoxDecoration', 'BoxShadow',
  'Builder', 'Card', 'Center', 'Checkbox', 'Chip', 'CircleAvatar', 'ClipRRect', 'ClipRect', 'Color', 'Column', 'Constraints', 'Container',
  'DecoratedBox', 'Dialog', 'Divider', 'Drawer', 'EdgeInsets', 'Expanded', 'Flex', 'Flexible', 'FontFeature', 'FontWeight',
  'Form', 'Hero', 'Icon', 'IconButton', 'Image', 'IntrinsicHeight', 'IntrinsicWidth', 'Key', 'ListTile', 'ListView',
  'Material', 'Navigator', 'Offset', 'Opacity', 'Overlay', 'Padding', 'Placeholder', 'Positioned', 'Radio', 'Rect',
  'RichText', 'Row', 'Scaffold', 'Semantics', 'Shadow', 'Size', 'SizedBox', 'Slider', 'Spacer', 'Stack', 'Switch', 'Tab',
  'Table', 'Text', 'TextSpan', 'TextStyle', 'Theme', 'Title', 'Tooltip', 'Transform', 'Visibility', 'Widget', 'Wrap',
  'SvgPicture', 'LakarTokens', 'LakarTheme', 'LakarPinned', 'LakarPin', 'LakarLinearAngle', 'LakarRadialEllipse', 'LakarConicFrom', 'LakarScroll', 'SingleChildScrollView',
]);

/** Nama kelas widget aman dari bentrok dengan tipe Flutter. */
export const widgetClassName = (pascal: string): string => (FLUTTER_TYPES.has(pascal) ? `${pascal}View` : pascal);

/** Teks Dart tanpa isi literal string satu kutip (deteksi pemakaian tanpa salah cocok di teks konten atau SVG). */
export const codeOnly = (dart: string): string => dart.replace(/'(?:[^'\\]|\\.)*'/g, "''");

/** Teks memakai variabel token `t` (`t.<field>`)? */
export const usesTokens = (dart: string): boolean => /(?<![\w.$])t\.[a-z]/.test(codeOnly(dart));
