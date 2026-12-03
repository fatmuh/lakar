// Integrasi feedback ignoredStyles di daemon: evaluator render berjalan pada dokumen final ter-resolve;
// mode room memetakan ID preview lokal ke ID final commit ber-seed lewat pasangan refs, lalu evaluasi tetap membaca dokumen final.
import { ignoredStylesForUpdates, type IgnoredStyle, type UpdatePatchLike } from '@lakar/render';
import { resolveDocument, type LakarDocument } from '@lakar/schema';

/**
 * Evaluasi patch update terhadap `doc` final. `localRefs`/`finalRefs` sama-sama berbentuk ref → id:
 * yang pertama id pada preview lokal, yang kedua id final ack room. Alamat komposit dipetakan dari segmen
 * pertamanya; tanpa pemetaan, id preview dibiarkan dan biasanya tidak ditemukan pada dokumen final (konservatif).
 */
export function ignoredStylesAfter(doc: LakarDocument, updates: readonly UpdatePatchLike[], localRefs?: Record<string, string>, finalRefs?: Record<string, string>): IgnoredStyle[] {
  if (!updates.length) return [];
  let evaluated = updates;
  if (localRefs && finalRefs) {
    const refOfLocal = new Map<string, string>();
    for (const [ref, local] of Object.entries(localRefs)) refOfLocal.set(local, ref);
    const remap = (id: string): string => {
      const slash = id.indexOf('/');
      const head = slash < 0 ? id : id.slice(0, slash);
      const ref = refOfLocal.get(head);
      const final = ref === undefined ? undefined : finalRefs[ref];
      return final === undefined ? id : `${final}${slash < 0 ? '' : id.slice(slash)}`;
    };
    evaluated = updates.map((update) => ({ ...update, id: remap(update.id) }));
  }
  return ignoredStylesForUpdates(resolveDocument(doc), evaluated);
}
