// Output text writing: TSX (React, `jsx: react-jsx`), CSS module, and Tailwind classes from the code tree. Pure.
import { SWITCH_ATTR, type CssDecl } from '@lakar/render';
import { NameAllocator } from './names.js';
import { declToTailwind, needsInlineStyle } from './tailwind.js';
import type { CodeElement, CodeNode } from './tree.js';

export type CodegenTarget = 'react-css' | 'react-tailwind';

/** Class per element (CSS module): unique camelCase name, tree order (pre-order). */
export function assignClassNames(root: CodeElement): Map<CodeElement, string> {
  const alloc = new NameAllocator();
  const out = new Map<CodeElement, string>();
  const walk = (e: CodeElement) => {
    if (!e.svgChild) out.set(e, alloc.take(e.name));
    for (const c of e.children) if (c.kind === 'element') walk(c);
  };
  walk(root);
  return out;
}

export const camelProp = (p: string) => p.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());

/** SVG attribute → React prop name (`stroke-width` → `strokeWidth`; `aria-*`/`data-*` unchanged). */
export const reactAttr = (name: string) => (name.startsWith('aria-') || name.startsWith('data-') ? name : camelProp(name));

/**
 * JSX attribute: plain string when safe, otherwise a string literal expression. Backslashes may stay plain (JSX attribute strings
 * do not process escapes), so the Tailwind `\_` class is still read by the scanner; `&` is processed as an entity → expression.
 */
export function jsxAttr(name: string, value: string): string {
  return /^[^"{}<>&\r\n]*$/.test(value) ? `${name}="${value}"` : `${name}={${JSON.stringify(value)}}`;
}

/** Attributes as JSX props. The board element with the states also gets the ref its script starts from. */
export const attrProps = (attrs: readonly (readonly [string, string])[]): string[] =>
  attrs.flatMap(([k, v]) => [...(k === SWITCH_ATTR ? ['ref={board}'] : []), jsxAttr(reactAttr(k), v)]);

/** React `style` prop from declarations. */
export function styleProp(decls: readonly CssDecl[]): string {
  return `style={{ ${decls.map(([p, v]) => `${camelProp(p)}: ${JSON.stringify(v)}`).join(', ')} }}`;
}

/** JSX text: plain when safe (no JSX special characters, no edge spaces/newlines), otherwise `{"…"}`. */
export function jsxText(text: string): string {
  return text !== '' && /^[^{}<>&"'\r\n\u2028\u2029`]*$/.test(text) && text.trim() === text ? text : `{${JSON.stringify(text)}}`;
}

/** Tailwind classes of one element + declarations written into `style`. */
export function tailwindClasses(e: CodeElement): { classes: string[]; style: CssDecl[] } {
  const classes: string[] = [];
  const style: CssDecl[] = [];
  for (const [p, v] of e.decls) {
    if (needsInlineStyle(v)) style.push([p, v]);
    else classes.push(declToTailwind(p, v));
  }
  if (e.after) {
    classes.push("after:content-['']");
    for (const [p, v] of e.after) classes.push(`after:${declToTailwind(p, v)}`);
  }
  return { classes, style };
}

/** JSX of an element and its children, indented `depth` levels (2 spaces). */
export function emitJsx(root: CodeElement, target: CodegenTarget, classNames: Map<CodeElement, string>, depth: number): string {
  const lines: string[] = [];
  const pad = (d: number) => '  '.repeat(d);
  const walk = (n: CodeNode, d: number) => {
    if (n.kind === 'text') {
      lines.push(pad(d) + jsxText(n.text));
      return;
    }
    const props: string[] = [];
    let inline: CssDecl[] = [];
    if (n.svgChild) inline = n.decls;
    else if (target === 'react-css') {
      if (n.decls.length || n.after) props.push(`className={styles.${classNames.get(n)!}}`);
    } else {
      const { classes, style } = tailwindClasses(n);
      if (classes.length) props.push(jsxAttr('className', classes.join(' ')));
      inline = style;
    }
    props.push(...attrProps(n.attrs));
    if (inline.length) props.push(styleProp(inline));
    const open = `<${n.tag}${props.length ? ' ' + props.join(' ') : ''}`;
    if (!n.children.length) {
      lines.push(`${pad(d)}${open} />`);
      return;
    }
    lines.push(`${pad(d)}${open}>`);
    for (const c of n.children) walk(c, d + 1);
    lines.push(`${pad(d)}</${n.tag}>`);
  };
  walk(root, depth);
  return lines.join('\n');
}

export function rule(selector: string, decls: readonly CssDecl[]): string {
  return `${selector} {\n${decls.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}\n`;
}

/** CSS module: one rule per element (tree order) + `::after` for stroke overlays. */
export function emitCssModule(root: CodeElement, classNames: Map<CodeElement, string>): string {
  const rules: string[] = [];
  const walk = (e: CodeElement) => {
    const cls = classNames.get(e);
    if (cls !== undefined) {
      if (e.decls.length) rules.push(rule(`.${cls}`, e.decls));
      if (e.after) rules.push(rule(`.${cls}::after`, [['content', "''"], ...e.after]));
    }
    for (const c of e.children) if (c.kind === 'element') walk(c);
  };
  walk(root);
  return rules.join('\n');
}
