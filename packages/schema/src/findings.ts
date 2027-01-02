// Shared check finding shape (AD-8): check, daemon, mcp, and bench use it. No IO.
import type { DocOp } from './ops.js';

/** `info` only appears in `layout_check` (execute carries errors and warnings). */
export type FindingLevel = 'error' | 'warning' | 'info';

/**
 * Rules that run (the `G0_RULES` name is frozen by bench; G1 adds rules). `gate: true` = counted in the gate
 * ("0 gate errors"). LC-16 = a non-gate error.
 */
export const G0_RULES = {
  'LC-01a': { level: 'error', gate: true, title: 'emoji in text' },
  'LC-01b': { level: 'error', gate: true, title: 'Unicode glyph used as an icon' },
  'LC-02a': { level: 'error', gate: true, title: 'node cut off by a clip' },
  'LC-02b': { level: 'error', gate: true, title: 'text overflows its parent' },
  'LC-02c': { level: 'error', gate: true, title: 'non-text overflows its container content' },
  'LC-03': { level: 'warning', gate: false, title: 'fixed text risks overflowing' },
  'LC-04': { level: 'error', gate: true, title: 'text contrast too low' },
  'LC-05': { level: 'error', gate: true, title: 'text smaller than 12px' },
  'LC-06': { level: 'warning', gate: false, title: 'paragraph below the minimum' },
  'LC-07': { level: 'warning', gate: false, title: 'spacing outside the set' },
  'LC-08': { level: 'warning', gate: false, title: 'font outside the scale or mismatched triple' },
  'LC-09': { level: 'warning', gate: false, title: 'more than 2 font families' },
  'LC-10': { level: 'warning', gate: false, title: 'small touch target' },
  'LC-11': { level: 'error', gate: true, title: 'siblings partly overlap' },
  'LC-12': { level: 'warning', gate: false, title: 'board size or position' },
  'LC-13': { level: 'info', gate: false, title: 'default layer name' },
  'LC-14': { level: 'warning', gate: false, title: 'absolute inside flex without Overlay /' },
  'LC-15': { level: 'warning', gate: false, title: 'more than 1 UI icon library' },
  'LC-16': { level: 'error', gate: false, title: 'icon drawn by hand' },
  'LC-17': { level: 'warning', gate: false, title: 'similar section structure' },
  'LC-18': { level: 'warning', gate: false, title: 'nested cards' },
  'LC-19': { level: 'warning', gate: false, title: 'banned phrase' },
  'LC-20': { level: 'error', gate: true, title: 'content covered by the bottom bar' },
  'LC-21': { level: 'warning', gate: false, title: 'structure: radius, spacer, doubled padding, text in a table row, effect field' },
  'LC-22': { level: 'info', gate: false, title: 'number of nodes following the conventions' },
  'LC-23': { level: 'warning', gate: false, title: 'gap from text to badge, button, or icon below 8' },
  'LC-24': { level: 'warning', gate: false, title: 'badge proportion in a row' },
  'LC-25': { level: 'warning', gate: false, title: 'radius not concentric' },
  'LC-26': { level: 'warning', gate: false, title: 'heading rhythm: space above is not larger' },
  'LC-27': { level: 'warning', gate: false, title: 'too many font sizes' },
  'LC-28': { level: 'warning', gate: false, title: 'text line too long' },
  'LC-29': { level: 'warning', gate: false, title: 'thin weight on small text' },
  'LC-30': { level: 'warning', gate: false, title: 'punctuation' },
  'LC-31': { level: 'error', gate: true, title: 'content cut flat at the bottom edge' },
  'LC-32': { level: 'warning', gate: false, title: 'instance no longer matches its master (stale override, prop, slot, or bind)' },
  'LC-33': { level: 'warning', gate: false, title: 'skeleton not filled yet' },
  'LC-34': { level: 'warning', gate: false, title: 'siblings overlap by accident' },
  'LC-35': { level: 'warning', gate: false, title: 'text leaves its parent frame' },
} as const satisfies Record<string, { level: FindingLevel; gate: boolean; title: string }>;

/**
 * Skeleton placeholder (spec-skeleton-live-build): a frame named `[Skeleton] …` that the agent makes in the first execute
 * for sections not built yet. A naming convention, not schema: check skips it (except LC-33), the viewer shimmers it,
 * render/export/codegen treat it as a regular frame with no extra styling.
 */
export const SKELETON_PREFIX = '[Skeleton] ';
export const isSkeletonName = (name: string): boolean => name.startsWith(SKELETON_PREFIX);

export type G0RuleId = keyof typeof G0_RULES;
export const G0_RULE_IDS = Object.keys(G0_RULES) as G0RuleId[];

/**
 * Structured fix of one finding (spec-check-autofix): core ops (`update`/`remove`, addressed by ID or by the composite
 * address of a resolved node) + a short label (English, shown in the UI and in `fix_check` results).
 */
export type FindingFix = { label: string; ops: DocOp[] };

/** One check finding (AD-8). `detail` = what was measured, `expected` = what it should be / how to fix it. */
export type Finding = {
  level: FindingLevel;
  rule: G0RuleId;
  nodeId: string;
  nodeName: string;
  detail: string;
  expected: string;
  /** Safe fix (deterministic, keeps the intent): applied by `fix_check` without options. Additive (AD-4). */
  fix?: FindingFix;
  /** Suggestions that need judgment; `fix_check {suggestions:true}` applies the first. Additive (AD-4). */
  suggestions?: FindingFix[];
};

/**
 * Summary: `gate` = number of error findings from gated rules (warning findings of gated rules, e.g. contrast over
 * a gradient, and errors of non-gated rules, e.g. LC-16, are not counted). `info` = info findings (0 in execute).
 */
export type FindingSummary = { error: number; warning: number; gate: number; info: number };

export function isGateRule(rule: string): boolean {
  return (G0_RULES as Record<string, { gate: boolean }>)[rule]?.gate === true;
}

export function summarizeFindings(findings: readonly Pick<Finding, 'level' | 'rule'>[]): FindingSummary {
  const s: FindingSummary = { error: 0, warning: 0, gate: 0, info: 0 };
  for (const f of findings) {
    if (f.level === 'error') s.error++;
    else if (f.level === 'info') s.info++;
    else s.warning++;
    if (f.level === 'error' && isGateRule(f.rule)) s.gate++;
  }
  return s;
}

/** One short line: `<level>[·gate] · <rule> · <nodeName> (<nodeId>) · <detail> · <expected>`. */
export function findingLine(f: Finding): string {
  const level = f.level === 'error' && isGateRule(f.rule) ? `${f.level}·gate` : f.level;
  return `${level} · ${f.rule} · ${f.nodeName} (${f.nodeId}) · ${f.detail} · ${f.expected}`;
}

/** Summary as text: `2 error (2 gate), 1 warning` (+ `, n info` when > 0). */
export function summaryText(s: FindingSummary): string {
  return `${s.error} error (${s.gate} gate), ${s.warning} warning${s.info > 0 ? `, ${s.info} info` : ''}`;
}
