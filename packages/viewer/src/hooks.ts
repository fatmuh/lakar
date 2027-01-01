import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { connection } from './api';

// `useNow`/`useOnline` live in a module without api (also used by the web login bundle).
export { useNow, useOnline } from './signin/timeHooks';

/** Call `fn` when the Retry button on the offline banner is pressed. */
export function useRetry(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => connection.onRetry(() => ref.current()), []);
}

/** True once the element has been seen in the viewport (lazy render). */
export function useSeen<T extends Element>(): [RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** True while lakard cannot be reached (offline banner). */
export function useOffline(): boolean {
  return useSyncExternalStore(connection.subscribe, connection.isOffline, connection.isOffline);
}
