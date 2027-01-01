import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildArgs, buildEnv, runClaude, shellQuote } from './claude-runner.js';
import { loadProtocol, renderPrompt } from './protocol.js';

const protocol = loadProtocol();

describe('buildArgs', () => {
  const prompt = renderPrompt('A', protocol);
  const argv = buildArgs({ prompt, config: protocol.config, mcpConfig: '/x/pencil.json', allowedTools: 'mcp__pencil' });

  it('-p = the rendered prompt, shared flags, only mcp-config/allowedTools differ per tool', () => {
    expect(argv.slice(0, 2)).toEqual(['-p', prompt]);
    expect(shellQuote(argv)).toContain('--model claude-opus-5-5 --strict-mcp-config --tools "" --output-format stream-json --verbose');
    for (const f of ['--disable-slash-commands', '--no-session-persistence']) expect(argv).toContain(f);
    expect(argv.slice(-4)).toEqual(['--mcp-config', '/x/pencil.json', '--allowedTools', 'mcp__pencil']);
    const other = buildArgs({ prompt, config: protocol.config, mcpConfig: '/y/.mcp.json', allowedTools: 'mcp__lakar' });
    expect(other.slice(0, -4)).toEqual(argv.slice(0, -4));
  });

  it('no --system-prompt, --append-system-prompt, --effort', () => {
    for (const f of ['--system-prompt', '--append-system-prompt', '--effort']) expect(argv).not.toContain(f);
  });

  it('env: variabel sesi pemanggil dibuang, ENABLE_TOOL_SEARCH=false', () => {
    const { env, scrubbed } = buildEnv({ PATH: '/bin', CLAUDE_EFFORT: 'medium', CLAUDECODE: '1', AI_AGENT: 'x' }, protocol.config);
    expect(env).toEqual({ PATH: '/bin', ENABLE_TOOL_SEARCH: 'false' });
    expect(scrubbed).toEqual(['AI_AGENT', 'CLAUDECODE', 'CLAUDE_EFFORT']);
  });
});

describe('runClaude (claude tiruan)', () => {
  it('byte-identical transcript, a timestamp per line, the tmp cwd is deleted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-runner-test-'));
    try {
      const fake = join(dir, 'fake.mjs');
      writeFileSync(
        fake,
        `const w=(s)=>process.stdout.write(s);
w(JSON.stringify({type:'system',subtype:'init',cwd:process.cwd()})+'\\n');
setTimeout(()=>{w('{"type":"assistant","message":{"content":[]}}\\nnon-json\\n{"type":"res');},50);
setTimeout(()=>{w('ult","subtype":"success"}\\n');process.stderr.write('err');},120);`,
      );
      const out = join(dir, 'out');
      mkdirSync(out);
      const r = await runClaude({ prompt: 'p', mcpConfig: 'm', allowedTools: 'a', config: { ...protocol.config, timeoutMs: 10_000 }, outDir: out, command: process.execPath, prefixArgs: [fake] });
      expect(r.exitCode).toBe(0);
      expect(r.lines.map((l) => l.line)).toEqual([
        expect.stringContaining('"init"'),
        '{"type":"assistant","message":{"content":[]}}',
        'non-json',
        '{"type":"result","subtype":"success"}',
      ]);
      expect(r.lines[3]!.t).toBeGreaterThan(r.lines[1]!.t);
      const raw = readFileSync(join(out, 'stream.jsonl'), 'utf8');
      expect(raw).toBe(`${r.lines.map((l) => l.line).join('\n')}\n`);
      expect(readFileSync(join(out, 'stderr.txt'), 'utf8')).toBe('err');
      const timing = JSON.parse(readFileSync(join(out, 'timing.json'), 'utf8'));
      expect(timing.lines).toHaveLength(4);
      const initCwd = JSON.parse(r.lines[0]!.line).cwd;
      expect(initCwd).toBe(r.cwd);
      expect(existsSync(r.cwd)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('the tmp cwd behind a TMPDIR symlink equals the init cwd (the macOS /var case)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-runner-test-'));
    const oldTmpdir = process.env.TMPDIR;
    try {
      const real = join(dir, 'real');
      mkdirSync(real);
      symlinkSync(real, join(dir, 'link'), 'dir');
      process.env.TMPDIR = join(dir, 'link');
      const fake = join(dir, 'fake.mjs');
      writeFileSync(fake, `process.stdout.write(JSON.stringify({type:'system',subtype:'init',cwd:process.cwd()})+'\\n');`);
      const out = join(dir, 'out');
      mkdirSync(out);
      const r = await runClaude({ prompt: 'p', mcpConfig: 'm', allowedTools: 'a', config: { ...protocol.config, timeoutMs: 10_000 }, outDir: out, command: process.execPath, prefixArgs: [fake] });
      const initCwd = JSON.parse(r.lines[0]!.line).cwd;
      expect(initCwd).toBe(r.cwd);
      expect(r.cwd.startsWith(`${realpathSync(real)}/`)).toBe(true);
    } finally {
      if (oldTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = oldTmpdir;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('invalid init → the process is stopped at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-runner-test-'));
    try {
      const fake = join(dir, 'fake.mjs');
      writeFileSync(fake, `process.stdout.write(JSON.stringify({type:'system',subtype:'init'})+'\\n'); setTimeout(()=>{},60000);`);
      const out = join(dir, 'out');
      mkdirSync(out);
      const t = Date.now();
      const r = await runClaude({ prompt: 'p', mcpConfig: 'm', allowedTools: 'a', config: protocol.config, outDir: out, command: process.execPath, prefixArgs: [fake], validateInit: () => ['buruk'] });
      expect(r.killedForInvalidInit).toEqual(['buruk']);
      expect(Date.now() - t).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rawArgs replaces buildArgs, and stdin is sent and then closed (stream-json judge)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-runner-test-'));
    try {
      const fake = join(dir, 'fake.mjs');
      writeFileSync(
        fake,
        `let s='';process.stdin.on('data',(d)=>s+=d);process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({type:'echo',argv:process.argv.slice(2),stdin:s})+'\\n');});`,
      );
      const out = join(dir, 'out');
      mkdirSync(out);
      const raw = ['-p', '--input-format', 'stream-json', '--tools', ''];
      const r = await runClaude({ rawArgs: raw, stdin: '{"type":"user"}\n', config: { ...protocol.config, timeoutMs: 10_000 }, outDir: out, command: process.execPath, prefixArgs: [fake] });
      expect(r.argv).toEqual(raw);
      const ev = JSON.parse(r.lines[0]!.line);
      expect(ev.argv).toEqual(raw);
      expect(ev.argv).not.toContain('--allowedTools');
      expect(ev.stdin).toBe('{"type":"user"}\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stream.jsonl already exists (flag wx) → the error is thrown before spawning (the agent does not run), the old file is not overwritten', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-runner-test-'));
    try {
      const fake = join(dir, 'fake.mjs');
      const marker = join(dir, 'spawned');
      writeFileSync(fake, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'x');`);
      const out = join(dir, 'out');
      mkdirSync(out);
      writeFileSync(join(out, 'stream.jsonl'), 'old');
      await expect(
        runClaude({ prompt: 'p', mcpConfig: 'm', allowedTools: 'a', config: { ...protocol.config, timeoutMs: 10_000 }, outDir: out, command: process.execPath, prefixArgs: [fake] }),
      ).rejects.toThrow(/could not write the run transcript: .*EEXIST/);
      expect(readFileSync(join(out, 'stream.jsonl'), 'utf8')).toBe('old');
      expect(existsSync(join(out, 'timing.json'))).toBe(false);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('without rawArgs, prompt/mcpConfig/allowedTools are required', async () => {
    await expect(runClaude({ config: protocol.config, outDir: '/nonexistent' })).rejects.toThrow(/are required/);
  });
});
