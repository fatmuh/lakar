// File thumbnail (Thumbnail mini/large component, design 00): screenshot of the first board, rendered lazily (only the
// visible ones) and cached per `slug@rev`. Used by the Dashboard grid/list and the Search dropdown.
import { useEffect, useState } from 'react';
import { api, type DocSummary } from './api';
import { relativeTime } from './format';
import { useRetry, useSeen } from './hooks';
import { Icon } from './icons';

/** Thumbnail per `slug@rev` (viewer memory). */
const thumbs = new Map<string, Promise<string | null>>();
function thumbnail(doc: DocSummary): Promise<string | null> {
  if (!doc.firstBoardId) return Promise.resolve(null);
  const key = `${doc.slug}@${doc.rev}`;
  let hit = thumbs.get(key);
  if (!hit) {
    hit = api.screenshot(doc.slug, doc.rev, doc.firstBoardId).then((s) => s.url);
    hit.catch(() => thumbs.delete(key));
    thumbs.set(key, hit);
  }
  return hit;
}

/** Forget a thumbnail (a slug can be reused after rename/delete with the same rev). */
api.onDocsChanged(() => thumbs.clear());

/** Card thumbnail; an archived file cannot be rendered (not an active document) → archive icon. */
export function Thumb({ doc, size, archived = false }: { doc: DocSummary; size: 'large' | 'mini'; archived?: boolean }) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useRetry(() => failed && setAttempt((a) => a + 1));
  useEffect(() => {
    if (!seen || archived) return;
    let live = true;
    setFailed(false);
    thumbnail(doc).then(
      (u) => live && setUrl(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [seen, doc, attempt, archived]);
  return (
    <div ref={ref} className={`thumb ${size}`}>
      {archived ? (
        <Icon name="archive" size={size === 'large' ? 20 : 12} className="thumb-icon" />
      ) : url ? (
        <img src={url} alt="" draggable={false} />
      ) : failed ? (
        <Icon name="alert" size={size === 'large' ? 18 : 12} className="thumb-icon" />
      ) : url === null ? (
        <Icon name="board" size={size === 'large' ? 20 : 12} className="thumb-icon" />
      ) : (
        <div className="skeleton" />
      )}
    </div>
  );
}

/** Card/Search result subtitle: board count · relative time. */
export const docSubtitle = (d: DocSummary) =>
  `${d.boardCount === 0 ? 'No boards yet' : `${d.boardCount} board${d.boardCount === 1 ? '' : 's'}`} · ${relativeTime(d.updatedAt)}`;
