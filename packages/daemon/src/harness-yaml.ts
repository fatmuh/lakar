// Penulis YAML untuk config harness (spec-agent-install-acp): Goose (`extensions.lakar` di config.yaml) dan
// Continue (file blok sendiri `~/.continue/mcpServers/lakar.yaml`). Pola sama dengan TOML codex: operasi teks
// per baris, sehingga baris di luar entri `lakar` tetap utuh byte-per-byte (komentar, urutan, gaya kutip).
// Hanya mapping blok yang dikelola; bentuk lain (flow map berisi, sequence, anchor) gagal sopan ke manual.
// Skalar string ditulis double-quoted gaya JSON — YAML 1.2 menerima escape JSON, aman untuk path Windows.

export type McpEntry = { command: string; args: string[]; env: { LAKAR_URL: string } };

/** Skalar YAML double-quoted (escape JSON = escape YAML double-quoted). */
const q = (s: string) => JSON.stringify(s);

/** Baca skalar YAML sederhana (double/single-quoted atau polos, komentar ekor dibuang). */
export function yamlScalar(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"')) {
    const m = /^"(?:[^"\\]|\\.)*"/.exec(s);
    try {
      return m ? (JSON.parse(m[0]) as string) : s;
    } catch {
      return s;
    }
  }
  if (s.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'/.exec(s);
    return m ? m[1]!.replace(/''/g, "'") : s;
  }
  return s.replace(/\s+#.*$/, '');
}

const isContent = (l: string) => l.trim() !== '' && !l.trimStart().startsWith('#');
const indentOf = (l: string) => l.length - l.trimStart().length;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Baris `key:` (key boleh di-quote) dan sisa sesudah titik dua. */
const keyLine = (key: string) => new RegExp(`^(\\s*)(?:${esc(key)}|"${esc(key)}"|'${esc(key)}')\\s*:(?:\\s+(.*))?$`);

/** Pecah teks jadi baris + EOL aslinya; baris kosong terakhir (newline ekor) dibuang dan diingat. */
function splitLines(text: string): { lines: string[]; eol: string; trailing: boolean } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const trailing = lines.length > 1 && lines[lines.length - 1] === '';
  if (trailing) lines.pop();
  return { lines, eol, trailing };
}

const joinLines = (lines: string[], eol: string, trailing: boolean) => (lines.length ? lines.join(eol) + (trailing ? eol : '') : '');

/** Entri `extensions.lakar` Goose (stdio) pada indentasi `base`, unit indentasi `unit`. */
export function gooseEntryLines(mcp: McpEntry, base: string, unit: string): string[] {
  const f = base + unit;
  return [
    `${base}lakar:`,
    `${f}enabled: true`,
    `${f}type: stdio`,
    `${f}name: lakar`,
    `${f}description: ${q('Lakar design tool')}`,
    `${f}cmd: ${q(mcp.command)}`,
    `${f}args:`,
    ...mcp.args.map((a) => `${f}${unit}- ${q(a)}`),
    `${f}envs:`,
    `${f}${unit}LAKAR_URL: ${q(mcp.env.LAKAR_URL)}`,
    `${f}timeout: 300`,
  ];
}

/** Isi file blok Continue (`mcpServers/lakar.yaml`): file milik Lakar seluruhnya. */
export function continueBlock(mcp: McpEntry): string {
  return [
    'name: Lakar',
    'version: 0.0.1',
    'schema: v1',
    'mcpServers:',
    '  - name: lakar',
    `    command: ${q(mcp.command)}`,
    '    args:',
    ...mcp.args.map((a) => `      - ${q(a)}`),
    '    env:',
    `      LAKAR_URL: ${q(mcp.env.LAKAR_URL)}`,
    '',
  ].join('\n');
}

type Section =
  | { kind: 'absent' }
  | { kind: 'opaque' }
  /** `empty`: header tanpa anak (`key:`, `key: {}`, `key: null`); `child` = rentang baris entri bila ada. */
  | { kind: 'block'; header: number; end: number; childIndent: number | null; lastContent: number; empty: boolean; child?: { start: number; end: number } };

/** Cari mapping top-level `top` dan anak `child` di dalamnya (indeks baris, `end` eksklusif). */
function findSection(lines: string[], top: string, child: string): Section {
  const re = keyLine(top);
  const header = lines.findIndex((l) => indentOf(l) === 0 && re.test(l));
  if (header === -1) return { kind: 'absent' };
  const rest = yamlScalar(re.exec(lines[header]!)![2] ?? '');
  const inlineEmpty = rest === '{}' || rest === 'null' || rest === '~';
  if (rest !== '' && !inlineEmpty) return { kind: 'opaque' };
  let end = lines.length;
  for (let i = header + 1; i < lines.length; i++) {
    if (isContent(lines[i]!) && indentOf(lines[i]!) === 0) {
      end = i;
      break;
    }
  }
  let childIndent: number | null = null;
  let lastContent = header;
  for (let i = header + 1; i < end; i++) {
    if (!isContent(lines[i]!)) continue;
    if (childIndent === null) {
      childIndent = indentOf(lines[i]!);
      if (lines[i]!.trimStart().startsWith('-')) return { kind: 'opaque' };
    }
    lastContent = i;
  }
  if (inlineEmpty && childIndent !== null) return { kind: 'opaque' };
  const section: Section = { kind: 'block', header, end, childIndent, lastContent, empty: childIndent === null };
  if (childIndent === null) return section;
  const childRe = keyLine(child);
  const start = lines.findIndex((l, i) => i > header && i < end && indentOf(l) === childIndent && childRe.test(l));
  if (start === -1) return section;
  let last = start;
  for (let i = start + 1; i < end; i++) {
    if (!isContent(lines[i]!)) continue;
    if (indentOf(lines[i]!) <= childIndent) break;
    last = i;
  }
  return { ...section, child: { start, end: last + 1 } };
}

export type YamlEdit = { ok: true; out: string } | { ok: false };

/**
 * Pasang/ganti entri `child` di mapping top-level `top` (mis. Goose `extensions.lakar`). Entri lama diganti
 * (bukan dobel); key/baris lain utuh. Header `top: {}`/`null` diubah jadi blok. Bentuk lain → `ok:false`.
 */
export function yamlSetEntry(text: string | undefined, top: string, child: string, entry: (base: string, unit: string) => string[]): YamlEdit {
  if (text === undefined || text.trim() === '') return { ok: true, out: [`${top}:`, ...entry('  ', '  '), ''].join('\n') };
  const { lines, eol, trailing } = splitLines(text);
  const sec = findSection(lines, top, child);
  if (sec.kind === 'opaque') return { ok: false };
  if (sec.kind === 'absent') {
    const out = [...lines, `${top}:`, ...entry('  ', '  ')];
    return { ok: true, out: joinLines(out, eol, true) };
  }
  const ci = sec.childIndent ?? 2;
  const base = ' '.repeat(ci);
  const block = entry(base, base);
  const out = [...lines];
  if (sec.empty) out[sec.header] = `${top}:`;
  if (sec.child) out.splice(sec.child.start, sec.child.end - sec.child.start, ...block);
  else out.splice(sec.lastContent + 1, 0, ...block);
  return { ok: true, out: joinLines(out, eol, trailing || sec.child === undefined) };
}

/** Hapus entri `child` dari `top`; null = entri tidak ada. Mapping yang jadi kosong ditulis `top: {}`. */
export function yamlDeleteEntry(text: string, top: string, child: string): YamlEdit | null {
  const { lines, eol, trailing } = splitLines(text);
  const sec = findSection(lines, top, child);
  if (sec.kind === 'opaque') return { ok: false };
  if (sec.kind === 'absent' || !sec.child) return null;
  const out = [...lines];
  out.splice(sec.child.start, sec.child.end - sec.child.start);
  const stillHasChild = out.slice(sec.header + 1, sec.end - (sec.child.end - sec.child.start)).some(isContent);
  if (!stillHasChild) out[sec.header] = `${top}: {}`;
  return { ok: true, out: joinLines(out, eol, trailing) };
}

/** Baris entri `child` di `top` (untuk scan), `opaque` bila bentuknya tak bisa dikelola, null bila tidak ada. */
export function yamlGetEntry(text: string, top: string, child: string): string[] | 'opaque' | null {
  const { lines } = splitLines(text);
  const sec = findSection(lines, top, child);
  if (sec.kind === 'opaque') return 'opaque';
  if (sec.kind === 'absent' || !sec.child) return null;
  return lines.slice(sec.child.start, sec.child.end);
}

/** Bandingkan entri YAML (baris) dengan entri MCP kini: field perintah `cmdKey`, item `- ` args, LAKAR_URL. */
export function yamlEntryMatches(block: readonly string[], mcp: McpEntry | null, cmdKey: string): boolean {
  if (!mcp) return false;
  const cmd = block.map((l) => new RegExp(`^\\s*(?:-\\s+)?${cmdKey}\\s*:\\s*(.+)$`).exec(l)).find(Boolean);
  const url = block.map((l) => /^\s*LAKAR_URL\s*:\s*(.+)$/.exec(l)).find(Boolean);
  const argsAt = block.findIndex((l) => /^\s*args\s*:/.test(l));
  if (!cmd || !url || argsAt === -1) return false;
  let args: string[];
  const inline = /^\s*args\s*:\s*(\[.*\])\s*$/.exec(block[argsAt]!);
  if (inline) {
    try {
      args = JSON.parse(inline[1]!) as string[];
    } catch {
      return false;
    }
  } else {
    const argIndent = indentOf(block[argsAt]!);
    args = [];
    for (const l of block.slice(argsAt + 1)) {
      if (!isContent(l)) continue;
      const m = /^\s*-\s+(.*)$/.exec(l);
      if (!m || (indentOf(l) < argIndent)) break;
      args.push(yamlScalar(m[1]!));
    }
  }
  return yamlScalar(cmd[1]!) === mcp.command && yamlScalar(url[1]!) === mcp.env.LAKAR_URL && args.length === mcp.args.length && args.every((a, i) => a === mcp.args[i]);
}

/** Jumlah server di file blok Continue (`- name:` di bawah `mcpServers:`) dan apakah salah satunya `lakar`. */
export function continueServers(text: string): { count: number; lakar: string[] | null } {
  const { lines } = splitLines(text);
  const header = lines.findIndex((l) => /^mcpServers\s*:\s*$/.test(l));
  if (header === -1) return { count: 0, lakar: null };
  let count = 0;
  let lakar: string[] | null = null;
  let cur: string[] | null = null;
  for (let i = header + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (isContent(l) && indentOf(l) === 0) break;
    const item = /^\s*-\s+(.*)$/.exec(l);
    if (item && indentOf(l) <= 2) {
      count++;
      cur = [l];
      const name = /^name\s*:\s*(.+)$/.exec(item[1]!);
      if (name && yamlScalar(name[1]!) === 'lakar') lakar = cur;
      continue;
    }
    cur?.push(l);
    if (lakar === null && cur) {
      const name = /^\s*name\s*:\s*(.+)$/.exec(l);
      if (name && yamlScalar(name[1]!) === 'lakar') lakar = cur;
    }
  }
  return { count, lakar };
}
