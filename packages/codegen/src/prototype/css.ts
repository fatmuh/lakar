// CSS prototype → CSS yang hanya berlaku di dalam komponen ekspor (spec-prototype-tsx-export). Pemecah blok kecil yang
// mempertahankan format asli: yang diubah hanya selektor, sifat milik viewport, dan nama keyframes. Murni.

export type CssItem = {
  /** Spasi dan komentar sebelum item, apa adanya. */
  lead: string;
  /** Selektor, at-rule, atau deklarasi tanpa `;`. */
  head: string;
  /** Isi blok; tanpa ini item adalah pernyataan (`a: b;`, `@import …;`). */
  body?: string;
};

const LEAD = /(?:\s+|\/\*[\s\S]*?\*\/|<!--|-->)*/y;

/** Indeks sesudah string, komentar, atau escape yang mulai di `i`; selain itu `i`. */
function skip(s: string, i: number): number {
  const c = s[i];
  if (c === '\\') return i + 2;
  if (c === '/' && s[i + 1] === '*') {
    const end = s.indexOf('*/', i + 2);
    return end < 0 ? s.length : end + 2;
  }
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < s.length && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
    return j + 1;
  }
  return i;
}

/** Pecah isi stylesheet atau isi blok menjadi item tingkat teratas; `tail` = spasi/komentar penutup. */
export function parseCss(css: string): { items: CssItem[]; tail: string } {
  const items: CssItem[] = [];
  let at = 0;
  for (;;) {
    LEAD.lastIndex = Math.min(at, css.length);
    const lead = LEAD.exec(css)![0];
    let i = at + lead.length;
    if (i >= css.length) return { items, tail: lead };
    const start = i;
    let depth = 0;
    for (; i < css.length; i++) {
      const next = skip(css, i);
      if (next !== i) {
        i = next - 1;
        continue;
      }
      const c = css[i]!;
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth <= 0 && (c === ';' || c === '{' || c === '}')) break;
    }
    const head = css.slice(start, i).trimEnd();
    if (css[i] !== '{') {
      if (head) items.push({ lead, head });
      // Deklarasi terakhir tanpa `;`: spasi sesudahnya milik penutup.
      if (i >= css.length) return { items, tail: css.slice(start + head.length) };
      at = i + 1;
      continue;
    }
    const open = i + 1;
    let level = 1;
    for (i = open; i < css.length && level > 0; i++) {
      const next = skip(css, i);
      if (next !== i) i = next - 1;
      else if (css[i] === '{') level++;
      else if (css[i] === '}') level--;
    }
    items.push({ lead, head, body: css.slice(open, level === 0 ? i - 1 : i) });
    at = i;
  }
}

/** Pecah `s` di pemisah tingkat teratas (di luar kurung dan string). */
export function splitTop(s: string, sep: ',' | ';' = ','): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const next = skip(s, i);
    if (next !== i) {
      i = next - 1;
      continue;
    }
    const c = s[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      out.push(s.slice(from, i));
      from = i + 1;
    }
  }
  out.push(s.slice(from));
  return out.map((x) => x.trim()).filter(Boolean);
}

type Compound = { comb: string; text: string };

/** Selektor → deret compound dengan kombinator sebelumnya (`''`, `' '`, `' > '`, …). */
function compounds(sel: string): Compound[] {
  const out: Compound[] = [];
  let depth = 0;
  let comb = '';
  let text = '';
  const push = () => {
    if (text) out.push({ comb, text });
    text = '';
  };
  for (let i = 0; i < sel.length; i++) {
    const next = skip(sel, i);
    if (next !== i) {
      if (!sel.startsWith('/*', i)) text += sel.slice(i, next);
      i = next - 1;
      continue;
    }
    const c = sel[i]!;
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(c)) {
      const run = /^[\s>+~]+/.exec(sel.slice(i))![0];
      push();
      comb = run.trim() ? ` ${run.trim()} ` : ' ';
      i += run.length - 1;
    } else text += c;
  }
  push();
  return out;
}

const PAGE = /^(html|body|:root|:scope)(?![\w-])/i;
const PAGE_INSIDE = /(^|[\s,(>+~])(?:html|body|:root)(?![\w-])/gi;

export type CssContext = {
  /** Kelas akar komponen, tanpa titik. */
  root: string;
  /** Kelas/atribut yang bisa berada di `<html>`/`<body>` (tema, status menu): aturannya berlaku juga di akar. */
  pageState: (name: string) => boolean;
  /** Nama `@keyframes` → nama baru. */
  keyframes: ReadonlyMap<string, string>;
};

/** Satu selektor → selektor di dalam akar; `page` bila sasarannya `html`/`body` itu sendiri. */
export function scopeSelector(sel: string, ctx: Pick<CssContext, 'root' | 'pageState'>): { page?: 'html' | 'body'; out: string[] } {
  const R = `.${ctx.root}`;
  const parts = compounds(sel);
  let page: 'html' | 'body' | undefined;
  let extra = '';
  while (parts[0] && PAGE.test(parts[0].text)) {
    const { text } = parts.shift()!;
    page = /^body/i.test(text) ? 'body' : 'html';
    extra += text.replace(PAGE, '');
  }
  const rest = parts.map((p) => p.comb + p.text.replace(PAGE_INSIDE, `$1${R}`)).join('');
  // body mengalahkan html di elemen yang sama, seperti pewarisan di halaman aslinya.
  if (page) return parts.length ? { out: [R + extra + rest] } : { page, out: [`${page === 'body' ? 'div' : ''}${R}${extra}`] };
  const first = parts[0]?.text ?? '';
  if (/^(\*|::)/.test(first) && parts.length === 1) return { out: [R + first.replace(/^\*/, ''), `${R} ${rest}`] };
  const named = /^[.#[][\w-]*/.exec(first)?.[0].slice(1);
  return { out: [...(named && ctx.pageState(named) ? [R + rest] : []), `${R} ${rest}`] };
}

/** Sifat yang di halaman asli berlaku pada viewport, bukan pada kotak `html`/`body`. */
const VIEWPORT = /^(overflow(-[xy])?|scroll-(behavior|snap-type|padding(-\w+)*)|overscroll-behavior(-\w+)?|scrollbar-\w+)$/;
const GROUPS = /^@(media|supports|layer|container|starting-style|-moz-document)\b/i;

const decl = (head: string): [prop: string, value: string] => {
  const i = head.indexOf(':');
  return i < 0 ? [head, ''] : [head.slice(0, i).trim(), head.slice(i + 1).trim()];
};

/** Nama keyframes di dalam nilai `animation`/`animation-name`/custom property. */
export function renameKeyframes(prop: string, value: string, names: ReadonlyMap<string, string>): string {
  if (!names.size || !/^(-webkit-)?animation(-name)?$|^--/.test(prop)) return value;
  return value.replace(/"[^"]*"|'[^']*'|-?[A-Za-z_][\w-]*/g, (w) => names.get(w) ?? w);
}

const print = (i: CssItem) => i.lead + i.head + (i.body === undefined ? ';' : ` {${i.body}}`);

/** Isi aturan gaya: deklarasi dan aturan bersarang (relatif ke induknya, jadi tidak diawali akar lagi). */
function nested(body: string, ctx: CssContext): string {
  const { items, tail } = parseCss(body);
  return (
    items
      .map((i) => {
        if (i.body !== undefined) return print({ ...i, head: i.head.startsWith('@') ? i.head : i.head.replace(PAGE_INSIDE, `$1.${ctx.root}`), body: nested(i.body, ctx) });
        const [prop, value] = decl(i.head);
        return print(value && !prop.startsWith('@') ? { lead: i.lead, head: `${prop}: ${renameKeyframes(prop, value, ctx.keyframes)}` } : i);
      })
      .join('') + tail
  );
}

/** Deklarasi `html`/`body`: bagian viewport dipisah; tinggi 100% (rantai html/body) menjadi setinggi layar. */
function pageBody(body: string, page: 'html' | 'body'): { body: string; viewport: string[]; changed: boolean } {
  const { items, tail } = parseCss(body);
  const viewport: string[] = [];
  let changed = false;
  const kept = items.flatMap((i): CssItem[] => {
    if (i.body !== undefined) return [i];
    const [prop, value] = decl(i.head);
    if (VIEWPORT.test(prop) || (page === 'html' && prop === 'font-size')) {
      viewport.push(`${prop}: ${value}`);
      changed = true;
      return [];
    }
    // `fit-content`: latar tetap menutup isi yang lebih tinggi dari layar.
    if (prop === 'height' && /^(100%|100[sdl]?vh)$/.test(value)) {
      changed = true;
      return [{ ...i, head: `height: ${value.replace('%', 'vh')}` }, { lead: ' ', head: 'min-height: fit-content' }];
    }
    if (prop === 'min-height' && value === '100%') {
      changed = true;
      return [{ ...i, head: 'min-height: 100vh' }];
    }
    return [i];
  });
  return { body: kept.length ? kept.map(print).join('') + tail : '', viewport, changed };
}

function rule(item: CssItem, ctx: CssContext): string {
  const scoped = splitTop(item.head).map((s) => (s.includes('::view-transition') ? { out: [s] } : scopeSelector(s, ctx)));
  const pages = scoped.filter((s) => s.page !== undefined);
  const others = scoped.filter((s) => s.page === undefined);
  const join = (list: { out: string[] }[]) => list.flatMap((s) => s.out).join(', ');
  const body = nested(item.body!, ctx);
  if (!pages.length) return print({ ...item, head: join(others), body });
  const split = pageBody(body, pages.some((p) => p.page === 'html') ? 'html' : 'body');
  if (!split.changed) return print({ ...item, head: join(scoped), body });
  const out: string[] = [];
  const line = /\n[ \t]*$/.exec(item.lead)?.[0] ?? '\n';
  const add = (head: string, text: string) => out.push(print({ lead: out.length ? line : item.lead, head, body: text }));
  if (split.body) add(join(pages), split.body);
  if (others.length) add(join(others), body);
  if (split.viewport.length) add(`html:has(${join(pages)})`, ` ${split.viewport.join('; ')}; `);
  return out.join('');
}

/** Batasi stylesheet ke `.root`. `@import` dikembalikan terpisah (menjadi `<link>`), `@charset` dibuang. */
export function scopeCss(css: string, ctx: CssContext): { css: string; imports: string[] } {
  const imports: string[] = [];
  const walk = (text: string): string => {
    const { items, tail } = parseCss(text);
    return (
      items
        .map((i) => {
          if (/^@charset\b/i.test(i.head)) return '';
          const url = /^@import\s+(?:url\(\s*)?["']?([^"')\s]+)["']?\s*\)?\s*$/i.exec(i.head)?.[1];
          if (url) {
            imports.push(url);
            return '';
          }
          if (i.body === undefined) return print(i);
          const frames = /^(@(?:-webkit-)?keyframes\s+)["']?([\w-]+)["']?$/i.exec(i.head);
          if (frames) return print({ ...i, head: frames[1]! + (ctx.keyframes.get(frames[2]!) ?? frames[2]!) });
          if (GROUPS.test(i.head)) return print({ ...i, body: walk(i.body) });
          return i.head.startsWith('@') ? print(i) : rule(i, ctx);
        })
        .join('') + tail
    );
  };
  return { css: walk(css), imports };
}

/** Semua aturan gaya datar (selektor, deklarasi) di dalam grup mana pun; dipakai untuk bertanya tentang isi CSS. */
export function styleRules(css: string): { selectors: string[]; decls: [prop: string, value: string][] }[] {
  return parseCss(css).items.flatMap((i) => {
    if (i.body === undefined) return [];
    if (GROUPS.test(i.head)) return styleRules(i.body);
    if (i.head.startsWith('@')) return [];
    const inner = parseCss(i.body).items;
    return [{ selectors: splitTop(i.head), decls: inner.filter((d) => d.body === undefined).map((d) => decl(d.head)) }, ...inner.filter((d) => d.body !== undefined).flatMap((d) => styleRules(print(d)))];
  });
}

/** Nama `@keyframes` yang didefinisikan. */
export const keyframeNames = (css: string): string[] => [...new Set([...css.matchAll(/@(?:-webkit-)?keyframes\s+["']?([\w-]+)/gi)].map((m) => m[1]!))];

/** Deklarasi atribut `style`. */
export const parseStyle = (style: string): [prop: string, value: string][] => splitTop(style, ';').map(decl).filter(([p, v]) => p && v);

/** Penguji: elemen mungkin kena aturan dengan deklarasi yang cocok `test` (compound terakhir; pseudo/atribut diabaikan). */
export function ruleMatcher(css: string, test: (prop: string, value: string) => boolean): (tag: string, classes: readonly string[], id: string | undefined) => boolean {
  const targets = styleRules(css)
    .filter((r) => r.decls.some(([p, v]) => test(p, v)))
    .flatMap((r) => r.selectors)
    .flatMap((s) => {
      const last = compounds(s).at(-1)?.text;
      if (!last || /::|:(before|after)\b/.test(last)) return [];
      const plain = last.replace(/:[\w-]+(\([^)]*\))?|\[[^\]]*\]/g, '');
      const tag = /^[a-z][\w-]*/i.exec(plain)?.[0].toLowerCase();
      const classes = [...plain.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
      const id = /#([\w-]+)/.exec(plain)?.[1];
      return tag || classes.length || id ? [{ tag, classes, id }] : [];
    });
  return (tag, classes, id) => targets.some((t) => (!t.tag || t.tag === tag) && (!t.id || t.id === id) && t.classes.every((c) => classes.includes(c)));
}
