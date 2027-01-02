// A new pen.dev document per run: `pen-newdoc.sh` (xdotool ctrl+shift+n) + pure verification before claude is called.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { TopNode } from './pencil-client.js';

export const NEWDOC_SCRIPT = '/root/pen-vps-kit/pen-newdoc.sh';
export const DOCUMENTS_DIR = join(homedir(), '.pencil/documents');
/** The document that holds the golden set archive: it must not be active while the agent runs. */
export const GOLDEN_DOC_PATH = join(DOCUMENTS_DIR, '1e55d426-3895-4cef-8d4b-52763be3aff4/untitled.pen');

/** Snapshot of the absolute paths `~/.pencil/documents/<dir>/<file>.pen` (without reading their contents). */
export function snapshotDocuments(dir = DOCUMENTS_DIR): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of readdirSync(join(dir, d.name))) if (f.endsWith('.pen')) out.push(join(dir, d.name, f));
  }
  return out.sort();
}

/** URI from the line `Dokumen baru aktif: … \`file:///…\`` that pen-newdoc.sh prints. */
export function parseNewDocOutput(stdout: string): string | undefined {
  const line = stdout.split('\n').find((l) => l.includes('Dokumen baru aktif:'));
  if (!line) return undefined;
  return line.match(/`([^`]+)`/)?.[1] ?? line.match(/(file:\/\/\S+)/)?.[1];
}

export async function runNewDoc(script = NEWDOC_SCRIPT): Promise<{ uri: string | undefined; stdout: string; stderr: string }> {
  const { stdout, stderr } = await promisify(execFile)('bash', [script], { timeout: 90_000 });
  return { uri: parseNewDocOutput(stdout), stdout, stderr };
}

export function uriToPath(uri: string): string | undefined {
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

export type VerifyNewDocInput = {
  /** URI parsed from the pen-newdoc.sh output (may be empty: see the note on verifyNewDoc). */
  uri: string | undefined;
  /** URI from get_app_state of the harness client. */
  appStateUri: string | undefined;
  prevUris: readonly string[];
  /** .pen paths that existed before newdoc. */
  snapshot: readonly string[];
  /** .pen paths after newdoc (used when pen-newdoc.sh does not print a URI). */
  postSnapshot?: readonly string[];
  /** Top-level nodes of the new document. */
  topNodes: readonly TopNode[];
  goldenPath?: string;
};

export type VerifyNewDocResult = { uri: string | undefined; source: 'pen-newdoc.sh' | 'get_app_state'; problems: string[] };

/**
 * Pure verification of the new document; empty problems = safe to run claude.
 * pen-newdoc.sh sends initialize + tools/call and then closes stdin at once; the pencil server often exits
 * before it answers tools/call, so the line `Dokumen baru aktif:` is not printed. When that happens, the URI comes
 * from the harness get_app_state and must be proven new: its file appears in postSnapshot and is not in snapshot.
 */
export function verifyNewDoc(input: VerifyNewDocInput): VerifyNewDocResult {
  const out: string[] = [];
  const source = input.uri ? 'pen-newdoc.sh' : 'get_app_state';
  const uri = input.uri ?? input.appStateUri;
  if (!uri) return { uri, source, problems: ['the URI of the new document is empty (pen-newdoc.sh and get_app_state gave no URI)'] };
  if (input.uri && input.appStateUri !== input.uri) out.push(`get_app_state URI ${input.appStateUri ?? '(empty)'} ≠ newdoc ${input.uri}`);
  if (input.prevUris.includes(uri)) out.push(`same URI as an earlier run: ${uri}`);
  const path = uriToPath(uri);
  if (!path) out.push(`not a valid file:// URI: ${uri}`);
  else {
    if (path === (input.goldenPath ?? GOLDEN_DOC_PATH)) out.push(`the URI is the golden set document: ${path}`);
    if (input.snapshot.includes(path)) out.push(`the document already existed before newdoc: ${path}`);
    if (!input.uri && !(input.postSnapshot ?? []).includes(path)) out.push(`pen-newdoc.sh printed no URI and ${path} did not appear after newdoc`);
  }
  if (input.topNodes.length > 0) out.push(`the new document is not empty: ${input.topNodes.length} top-level nodes`);
  return { uri, source, problems: out };
}
