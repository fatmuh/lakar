// Pure model of the Import DTCG tokens dialog (adopsi-open-pencil epic story 9, design Section 11). The same W3C DTCG JSON
// parser as the `importDtcgTokens` execute (`parseDtcgTokens` @lakar/codegen) is called with the document state
// (tokens + tokenModes), then the result becomes preview rows and ops route ops: `setTokenModes` (when modes change)
// then one `setTokens` with typed definitions → one commit, one rev, undoable (AD-7/AD-8).
import { LakarError, errorMessage, type DocOp, type LakarDocument } from '@lakar/schema';
import { parseDtcgTokens } from '@lakar/codegen';
import type { ImportValue } from './cssImport.js';
import { normalizeTokenJson } from './tokenJson.js';

/** JSON file size limit (same as `importDtcgTokens` in execute). */
export const DTCG_IMPORT_MAX_CHARS = 256 * 1024;

export type DtcgImportRow =
  | { status: 'new' | 'update'; path: string; token: string; type: string; alias?: string; values: ImportValue[] }
  | { status: 'unsupported'; path: string; detail: string };

export type DtcgImportPlan = {
  /** Table mode columns (`tokenModes` after import); empty = one "Value" column. */
  modes: string[];
  rows: DtcgImportRow[];
  counts: { new: number; update: number; skipped: number };
  /** Ops of one commit; empty when nothing can be imported. */
  ops: DocOp[];
  /** Label History. */
  label: string;
  /** Message for the user when import is not possible (empty input → no message). */
  error?: string;
};

const EMPTY: DtcgImportPlan = { modes: [], rows: [], counts: { new: 0, update: 0, skipped: 0 }, ops: [], label: '' };

/** Plan for importing `json` (DTCG file content) into `doc` (no side effects). */
export function dtcgImportPlan(doc: LakarDocument, json: string, opts: { collection?: string } = {}): DtcgImportPlan {
  if (!json.trim()) return EMPTY;
  if (json.length > DTCG_IMPORT_MAX_CHARS) return { ...EMPTY, error: `File is larger than ${DTCG_IMPORT_MAX_CHARS / 1024} KB. Import it in parts.` };
  let parsed: ReturnType<typeof parseDtcgTokens>;
  try {
    // Any JSON (DTCG, Tokens Studio, Figma export, plain JSON) is normalized to DTCG; `collection` = the first segment.
    let root: unknown;
    try {
      root = JSON.parse(json);
    } catch (e) {
      return { ...EMPTY, error: `Could not read the JSON file: ${errorMessage(e)}` };
    }
    parsed = parseDtcgTokens(normalizeTokenJson(root, opts.collection), { tokens: doc.tokens ?? {}, ...(doc.tokenModes ? { modes: doc.tokenModes } : {}) });
  } catch (e) {
    return { ...EMPTY, error: e instanceof LakarError ? e.message : `Could not parse the DTCG file: ${errorMessage(e)}` };
  }
  const modes = [...(parsed.tokenModes ?? doc.tokenModes ?? [])];
  const rows: DtcgImportRow[] = parsed.entries.map((e) => ({
    status: e.status,
    path: e.path,
    token: e.token,
    type: e.type,
    ...(e.alias ? { alias: e.alias } : {}),
    // Effective value per column = modes[m] ?? value (Lakar semantics); a column without its own mode inherits `value`.
    values: (modes.length ? modes : [undefined]).map((m, i) => {
      const own = m !== undefined ? e.modes?.[m] : undefined;
      return own !== undefined ? { value: own, inherited: false } : { value: e.value, inherited: i > 0 };
    }),
  }));
  for (const s of parsed.skipped) rows.push({ status: 'unsupported', path: s.source, detail: s.detail });
  const counts = {
    new: parsed.entries.filter((e) => e.status === 'new').length,
    update: parsed.entries.filter((e) => e.status === 'update').length,
    skipped: parsed.skipped.length,
  };
  if (!parsed.entries.length) {
    return { ...EMPTY, modes, rows, counts, error: 'No variables to import. Use groups of values, e.g. {"spacing": {"4": 4}}, DTCG ($value) or Tokens Studio JSON.' };
  }
  const ops: DocOp[] = [];
  if (parsed.tokenModes) ops.push({ op: 'setTokenModes', modes: parsed.tokenModes });
  ops.push({ op: 'setTokens', tokens: Object.fromEntries(parsed.entries.map((e) => [e.token, { type: e.type, value: e.value, ...(e.modes ? { modes: e.modes } : {}) }])) });
  const n = parsed.entries.length;
  return { modes, rows, counts, ops, label: `Import ${n} ${n === 1 ? 'variable' : 'variables'} from JSON` };
}
