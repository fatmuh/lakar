import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodePngRgb, encodePngRgbaWithChunks } from '../png/codec.js';
import { BENCH_ROOT, GOLDEN_SET_PATH, loadProtocol } from '../protocol.js';
import { c7Targets } from '../round/main.js';
import { sha256 } from '../sys.js';
import { lampiranB, planSnapshot, readRubricJson, rubricShaProblems, rubricVersionOf, writeSnapshot } from './rubric.js';
import { parseJudgeOutput } from './parse.js';
import { buildJudgeText, DESIGN_MD_PATH, extractCriteria, judgeC7Problems, judgeLeaks, neutralizeInternalTerms, parseDesignTokens, scrubToolNames, tokenLeaks } from './prompt.js';
import { assignLabels, buildJudgeArgs, buildJudgeBlocks, judgeMessageLine, runJudgeRep } from './run.js';

const protocol = loadProtocol();
const HAVE_SOURCES = existsSync(DESIGN_MD_PATH) && existsSync(GOLDEN_SET_PATH);

const GOLDEN_FIXTURE = `## A — Contoh

**Prompt:**
> teks

**Kriteria target:**
1. [R1] Bagian lengkap.
2. [R1] Tab bar 4 item, item aktif jelas. [G] konten tidak tertutup tab bar (LC-20).
3. [R4] Oranye. [T] Target sentuh ≥ 44. [R6] Angka konsisten.
4. [G] \`layout_check\` nol error gerbang.
5. [T] Hierarki baris.

---
`;

describe('judge text', () => {
  it('criteria without [G]/[T] items/clauses, renumbered', () => {
    expect(extractCriteria(GOLDEN_FIXTURE, 'A')).toEqual([
      '1. [R1] Bagian lengkap.',
      '2. [R1] Tab bar 4 item, item aktif jelas.',
      '3. [R4] Oranye. [R6] Angka konsisten.',
    ]);
  });

  it('tool names are removed (whole words), indentation stays', () => {
    expect(scrubToolNames('Lakar vs pen.dev dan pencil; pen lama. Pendapatan tetap.\n  {"a": 1}')).toBe('vs dan; lama. Pendapatan tetap.\n  {"a": 1}');
  });

  it('leak guard: tool names, paths, file names', () => {
    for (const bad of ['Desain dari Lakar', 'dibuat di pen.dev', 'server pencil', 'file /root/lakar/x', 'lihat A-lakar.png', 'file:///a/b', 'ukuran 1200 bytes', 'bench/runs']) {
      expect(judgeLeaks(bad).length, bad).toBeGreaterThan(0);
    }
    expect(judgeLeaks('Desain X, bagian 1 dari 3')).toEqual([]);
    // Kosakata internal: referensi token, ID aturan lint, istilah node "board".
    for (const bad of ['Hijau `{colors.accent-green}`', 'Frasa terlarang (LC-19)', 'Board persis 390×844']) expect(judgeLeaks(bad).length, bad).toBeGreaterThan(0);
    expect(judgeLeaks('mockup dashboard di artboard')).toEqual([]);
  });

  it('internal design system terms are neutralised: token → value, `Name /` and LC-nn removed, board → artboard', () => {
    const md = "---\nname: x\ncolors:\n  # komentar\n  accent-green: '#15803D'         # teks putih\n  on-accent: '#FFFFFF'\ntypography:\n  mobile-title: { fontSize: 22px, lineHeight: 28px, fontWeight: '700' }\nrounded:\n  md: 8px\n---\nisi\n";
    const tokens = parseDesignTokens(md);
    expect(tokens.get('accent-green')).toBe('`#15803D`');
    expect(tokens.get('on-accent')).toBe('teks/ikon di atas aksen `#FFFFFF`');
    expect(tokens.get('mobile-title')).toBe('(teks 22px/28px, tebal 700)');
    expect(tokens.has('md')).toBe(false);
    const t = neutralizeInternalTerms(
      'Hijau `{colors.accent-green}` + `on-accent`. Sapaan `mobile-title`. CTA opsional (`Ekstra /`). Ikon `star`. **Frasa** (LC-19, per bahasa). Board 390, dua board.',
      tokens,
    );
    expect(t).toBe('Hijau `#15803D` + teks/ikon di atas aksen `#FFFFFF`. Sapaan (teks 22px/28px, tebal 700). CTA opsional. Ikon `star`. **Frasa** (per bahasa). Artboard 390, dua artboard.');
    expect(tokenLeaks(t, tokens)).toEqual([]);
    expect(tokenLeaks('pakai accent-green', tokens)).toEqual(['accent-green']);
  });

  it.skipIf(!HAVE_SOURCES && process.env.LAKAR_C7_ALLOW_MISSING_SOURCES === '1')('the real judge text: rubric with 8 criteria, slop 12, prompt without the wrapper, no [G], no tool names', () => {
    const design = readFileSync(DESIGN_MD_PATH, 'utf8');
    const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
    expect(protocol.config.promptIds).toEqual(['A', 'B', 'C', 'D', 'E']);
    for (const id of protocol.config.promptIds) {
      const t = buildJudgeText(design, golden, id, protocol.prompts[id]);
      expect(judgeLeaks(t.text)).toEqual([]);
      expect(t.text).toContain(protocol.prompts[id]);
      expect(t.text).not.toContain('Mode benchmark');
      expect(t.text).not.toMatch(/\[G\]|\[T\]|\| R3 \||\| R7 \|/);
      for (const r of ['R1', 'R2', 'R4', 'R5', 'R6', 'R8', 'R9', 'R10']) expect(t.text).toContain(`| ${r} |`);
      expect(t.text).toContain('"R10": {"skor": 0|1|2');
      expect(t.rubricVersion).toBe(readRubricJson()!.version);
      // The judge does not see the decision rules per prompt (lower-case "setara" in the prompt = "setara desainer produk senior").
      expect(t.text).not.toMatch(/daya tarik|Lebih baik|Kalah|Setara|melanggar brief|D_L|D_P/);
      expect(t.text).toMatch(/^12\. /m);
      expect(t.text).toContain('Setiap pelanggaran hanya dihitung di');
      expect(t.text).toContain('Setiap skor wajib disertai bukti');
      expect(t.secret).not.toContain(protocol.prompts[id]);
      // Blindness: no internal design system vocabulary (tokens, node name conventions, lint IDs, "board").
      expect(t.text).not.toMatch(/\{colors\.|\{typography\.|mobile-title|on-accent|accent-green|Ekstra \/|\bLC-\d|\bboards?\b/i);
      expect(tokenLeaks(t.text, parseDesignTokens(design))).toEqual([]);
    }
  });

  it('judge C7: rubric phrases in a target are detected', () => {
    const secret = 'Headline hero display, ≤ 3 baris, klaim hasil, tidak yatim.';
    expect(judgeC7Problems(secret, [{ name: 'skill', text: 'Buat headline hero display 3 baris klaim hasil ya' }]).length).toBeGreaterThan(0);
    expect(judgeC7Problems(secret, [{ name: 'skill', text: 'judul besar' }])).toEqual([]);
  });
});

const design = (skor = 2) => ({
  R1: { skor, bukti: 'navbar di atas' },
  R2: { skor, bukti: 'headline hero kiri' },
  R4: { skor, bukti: 'tombol hijau' },
  R5: { skor, bukti: 'ikon fitur' },
  R6: { skor, bukti: 'angka mockup' },
  R8: { skor, bukti: 'pricing' },
  R9: { skor, bukti: 'delta KPI berwarna di mockup' },
  R10: { skor, bukti: 'bidang hero ber-tint' },
  slop: { jumlah: 1, butir: ['9: semua teks rata tengah di footer'] },
  emoji: 0,
  fokus: 'headline hero kiri atas',
});

describe('parseJudgeOutput', () => {
  it('valid JSON (whole or one code block)', () => {
    const v = { X: design(2), Y: design(1) };
    expect(parseJudgeOutput(JSON.stringify(v))).toEqual({ ok: true, verdict: v });
    expect(parseJudgeOutput('```json\n' + JSON.stringify(v) + '\n```').ok).toBe(true);
  });

  it('text without JSON / score 3 / empty evidence / extra key / slop mismatch → invalid', () => {
    expect(parseJudgeOutput('Menurut saya X lebih baik.').ok).toBe(false);
    expect(parseJudgeOutput(undefined).ok).toBe(false);
    const bad = (mut: (d: any) => void) => {
      const v: any = { X: design(), Y: design() };
      mut(v);
      return parseJudgeOutput(JSON.stringify(v));
    };
    expect(bad((v) => (v.X.R1.skor = 3))).toMatchObject({ ok: false, problems: [expect.stringMatching(/X\.R1\.skor/)] });
    expect(bad((v) => (v.Y.R6.bukti = ' '))).toMatchObject({ ok: false, problems: [expect.stringMatching(/Y\.R6\.bukti is empty/)] });
    expect(bad((v) => (v.X.R3 = { skor: 1, bukti: 'x' }))).toMatchObject({ ok: false });
    expect(bad((v) => delete v.Y.R8)).toMatchObject({ ok: false });
    // (e) rubric v2: an answer without R9/R10 is rejected.
    expect(bad((v) => delete v.X.R9)).toMatchObject({ ok: false, problems: [expect.stringMatching(/X: missing keys R9/)] });
    expect(bad((v) => delete v.Y.R10)).toMatchObject({ ok: false, problems: [expect.stringMatching(/Y: missing keys R10/)] });
    expect(bad((v) => (v.X.R10.bukti = ''))).toMatchObject({ ok: false, problems: [expect.stringMatching(/X\.R10\.bukti is empty/)] });
    expect(bad((v) => (v.X.slop.jumlah = 2))).toMatchObject({ ok: false });
    expect(bad((v) => (v.X.emoji = -1))).toMatchObject({ ok: false });
    expect(bad((v) => (v.Z = {}))).toMatchObject({ ok: false });
    expect(parseJudgeOutput('Berikut: ' + JSON.stringify({ X: design(), Y: design() })).ok).toBe(false);
  });
});

describe('shuffling and message', () => {
  it('3 repetitions: both assignments always appear (a uniform rng draws again)', () => {
    const seq = [1, 1, 1, 1, 0, 1];
    let i = 0;
    const a = assignLabels(3, () => seq[i++]!);
    expect(a.map((x) => x.X)).toEqual(['lakar', 'pendev', 'lakar']);
    for (let k = 0; k < 50; k++) expect(new Set(assignLabels(3).map((x) => x.X)).size).toBe(2);
  });

  it('judge argv: no --allowedTools, empty tools, empty strict MCP, stream-json input', () => {
    const argv = buildJudgeArgs('claude-opus-5-5', '/x/mcp-empty.json');
    expect(argv).not.toContain('--allowedTools');
    expect(argv.join(' ')).toContain('--input-format stream-json --output-format stream-json --verbose --model claude-opus-5-5 --tools  --strict-mcp-config --mcp-config /x/mcp-empty.json');
    expect(argv.slice(argv.indexOf('--tools'), argv.indexOf('--tools') + 2)).toEqual(['--tools', '']);
  });

  const img = () => encodePngRgb({ width: 2, height: 2, data: new Uint8Array(12) });

  it('message: neutral labels, base64 images without metadata', () => {
    const blocks = buildJudgeBlocks('judge text', { X: { tiles: [img(), img()], overview: img() }, Y: { tiles: [img()], overview: img() } });
    const texts = blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []));
    expect(texts).toEqual(['judge text', 'Desain X, bagian 1 dari 2', 'Desain X, bagian 2 dari 2', 'Desain X, overview', 'Desain Y, bagian 1 dari 1', 'Desain Y, overview']);
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(5);
    const line = JSON.parse(judgeMessageLine(blocks));
    expect(line).toMatchObject({ type: 'user', message: { role: 'user' } });
    expect(() => buildJudgeBlocks('dibuat dengan Lakar', { X: { tiles: [img()], overview: img() }, Y: { tiles: [img()], overview: img() } })).toThrow(/leaks/);
    const withMeta = encodePngRgbaWithChunks({ width: 1, height: 1, data: new Uint8Array(4) }, [{ type: 'tEXt', data: Buffer.from('a\0b') }]);
    expect(() => buildJudgeBlocks('t', { X: { tiles: [withMeta], overview: img() }, Y: { tiles: [img()], overview: img() } })).toThrow(/chunk/);
  });
});

describe('runJudgeRep (claude palsu)', () => {
  const withFake = async (script: string, fn: (fake: string, dir: string) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-judge-test-'));
    try {
      const fake = join(dir, 'fake.mjs');
      writeFileSync(fake, script);
      await fn(fake, dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const initOk = "{type:'system',subtype:'init',cwd:process.cwd(),tools:[],mcp_servers:[]}";
  const valid = JSON.stringify({ X: design(2), Y: design(1) });
  const base = (fake: string, dir: string) => ({
    prompt: 'A',
    rep: 1,
    mapping: { X: 'lakar' as const, Y: 'pendev' as const },
    blocks: [{ type: 'text' as const, text: 't' }],
    dir: join(dir, 'rep-1'),
    emptyMcpConfig: join(dir, 'mcp-empty.json'),
    config: { ...protocol.config, timeoutMs: 10_000 },
    forbiddenCwdRoot: '/root/lakar',
    command: process.execPath,
    prefixArgs: [fake],
  });

  it('invalid answer → 1 retry → ok; the mapping is stored, stdin holds the message', async () => {
    const script = `import fs from 'node:fs';let s='';process.stdin.on('data',(d)=>(s+=d));process.stdin.on('end',()=>{
const w=(e)=>process.stdout.write(JSON.stringify(e)+'\\n');w(${initOk});
if(!s.includes('"type":"user"'))return;
if(!fs.existsSync(process.env.MARK)){fs.writeFileSync(process.env.MARK,'1');w({type:'result',subtype:'success',is_error:false,result:'not json',total_cost_usd:0.01});}
else w({type:'result',subtype:'success',is_error:false,result:${JSON.stringify(valid)},total_cost_usd:0.02});});`;
    await withFake(script, async (fake, dir) => {
      process.env.MARK = join(dir, 'mark');
      try {
        const rec = await runJudgeRep(base(fake, dir));
        expect(rec.status).toBe('ok');
        expect(rec.retried).toBe(true);
        expect(rec.attempts.map((a) => a.status)).toEqual(['invalid_output', 'ok']);
        expect(rec.costUsd).toBeCloseTo(0.03);
        expect(rec.verdict?.X.R1.skor).toBe(2);
        expect(JSON.parse(readFileSync(join(dir, 'rep-1', 'mapping.json'), 'utf8'))).toEqual({ X: 'lakar', Y: 'pendev' });
        expect(readFileSync(join(dir, 'mcp-empty.json'), 'utf8')).toBe('{"mcpServers":{}}\n');
      } finally {
        delete process.env.MARK;
      }
    });
  });

  it('invalid twice → failed (not replaced)', async () => {
    await withFake(
      `const w=(e)=>process.stdout.write(JSON.stringify(e)+'\\n');w(${initOk});w({type:'result',subtype:'success',is_error:false,result:'{"X":{}}'});`,
      async (fake, dir) => {
        const rec = await runJudgeRep(base(fake, dir));
        expect(rec.status).toBe('failed');
        expect(rec.attempts).toHaveLength(2);
        expect(rec.verdict).toBeUndefined();
      },
    );
  });

  it('judge init with tools → invalid without a retry', async () => {
    await withFake(
      `const w=(e)=>process.stdout.write(JSON.stringify(e)+'\\n');w({type:'system',subtype:'init',cwd:process.cwd(),tools:['Read'],mcp_servers:[]});setTimeout(()=>{},30000);`,
      async (fake, dir) => {
        const rec = await runJudgeRep(base(fake, dir));
        expect(rec.status).toBe('invalid');
        expect(rec.attempts).toHaveLength(1);
      },
    );
  });
});

// ---------- rubric v2 and tracked snapshot (story 17) ----------

const RUBRIC = readRubricJson();
const RUBRIC_V = RUBRIC ? join(BENCH_ROOT, 'rubric', `v${RUBRIC.version}`) : '';
/** Words that give away the contents of prompts A–E: they must not appear in the R4/R9/R10 texts (general criteria). */
const FORBIDDEN_IN_GENERAL = [
  ...['streak', 'target harian', 'Kasku', 'Gerak', 'invoice', 'avatar foto', 'avatar', 'langkah', 'kalori', 'UMKM', 'pembukuan', 'kebugaran', 'hijau', 'oranye'],
  ...['Arus', 'Singgah', 'Gudangku', 'penjualan', 'pesanan', 'checkout', 'penginapan', 'kamar', 'inventaris', 'gudang', 'teal', 'biru', 'amber'],
];
/** The secret part (rubric + criteria + evidence) of the judge text: from "## Aturan skor" to "## Checklist slop". */
const secretOf = (text: string) => text.slice(text.indexOf('## Aturan skor'), text.indexOf('## Checklist slop')).trim();

describe('rubric v2 (tracked snapshot in bench/rubric/)', () => {
  it('rubric.json exists, version ≥ 2, and the v1 snapshot is still there', () => {
    expect(RUBRIC).toBeDefined();
    expect(Number(RUBRIC!.version.split('.')[0])).toBeGreaterThanOrEqual(2);
    expect(readdirSync(join(BENCH_ROOT, 'rubric', 'v1')).sort()).toEqual(['golden-kriteria.md', 'judge-text-A.md', 'judge-text-B.md', 'lampiran-b.md']);
  });

  it('(b) the R4/R9/R10 texts in lampiran-b.md have no content words from prompts A–E', () => {
    const lb = readFileSync(join(RUBRIC_V, 'lampiran-b.md'), 'utf8');
    expect(rubricVersionOf(lb)?.version).toBe(RUBRIC!.version);
    const rows = ['R4', 'R9', 'R10'].map((r) => {
      const row = lb.split('\n').find((l) => l.startsWith(`| ${r} |`));
      expect(row, r).toBeDefined();
      return row!;
    });
    const extra = lb.split('\n').filter((l) => /R9 dan R10/.test(l));
    expect(extra.length).toBeGreaterThanOrEqual(2);
    for (const t of [...rows, ...extra])
      for (const w of FORBIDDEN_IN_GENERAL) expect(new RegExp(`(^|[^\\p{L}])${w}($|[^\\p{L}])`, 'iu').test(t), `"${w}" in: ${t.slice(0, 60)}`).toBe(false);
  });

  it('(c) C7: no rubric/criteria v2 phrases in the skills, wrapper, rendered prompts or MCP server', () => {
    const targets = c7Targets(protocol);
    for (const n of ['packages/mcp/src/server.ts', 'bench/protocol/wrapper.txt', 'prompt agen A (hasil render)', 'prompt agen B (hasil render)']) expect(targets.map((t) => t.name)).toContain(n);
    expect(targets.some((t) => t.name.startsWith('packages/skills/skills/'))).toBe(true);
    for (const id of Object.keys(RUBRIC!.judgeTextSha256)) {
      const secret = secretOf(readFileSync(join(RUBRIC_V, `judge-text-${id}.md`), 'utf8'));
      expect(secret).toContain('| R9 |');
      expect(judgeC7Problems(secret, targets)).toEqual([]);
    }
  });

  it('(d) sha256 of the judge-text-*.md snapshot = rubric.json; the current judge text = the snapshot', () => {
    expect(Object.keys(RUBRIC!.judgeTextSha256).sort()).toEqual([...protocol.config.promptIds].sort());
    expect(readdirSync(RUBRIC_V).sort()).toEqual(['golden-kriteria.md', ...protocol.config.promptIds.map((id) => `judge-text-${id}.md`), 'lampiran-b.md'].sort());
    for (const id of protocol.config.promptIds) {
      const text = readFileSync(join(RUBRIC_V, `judge-text-${id}.md`), 'utf8');
      expect(sha256(text), id).toBe(RUBRIC!.judgeTextSha256[id]);
      expect(judgeLeaks(text)).toEqual([]);
    }
    for (const f of ['lampiran-b.md', 'golden-kriteria.md']) expect(sha256(readFileSync(join(RUBRIC_V, f), 'utf8')), f).toBe(RUBRIC!.sourceSha256[f]);
    if (HAVE_SOURCES) {
      const design = readFileSync(DESIGN_MD_PATH, 'utf8');
      const golden = readFileSync(GOLDEN_SET_PATH, 'utf8');
      for (const id of protocol.config.promptIds) {
        const t = buildJudgeText(design, golden, id, protocol.prompts[id]);
        expect(t.text, `judge text ${id} changed without rubric-snapshot`).toBe(readFileSync(join(RUBRIC_V, `judge-text-${id}.md`), 'utf8'));
        expect(t.text).toContain(t.secret);
      }
      expect(lampiranB(design)).toBe(readFileSync(join(RUBRIC_V, 'lampiran-b.md'), 'utf8'));
    }
  });

  it('v2.2 is frozen (A/B, old sha); v2.3 = golden B1 width 390 × height ≥ 844 and D2 one long board', () => {
    const v22 = join(BENCH_ROOT, 'rubric', 'v2.2');
    expect(readdirSync(v22).sort()).toEqual(['golden-kriteria.md', 'judge-text-A.md', 'judge-text-B.md', 'lampiran-b.md']);
    expect(sha256(readFileSync(join(v22, 'judge-text-A.md'), 'utf8'))).toBe('e3213b0bfccaf09eaab9d317ede5b961a1081b67feaf748e2d60474bb95aa7d7');
    expect(sha256(readFileSync(join(v22, 'judge-text-B.md'), 'utf8'))).toBe('e098f100c8561f809ac6c238fd701d62bd8b2777145c148e414685ec73891e06');
    expect(sha256(readFileSync(join(v22, 'lampiran-b.md'), 'utf8'))).toBe('4d228aa68e7c2026cbe40744b0809656cc73a49e99f17ac297cf9a9075d3b0a2');
    expect(sha256(readFileSync(join(v22, 'golden-kriteria.md'), 'utf8'))).toBe('46de49e3a77602a39cf33bf45dbade5da155c73544c9e92b8ae1d90211cb7d5b');
    const v23 = join(BENCH_ROOT, 'rubric', 'v2.3');
    expect(rubricVersionOf(readFileSync(join(v23, 'lampiran-b.md'), 'utf8'))).toEqual({ version: '2.3', date: '2026-11-19' });
    const gk = readFileSync(join(v23, 'golden-kriteria.md'), 'utf8');
    expect(gk).toContain('1. [R1] Board lebar 390 dan tinggi ≥ 844, status bar 54, dan home indicator.');
    expect(gk).toMatch(/^2\. \[R1\] Isi melebihi 844 → satu board panjang selebar 390 \(tinggi mengikuti konten, minimal 844\), header di atas dan bilah bayar menempel di bawah board; bukan dua board/m);
    expect(gk).not.toMatch(/persis 390×844|board posisi awal|digabung menjadi satu strip/);
    const jb = readFileSync(join(v23, 'judge-text-B.md'), 'utf8');
    expect(jb).toContain('1. [R1] Artboard lebar 390 dan tinggi ≥ 844, status bar 54, dan home indicator.');
    const jd = readFileSync(join(v23, 'judge-text-D.md'), 'utf8');
    expect(jd).toContain('satu artboard panjang selebar 390 (tinggi mengikuti konten, minimal 844)');
    expect(jd).not.toMatch(/posisi awal|digabung menjadi satu strip/);
    // Judge text A does not depend on B1/D2: sha A v2.3 = v2.2.
    expect(readFileSync(join(v23, 'judge-text-A.md'), 'utf8')).toBe(readFileSync(join(v22, 'judge-text-A.md'), 'utf8'));
  });

  it('exclusive snapshot: new → written; identical → no-op; different → error; version required/matching', () => {
    const root = mkdtempSync(join(tmpdir(), 'bench-rubric-'));
    try {
      const design = '## Lampiran B — Rubrik\n\nVersi rubrik: 3 (2026-12-01)\n\nisi\n\n## Lain\n';
      const golden = '## A — x\n\n**Kriteria target:**\n1. [R1] a\n\n---\n';
      const plan = planSnapshot({ designMd: design, goldenMd: golden, judgeTexts: { A: 'text A' }, today: '2026-11-18' }, root);
      expect(plan.version).toBe('3');
      expect(plan.json).toMatchObject({ version: '3', date: '2026-12-01', judgeTextSha256: { A: sha256('text A') } });
      expect(plan.files['lampiran-b.md']).toBe('## Lampiran B — Rubrik\n\nVersi rubrik: 3 (2026-12-01)\n\nisi\n');
      expect(writeSnapshot(plan, root)).toBe('written');
      expect(writeSnapshot(plan, root)).toBe('identical');
      const changed = planSnapshot({ designMd: design, goldenMd: golden, judgeTexts: { A: 'text A changed' }, today: '2026-11-18' }, root);
      expect(() => writeSnapshot(changed, root)).toThrow(/new version/);
      expect(JSON.parse(readFileSync(join(root, 'rubric.json'), 'utf8')).judgeTextSha256.A).toBe(sha256('text A'));
      const v1 = '## Lampiran B — Rubrik\n\nisi\n';
      expect(() => planSnapshot({ designMd: v1, goldenMd: golden, judgeTexts: { A: 'a' }, today: '2026-11-18' }, root)).toThrow(/--version/);
      expect(planSnapshot({ designMd: v1, goldenMd: golden, judgeTexts: { A: 'a' }, version: '1', today: '2026-11-18' }, root).json.date).toBe('2026-11-18');
      expect(() => planSnapshot({ designMd: design, goldenMd: golden, judgeTexts: { A: 'a' }, version: '2', today: '2026-11-18' }, root)).toThrow(/≠/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('sha guard: a version or sha that differs from rubric.json → a problem', () => {
    const rj = { version: '2', date: 'd', judgeTextSha256: { A: 'aa', B: 'bb' }, sourceSha256: {} };
    expect(rubricShaProblems({ version: '2', sha: { A: 'aa', B: 'bb' } }, rj)).toEqual([]);
    expect(rubricShaProblems({ version: '2', sha: { A: 'aa', B: 'xx' } }, rj)[0]).toContain('judge text sha256 B xx ≠ rubric.json bb');
    expect(rubricShaProblems({ version: undefined, sha: { A: 'aa' } }, rj)[0]).toContain('rubric version');
    expect(rubricShaProblems({ version: '2', sha: {} }, undefined)[0]).toContain('rubric.json does not exist');
  });
});
