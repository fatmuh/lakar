// Prototype script → ordinary code inside one async function (spec-prototype-tsx-export). Read with acorn only to
// learn names, `import`s, and template literal bounds; the code itself is not rewritten. Pure, runs nothing.
import { parse, type Node, type Program } from 'acorn';

type Ast = Node & Record<string, unknown>;
const isNode = (v: unknown): v is Ast => typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';

function walk(node: Ast, visit: (n: Ast, parent: Ast | undefined, key: string) => boolean | void, parent?: Ast, at = ''): void {
  if (visit(node, parent, at) === false) return;
  for (const [key, v] of Object.entries(node)) {
    if (Array.isArray(v)) v.forEach((c) => isNode(c) && walk(c, visit, node, key));
    else if (isNode(v)) walk(v, visit, node, key);
  }
}

/** Names bound by a pattern (`{ a, b: [c] = 1, ...d }`). */
function bound(p: unknown): string[] {
  if (!isNode(p)) return [];
  if (p.type === 'Identifier') return [p.name as string];
  if (p.type === 'ObjectPattern') return (p.properties as Ast[]).flatMap((x) => bound(x.type === 'Property' ? x.value : x.argument));
  if (p.type === 'ArrayPattern') return (p.elements as unknown[]).flatMap(bound);
  if (p.type === 'AssignmentPattern') return bound(p.left);
  if (p.type === 'RestElement') return bound(p.argument);
  return [];
}

export type ScriptInfo = {
  program: Program;
  code: string;
  /** All identifiers, property names included: export helper names must avoid them. */
  names: Set<string>;
  /** Identifiers read as variables. */
  refs: Set<string>;
  /** Top-level declarations. */
  top: Set<string>;
  /** Assigned without ever being declared (valid in a classic script, an error in a module). */
  implicit: Set<string>;
  /** String and template content. */
  texts: string[];
};

/** Reads the script as module code (the strict rules of a `.tsx` file); an error message when it cannot. */
export function readScript(code: string): ScriptInfo | { error: string } {
  let program: Program;
  try {
    program = parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
  } catch (e) {
    return { error: (e as Error).message };
  }
  const info: ScriptInfo = { program, code, names: new Set(), refs: new Set(), top: new Set(), implicit: new Set(), texts: [] };
  const declared = new Set<string>();
  const assigned = new Set<string>();
  const add = (set: Set<string>, list: string[]) => list.forEach((n) => set.add(n));
  walk(program as unknown as Ast, (n, parent, key) => {
    if (n.type === 'Identifier') {
      info.names.add(n.name as string);
      const isKey = (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed) || (/^(Property|MethodDefinition|PropertyDefinition)$/.test(parent?.type ?? '') && key === 'key' && !parent!.computed && !parent!.shorthand);
      if (!isKey) info.refs.add(n.name as string);
    } else if (n.type === 'VariableDeclarator') add(declared, bound(n.id));
    else if (/Function|Class/.test(n.type)) add(declared, [...bound(n.id), ...((n.params as unknown[] | undefined) ?? []).flatMap(bound)]);
    else if (n.type === 'CatchClause') add(declared, bound(n.param));
    else if (/^Import\w*Specifier$/.test(n.type)) add(declared, bound(n.local));
    else if (n.type === 'AssignmentExpression' || n.type === 'ForInStatement' || n.type === 'ForOfStatement') add(assigned, bound(n.left));
    else if (n.type === 'UpdateExpression') add(assigned, bound(n.argument));
    else if (n.type === 'Literal' && typeof n.value === 'string') info.texts.push(n.value);
    else if (n.type === 'TemplateElement') info.texts.push((n.value as { raw: string }).raw);
  });
  for (const s of program.body as unknown as Ast[]) {
    const d = (s.type.startsWith('Export') && isNode(s.declaration) ? s.declaration : s) as Ast;
    if (d.type === 'VariableDeclaration') add(info.top, (d.declarations as Ast[]).flatMap((x) => bound(x.id)));
    else if (/^(Function|Class)Declaration$/.test(d.type)) add(info.top, bound(d.id));
    else if (d.type === 'ImportDeclaration') add(info.top, (d.specifiers as Ast[]).flatMap((x) => bound(x.local)));
  }
  for (const n of assigned) if (!declared.has(n)) info.implicit.add(n);
  return info;
}

/** Inline handler (`onclick="…"`): a function body, so `return` is valid. */
export function readHandler(code: string): ScriptInfo | { error: string } {
  const r = readScript(`(function (event) {\n${code}\n})`);
  return 'error' in r ? { error: r.error } : r;
}

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

export type EmitOptions = {
  indent: string;
  /** `import()` helper function for URLs. */
  importer: string;
  /** Module name → URL (importmap); undefined = leave as is. */
  resolve: (specifier: string) => string;
};

/**
 * Script text ready to paste into an async function: static `import` becomes `await import()`, `export` is dropped, top level `this`
 * becomes `window`, indentation adjusted without touching template literal content.
 */
export function emitScript(info: ScriptInfo, o: EmitOptions): string {
  const { code } = info;
  const edits: { start: number; end: number; text: string }[] = [];
  const fixed: [number, number][] = [];
  walk(info.program as unknown as Ast, (n, parent) => {
    if (n.type === 'TemplateElement') fixed.push([n.start, n.end]);
    if (n.type === 'ImportDeclaration') {
      const from = `await ${o.importer}(${quote(o.resolve((n.source as { value: string }).value))})`;
      const specs = n.specifiers as Ast[];
      const all = specs.find((s) => s.type === 'ImportNamespaceSpecifier');
      const named = specs
        .filter((s) => s !== all)
        .map((s) => {
          const local = bound(s.local)[0]!;
          const name = s.type === 'ImportDefaultSpecifier' ? 'default' : String((s.imported as { name?: string; value?: string }).name ?? (s.imported as { value: string }).value);
          return name === local ? local : `${/^[\w$]+$/.test(name) ? name : quote(name)}: ${local}`;
        });
      const space = all ? bound(all.local)[0] : undefined;
      const text = [space ? `const ${space} = ${from};` : '', named.length ? `const { ${named.join(', ')} } = ${space ?? from};` : ''].filter(Boolean).join(' ') || `${from};`;
      edits.push({ start: n.start, end: n.end, text });
      return false;
    }
    if (n.type === 'ImportExpression' && isNode(n.source) && n.source.type === 'Literal') {
      edits.push({ start: n.start, end: n.end, text: `${o.importer}(${quote(o.resolve(String(n.source.value)))})` });
      return false;
    }
    if (n.type === 'ExportNamedDeclaration' || n.type === 'ExportDefaultDeclaration') {
      const d = isNode(n.declaration) ? n.declaration : undefined;
      const keep = d && (d.type === 'VariableDeclaration' || (/Declaration$/.test(d.type) && isNode(d.id)));
      edits.push(keep ? { start: n.start, end: d.start, text: '' } : { start: n.start, end: n.end, text: '' });
      return keep ? undefined : false;
    }
    if (n.type === 'ThisExpression') edits.push({ start: n.start, end: n.end, text: 'window' });
    if (n.type === 'MetaProperty' && parent) return false;
    // Inside functions and classes `this` is their own; templates inside them must still be protected.
    if (/^(FunctionDeclaration|FunctionExpression|ClassDeclaration|ClassExpression)$/.test(n.type)) {
      walk(n, (c) => {
        if (c.type === 'TemplateElement') fixed.push([c.start, c.end]);
        if (c.type === 'ImportExpression' && isNode(c.source) && c.source.type === 'Literal') {
          edits.push({ start: c.start, end: c.end, text: `${o.importer}(${quote(o.resolve(String(c.source.value)))})` });
        }
      });
      return false;
    }
    return undefined;
  });

  const lines = [...code.matchAll(/^[ \t]*/gm)].map((m) => ({ start: m.index, end: m.index + m[0].length })).filter((l) => !fixed.some(([a, b]) => l.start > a && l.start <= b));
  const filled = lines.filter((l) => l.end < code.length && !/[\r\n]/.test(code[l.end]!));
  const base = Math.min(...filled.map((l) => l.end - l.start), Infinity);
  for (const l of filled) {
    if (edits.some((e) => l.start > e.start && l.start < e.end)) continue;
    edits.push({ start: l.start, end: l.start + base, text: o.indent });
  }
  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let at = 0;
  for (const e of edits) {
    if (e.start < at) continue;
    out += code.slice(at, e.start) + e.text;
    at = e.end;
  }
  return (out + code.slice(at)).replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
}
