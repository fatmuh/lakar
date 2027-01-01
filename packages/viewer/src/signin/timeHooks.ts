// Time and browser network status hooks without daemon client dependencies — used by the sign-in flow that is also
// loaded by the web login bundle (`src/login/`). `hooks.ts` re-exports both for older users.
import { useEffect, useState, useSyncExternalStore } from 'react';

/** `Date.now()` refreshed every `intervalMs` (relative times, Live/Idle status). */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** True while the browser reports online (`navigator.onLine` + online/offline events). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (l) => {
      window.addEventListener('online', l);
      window.addEventListener('offline', l);
      return () => {
        window.removeEventListener('online', l);
        window.removeEventListener('offline', l);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}
