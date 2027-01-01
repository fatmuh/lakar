// MCP tool `fix_check` (spec-check-autofix) → `POST /viewer/fix-check`. Separate from server.ts so the footprint in the
// shared file is small (one import + one call).
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { G0_RULE_IDS, errorMessage, findingLine, summaryText, type DocOp, type Finding, type FindingSummary } from '@lakar/schema';
import { formatError, type LakarTransport } from './client.js';
import { toolAnnotations } from './annotations.js';

/** Description of the `fix_check` tool. */
export const FIX_CHECK_DESCRIPTION =
  'Apply the automatic fixes for layout_check findings in the active document (without boardId = all boards). ' +
  'By default only safe fixes (deterministic, keeping intent): LC-12 exact height of a finished landing board (without cutting absolute nodes), LC-29 weight 400, LC-30 … and range en dash without spaces (not monospace text). ' +
  'suggestions:true also applies the first suggestion of findings without a safe fix (size/line-height to the type scale, spacing to tokens, text wrap, 44 touch target, ' +
  'remove spacer, concentric radius, line length, board size/position, mark Overlay, remove emoji/glyph): needs judgment, check the result. ' +
  'codes = limit the rules (e.g. ["LC-30"]); dryRun:true = apply on a copy + check without commit. ' +
  'All fixes = one rev (one undo step: undo reverts it; visual_diff {} compares with the previous rev). Skipped: target board changed since the check (stale), property bound to a token (token), ' +
  'conflicts with another fix (conflict), rejected by a core op (invalid). The boards are rendered and checked again. ' +
  'Returns {docId, slug, rev, dryRun, boards, summary, applied:[{rule, nodeId, nodeName, kind: fix|suggestion, label, ops}], skipped:[{…, reason, detail}], ' +
  'remaining:[findings left], newFindings:[new findings caused by fixes], ignoredStyles?:[{nodeId,property,reason,hint}]}; shown as compact lines. ' +
  'Missing board → NOT_FOUND; a document that cannot be rendered → the same error as screenshot (not committed).';

type Applied = { rule: string; nodeId: string; nodeName: string; kind: 'fix' | 'suggestion'; label: string; ops: DocOp[] };
export type FixCheckData = {
  rev: number;
  dryRun: boolean;
  boards: { id: string }[];
  summary: FindingSummary;
  applied: Applied[];
  skipped: (Applied & { reason: string; detail?: string })[];
  remaining: Finding[];
  newFindings: Finding[];
  ignoredStyles?: { nodeId: string; property: string; reason: string; hint: string }[];
};

/** Maximum finding lines per section (remaining, new) in the MCP output. */
export const FIX_CHECK_FINDING_LINES = 30;

const cut = (lines: string[], max: number, what: string): string[] =>
  lines.length > max ? [...lines.slice(0, max), `… ${lines.length - max} more ${what}`] : lines;

/** fix_check output: summary, then applied/skipped lines, remaining, and new findings. */
export function formatFixCheck(d: FixCheckData): string {
  const head =
    `fix_check rev ${d.rev}${d.dryRun ? ' (dryRun: not committed)' : ''}: ${d.applied.length} applied, ${d.skipped.length} skipped; ` +
    `after: ${summaryText(d.summary)}${d.newFindings.length ? ` (${d.newFindings.length} new findings)` : ''}`;
  const applied = d.applied.map((a) => `applied · ${a.kind} · ${a.rule} · ${a.nodeName} (${a.nodeId}) · ${a.label}`);
  const skipped = d.skipped.map((s) => `skipped · ${s.reason} · ${s.rule} · ${s.nodeName} (${s.nodeId}) · ${s.label}${s.detail ? ` · ${s.detail}` : ''}`);
  const remaining = d.remaining.map((f) => `remaining · ${findingLine(f)}${f.suggestions?.length ? ` · suggestion: ${f.suggestions.map((x) => x.label).join(' | ')}` : ''}`);
  const fresh = d.newFindings.map((f) => `new · ${findingLine(f)}`);
  const ignored = (d.ignoredStyles ?? []).map((i) => `ignoredStyles · ${i.property} · ${i.nodeId} · ${i.reason} · ${i.hint}`);
  return [head, ...cut(applied, 60, 'applied'), ...cut(skipped, 30, 'skipped'), ...ignored, ...cut(remaining, FIX_CHECK_FINDING_LINES, 'remaining'), ...cut(fresh, FIX_CHECK_FINDING_LINES, 'new')].join('\n');
}

const errorResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

export function registerFixCheckTool(server: McpServer, client: LakarTransport): void {
  server.registerTool(
    'fix_check',
    {
      annotations: toolAnnotations('fix_check'),
      description: FIX_CHECK_DESCRIPTION,
      inputSchema: z.object({
        boardId: z.string().optional().describe('board ID; leave empty for all boards of the active document'),
        codes: z
          .array(z.enum(G0_RULE_IDS as [string, ...string[]]))
          .optional()
          .describe('only these rules, e.g. ["LC-30","LC-12"]; leave empty for all'),
        suggestions: z.boolean().optional().describe('true = also apply the first suggestion of findings without a safe fix (default false)'),
        dryRun: z.boolean().optional().describe('true = compute and check without commit (default false)'),
      }).strict(),
    },
    async (args) => {
      try {
        const body = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        const r = await client.call<FixCheckData>('/viewer/fix-check', body);
        if (!r.ok) return errorResult(formatError(r.error));
        return { content: [{ type: 'text', text: formatFixCheck(r.data) }] };
      } catch (e) {
        return errorResult(errorMessage(e));
      }
    },
  );
}
