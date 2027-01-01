// Pure model of the Import CSS variables dialog (code epic story 5, design 09 wvCMu/ngHGS). The same CSS variables parser
// as the `importCssVariables` execute (`parseCssVariables` @lakar/render, spec-token-2 rules) is called with the
// document state (tokens + tokenModes), then the result becomes preview rows and ops route ops: `setTokenModes`
// (when modes change) then one `setTokens` with typed definitions → one commit, one rev, undoable (AD-7/AD-8).
import { cssVarName, parseCssVariables } from '@lakar/render';
import type { DocOp, LakarDocument } from '@lakar/schema';
import { modeLabel } from './themeModel.js';

/** Stylesheet size limit (same as `importCssVariables` in execute). */
export const CSS_IMPORT_MAX_CHARS = 256 * 1024;

export type ImportValue = { value: string | number; inherited: boolean };
export type ImportRow =
  | { status: 'new' | 'update'; variable: string; token: string; type: string; values: ImportValue[] }
  | { status: 'skipped'; variable: string; detail: string; line?: number };

export type ImportPlan = {
  /** Table mode columns (`tokenModes` after import); empty = one "Value" column. */
  modes: string[];
  rows: ImportRow[];
  counts: { new: number; update: number; skipped: number };
  /** Source selector → target mode (read only; `:root` = default mode). */
  selectors: { selector: string; mode: string; isDefault: boolean }[];
  /** Ops of one commit; empty when nothing can be imported. */
  ops: DocOp[];
  /** Label History. */
  label: string;
  /** Message for the user when import is not possible (empty CSS → no message). */
  error?: string;
  /**
   * Text that is not CSS (design o5ewg card 3 "not CSS"): no rule block at all, or starting with `{`/`[` (JSON).
   * Distinct from "0 tokens, n skipped", which is still CSS but every entry is skipped.
   */
  notCss?: boolean;
};

const EMPTY: ImportPlan = { modes: [], rows: [], counts: { new: 0, update: 0, skipped: 0 }, selectors: [], ops: [], label: '' };

/**
 * Selector → mode for the preview, derived from the parser result (not a second CSS interpretation): root block = default mode,
 * `[data-theme="m"]` for every mode with values in the parsed entries.
 */
function selectorsOf(entries: readonly { modes?: Readonly<Record<string, unknown>> }[], modes: readonly string[]): ImportPlan['selectors'] {
  if (!entries.length) return [];
  const def = modes[0] ?? 'light';
  const used = new Set(entries.flatMap((e) => Object.keys(e.modes ?? {})));
  return [
    { selector: ':root', mode: modeLabel(def), isDefault: true },
    ...modes.filter((m) => used.has(m)).map((m) => ({ selector: `[data-theme="${m}"]`, mode: modeLabel(m), isDefault: m === def })),
  ];
}

/** Text is not a stylesheet: starts with `{`/`[` (JSON) or has no `selector { … }` block at all. */
export function looksLikeCss(css: string): boolean {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!text || text.startsWith('{') || text.startsWith('[')) return false;
  // Linear (no nested regex): there is a `{` preceded by a selector and closed by `}` after it.
  const open = text.indexOf('{');
  if (open <= 0 || text.indexOf('}', open) < 0) return false;
  const before = text.slice(0, open);
  const selector = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('}')) + 1);
  return selector.trim() !== '';
}

/**
 * Line number (1-based) of a skipped entry's source in `css`: the parser's `source` may be shortened with "…", so
 * its prefix is searched. Not found → undefined.
 */
export function sourceLine(css: string, source: string): number | undefined {
  const needle = source.replace(/\s*…$/, '').trim();
  if (!needle) return undefined;
  const at = css.indexOf(needle);
  return at < 0 ? undefined : css.slice(0, at).split('\n').length;
}

/** Plan for importing `css` into `doc` (no side effects). */
export function importPlan(doc: LakarDocument, css: string): ImportPlan {
  if (!css.trim()) return EMPTY;
  if (css.length > CSS_IMPORT_MAX_CHARS) return { ...EMPTY, error: `Stylesheet is larger than ${CSS_IMPORT_MAX_CHARS / 1024} KB. Import it in parts.` };
  if (!looksLikeCss(css)) return { ...EMPTY, notCss: true, error: "This doesn't look like CSS." };
  const parsed = parseCssVariables(css, { tokens: doc.tokens ?? {}, ...(doc.tokenModes ? { modes: doc.tokenModes } : {}) });
  const modes = [...(parsed.tokenModes ?? doc.tokenModes ?? [])];
  const rows: ImportRow[] = parsed.entries.map((e) => ({
    status: e.status,
    variable: e.variable,
    token: e.token,
    type: e.type,
    values: (modes.length ? modes : [undefined]).map((m, i) => {
      const own = m !== undefined && i > 0 ? e.modes?.[m] : undefined;
      return own !== undefined ? { value: own, inherited: false } : { value: e.value, inherited: i > 0 };
    }),
  }));
  for (const s of parsed.skipped) {
    const line = sourceLine(css, s.source);
    rows.push({ status: 'skipped', variable: s.source, detail: s.detail, ...(line !== undefined ? { line } : {}) });
  }
  const counts = {
    new: parsed.entries.filter((e) => e.status === 'new').length,
    update: parsed.entries.filter((e) => e.status === 'update').length,
    skipped: parsed.skipped.length,
  };
  const selectors = selectorsOf(parsed.entries, modes);
  if (!parsed.entries.length) return { ...EMPTY, rows, counts, selectors, modes, error: 'No CSS variables to import. Use custom properties (--name) in :root or [data-theme] blocks.' };
  const ops: DocOp[] = [];
  if (parsed.tokenModes) ops.push({ op: 'setTokenModes', modes: parsed.tokenModes });
  ops.push({ op: 'setTokens', tokens: Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }])) });
  const n = parsed.entries.length;
  return { modes, rows, counts, selectors, ops, label: `Import ${n} ${n === 1 ? 'token' : 'tokens'} from CSS` };
}

/** Hint popover Copy tokens: `<token pertama> → --<variabel>`. */
export function tokenVarHint(doc: LakarDocument): string {
  const first = Object.keys(doc.tokens ?? {})[0];
  return first ? `${first} → ${cssVarName(first)}` : '';
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Toast Copy tokens as CSS (desain o5ewg kartu 5): `Copied 48 tokens as CSS · 2 modes`. */
export function copiedTokensLabel(doc: LakarDocument): string {
  const n = Object.keys(doc.tokens ?? {}).length;
  const m = (doc.tokenModes ?? []).length;
  return `Copied ${plural(n, 'token')} as CSS${m ? ` · ${plural(m, 'mode')}` : ''}`;
}

/**
 * Import success toast (design o5ewg card 5): nothing skipped → `Imported 22 tokens · 18 new, 4 updated`; something
 * skipped → `Imported 22 tokens · 1 skipped` (the Details action opens the summary again).
 */
export function importedTokensLabel(counts: ImportPlan['counts']): string {
  const n = counts.new + counts.update;
  const head = `Imported ${plural(n, 'token')}`;
  if (counts.skipped) return `${head} · ${counts.skipped} skipped`;
  const parts = [counts.new ? `${counts.new} new` : '', counts.update ? `${counts.update} updated` : ''].filter(Boolean);
  return parts.length ? `${head} · ${parts.join(', ')}` : head;
}

/** Banner "Nothing to import" menampilkan maksimal sekian sumber, sisanya "+n more" (desain o5ewg spec note 3). */
export const SKIPPED_BANNER_MAX = 6;
