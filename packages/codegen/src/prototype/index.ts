// Code prototype (agent-written HTML) → one self-contained React `.tsx` component (spec-prototype-tsx-export). Used by the viewer
// dialog and the `export_code` tool, so the results are the same. A separate subpath from `@lakar/codegen` because it brings HTML
// and JS parsers; the viewer loads it when the dialog opens. Pure and deterministic; prototype code is never executed.
import { prototypeAssets, type CodePrototype } from '@lakar/schema';
import { parse as parseHtml, type DefaultTreeAdapterTypes as P5 } from 'parse5';
import { pascalName, words } from '../names.js';
import { keyframeNames, ruleMatcher, scopeCss, styleRules } from './css.js';
import { attrOf, attributes, attrValue, bodyPieces, classesOf, isElement, str, styleObject, template, textOf, wrap, type JsxContext } from './jsx.js';
import { importModuleSource, loadScriptSource, scopeSource, SHADOWED, type HelperNames, type Shadowed } from './runtime.js';
import { emitScript, readHandler, readScript, type ScriptInfo } from './script.js';

export type PrototypeExportWarning = { code: string; message: string };
export type PrototypeExportAsset = {
  /** Document asset id (`/assets/<id>`). */
  id: string;
  /** File location in the project, e.g. `public/hero/3f2a….png`. */
  path: string;
};
export type PrototypeExport = {
  /** Component name; its file is `<name>.tsx`. */
  name: string;
  file: { path: string; contents: string };
  assets: PrototypeExportAsset[];
  warnings: PrototypeExportWarning[];
};
export type PrototypeExportOptions = {
  /** Asset id → file extension. Given = image addresses become `/<name>/<file>`; empty = `/assets/<id>` is left. */
  assets?: ReadonlyMap<string, string> | undefined;
};

const JS_TYPES = /^$|^(text|application)\/(x-)?(java|ecma)script$/i;
const BABEL = /^text\/(babel|jsx)$/i;

const all = (root: P5.ParentNode): P5.Element[] => root.childNodes.filter(isElement).flatMap((e) => [e, ...all(e)]);
const indent = (lines: readonly string[], by: string) => lines.map((l) => (l ? by + l : l));
/** Strip the common indentation. */
function dedent(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const base = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length), Infinity);
  return lines.map((l) => (l.trim() ? l.slice(base) : '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** `Hero prototype` → `Hero`. */
export const prototypeComponentName = (name: string): string => {
  const base = name.replace(/\bprototype\b/gi, ' ');
  return words(base).length ? pascalName(base).replace(/^Frame(?=\d)/, 'Prototype') : 'Prototype';
};

export function exportPrototype(prototype: Pick<CodePrototype, 'name'> & { html: string }, opts: PrototypeExportOptions = {}): PrototypeExport {
  const name = prototypeComponentName(prototype.name);
  const slug = words(name).join('-');
  const warnings: PrototypeExportWarning[] = [];
  const warn = (code: string, message: string) => {
    if (!warnings.some((w) => w.code === code && w.message === message)) warnings.push({ code, message });
  };

  // Document images.
  let html = prototype.html;
  const assets: PrototypeExportAsset[] = [];
  for (const id of prototypeAssets(html)) {
    const ext = opts.assets?.get(id);
    if (opts.assets && ext === undefined) warn('asset-missing', `Image ${id.slice(0, 12)} could not be read; its address is left as /assets/….`);
    if (ext === undefined) continue;
    const file = `${id.slice(0, 16)}.${ext}`;
    assets.push({ id, path: `public/${slug}/${file}` });
    html = html.replaceAll(`/assets/${id}`, `/${slug}/${file}`);
  }

  const doc = parseHtml(html);
  const page = doc.childNodes.filter(isElement).find((e) => e.tagName === 'html')!;
  const head = page.childNodes.filter(isElement).find((e) => e.tagName === 'head');
  const body = page.childNodes.filter(isElement).find((e) => e.tagName === 'body');
  const elements = all(page);

  let root = `${slug}-root`;
  for (let i = 2; html.includes(root); i++) root = `${slug}-root-${i}`;

  // ---- Source: styles, links, scripts ----
  const styles: string[] = [];
  const links: string[][] = [];
  const addLink = (href: string, media?: string) => {
    const at = `href=${attrValue(href)}`;
    if (href && !links.some((l) => l.includes(at))) links.push(['rel="stylesheet"', at, ...(media ? [`media=${attrValue(media)}`] : [])]);
  };
  type Script = { src: string } | { info: ScriptInfo } | { babel: string };
  const classic: Script[] = [];
  const deferred: (Script & { module?: boolean })[] = [];
  let importMap: string | undefined;
  let imports: Record<string, string> = {};
  for (const e of elements) {
    if (e.tagName === 'link' && /\bstylesheet\b/i.test(attrOf(e, 'rel') ?? '')) addLink(attrOf(e, 'href') ?? '', attrOf(e, 'media'));
    if (e.tagName === 'style' && e.namespaceURI !== 'http://www.w3.org/2000/svg') {
      const type = attrOf(e, 'type') ?? '';
      if (type && type !== 'text/css') (e as { lakarData?: boolean }).lakarData = true;
      else {
        const media = attrOf(e, 'media');
        const text = dedent(textOf(e));
        styles.push(media && media !== 'all' ? `@media ${media} {\n${text}\n}` : text);
      }
    } else if (e.tagName === 'style') (e as { lakarData?: boolean }).lakarData = true;
    if (e.tagName !== 'script') continue;
    const type = attrOf(e, 'type') ?? '';
    const src = attrOf(e, 'src');
    if (type === 'importmap') {
      try {
        const map = JSON.parse(textOf(e)) as { imports?: Record<string, string> };
        imports = map.imports ?? {};
        importMap = JSON.stringify({ imports });
      } catch {
        warn('importmap-invalid', 'The import map is not valid JSON and was skipped.');
      }
    } else if (BABEL.test(type)) {
      if (src) warn('babel-src', `The external JSX script ${src} was skipped.`);
      else deferred.push({ babel: textOf(e) });
    } else if (type === 'module') {
      if (src) deferred.push({ src, module: true });
      else {
        const info = readScript(textOf(e));
        if ('error' in info) warn('script-invalid', `A script was skipped because it has a syntax error: ${info.error}`);
        else if (info.code.trim()) deferred.push({ info, module: true });
      }
    } else if (JS_TYPES.test(type)) {
      if (src) (attrOf(e, 'defer') !== undefined || attrOf(e, 'async') !== undefined ? deferred : classic).push({ src });
      else {
        const info = readScript(textOf(e));
        if ('error' in info) warn('script-invalid', `A script was skipped because it can't run as modern JavaScript: ${info.error}`);
        else if (info.code.trim()) classic.push({ info });
      }
    } else (e as { lakarData?: boolean }).lakarData = true;
  }
  const scripts: (Script & { module?: boolean })[] = [...classic, ...deferred];
  const infos = scripts.flatMap((s) => ('info' in s ? [s.info] : []));
  const babel = scripts.flatMap((s) => ('babel' in s ? [s.babel] : []));
  const source = [...infos.map((i) => i.code), ...babel].join('\n');
  const css = styles.join('\n\n');

  // ---- CSS ----
  const pageAttrs = [...page.attrs, ...(body?.attrs ?? [])];
  const pageNames = new Set(pageAttrs.flatMap((a) => (a.name === 'class' ? a.value.split(/\s+/) : [a.name])));
  const touchesPage = /\b(documentElement|body)\b|['"`](html|body|:root)['"`]/.test(source);
  const word = (w: string) => new RegExp(`(?<![\\w-])${w.replace(/[^\w-]/g, '')}(?![\\w-])`).test(source);
  // Names the script sets as a class or attribute (`classList.add('open')`, `dataset.theme`), not just mentions.
  const applied = new Set(infos.flatMap((i) => i.texts.filter((t) => t.length < 200).flatMap((t) => t.split(/\s+/))));
  const dataset = (n: string) => n.startsWith('data-') && source.includes(`dataset.${n.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}`);
  const pageState = (n: string) => pageNames.has(n) || (touchesPage && (applied.has(n) || dataset(n)));
  const keyframes = new Map(keyframeNames(css).filter((k) => !word(k)).map((k) => [k, `${slug}-${k}`]));
  const scoped = scopeCss(css, { root, pageState, keyframes });
  scoped.imports.forEach((u) => addLink(u));
  const rules = styleRules(css);
  const pageDecls = (sel: RegExp) => rules.filter((r) => r.selectors.some((s) => sel.test(s))).flatMap((r) => r.decls);
  const onPage = (test: (prop: string) => boolean, sel: RegExp) => pageDecls(sel).some(([p]) => test(p));
  const margins = pageDecls(/^(body|\*|html\s+body)$/).filter(([p]) => p.startsWith('margin'));
  const edge = /^(\d+)px(?:\s+[\w.]+)?$/.exec(margins.filter(([p]) => p === 'margin').at(-1)?.[1] ?? '')?.[1];
  const gap = margins.length ? 2 * Number(edge ?? 0) : 16;
  const base = [
    'all: initial;',
    'display: block;',
    ...(margins.length ? [] : ['margin: 8px;']),
    // The screen height includes padding, unless the prototype sets its body size itself.
    ...(onPage((p) => /^(min-|max-)?(width|height)$/.test(p), /^(html\s+)?body$/) ? [] : ['box-sizing: border-box;']),
    `min-height: ${gap ? `calc(100vh - ${gap}px)` : '100vh'};`,
  ];
  // Application styles (e.g. a Tailwind reset) do not shape the prototype. SVG and images are excluded: `all: revert`
  // also removes their attributes (`fill`, `width`).
  const reset = [
    "/* Starts from the browser's defaults, so your app's own styles don't change the design. */",
    `.${root} { ${base.join(' ')} }`,
    `.${root} :where(:not(svg, svg *, img, video, canvas, iframe, table, td, th, col, hr)) { all: revert; }`,
    `.${root} :where(svg, img, video, canvas, iframe) { display: revert; max-width: revert; vertical-align: revert; }`,
  ].join('\n');
  if (onPage((p) => p === 'font-size', /^(html|:root)$/) && /\drem\b/.test(html)) warn('root-font-size', 'The prototype changes the page font size, so rem sizes in the rest of your app change too while this component is shown.');
  if (onPage((p) => p === 'max-width' || p === 'width', /^body$/)) warn('body-width', "The page has its own width; the space around it uses your app's background.");
  const lock = /\.style\.overflow\b/.test(source) && touchesPage ? `\nhtml:has(.${root}[style*='overflow: hidden']) { overflow: hidden; }` : '';
  const stylesheet = `${reset}\n\n${scoped.css.trim()}${lock}`.trim();

  // ---- Markup ----
  const handlers = new Map<string, { id: number; type: string; code: string; names: ScriptInfo }>();
  let cast = false;
  const register = (type: string, code: string): number | undefined => {
    const k = `${type}:${code}`;
    const old = handlers.get(k);
    if (old) return old.id;
    const info = readHandler(code);
    if ('error' in info) {
      warn('handler-invalid', `on${type}="${code}" was skipped because it has a syntax error.`);
      return undefined;
    }
    const id = handlers.size + 1;
    handlers.set(k, { id, type, code, names: info });
    return id;
  };
  const ctx: JsxContext = {
    keyframes,
    inline: ruleMatcher(css, (p, v) => p === 'display' && v.startsWith('inline')),
    pre: ruleMatcher(css, (p, v) => p === 'white-space' && /^(pre|break-spaces)/.test(v)),
    handler: (type, code) => register(type, code)?.toString(),
    warn,
    usesStyleCast: () => void (cast = true),
  };
  // Handlers on `<html>`/`<body>` apply to window (`onload`, `onscroll`).
  const pageHandlers = pageAttrs.filter((a) => /^on[a-z]+$/.test(a.name));
  const windowHandlers: { type: string; code: string; names: ScriptInfo }[] = [];
  for (const a of pageHandlers) {
    const info = readHandler(a.value);
    if ('error' in info) warn('handler-invalid', `${a.name}="${a.value}" was skipped because it has a syntax error.`);
    else windowHandlers.push({ type: a.name.slice(2), code: a.value, names: info });
  }
  // From head only data the script reads (JSON, template); the rest is not printed by `element`.
  const children = [...(head ? bodyPieces({ ...head, childNodes: head.childNodes.filter(isElement) }, ctx) : []), ...(body ? bodyPieces(body, ctx) : [])];
  const classes = [root, ...classesOf(page), ...(body ? classesOf(body) : [])];
  const pageStyle = [attrOf(page, 'style'), body && attrOf(body, 'style')].filter(Boolean).join('; ');
  const rootStyle = pageStyle ? styleObject(pageStyle, ctx) : undefined;
  // Page attributes other than class, style, and handlers move to the root; body ones win.
  const merged = new Map([...page.attrs, ...(body?.attrs ?? [])].filter((a) => a.name !== 'class' && a.name !== 'style' && !/^on[a-z]+$/.test(a.name)).map((a) => [a.name, a]));
  const plain = attributes({ ...page, tagName: 'div', attrs: [...merged.values()] }, ctx);
  const forms = elements.some((e) => e.tagName === 'form');
  const hasCode = scripts.length > 0 || handlers.size > 0 || windowHandlers.length > 0;
  if (elements.some((e) => e.tagName === 'iframe')) warn('iframe', 'Embedded pages were blocked in the prototype but load in your app.');

  // ---- Script ----
  const readers = [...infos, ...[...handlers.values(), ...windowHandlers].map((h) => h.names)];
  const taken = new Set(readers.flatMap((i) => [...i.names]));
  const unique = (n: string) => {
    let out = n;
    for (let i = 2; taken.has(out) || out === name; i++) out = `${n}${i}`;
    taken.add(out);
    return out;
  };
  const names: HelperNames = { scope: unique('createScope'), loadScript: unique('loadScript'), importModule: unique('importModule'), on: unique('on') };
  const run = unique('runPrototype');
  const rootVar = unique('host');
  const signal = unique('signal');
  const ready = unique('ready');
  const cssVar = unique('css');
  const top = new Set(classic.flatMap((s) => ('info' in s ? [...s.info.top] : [])));
  const used = new Set<Shadowed>(SHADOWED.filter((k) => !top.has(k) && readers.some((i) => i.refs.has(k) || (k === 'window' && /\bthis\b/.test(i.code) && emitScript(i, { indent: '', importer: '', resolve: String }).includes('window')))));
  if (windowHandlers.length || babel.length) used.add('window');
  if (babel.length) used.add('document');
  const gsap = /\bgsap\b/.test(source);
  const metrics = touchesPage && /\b(scroll(Top|Left|Width|Height)|client(Width|Height))\b/.test(source);
  const resolve = (spec: string): string => {
    if (/^(https?:|data:|blob:)/.test(spec)) return spec;
    const exact = imports[spec];
    if (exact) return exact;
    const prefix = Object.keys(imports).filter((k) => k.endsWith('/') && spec.startsWith(k)).sort((a, b) => b.length - a.length)[0];
    return prefix ? imports[prefix] + spec.slice(prefix.length) : spec;
  };
  const libraries = [...new Set([...scripts.flatMap((s) => ('src' in s ? [s.src] : [])), ...infos.flatMap((i) => [...i.code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)].map((m) => resolve(m[1]!)))])];

  const listens = ['window', 'document', 'self', 'globalThis', 'addEventListener'].some((k) => used.has(k as Shadowed));
  const needsScope = used.size > 0 || handlers.size > 0 || metrics || gsap;
  let needsLoad = false;
  let needsImport = false;
  const code: string[] = [];
  if (hasCode) {
    const local = [...used].map((k) => k as string);
    if (handlers.size) local.push(names.on === 'on' ? 'on' : `on: ${names.on}`);
    if (listens) local.push(ready === 'ready' ? 'ready' : `ready: ${ready}`);
    code.push(`async function ${run}(${rootVar}: HTMLElement, ${signal}: AbortSignal) {`);
    if (needsScope) code.push(`  const { ${local.join(', ')} } = ${names.scope}(${rootVar}, ${signal});`);
    for (const h of handlers.values()) code.push(`  ${names.on}(${h.id}, ${str(h.type)}, function (event) { ${h.code.trim().replace(/\s*\n\s*/g, '\n')}${h.code.includes('//') ? '\n' : ''} });`);
    for (const h of windowHandlers) code.push(`  window.addEventListener(${str(h.type)}, function (event) { ${h.code.trim()}${h.code.includes('//') ? '\n' : ''} });`);
    const implicit = new Set([...infos, ...readers].flatMap((i) => [...i.implicit]));
    const loose = [...implicit].filter((n) => !infos.some((i) => i.top.has(n)) && !/^(location|name|status|on[a-z]+)$/.test(n));
    if (loose.length) code.push(`  let ${loose.join(', ')};`);
    for (const s of scripts) {
      if ('src' in s) {
        if (s.module) needsImport = true;
        else needsLoad = true;
        code.push('', `  await ${s.module ? names.importModule : names.loadScript}(${str(s.src)});`, `  if (${signal}.aborted) return;`);
      } else if ('info' in s) {
        const text = emitScript(s.info, { indent: s.module ? '    ' : '  ', importer: names.importModule, resolve });
        if (text.includes(`${names.importModule}(`)) needsImport = true;
        // A module has its own scope.
        code.push('', ...(s.module ? ['  await (async () => {', text, '  })();', `  if (${signal}.aborted) return;`] : [text]));
      }
    }
    if (babel.length) {
      warn('babel', 'This prototype contains React code that is compiled in the browser by Babel. It works, but move that code into normal components in your project.');
      code.push('', `  const compiled = window.Babel.transform(${template(babel.join('\n'))}, { filename: 'prototype.tsx', presets: [['react', { runtime: 'classic' }], 'typescript'] }).code;`, `  new Function('window', 'document', compiled)(window, document);`);
    }
    // HTML made by the script calls its functions through attributes, so those functions must be global as in the original.
    const called = new Set(infos.flatMap((i) => i.texts.flatMap((t) => [...t.matchAll(/\bon[a-z]+\s*=\s*\\?["']?\s*([\w$]+)\s*\(/g)].map((m) => m[1]!))));
    const globals = [...called].filter((n) => top.has(n));
    if (globals.length) code.push('', `  // HTML created by the script calls these from attributes.`, `  Object.assign(globalThis.window, { ${globals.join(', ')} });`);
    if (listens) code.push('', `  ${ready}();`);
    code.push(`}`);
  }
  if (/@tailwindcss\/browser|cdn\.tailwindcss\.com/.test(html)) warn('tailwind-cdn', 'This prototype loads Tailwind from a CDN. If your project already has Tailwind, delete that line.');
  if (/\bdocument\.write\b/.test(source)) warn('document-write', "document.write doesn't work after a page has loaded; replace it in the exported script.");
  if (/\bdocument\.head\b/.test(source)) warn('document-head', 'The script adds something to the page head; that stays after the component is removed.');
  if (/\bsetAnimationLoop\b/.test(source)) warn('animation-loop', 'The 3D render loop keeps running after the component is removed. Call setAnimationLoop(null) when signal aborts.');

  // ---- Files ----
  const open = ['<div', ...(hasCode ? ['  ref={root}'] : []), `  className=${attrValue(classes.join(' '))}`, ...plain.map((p) => `  ${p}`), ...(rootStyle ? [`  style={${rootStyle}}`] : []), ...(forms ? ['  onSubmit={(event) => event.preventDefault()}'] : []), '>'];
  const oneLine = `<div${open.slice(1, -1).map((l) => ` ${l.trim()}`).join('')}>`;
  const tree = [...links.map((l) => `<link ${l.join(' ')} />`), `<style dangerouslySetInnerHTML={{ __html: ${cssVar} }} />`, ...wrap(oneLine.length <= 110 ? [oneLine] : open, children, '</div>')];
  const intro = [
    ...(hasCode ? ['// @ts-nocheck: the script below is the plain JavaScript of the prototype.', '// @refresh reset'] : []),
    ...(hasCode || forms ? [`'use client';`, ''] : []),
    `// Exported from the Lakar prototype ${JSON.stringify(prototype.name.replace(/\s+/g, ' '))}.`,
    ...(libraries.length ? ['// Libraries loaded from their CDN:', ...libraries.map((l) => `//   ${l.replace(/\s+/g, ' ')}`)] : []),
    ...(assets.length ? [`// Images: copy public/${slug} into your project's public folder.`] : []),
  ];
  const reactImports = [hasCode ? 'useEffect, useRef' : '', cast ? 'type CSSProperties' : ''].filter(Boolean).join(', ');
  const component = [
    `export default function ${name}() {`,
    ...(hasCode
      ? [
          '  const root = useRef<HTMLDivElement>(null);',
          '',
          '  useEffect(() => {',
          '    const element = root.current;',
          '    const stop = new AbortController();',
          "    // Starts after React's development double mount, so the script runs once.",
          `    queueMicrotask(() => element && !stop.signal.aborted && ${run}(element, stop.signal));`,
          '    return () => stop.abort();',
          '  }, []);',
          '',
        ]
      : []),
    '  return (',
    '    <>',
    ...indent(tree, '      '),
    '    </>',
    '  );',
    '}',
  ];
  const sections = [
    intro.join('\n') + (reactImports ? `\nimport { ${reactImports} } from 'react';` : ''),
    component.join('\n'),
    ...(hasCode ? [code.join('\n')] : []),
    ...(hasCode && needsScope ? [scopeSource(names, used, { metrics, gsap, handlers: handlers.size > 0 })] : []),
    ...(needsLoad ? [loadScriptSource(names)] : []),
    ...(needsImport ? [importModuleSource(names, importMap)] : []),
    `const ${cssVar} = ${template(`\n${stylesheet}\n`)};`,
  ];
  return { name, file: { path: `${name}.tsx`, contents: `${sections.join('\n\n')}\n` }, assets, warnings };
}
