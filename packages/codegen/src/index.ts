// @lakar/codegen (AD-16): one pure code generator for the viewer and daemon. Stored document (AD-10) → React
// components (TSX) with CSS modules or Tailwind v4 classes, plus a token file. Masters become their own React components and
// instances become their uses (story 3). Deps are only `@lakar/schema`, `@lakar/render`, and `@lakar/ports` types (AD-17); no IO.
// Deterministic: same input → same bytes.
import { glyphMap, type ClickAction } from '@lakar/render';
import { breakpointBoards, type AnyNode, type IconGlyph, type LakarDocument } from '@lakar/schema';
import { componentsOf, Exporter, warningsOf } from './components.js';
import { assignClassNames, emitCssModule, emitJsx, type CodegenTarget } from './emit.js';
import { NO_HOOK, writeComponent, writeMain, type JChild, type JComponent, type MotionHook } from './jsx.js';
import { NameAllocator, layerName, pascalName } from './names.js';
import { tailwindThemeCss, tokensCss, tokenVarCollisions } from './tokens.js';
import { buildTree, storedIndex, type CodegenWarning, type TreeCtx } from './tree.js';
import { generateFlutter, type FlutterFontFace } from './flutter/index.js';
import { breakpointMediaCss, breakpointUnsupportedWarning, hasResponsiveBreakpoints } from './breakpoints.js';
import { exportAnimationCss, exportMotion, flutterAnimationWarnings, MOTION_FILE, type MotionExport } from './animation.js';
import { MOTION_RUNTIME_JS, MOTION_RUNTIME_TS } from './motion-runtime.js';
import { scopeRules } from './scope.js';
import { leftOutWarning, STATES_FILE, statesCall, switchesOf } from './states.js';
import { STATES_RUNTIME_JS, STATES_RUNTIME_TS } from './states-runtime.js';
import { keepsSwitches, stillDocument } from './still.js';
import { fontExport, FONTS_FILE, usedDocumentFonts, type CodegenFontFile, type FontExport } from './fonts.js';

export const PACKAGE = '@lakar/codegen';

export { arbitraryValue, declToTailwind, needsInlineStyle } from './tailwind.js';
export { tailwindThemeCss, THEME_NAMESPACE, tokensCss, tokenVarCollisions } from './tokens.js';
export { buildTree, mergeDecls, type CodeElement, type CodeNode, type CodeText, type CodeTree, type CodegenWarning } from './tree.js';
export { assignClassNames, emitCssModule, emitJsx, tailwindClasses, type CodegenTarget } from './emit.js';
export { camelName, pascalName } from './names.js';
export { applySite, evalComponent, evalNodes, family, fullProps, normDecls, sameTree, siteDiff, type JChild, type JComponent } from './jsx.js';
export { COMBOS_MAX } from './components.js';
export { fontExport, fontLicenseMessage, FONTS_FILE, usedDocumentFonts, type CodegenFontFile } from './fonts.js';
export { dtcgTokensJson, parseDtcgTokens } from './dtcg.js';
export { breakpointMediaCss, breakpointUnsupportedWarning, declDiff, hasResponsiveBreakpoints } from './breakpoints.js';
export { flutterTokensDart, generateFlutter, snakeName, FLUTTER_MIN_VERSION, TOKENS_FILE as FLUTTER_TOKENS_FILE, type FlutterFontFace, type FlutterOptions, type FlutterResult } from './flutter/index.js';

/** All `generateCode` targets: React (CSS module / Tailwind) and Flutter (spec-flutter-codegen). */
export type CodeTarget = CodegenTarget | 'flutter';

export type CodegenOptions = {
  /** Stored id of a board or child node (instances and masters included). */
  nodeId: string;
  /** `flutter`: Dart widgets + `lakar_tokens.dart`; `typescript` is ignored. */
  target: CodeTarget;
  /** React component name of the main file; default is PascalCase of the node name. */
  componentName?: string | undefined;
  /** Icon glyphs (the daemon resolves them from the @lakar/icons catalog); an icon without a glyph → empty box + warning. Required list: `iconRefs`. */
  icons?: readonly IconGlyph[] | undefined;
  /** Image asset URL prefix (default `/assets/`). */
  assetBase?: string | undefined;
  /** Masters as separate component files and instances as their uses (default true); false = everything inlined. */
  components?: boolean | undefined;
  /** Include `tokens.css` (default true); false = no token file (the Tailwind `theme.css` stays). */
  tokens?: boolean | undefined;
  /** TypeScript (default true): `.tsx` with typed props; false = JavaScript `.jsx` without type annotations. */
  typescript?: boolean | undefined;
};

export type CodegenFile = { path: string; contents: string };
export type CodegenResult = {
  files: CodegenFile[];
  warnings: CodegenWarning[];
  /** `flutter` target only: font faces used (bundled by the daemon as TTF). */
  fonts?: FlutterFontFace[] | undefined;
  /** `flutter` target only: ids of referenced images. */
  assets?: string[] | undefined;
  /** React targets, only when document fonts (v26) are used: files `fonts.css` points to. The caller copies the bytes. */
  fontFiles?: CodegenFontFile[] | undefined;
};

/** Component file folder (relative to the export root). */
export const COMPONENTS_DIR = 'components/';

/** Export model with components: main file root, used components (in discovery order), and warnings. */
export type ExportModel = {
  name: string;
  /** Main file root; undefined when the main file is the component itself (`nodeId` = master). */
  root: JChild | undefined;
  /** Main file component when `nodeId` = master. */
  main: JComponent | undefined;
  components: JComponent[];
  warnings: CodegenWarning[];
  /** Source name (node name) for the header. */
  source: string;
  /** Exported expanded node (used by the animation stylesheet). */
  animationNode: AnyNode;
  /** Versions of each exported component that together show all its animated layers, for exports with v26 motion or switches. */
  motionNodes: AnyNode[];
  /** What a click does, by layer id, for boards with switches. */
  clicks: ReadonlyMap<string, ClickAction>;
};

/** Builds the export model with components (used by `generateCode`, `iconRefs`, and equivalence tests). */
export function exportModel(doc: LakarDocument, opts: Omit<CodegenOptions, 'target' | 'components'>, requested: TreeCtx['requested'] = new Map()): ExportModel {
  const treeWarnings: CodegenWarning[] = [];
  const tree = buildTree(doc, { nodeId: opts.nodeId, icons: opts.icons, assetBase: opts.assetBase, componentName: opts.componentName }, treeWarnings, requested);
  const names = new NameAllocator();
  // React types imported by component files must not be used as component names.
  names.take('CSSProperties');
  names.take('ReactNode');
  const ex = new Exporter(doc, storedIndex(doc), { icons: opts.icons, assetBase: opts.assetBase }, requested, names, tree.motion);
  const docWarnings: CodegenWarning[] = tokenVarCollisions(doc).map(([variable, list]) => ({
    code: 'token-var-collision',
    message: `Tokens ${list.join(', ')} share the CSS variable ${variable}; the last one wins.`,
  }));
  let root: JChild | undefined;
  let main: JComponent | undefined;
  let name = tree.name;
  if (tree.node.type !== 'board' && ex.isMaster(tree.node.id) && !tree.node.id.includes('/')) {
    // Main file = the master component itself (name from componentName if given).
    if (opts.componentName !== undefined) names.take(pascalName(opts.componentName));
    ex.exportRoot = tree.node.id;
    main = ex.component(tree.node.id) ?? undefined;
    if (main && opts.componentName !== undefined) main.name = pascalName(opts.componentName);
    if (main) name = main.name;
  }
  if (!main) {
    // The name may already be taken by a nested component (a failed main master build) → unique name.
    name = names.take(name);
    root = ex.toJ(tree.root);
  }
  const comps = main ? componentsOf(main.root).filter((c) => c !== main) : componentsOf(root!);
  const warnings = [...docWarnings, ...warningsOf(root ? [root] : [])];
  for (const c of main ? [main, ...comps] : comps) warnings.push(...c.warnings, ...warningsOf([c.root]));
  return { name, root, main, components: comps, warnings: ex.dedupe(warnings), source: layerName(tree.node.name), animationNode: tree.node as AnyNode, motionNodes: (main ? [main, ...comps] : comps).flatMap((c) => (ex.motionNodes.get(c.masterId) as AnyNode[] | undefined) ?? []), clicks: new Map([...(tree.motion?.states?.clicks ?? []), ...ex.clicks]) };
}

/** `once`: stylesheets to import next to the tokens. */
const headerOf = (source: string, css: boolean, what: string, once: readonly string[] = []) => {
  const s = JSON.stringify(layerName(source).replace(/[\r\n\u2028\u2029]+/g, ' '));
  return css
    ? `// Generated by Lakar from ${what}${s}. Import tokens.css${once.map((f) => ` and ${f}`).join('')} once in your app.\n`
    : `// Generated by Lakar from ${what}${s}. Requires Tailwind CSS v4 and theme.css (imports tokens.css)${once.length ? `. Import ${once.join(' and ')} once in your app` : ''}.\n`;
};

/** Layer ids written into the exported components. */
function writtenIds(files: readonly CodegenFile[]): Set<string> {
  return new Set(files.flatMap((f) => [...f.contents.matchAll(/ data-lakar-id="([^"]+)"/g)].map((m) => m[1]!)));
}

/** The lines a main component needs to start the motion script and the states of a board with switches. */
function scriptHook(motion: MotionExport | undefined, node: AnyNode, clicks: ReadonlyMap<string, ClickAction>, ids: ReadonlySet<string>, typescript: boolean): MotionHook {
  const switches = switchesOf(node);
  const specs = motion?.specs ?? [];
  if (!specs.length && !switches) return NO_HOOK;
  const area = specs.some((s) => s.area === 'board') ? `, { board: ${JSON.stringify(node.id)} }` : '';
  const start = specs.length ? `  useEffect(() => startMotion(document, [\n${specs.map((s) => `    ${JSON.stringify(s)},`).join('\n')}\n  ]${area}), []);\n` : '';
  const states = switches ? `  const board = useRef${typescript ? '<HTMLDivElement>' : ''}(null);\n${statesCall(switches, clicks, ids)}` : '';
  return {
    directive: `'use client';\n\n`,
    imports: `import { useEffect${switches ? ', useRef' : ''} } from 'react';\n${start && `import { startMotion } from './${MOTION_FILE}';\n`}${states && `import { startStates } from './${STATES_FILE}';\n`}`,
    call: `${states}${start}`,
  };
}

const ANIMATIONS_FILE = 'animations.css';

/** Stylesheets the header of the main file names. `animations.css` of a board without switches goes unnamed, as in earlier releases. */
const importedOnce = (fonts: FontExport | undefined, css: boolean, node: AnyNode, motion?: MotionExport) => [...(fonts ? [FONTS_FILE] : []), ...(!css && switchesOf(node) && motion?.css ? [ANIMATIONS_FILE] : [])];

/** Attaches animation CSS to the React result; Tailwind gets an optional `animations.css`. */
function attachAnimation(files: CodegenFile[], warnings: CodegenWarning[], doc: LakarDocument, node: AnyNode, target: CodegenTarget, motion?: MotionExport, typescript = true): void {
  const a = motion ?? exportAnimationCss(doc, node);
  /** A board with switches keeps its rules to itself: `root` selects the board element. */
  const scoped = (root: string) => (switchesOf(node) ? scopeRules(a.css, root, node.id) : a.css);
  if (motion?.specs.length) files.push({ path: `${MOTION_FILE}${typescript ? '.ts' : '.js'}`, contents: typescript ? MOTION_RUNTIME_TS : MOTION_RUNTIME_JS });
  if (switchesOf(node)) files.push({ path: `${STATES_FILE}${typescript ? '.ts' : '.js'}`, contents: typescript ? STATES_RUNTIME_TS : STATES_RUNTIME_JS });
  warnings.push(...a.warnings);
  if (!a.css) return;
  if (target === 'react-css') {
    const first = files.find((f) => f.path.endsWith('.module.css'));
    // The first rule of the main module is the one of its root.
    if (first) first.contents = `${first.contents}${first.contents.endsWith('\n') ? '' : '\n'}\n${scoped(/^\.[\w-]+/.exec(first.contents)?.[0] ?? '')}`;
    return;
  }
  files.push({ path: ANIMATIONS_FILE, contents: `/* Import this file once in your app. */\n${scoped(`[data-lakar-id="${node.id}"]`)}` });
}

/**
 * Exports one board/node as code files. `react-css` → `<Name>.tsx`, `<Name>.module.css`, `components/*`,
 * `tokens.css`; `react-tailwind` → `<Name>.tsx`, `components/*.tsx`, `tokens.css`, `theme.css`. Missing node →
 * `LakarError('NOT_FOUND')`.
 */
export function generateCode(doc: LakarDocument, options: CodegenOptions): CodegenResult {
  if (options.target !== 'flutter' && keepsSwitches(doc, options.nodeId)) return generate(doc, options);
  const still = stillDocument(doc, options.nodeId);
  const r = generate(still.doc, options);
  return still.warnings.length ? { ...r, warnings: [...r.warnings, ...still.warnings] } : r;
}

function generate(doc: LakarDocument, options: CodegenOptions): CodegenResult {
  // Document icons need not be sent by the caller: their drawings are in the document itself.
  const opts: CodegenOptions = doc.icons ? { ...options, icons: [...glyphMap(options.icons, doc.icons).values()] } : options;
  if (opts.target === 'flutter') {
    const r = generateFlutter(doc, opts);
    const tree = buildTree(doc, { nodeId: opts.nodeId, icons: opts.icons, assetBase: opts.assetBase, componentName: opts.componentName }, []);
    const bpWarnings = hasResponsiveBreakpoints(doc, opts.nodeId) ? [breakpointUnsupportedWarning(opts.nodeId, 'Flutter output is static per board')] : [];
    const licenses = fontExport(doc, usedDocumentFonts(doc, opts.nodeId))?.warnings ?? [];
    return { ...r, warnings: [...r.warnings, ...flutterAnimationWarnings(doc, tree.node as AnyNode), ...bpWarnings, ...licenses] };
  }
  if (opts.components === false) return generateInline(doc, opts as CodegenOptions & { target: CodegenTarget });
  const m = exportModel(doc, opts);
  const fonts = fontExport(doc, usedDocumentFonts(doc, opts.nodeId));
  const css = opts.target === 'react-css';
  const ts = opts.typescript !== false;
  const target: CodegenTarget = opts.target;
  const ext = ts ? '.tsx' : '.jsx';
  const files: CodegenFile[] = [];
  const add = (dir: string, base: string, w: { tsx: string; css?: string | undefined }) => {
    files.push({ path: `${dir}${base}${ext}`, contents: w.tsx });
    if (css) files.push({ path: `${dir}${base}.module.css`, contents: w.css ?? '' });
  };
  const addMain = (hook?: MotionHook, motion?: MotionExport) => {
    const once = importedOnce(fonts, css, m.animationNode, motion);
    if (m.main) add('', m.name, writeComponent(m.main, target, headerOf(m.source, css, 'component ', once), `./${COMPONENTS_DIR}`, ts, hook));
    else add('', m.name, writeMain(m.name, m.root!, target, headerOf(m.source, css, '', once), `./${COMPONENTS_DIR}`, hook));
  };
  addMain();
  for (const c of m.components) {
    add(COMPONENTS_DIR, c.name, writeComponent(c, opts.target, headerOf(c.source, css, 'component ', importedOnce(fonts, css, m.animationNode)), './', ts));
  }
  const animationWarnings: CodegenWarning[] = [];
  const ids = writtenIds(files);
  const motion = exportMotion(doc, m.animationNode, m.motionNodes, ids);
  const hook = scriptHook(motion, m.animationNode, m.clicks, ids, ts);
  if (hook !== NO_HOOK) {
    // The script input depends on the ids in the written files, so the main file is written again with it in place.
    const rest = files.splice(0).slice(css ? 2 : 1);
    addMain(hook, motion);
    files.push(...rest);
  }
  attachAnimation(files, animationWarnings, doc, m.animationNode, opts.target, motion, ts);
  addTokenFiles(files, doc, opts, fonts);
  const bpWarnings: CodegenWarning[] = [];
  if (hasResponsiveBreakpoints(doc, opts.nodeId)) {
    // A document without components must stay byte identical with components:false (old contract). Since the class
    // mapping is the same, media queries can be computed from the inline tree and appended to the main module.
    const noComponents = !m.main && m.components.length === 0;
    if (opts.target === 'react-css' && noComponents) {
      const tree = buildTree(doc, { nodeId: opts.nodeId, icons: opts.icons, assetBase: opts.assetBase, componentName: opts.componentName }, []);
      const moduleFile = files.find((f) => f.path === `${m.name}.module.css`);
      if (moduleFile) moduleFile.contents += breakpointMediaCss(doc, tree, assignClassNames(tree.root), bpWarnings);
    } else {
      bpWarnings.push(breakpointUnsupportedWarning(opts.nodeId, opts.target === 'react-tailwind' ? 'responsive utility variants are not emitted yet' : 'component extraction does not yet merge responsive overrides'));
    }
  }
  return { files, warnings: [...m.warnings, ...animationWarnings, ...leftOut(doc, m.animationNode), ...bpWarnings, ...(fonts?.warnings ?? [])], ...(fonts ? { fontFiles: fonts.files } : {}) };
}

/** Story 2 output: instances inlined, one component file. */
function generateInline(doc: LakarDocument, opts: CodegenOptions & { target: CodegenTarget }): CodegenResult {
  const warnings: CodegenWarning[] = tokenVarCollisions(doc).map(([variable, names]) => ({
    code: 'token-var-collision',
    message: `Tokens ${names.join(', ')} share the CSS variable ${variable}; the last one wins.`,
  }));
  const tree = buildTree(doc, { nodeId: opts.nodeId, icons: opts.icons, assetBase: opts.assetBase, componentName: opts.componentName }, warnings);
  const { name } = tree;
  const classNames = assignClassNames(tree.root);
  const css = opts.target === 'react-css';
  const fonts = fontExport(doc, usedDocumentFonts(doc, opts.nodeId));
  const imports = css ? `import styles from './${name}.module.css';\n\n` : '\n';
  const jsx = emitJsx(tree.root, opts.target, classNames, 2);
  const node = tree.node as AnyNode;
  const ids = writtenIds([{ path: '', contents: jsx }]);
  const motion = exportMotion(doc, node, [], ids);
  const hook = scriptHook(motion, node, tree.motion?.states?.clicks ?? new Map(), ids, opts.typescript !== false);
  const tsx = `${headerOf(tree.node.name, css, '', importedOnce(fonts, css, node, motion))}${hook.directive}${hook.imports}${imports}export function ${name}() {\n${hook.call}  return (\n${jsx}\n  );\n}\n\nexport default ${name};\n`;
  const files: CodegenFile[] = [{ path: `${name}${opts.typescript === false ? '.jsx' : '.tsx'}`, contents: tsx }];
  if (css) {
    files.push({ path: `${name}.module.css`, contents: emitCssModule(tree.root, classNames) + breakpointMediaCss(doc, tree, classNames, warnings) });
  } else if (hasResponsiveBreakpoints(doc, opts.nodeId)) {
    warnings.push(breakpointUnsupportedWarning(opts.nodeId, 'responsive utility variants are not emitted yet'));
  }
  attachAnimation(files, warnings, doc, node, opts.target, motion, opts.typescript !== false);
  warnings.push(...leftOut(doc, node));
  addTokenFiles(files, doc, opts, fonts);
  return { files, warnings: [...warnings, ...(fonts?.warnings ?? [])], ...(fonts ? { fontFiles: fonts.files } : {}) };
}

/** What a board with switches does in Play and its code does not. */
function leftOut(doc: LakarDocument, node: AnyNode): CodegenWarning[] {
  const switches = switchesOf(node);
  const w = switches && leftOutWarning(node, switches, storedIndex(doc));
  return w ? [w] : [];
}

/** Shared files at the end: `fonts.css` (document fonts), `tokens.css` (unless `tokens: false`), then `theme.css` for Tailwind. */
function addTokenFiles(files: CodegenFile[], doc: LakarDocument, opts: CodegenOptions, fonts: FontExport | undefined): void {
  if (fonts) files.push({ path: FONTS_FILE, contents: fonts.css });
  if (opts.tokens !== false) files.push({ path: 'tokens.css', contents: tokensCss(doc) });
  if (opts.target !== 'react-css') files.push({ path: 'theme.css', contents: tailwindThemeCss(doc) });
}

/**
 * Icons requested by export `opts` (enum variants in components and icons inside instances included), unique and sorted by
 * `lib` then `icon`. The caller resolves their glyphs and passes them back as `icons`.
 */
export function iconRefs(doc: LakarDocument, opts: Omit<CodegenOptions, 'target' | 'icons'>): { lib: string; icon: string }[] {
  const requested: TreeCtx['requested'] = new Map();
  if (opts.components === false) buildTree(doc, { nodeId: opts.nodeId }, [], requested);
  else exportModel(doc, { nodeId: opts.nodeId, componentName: opts.componentName, assetBase: opts.assetBase }, requested);
  // Icons from breakpoint overrides do not show in the base tree. Scan every breakpoint base so the daemon/viewer
  // resolves the glyphs the media queries need, not only the base width glyphs.
  for (const bp of breakpointBoards(doc, opts.nodeId)) buildTree(doc, { nodeId: bp.id }, [], requested);
  return [...requested.values()].sort((a, b) => (a.lib === b.lib ? (a.icon < b.icon ? -1 : a.icon > b.icon ? 1 : 0) : a.lib < b.lib ? -1 : 1));
}

