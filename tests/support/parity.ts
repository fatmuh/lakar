// Pure helpers of the code export pixel parity test (kode-4 spec): R5 threshold, CSS modules bundler simulation (class scoping +
// CSS order following ESM import evaluation order), export page, and document/file mutations for tests. No IO.
// The parts needing Chromium, Tailwind, and React are in `tests/codegen-parity.test.ts`.

/** Maximum channel difference per pixel (0..255) still counted as equal (antialiasing and subpixel rounding). */
export const PARITY_TOLERANCE = 24;
/** Maximum ratio of differing pixels (> tolerance) to the compared area: below 1% (R5). */
export const PARITY_MAX_RATIO = 0.01;

/** Passes the R5 limit: ratio of differing pixels to the area < 1%. */
export const withinParity = (ratio: number): boolean => Number.isFinite(ratio) && ratio >= 0 && ratio < PARITY_MAX_RATIO;

export type ExportFile = { path: string; contents: string };

/** Rule line of a codegen CSS module: `.class {` or `.class::after {`. */
const RULE_LINE = /^(\s*)\.([A-Za-z_][\w-]*)(::after)? \{$/;
/** The class in front of `[data-lakar-…]`, at the start of a selector in a one-line rule. */
const ROOT_CLASS = /(^|[{},])\.([A-Za-z_][\w-]*)(?= ?(?::is\()?\[data-lakar-)/g;

/**
 * CSS modules scoping like a bundler: every class selector `.name` is replaced with `.<scoped(name)>`. Only selector
 * lines are touched (values like `0.5` or `url(a.png)` are not), because codegen modules only hold flat class
 * rules. The motion rules of a board with switches are one line each and start their selectors with the root class.
 * A rule line of another shape → Error (the module format changed, the helper must be updated).
 */
export function scopeCssModule(css: string, scoped: (name: string) => string): string {
  return css
    .split('\n')
    .map((line) => {
      if (/^[.@].*\}$/.test(line)) return line.replace(ROOT_CLASS, (_m, before: string, name: string) => `${before}.${scoped(name)}`);
      if (!line.endsWith('{')) return line;
      if (/^@media \(max-width: \d+(?:\.\d+)?px\) \{$/.test(line)) return line;
      const m = RULE_LINE.exec(line);
      if (!m) throw new Error(`scopeCssModule: unknown selector ${JSON.stringify(line)}`);
      return `${m[1]}.${scoped(m[2]!)}${m[3] ?? ''} {`;
    })
    .join('\n');
}

/** Class names in a CSS module (order of appearance, unique). */
export function cssModuleClasses(css: string): string[] {
  const out = new Set<string>();
  for (const line of css.split('\n')) {
    const m = RULE_LINE.exec(line);
    if (m) out.add(m[2]!);
  }
  return [...out];
}

const IMPORT_LINE = /^import (?!type )[^;]*? from '(\.{1,2}\/[^']+)';$/gm;

const joinPath = (fromFile: string, spec: string): string => {
  const parts = fromFile.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
};

/**
 * CSS module order in the bundle: ESM import evaluation order from `entry` (depth-first, imports processed in order,
 * visited modules skipped), the same CSS order Vite/webpack write. An import without an extension
 * is looked up as `.tsx`.
 */
export function cssModuleOrder(files: readonly ExportFile[], entry: string): string[] {
  const byPath = new Map(files.map((f) => [f.path, f.contents]));
  const seen = new Set<string>();
  const out: string[] = [];
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (path.endsWith('.css')) {
      out.push(path);
      return;
    }
    // Script files (lakar-motion, lakar-states) have no styles.
    if (byPath.has(path.replace(/\.tsx$/, '.ts'))) return;
    const src = byPath.get(path);
    if (src === undefined) throw new Error(`cssModuleOrder: file ${path} does not exist`);
    for (const m of src.matchAll(IMPORT_LINE)) {
      const target = joinPath(path, m[1]!);
      visit(target.endsWith('.css') ? target : `${target}.tsx`);
    }
  };
  visit(entry);
  return out;
}

export type PageFace = { family: string; weight: number; style: 'normal' | 'italic'; url: string; unicodeRange?: string | undefined };

/** `@font-face` equivalent to the FontFace the render registers (`fonts.ts`: woff2, weight, style, unicode-range). */
export function fontFaceCss(faces: readonly PageFace[]): string {
  return faces
    .map(
      (f) =>
        `@font-face {\n  font-family: ${JSON.stringify(f.family)};\n  src: url(${JSON.stringify(f.url)}) format("woff2");\n` +
        `  font-weight: ${f.weight};\n  font-style: ${f.style};\n  font-display: block;\n${f.unicodeRange ? `  unicode-range: ${f.unicodeRange};\n` : ''}}\n`,
    )
    .join('');
}

/**
 * Export page: same base styles as the render harness page (`html,body{margin:0;padding:0;background:transparent}`),
 * then fonts and app CSS, then the component markup in `#root`. `wrapper` (optional) wraps the markup.
 */
export function exportPageHtml(opts: { css: string; fonts: string; body: string; wrapperStyle?: string | undefined }): string {
  const body = opts.wrapperStyle === undefined ? opts.body : `<div id="wrap" style="${opts.wrapperStyle}">${opts.body}</div>`;
  return (
    '<!doctype html><html><head><meta charset="utf-8"><title>export parity</title>' +
    '<style>html,body{margin:0;padding:0;background:transparent}</style>' +
    `<style>${opts.fonts}</style><style>${opts.css}</style></head><body><div id="root">${body}</div></body></html>`
  );
}

type Json = unknown;

/**
 * A document copy without `mesh` fill layers (codegen skips them with a `mesh-fill` warning): the reference render for
 * boards with mesh is compared with what is really exported. Walks every `fills` key (node, override).
 */
export function withoutMeshFills<T>(doc: T): T {
  return withoutFillTypes(doc, ['mesh']);
}

/** A document copy without fills of type `types` (reference for targets that skip that fill with a warning). */
export function withoutFillTypes<T>(doc: T, types: readonly string[]): T {
  const walk = (v: Json): Json => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    const out: Record<string, Json> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = k === 'fills' && Array.isArray(x) ? x.filter((f) => !(f && typeof f === 'object' && types.includes(String((f as { type?: unknown }).type)))).map(walk) : walk(x);
    }
    return out;
  };
  return walk(doc) as T;
}

/** Synthetic instance id for the master export reference (not used by fixtures). */
export const DEFAULT_INSTANCE_ID = 'CgParDf1';

/**
 * Master export reference: the exported component = the master with default props, while a master on canvas is shown
 * as a stored node (bind `visible` and other default values are not applied to the master itself). This document
 * copy inserts a default instance of the master as the first child of the master parent (the parent start position stays
 * an integer; next to a hug node, a fractional width would shift antialiasing), so the layout
 * context is the same. Master not found → Error.
 */
export function withDefaultInstance<T>(doc: T, masterId: string): T {
  const next = structuredClone(doc) as { pages: { children: unknown[] }[] };
  const visit = (list: unknown[]): boolean => {
    const i = list.findIndex((n) => (n as { id?: unknown }).id === masterId);
    if (i >= 0) {
      const m = list[i] as { name: string };
      list.splice(0, 0, { type: 'instance', id: DEFAULT_INSTANCE_ID, name: `${m.name} / default`, componentId: masterId });
      return true;
    }
    return list.some((n) => Array.isArray((n as { children?: unknown }).children) && visit((n as { children: unknown[] }).children));
  };
  if (!next.pages.some((p) => visit(p.children))) throw new Error(`withDefaultInstance: master ${masterId} does not exist`);
  return next as T;
}

/** A document copy with token values replaced (`value` and, when present, `modes`). Unknown token → Error. */
export function withTokenValues<T extends { tokens?: Record<string, { value: unknown; modes?: Record<string, unknown> }> }>(
  doc: T,
  values: Record<string, { value: unknown; modes?: Record<string, unknown> }>,
): T {
  const next = structuredClone(doc);
  for (const [name, v] of Object.entries(values)) {
    const t = next.tokens?.[name];
    if (!t) throw new Error(`withTokenValues: token ${name} does not exist`);
    t.value = v.value;
    if (v.modes) t.modes = { ...t.modes, ...v.modes };
  }
  return next;
}

/**
 * Deliberate output regression (to prove the parity test is sensitive): padding shorthands are dropped, i.e. the
 * `padding: …;` lines in CSS modules and `p-[…]` classes in Tailwind TSX (replaced by `p-[0px]`). Codegen always writes padding
 * as a shorthand (`frameDecls`); longhands are not touched. Returns the new files and the number dropped
 * (the caller ensures > 0, so a padding format change makes the test fail instead of passing silently).
 */
export function dropPadding(files: readonly ExportFile[]): { files: ExportFile[]; removed: number } {
  let removed = 0;
  const out = files.map((f) => {
    if (f.path.endsWith('.module.css')) {
      const contents = f.contents.replace(/^ {2}padding: [^;]+;\n/gm, () => (removed++, ''));
      return { ...f, contents };
    }
    if (f.path.endsWith('.tsx')) {
      const contents = f.contents.replace(/(?<=["` ])p-\[[^\]\s"`]+\](?=[ "`$])/g, () => (removed++, 'p-[0px]'));
      return { ...f, contents };
    }
    return f;
  });
  return { files: out, removed };
}
