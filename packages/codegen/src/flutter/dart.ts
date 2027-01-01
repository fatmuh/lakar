// Dart expression IR + deterministic printer for the Flutter target (spec-flutter-codegen). Pure.
// The output style is close to `dart format` (tall style): a call that fits on one line (≤ 80 columns, no child widgets)
// is written inline; otherwise one argument per line with a trailing comma.

/** Constructor/function call: arguments `[name | null, value]` (null = positional). */
export type DCall = { kind: 'call'; fn: string; args: [string | null, DExpr][] };
/** Literal list bertipe (`<Widget>[…]`). */
export type DList = { kind: 'list'; type: string; items: DExpr[] };
/** `left ?? right` (component slot: content from the user, otherwise the master default children). */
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

/** The Dart text holds a text widget (`Text`/`Text.rich`). */
export const hasText = (dart: string): boolean => /\bText(?:\.rich)?\(/.test(dart);

/**
 * An exported widget root that holds text is wrapped in a neutral text style: output `TextStyle`s have `inherit: true`,
 * so without this the app's `DefaultTextStyle` (e.g. Material 3 `bodyMedium` with `letterSpacing: 0.25` under
 * `Scaffold`) is inherited and text gets wider than the design.
 */
export const textReset = (e: DExpr): DExpr => (hasText(flat(e)) ? call('DefaultTextStyle', [['style', 'const TextStyle()'], ['child', e]]) : e);

const LINE = 80;

/** Inline expression when possible (no newline); undefined when it holds a list or is too long. */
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

/** One line without a column limit (body comparison: the result does not depend on literal lengths inside). */
export function flat(e: DExpr): string {
  if (typeof e === 'string') return e;
  if (e.kind === 'or') return `${e.left} ?? ${flat(e.right)}`;
  if (e.kind === 'list') return `<${e.type}>[${e.items.map(flat).join(', ')}]`;
  return `${e.fn}(${e.args.map(([k, v]) => (k === null ? flat(v) : `${k}: ${flat(v)}`)).join(', ')})`;
}

/** Maps every string leaf (print order); `f` may return a new expression for that leaf. */
export function mapLeaves(e: DExpr, f: (s: string) => DExpr): DExpr {
  if (typeof e === 'string') return f(e);
  if (e.kind === 'or') {
    const left = f(e.left);
    return { kind: 'or', left: typeof left === 'string' ? left : flat(left), right: mapLeaves(e.right, f) };
  }
  if (e.kind === 'list') return { kind: 'list', type: e.type, items: e.items.map((i) => mapLeaves(i, f)) };
  return { kind: 'call', fn: e.fn, args: e.args.map(([k, v]): [string | null, DExpr] => [k, mapLeaves(v, f)]) };
}

/** Prints an expression at indentation `depth` (2 spaces per level); the first line without indentation. */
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

/** Number → Dart literal (no exponent, at most 4 decimals; -0 → 0). */
export function num(n: number): string {
  const v = +n.toFixed(4);
  return Object.is(v, -0) ? '0' : String(v);
}

/** Single quoted Dart string literal: escapes `\`, `'`, `$`, and controls. */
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
 * Identifiers that must not be `LakarTokens` field/constant names: Dart reserved words (not built-in/contextual,
 * which are valid field names) and members the class already uses (`ThemeExtension.type`, `copyWith`, `lerp`, …).
 */
export const DART_RESERVED = new Set([
  'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'else', 'enum', 'extends', 'false',
  'final', 'finally', 'for', 'if', 'in', 'is', 'new', 'null', 'rethrow', 'return', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'var', 'void', 'while', 'with', 'await', 'yield',
  'hashCode', 'runtimeType', 'toString', 'noSuchMethod', 'copyWith', 'lerp', 'of', 'modes', 'type', 't', 'other',
]);

/**
 * Class names already used by Flutter (widgets/material/painting) or Lakar helpers: an exported widget with this name
 * gets the suffix `View` so it does not shadow Flutter imports (widgets, or material in the user's project).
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

/** Widget class name safe from clashes with Flutter types. */
export const widgetClassName = (pascal: string): string => (FLUTTER_TYPES.has(pascal) ? `${pascal}View` : pascal);

/** Dart text without single quoted string literal content (detects uses without false matches in content text or SVG). */
export const codeOnly = (dart: string): string => dart.replace(/'(?:[^'\\]|\\.)*'/g, "''");

/** Does the text use the token variable `t` (`t.<field>`)? */
export const usesTokens = (dart: string): boolean => /(?<![\w.$])t\.[a-z]/.test(codeOnly(dart));
