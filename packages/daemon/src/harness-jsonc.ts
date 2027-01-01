// JSON/JSONC text editor for harness configs (spec-agent-install-acp): set/delete one property at a key path
// without reformatting the file — comments, key order, indentation and bytes outside the edited entry stay intact.
// Used by the new harnesses (Cursor, Zed, VS Code, Gemini CLI, …) whose config files are often hand-written
// and contain comments. Trailing commas (legal JSONC) are tolerated both when parsing and editing.

/** JSONC tree node with character offsets in the source text (`end` exclusive). */
export type JsoncNode =
  | { kind: 'object'; start: number; end: number; props: JsoncProp[] }
  | { kind: 'array'; start: number; end: number }
  | { kind: 'value'; start: number; end: number };

/** Object property: `start` = start of the key (the quote), `value` = its value node, `comma` = offset of the comma after it. */
export type JsoncProp = { key: string; start: number; value: JsoncNode; comma?: number };

/** Strip `//` and block comments outside strings; other positions are preserved. */
export function stripJsonComments(text: string): string {
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Strip commas before `}`/`]` (JSONC trailing commas) outside strings; the text is assumed comment-free already. */
function stripTrailingCommas(text: string): string {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += c;
  }
  return out;
}

/** Parse JSON/JSONC (comments + trailing commas) into a JS value; broken → undefined. */
export function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripTrailingCommas(stripJsonComments(text))) as unknown;
  } catch {
    return undefined;
  }
}

/** Parse JSONC into a tree with offsets; broken syntax → null. Does not validate literal contents (enough for editing). */
export function parseJsoncTree(text: string): JsoncNode | null {
  let i = 0;
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (text[i] === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        if (close === -1) throw new Error('unclosed comment');
        i = close + 2;
      } else return;
    }
  };
  const str = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) throw new Error('unterminated string');
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (): JsoncNode => {
    skip();
    const start = i;
    const c = text[i];
    if (c === '{') {
      i++;
      const props: JsoncProp[] = [];
      for (;;) {
        skip();
        if (text[i] === '}') break;
        if (text[i] !== '"') throw new Error('key must be a string');
        const keyStart = i;
        const key = str();
        skip();
        if (text[i] !== ':') throw new Error('missing ":"');
        i++;
        const v = value();
        const prop: JsoncProp = { key, start: keyStart, value: v };
        props.push(prop);
        skip();
        if (text[i] === ',') {
          prop.comma = i;
          i++;
          continue;
        }
        if (text[i] === '}') break;
        throw new Error('missing "," or "}"');
      }
      i++;
      return { kind: 'object', start, end: i, props };
    }
    if (c === '[') {
      i++;
      for (;;) {
        skip();
        if (text[i] === ']') break;
        value();
        skip();
        if (text[i] === ',') {
          i++;
          continue;
        }
        if (text[i] === ']') break;
        throw new Error('missing "," or "]"');
      }
      i++;
      return { kind: 'array', start, end: i };
    }
    if (c === '"') {
      str();
      return { kind: 'value', start, end: i };
    }
    while (i < text.length && /[^\s,\]}/]/.test(text[i]!)) i++;
    if (i === start) throw new Error('empty value');
    return { kind: 'value', start, end: i };
  };
  try {
    const root = value();
    skip();
    return i === text.length ? root : null;
  } catch {
    return null;
  }
}

/** Last property with `key` (JSON: duplicate keys → the last one wins). */
const findProp = (node: Extract<JsoncNode, { kind: 'object' }>, key: string): JsoncProp | undefined => node.props.filter((p) => p.key === key).pop();

/** Start of the line containing offset `at`. */
const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;
/** Indentation (leading spaces/tabs) of the line containing offset `at`. */
const lineIndent = (text: string, at: number) => /^[ \t]*/.exec(text.slice(lineStart(text, at)))![0];

/** File indentation unit: indentation of the first indented line with a key; default two spaces. */
function indentUnit(text: string): string {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1]! : '  ';
}

/** `value` as formatted JSON; the second line onwards is prefixed with `indent` (the property line's indentation). */
const formatValue = (value: unknown, unit: string, indent: string, eol: string) => JSON.stringify(value, null, unit).split('\n').join(eol + indent);

export type JsoncEdit = { ok: true; out: string } | { ok: false; reason: 'syntax' | 'not-object'; at?: string };

/**
 * Set `path` = `value` in JSONC text. Missing intermediate objects are created; the old value at the end of the path is replaced.
 * `text` undefined/empty → new file `{ … }`. Root or intermediate object that is not an object → `not-object` (not written).
 */
export function jsoncSet(text: string | undefined, path: readonly string[], value: unknown): JsoncEdit {
  if (text === undefined || text.trim() === '') {
    let v = value;
    for (let k = path.length - 1; k >= 0; k--) v = { [path[k]!]: v };
    return { ok: true, out: `${JSON.stringify(v, null, 2)}\n` };
  }
  const root = parseJsoncTree(text);
  if (!root) return { ok: false, reason: 'syntax' };
  if (root.kind !== 'object') return { ok: false, reason: 'not-object' };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const unit = indentUnit(text);
  let node: Extract<JsoncNode, { kind: 'object' }> = root;
  for (let k = 0; k < path.length; k++) {
    const key = path[k]!;
    const prop = findProp(node, key);
    if (!prop) {
      // Insert `"key": <rest of path>` at the end of this object.
      let v = value;
      for (let r = path.length - 1; r > k; r--) v = { [path[r]!]: v };
      return { ok: true, out: insertProp(text, node, key, v, unit, eol) };
    }
    if (k === path.length - 1) {
      const indent = lineIndent(text, prop.start);
      return { ok: true, out: text.slice(0, prop.value.start) + formatValue(value, unit, indent, eol) + text.slice(prop.value.end) };
    }
    if (prop.value.kind !== 'object') return { ok: false, reason: 'not-object', at: path.slice(0, k + 1).join('.') };
    node = prop.value;
  }
  return { ok: false, reason: 'not-object' };
}

/** Insert a new property as the last member of `node` (the file's trailing comma style is kept). */
function insertProp(text: string, node: Extract<JsoncNode, { kind: 'object' }>, key: string, value: unknown, unit: string, eol: string): string {
  const objIndent = lineIndent(text, node.start);
  const propIndent = objIndent + unit;
  const entry = `${JSON.stringify(key)}: ${formatValue(value, unit, propIndent, eol)}`;
  const last = node.props[node.props.length - 1];
  if (!last) {
    const inner = text.slice(node.start + 1, node.end - 1);
    if (inner.trim() === '') return `${text.slice(0, node.start + 1)}${eol}${propIndent}${entry}${eol}${objIndent}${text.slice(node.end - 1)}`;
    // Empty object with comments: insert right after `{`, the comments stay below it.
    return `${text.slice(0, node.start + 1)}${eol}${propIndent}${entry}${text.slice(node.start + 1)}`;
  }
  if (last.comma !== undefined) return `${text.slice(0, last.comma + 1)}${eol}${propIndent}${entry},${text.slice(last.comma + 1)}`;
  return `${text.slice(0, last.value.end)},${eol}${propIndent}${entry}${text.slice(last.value.end)}`;
}

/**
 * Delete the property at the end of `path`. `ok:false` if the syntax is broken; `out` equals the text if the property is absent
 * (the caller uses `jsoncGet` to tell them apart). A line holding only that property is removed too.
 */
export function jsoncDelete(text: string, path: readonly string[]): JsoncEdit {
  const root = parseJsoncTree(text);
  if (!root) return { ok: false, reason: 'syntax' };
  let node: JsoncNode = root;
  for (let k = 0; k < path.length - 1; k++) {
    if (node.kind !== 'object') return { ok: true, out: text };
    const prop = findProp(node, path[k]!);
    if (!prop) return { ok: true, out: text };
    node = prop.value;
  }
  if (node.kind !== 'object') return { ok: true, out: text };
  const idx = node.props.map((p) => p.key).lastIndexOf(path[path.length - 1]!);
  if (idx === -1) return { ok: true, out: text };
  const prop = node.props[idx]!;
  const prev = node.props[idx - 1];
  // Start at the end of the previous line if the key is on its own line (no blank line left behind).
  let s = prop.start;
  const ls = lineStart(text, s);
  if (ls > 0 && text.slice(ls, s).trim() === '') s = text[ls - 2] === '\r' ? ls - 2 : ls - 1;
  if (prop.comma !== undefined) return { ok: true, out: text.slice(0, s) + text.slice(prop.comma + 1) };
  if (prev?.comma !== undefined) return { ok: true, out: text.slice(0, prev.comma) + text.slice(prop.value.end) };
  return { ok: true, out: text.slice(0, s) + text.slice(prop.value.end) };
}

/** Value at `path` of a parsed object; absent → undefined. */
export function getPath(obj: unknown, path: readonly string[]): unknown {
  let cur = obj;
  for (const k of path) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
