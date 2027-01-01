// Pipa resolusi dokumen (AD-10): satu-satunya pintu dari dokumen tersimpan ke dokumen ter-resolve.
import { assertKeyframesKnown } from './animation.js';
import { attachBreakpointIssues, breakpointOverrideIssues, expandBreakpoints } from './breakpoints.js';
import { attachInstanceIssues, expandInstances, instanceIssues } from './components.js';
import type { ExpandedDocument, LakarDocument } from './nodes.js';
import { assertTokensKnown, resolveTokens, type ResolvedDocument } from './tokens.js';

export type ResolveDocumentOptions = {
  /** Paksa satu mode tema untuk semua board (harus ada di `tokenModes`). Lihat `resolveTokens`. */
  mode?: string;
};

/**
 * Resolusi dokumen tersimpan menjadi dokumen ter-resolve (AD-10). Urutan tahap:
 * 0. referensi keyframes custom dicek (KEYFRAME_UNKNOWN, v17) di dokumen tersimpan, termasuk slot/override;
 * 1. ekspansi instance (AD-12) lewat `expandInstances`: instance diurai menjadi salinan master beralamat komposit;
 *    referensi basi (override yatim dsb.) dilaporkan lewat `instanceIssues(hasil)`;
 * 2. ekspansi breakpoint (v19) lewat `expandBreakpoints`: breakpoint board menyalin live isi base yang sudah
 *    diekspansi, lalu menerapkan cascade override width menurun;
 * 3. resolve token untuk mode aktif (AD-11) lewat `resolveTokens`.
 * Sebelum tahap 1, ref token di seluruh dokumen tersimpan dicek (TOKEN_UNKNOWN), termasuk di override yatim.
 *
 * Render, check, daemon, dan canvas viewer wajib memakai fungsi ini. Konsumen tidak boleh menulis ulang atau
 * memanggil tahap mana pun sendiri-sendiri (dijaga `tests/resolve-document.test.ts`); tahap tetap diekspor
 * terpisah hanya untuk codegen (AD-10). Murni: input tidak dimutasi; error sama dengan tahap yang melemparnya.
 */
export function resolveDocument(doc: LakarDocument, opts: ResolveDocumentOptions = {}): ResolvedDocument {
  return resolveDocumentStages(doc, opts).resolved;
}

/** Dua tahap pipa resolusi berdampingan: `expanded` (instance diurai, ref token utuh) dan `resolved` (nilai efektif). */
export type ResolvedStages = {
  /** Hasil tahap ekspansi instance sebelum token diganti — satu-satunya sumber provenance `{$token}` per node. */
  expanded: ExpandedDocument;
  /** Hasil pipa penuh; identik dengan `resolveDocument` untuk argumen yang sama. */
  resolved: ResolvedDocument;
};

/**
 * `resolveDocument` yang juga mengembalikan dokumen antar-ekspansi (spec-perceptual-parity): provenance token
 * hanya bisa dibaca sebelum ref diganti nilai, tetapi konsumen di luar schema tetap tidak memanggil tahap
 * sendiri-sendiri — fungsi ini satu pintu yang sama dengan `resolveDocument` (urutan tahap identik, error sama).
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
