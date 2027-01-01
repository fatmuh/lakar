// HTML tree (parse5) → JSX text (spec-prototype-tsx-export). Attributes use React names, spaces visible in the
// page are kept, and what has no JSX equivalent is recorded through `JsxContext`. Pure.
import type { DefaultTreeAdapterTypes as P5 } from 'parse5';
import { serialize } from 'parse5';
import { parseStyle, renameKeyframes } from './css.js';

export type JsxContext = {
  keyframes: ReadonlyMap<string, string>;
  /** The element may be shown inline by CSS (the surrounding spaces are visible). */
  inline: Matcher;
  /** The element may use `white-space: pre*` (newlines are visible). */
  pre: Matcher;
  /** Registers an inline handler; returns the `data-on` marker, or undefined when dropped. */
  handler: (type: string, code: string) => string | undefined;
  warn: (code: string, message: string) => void;
  usesStyleCast: () => void;
};
type Matcher = (tag: string, classes: readonly string[], id: string | undefined) => boolean;

const SVG = 'http://www.w3.org/2000/svg';
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const INLINE = new Set('a abbr b bdi bdo cite code data del dfn em i ins kbd label mark q s samp small span strong sub sup time u var'.split(' '));
const BLOCK = new Set(
  'address article aside blockquote body dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul style script template'.split(' '),
);
/** Parents that must not have space text. */
const NO_TEXT = new Set('table thead tbody tfoot tr colgroup select optgroup datalist picture video audio ul ol dl svg g defs'.split(' '));

/** React names that differ from the HTML names. */
const RENAMED: Record<string, string> = Object.fromEntries(
  (
    'className=class htmlFor=for acceptCharset=accept-charset httpEquiv=http-equiv tabIndex readOnly maxLength minLength colSpan rowSpan cellPadding cellSpacing autoComplete autoFocus autoPlay autoCapitalize autoCorrect playsInline srcSet srcLang srcDoc crossOrigin referrerPolicy fetchPriority dateTime encType formAction formMethod formNoValidate formTarget noValidate inputMode enterKeyHint contentEditable spellCheck useMap isMap allowFullScreen frameBorder hrefLang noModule controlsList disablePictureInPicture popoverTarget popoverTargetAction accessKey itemProp itemScope itemType itemID itemRef'
  )
    .split(' ')
    .map((s) => {
      const [react, html] = s.split('=');
      return [html ?? react!.toLowerCase(), react!];
    }),
);
const SAME = new Set(
  'id title lang dir role hidden href target rel download type name value placeholder required disabled checked selected multiple min max step pattern size rows cols wrap form list accept action method src alt width height sizes loading decoding media controls loop muted poster preload kind label default open cite start reversed span scope headers draggable translate slot is inert popover async defer'.split(' '),
);
const BOOLEAN = new Set('disabled required checked selected multiple hidden readOnly autoFocus autoPlay playsInline controls loop muted open reversed formNoValidate noValidate allowFullScreen default itemScope inert async defer isMap disablePictureInPicture'.split(' '));
const NUMBER = new Set('tabIndex maxLength minLength colSpan rowSpan rows cols size span start'.split(' '));

/** JS string literal in source style. */
export const str = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}'`;
/** Template literal content. */
export const template = (s: string): string => `\`${s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\``;

const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : str(k));
const camel = (s: string) => s.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** `style` attribute → React style object. */
export function styleObject(style: string, ctx: Pick<JsxContext, 'keyframes' | 'warn' | 'usesStyleCast'>): string | undefined {
  const out = new Map<string, string>();
  for (const [prop, raw] of parseStyle(style)) {
    const value = renameKeyframes(prop, raw, ctx.keyframes);
    const clean = value.replace(/\s*!important$/i, '');
    if (clean !== value) ctx.warn('style-important', `Inline style "${prop}: ${value}" lost !important: React inline styles don't support it.`);
    const name = prop.startsWith('--') ? prop : camel(prop.toLowerCase().replace(/^-ms-/, 'ms-').replace(/^-/, ''));
    const react = !prop.startsWith('--') && /^-(webkit|moz|o)-/i.test(prop) ? name.charAt(0).toUpperCase() + name.slice(1) : name;
    out.delete(react);
    out.set(react, clean);
  }
  if (!out.size) return undefined;
  const custom = [...out.keys()].some((k) => k.startsWith('--'));
  if (custom) ctx.usesStyleCast();
  return `{ ${[...out].map(([k, v]) => `${key(k)}: ${str(v)}`).join(', ')} }${custom ? ' as CSSProperties' : ''}`;
}

/** JSX attribute value; one with special characters becomes a string expression. */
export const attrValue = (v: string) => (/["&\\\n\r{}<>]/.test(v) ? `{${str(v)}}` : `"${v}"`);

export const attrOf = (el: P5.Element, name: string): string | undefined => el.attrs.find((a) => a.name === name && !a.prefix)?.value;
export const classesOf = (el: P5.Element): string[] => (attrOf(el, 'class') ?? '').split(/\s+/).filter(Boolean);
export const isElement = (n: P5.Node): n is P5.Element => 'tagName' in n;
const isText = (n: P5.Node): n is P5.TextNode => n.nodeName === '#text';
export const textOf = (el: P5.Element): string => el.childNodes.filter(isText).map((t) => t.value).join('');

/** Element attributes → JSX attribute list. */
export function attributes(el: P5.Element, ctx: JsxContext): string[] {
  const svg = el.namespaceURI === SVG;
  const custom = !svg && el.tagName.includes('-');
  const out: string[] = [];
  const spread: [string, string][] = [];
  const marks: string[] = [];
  for (const a of el.attrs) {
    const name = a.prefix ? `${a.prefix}:${a.name}` : a.name;
    const value = a.value;
    if (/^on[a-z]+$/.test(name)) {
      const mark = ctx.handler(name.slice(2), value);
      if (mark) marks.push(mark);
      continue;
    }
    if (name === 'style') {
      const s = styleObject(value, ctx);
      if (s) out.push(`style={${s}}`);
      continue;
    }
    if (/^(aria|data)-[\w-]+$/.test(name)) {
      out.push(`${name}=${attrValue(value)}`);
      continue;
    }
    if (custom) {
      if (/^[A-Za-z][\w-]*$/.test(name)) out.push(`${name}=${attrValue(value)}`);
      else spread.push([name, value]);
      continue;
    }
    if (svg && !RENAMED[name]) {
      if (name === 'xmlns' || name.startsWith('xmlns:')) continue;
      const react = name.replace(/[-:]([a-z])/g, (_, c: string) => c.toUpperCase());
      if (/^[A-Za-z]\w*$/.test(react)) out.push(`${react}=${attrValue(value)}`);
      else spread.push([name, value]);
      continue;
    }
    // Initial value the user may change: React calls it `default*`.
    if (el.tagName === 'input' && name === 'checked') {
      out.push('defaultChecked');
      continue;
    }
    if (el.tagName === 'input' && name === 'value' && !/^(button|submit|reset|hidden|checkbox|radio|image)$/.test(attrOf(el, 'type') ?? '')) {
      out.push(`defaultValue=${attrValue(value)}`);
      continue;
    }
    if (el.tagName === 'option' && name === 'selected') continue;
    const react = RENAMED[name] ?? (SAME.has(name) ? name : undefined);
    if (react === 'contentEditable') {
      out.push(`contentEditable=${attrValue(value || 'true')}`, 'suppressContentEditableWarning');
    } else if (react && BOOLEAN.has(react)) out.push(react);
    else if (react && NUMBER.has(react) && /^-?\d+$/.test(value)) out.push(`${react}={${value}}`);
    else if (react) out.push(`${react}=${attrValue(value)}`);
    // Short Alpine directives (`@click`, `:class`) are invalid in JSX; the long form is valid through spread.
    else spread.push([name.replace(/^@/, 'x-on:').replace(/^:/, 'x-bind:'), value]);
  }
  if (el.tagName === 'select') {
    const picked = options(el).filter((o) => attrOf(o, 'selected') !== undefined).map((o) => attrOf(o, 'value') ?? textOf(o).trim());
    if (picked.length) out.push(attrOf(el, 'multiple') !== undefined ? `defaultValue={[${picked.map(str).join(', ')}]}` : `defaultValue=${attrValue(picked.at(-1)!)}`);
  }
  if (marks.length) out.push(`data-on="${marks.join(' ')}"`);
  if (spread.length) out.push(`{...{ ${spread.map(([k, v]) => `${key(k)}: ${str(v)}`).join(', ')} }}`);
  return out;
}

const options = (el: P5.Element): P5.Element[] => el.childNodes.filter(isElement).flatMap((c) => (c.tagName === 'option' ? [c] : options(c)));

const jsxText = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[{}]/g, (c) => `{'${c}'}`)
    .replace(/\u00a0/g, '&nbsp;');

/** Printed children; `space` = one visible space. */
type Piece = { kind: 'space' } | { kind: 'text'; text: string } | { kind: 'block'; lines: string[]; inline: boolean };

function pieces(parent: P5.Element, ctx: JsxContext, pre: boolean): Piece[] {
  const inlineEl = (n: P5.Node | undefined): boolean => {
    if (!n) return false;
    if (isText(n)) return true;
    if (!isElement(n)) return false;
    return !BLOCK.has(n.tagName) || ctx.inline(n.tagName, classesOf(n), attrOf(n, 'id')) || /display\s*:\s*inline/.test(attrOf(n, 'style') ?? '');
  };
  const kids = parent.childNodes.filter((n) => isElement(n) || isText(n) || n.nodeName === '#comment');
  const solid = kids.filter((n) => n.nodeName !== '#comment');
  const openEnded = INLINE.has(parent.tagName);
  const out: Piece[] = [];
  for (const n of kids) {
    if (n.nodeName === '#comment') {
      const text = (n as P5.CommentNode).data.trim().replace(/\*\//g, '* /');
      if (text) out.push({ kind: 'block', inline: false, lines: `{/* ${text} */}`.split('\n').map((l) => l.trim()) });
      continue;
    }
    if (isElement(n)) {
      const lines = element(n, ctx, pre);
      if (lines.length) out.push({ kind: 'block', lines, inline: inlineEl(n) });
      continue;
    }
    if (pre) {
      out.push({ kind: 'block', inline: true, lines: [`{${str((n as P5.TextNode).value)}}`] });
      continue;
    }
    const value = (n as P5.TextNode).value.replace(/[ \t\n\r\f]+/g, ' ');
    const at = solid.indexOf(n);
    const before = inlineEl(solid[at - 1]) || (at === 0 && openEnded);
    const after = inlineEl(solid[at + 1]) || (at === solid.length - 1 && openEnded);
    if (value === ' ') {
      if (before && after && !NO_TEXT.has(parent.tagName)) out.push({ kind: 'space' });
      continue;
    }
    if (value.startsWith(' ') && before) out.push({ kind: 'space' });
    out.push({ kind: 'text', text: jsxText(value.trim()) });
    if (value.endsWith(' ') && after) out.push({ kind: 'space' });
  }
  return out;
}

const WIDTH = 110;

/** Element → JSX lines without outer indentation. Empty = not printed (script, style, metadata; handled by the caller). */
export function element(el: P5.Element, ctx: JsxContext, parentPre = false): string[] {
  const tag = el.tagName;
  if (tag === 'script' && (el as { lakarData?: boolean }).lakarData !== true) return [];
  if (/^(title|meta|base|noscript)$/.test(tag) && el.namespaceURI !== SVG) return [];
  if (tag === 'link' || (tag === 'style' && (el as { lakarData?: boolean }).lakarData !== true)) return [];
  const attrs = attributes(el, ctx);
  const raw = tag === 'template' ? serialize((el as P5.Template).content) : tag === 'script' || tag === 'style' ? textOf(el) : undefined;
  if (raw !== undefined) attrs.push(`dangerouslySetInnerHTML={{ __html: ${raw.includes('\n') ? template(raw) : str(raw)} }}`);
  if (tag === 'textarea' && textOf(el)) attrs.push(`defaultValue=${attrValue(textOf(el))}`);
  const pre = parentPre || tag === 'pre' || ctx.pre(tag, classesOf(el), attrOf(el, 'id')) || /white-space\s*:\s*(pre|break-spaces)/.test(attrOf(el, 'style') ?? '');
  const kids = raw !== undefined || tag === 'textarea' || VOID.has(tag) ? [] : pieces(el, ctx, pre);

  const flat = `<${[tag, ...attrs].join(' ')}`;
  const long = attrs.length > 1 && flat.length > WIDTH;
  const open = (end: string) => (long ? [`<${tag}`, ...attrs.map((a) => `  ${a}`), end.trim()] : [flat + end]);
  if (!kids.length) return open(' />');
  return wrap(open('>'), kids, `</${tag}>`);
}

/** Prints children between tags; visible spaces become `{' '}` so JSX does not drop them. */
export function wrap(open: string[], kids: readonly Piece[], close: string): string[] {
  if (!kids.length) return [...open.slice(0, -1), open.at(-1)! + close];
  const single = kids.every((k) => k.kind !== 'block' || (k.inline && k.lines.length === 1));
  if (single && open.length === 1) {
    const inner = kids.map((k) => (k.kind === 'space' ? ' ' : k.kind === 'text' ? k.text : k.lines[0]!)).join('');
    const one = open[0]! + inner + close;
    if (one.length <= WIDTH && inner === inner.trim()) return [one];
  }
  const body: string[] = [];
  for (const k of kids) {
    if (k.kind === 'space') {
      if (body.length) body[body.length - 1] += "{' '}";
      else body.push("{' '}");
    } else if (k.kind === 'text') body.push(k.text);
    else body.push(...k.lines);
  }
  return [...open, ...body.map((l) => `  ${l}`), close];
}

/** `<body>` content as children of the root element. */
export const bodyPieces = (body: P5.Element, ctx: JsxContext): Piece[] => pieces(body, ctx, false);
