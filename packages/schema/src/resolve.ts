// Document resolution pipeline (AD-10): the only door from a stored document to a resolved document.
import { assertKeyframesKnown } from './animation.js';
import { attachBreakpointIssues, breakpointOverrideIssues, expandBreakpoints } from './breakpoints.js';
import { attachInstanceIssues, expandInstances, instanceIssues } from './components.js';
import type { ExpandedDocument, LakarDocument } from './nodes.js';
import { assertTokensKnown, resolveTokens, type ResolvedDocument } from './tokens.js';

export type ResolveDocumentOptions = {
  /** Forces one theme mode for all boards (must be in `tokenModes`). See `resolveTokens`. */
  mode?: string;
};

/**
 * Resolves a stored document into a resolved document (AD-10). Stage order:
 * 0. custom keyframes references are checked (KEYFRAME_UNKNOWN, v17) in the stored document, slots/overrides included;
 * 1. instance expansion (AD-12) with `expandInstances`: instances become master copies with composite addresses;
 *    stale references (orphan overrides etc.) are reported through `instanceIssues(result)`;
 * 2. breakpoint expansion (v19) with `expandBreakpoints`: breakpoint boards copy the live expanded base content,
 *    then apply the override cascade by descending width;
 * 3. token resolution for the active mode (AD-11) with `resolveTokens`.
 * Before stage 1, token refs across the whole stored document are checked (TOKEN_UNKNOWN), orphan overrides included.
 *
 * Render, check, daemon, and the viewer canvas must use this function. Consumers must not rewrite or call
 * any stage on their own (guarded by `tests/resolve-document.test.ts`); the stages are still exported
 * separately only for codegen (AD-10). Pure: input not mutated; errors are those of the stage that throws them.
 */
export function resolveDocument(doc: LakarDocument, opts: ResolveDocumentOptions = {}): ResolvedDocument {
  return resolveDocumentStages(doc, opts).resolved;
}

/** Two stages of the resolution pipeline side by side: `expanded` (instances expanded, token refs intact) and `resolved` (effective values). */
export type ResolvedStages = {
  /** Result of the instance expansion stage before tokens are replaced: the only source of per-node `{$token}` provenance. */
  expanded: ExpandedDocument;
  /** Result of the full pipeline; identical to `resolveDocument` for the same arguments. */
  resolved: ResolvedDocument;
};

/**
 * `resolveDocument` that also returns the intermediate expanded document (spec-perceptual-parity): token provenance
 * can only be read before refs are replaced by values, but consumers outside schema still do not call the stages
 * themselves; this function is the same single door as `resolveDocument` (identical stage order, same errors).
 */
export function resolveDocumentStages(doc: LakarDocument, opts: ResolveDocumentOptions = {}): ResolvedStages {
  assertKeyframesKnown(doc);
  assertTokensKnown(doc);
  const instances = expandInstances(doc);
  const expanded = expandBreakpoints(instances);
  const resolved = attachInstanceIssues(resolveTokens(expanded, opts), instanceIssues(instances));
  attachBreakpointIssues(resolved, breakpointOverrideIssues(expanded));
  return { expanded, resolved };
}
