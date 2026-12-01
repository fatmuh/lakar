// Editor teks JSON/JSONC untuk config harness (spec-agent-install-acp): set/hapus satu property pada path key
// tanpa memformat ulang file — komentar, urutan key, indentasi, dan byte di luar entri yang diedit tetap utuh.
// Dipakai harness baru (Cursor, Zed, VS Code, Gemini CLI, …) yang file config-nya sering ditulis tangan
// dan memuat komentar. Trailing comma (JSONC sah) ditoleransi baik saat parse maupun edit.

/** Node pohon JSONC beserta offset karakter di teks sumber (`end` eksklusif). */
export type JsoncNode =
  | { kind: 'object'; start: number; end: number; props: JsoncProp[] }
  | { kind: 'array'; start: number; end: number }
  | { kind: 'value'; start: number; end: number };

/** Property objek: `start` = awal key (tanda kutip), `value` = node nilainya, `comma` = offset koma sesudahnya. */
export type JsoncProp = { key: string; start: number; value: JsoncNode; comma?: number };

/** Buang komentar `//` dan blok komentar di luar string; posisi lain dipertahankan. */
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

/** Buang koma sebelum `}`/`]` (trailing comma JSONC) di luar string; teks diasumsikan sudah tanpa komentar. */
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

/** Parse JSON/JSONC (komentar + trailing comma) jadi nilai JS; rusak → undefined. */
export function parseJsonc(text: string): unknown {
  try {
    return JSON.parse(stripTrailingCommas(stripJsonComments(text))) as unknown;
  } catch {
    return undefined;
  }
}

/** Parse JSONC jadi pohon ber-offset; sintaks rusak → null. Tidak memvalidasi isi literal (cukup untuk edit). */
export function parseJsoncTree(text: string): JsoncNode | null {
  let i = 0;
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i]!)) i++;
      if (text[i] === '/' && text[i + 1] === '/') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (text[i] === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        if (close === -1) throw new Error('komentar tak tertutup');
        i = close + 2;
      } else return;
    }
  };
  const str = (): string => {
    const start = i;
    i++;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    if (i >= text.length) throw new Error('string tak tertutup');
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
        if (text[i] !== '"') throw new Error('key harus string');
        const keyStart = i;
        const key = str();
        skip();
        if (text[i] !== ':') throw new Error('":" hilang');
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
        throw new Error('"," atau "}" hilang');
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
        throw new Error('"," atau "]" hilang');
      }
      i++;
      return { kind: 'array', start, end: i };
    }
    if (c === '"') {
      str();
      return { kind: 'value', start, end: i };
    }
    while (i < text.length && /[^\s,\]}/]/.test(text[i]!)) i++;
    if (i === start) throw new Error('nilai kosong');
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

/** Property terakhir dengan `key` (JSON: key duplikat → yang terakhir menang). */
const findProp = (node: Extract<JsoncNode, { kind: 'object' }>, key: string): JsoncProp | undefined => node.props.filter((p) => p.key === key).pop();

/** Awal baris yang memuat offset `at`. */
const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;
/** Indentasi (spasi/tab di awal) baris yang memuat offset `at`. */
const lineIndent = (text: string, at: number) => /^[ \t]*/.exec(text.slice(lineStart(text, at)))![0];

/** Unit indentasi file: indentasi baris ber-key pertama yang terindentasi; default dua spasi. */
function indentUnit(text: string): string {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1]! : '  ';
}

/** `value` sebagai JSON terformat; baris kedua dst. diberi prefiks `indent` (indentasi baris property). */
const formatValue = (value: unknown, unit: string, indent: string, eol: string) => JSON.stringify(value, null, unit).split('\n').join(eol + indent);

export type JsoncEdit = { ok: true; out: string } | { ok: false; reason: 'syntax' | 'not-object'; at?: string };

/**
 * Set `path` = `value` di teks JSONC. Objek antara yang belum ada dibuat; nilai lama di ujung path diganti.
 * `text` undefined/kosong → file baru `{ … }`. Root atau objek antara yang bukan objek → `not-object` (tidak ditulis).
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
      // Sisipkan `"key": <sisa path>` di akhir objek ini.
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

/** Sisipkan property baru sebagai anggota terakhir `node` (gaya trailing comma file dipertahankan). */
function insertProp(text: string, node: Extract<JsoncNode, { kind: 'object' }>, key: string, value: unknown, unit: string, eol: string): string {
  const objIndent = lineIndent(text, node.start);
  const propIndent = objIndent + unit;
  const entry = `${JSON.stringify(key)}: ${formatValue(value, unit, propIndent, eol)}`;
  const last = node.props[node.props.length - 1];
  if (!last) {
    const inner = text.slice(node.start + 1, node.end - 1);
    if (inner.trim() === '') return `${text.slice(0, node.start + 1)}${eol}${propIndent}${entry}${eol}${objIndent}${text.slice(node.end - 1)}`;
    // Objek kosong berisi komentar: sisipkan tepat sesudah `{`, komentar tetap di bawahnya.
    return `${text.slice(0, node.start + 1)}${eol}${propIndent}${entry}${text.slice(node.start + 1)}`;
  }
  if (last.comma !== undefined) return `${text.slice(0, last.comma + 1)}${eol}${propIndent}${entry},${text.slice(last.comma + 1)}`;
  return `${text.slice(0, last.value.end)},${eol}${propIndent}${entry}${text.slice(last.value.end)}`;
}

/**
 * Hapus property di ujung `path`. `ok:false` bila sintaks rusak; `out` sama dengan teks bila property tidak ada
 * (pemanggil memakai `jsoncGet` untuk membedakan). Baris yang hanya memuat property itu ikut dibuang.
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
  // Mulai di akhir baris sebelumnya bila key berdiri di barisnya sendiri (baris kosong tidak tertinggal).
  let s = prop.start;
  const ls = lineStart(text, s);
  if (ls > 0 && text.slice(ls, s).trim() === '') s = text[ls - 2] === '\r' ? ls - 2 : ls - 1;
  if (prop.comma !== undefined) return { ok: true, out: text.slice(0, s) + text.slice(prop.comma + 1) };
  if (prev?.comma !== undefined) return { ok: true, out: text.slice(0, prev.comma) + text.slice(prop.value.end) };
  return { ok: true, out: text.slice(0, s) + text.slice(prop.value.end) };
}

/** Nilai di `path` dari objek hasil parse; tidak ada → undefined. */
export function getPath(obj: unknown, path: readonly string[]): unknown {
  let cur = obj;
  for (const k of path) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}
