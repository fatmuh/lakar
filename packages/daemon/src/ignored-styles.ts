// ignoredStyles feedback integration in the daemon: the render evaluator runs on the final resolved document;
// room mode maps local preview IDs to the final seeded commit IDs through the refs pairs, then evaluation still reads the final document.
import { ignoredStylesForUpdates, type IgnoredStyle, type UpdatePatchLike } from '@lakar/render';
import { resolveDocument, type LakarDocument } from '@lakar/schema';

/**
 * Evaluate the update patch against the final `doc`. `localRefs`/`finalRefs` are both ref → id:
 * the first holds local preview ids, the second the final room ack ids. Composite addresses are mapped by their
 * first segment; without a mapping the preview id is left as is and is usually not found in the final document (conservative).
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
