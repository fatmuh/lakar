// Hook waktu & status jaringan browser tanpa dependensi klien daemon — dipakai alur sign-in yang juga
// dimuat bundle login web (`src/login/`). `hooks.ts` me-re-export keduanya untuk pemakai lama.
import { useEffect, useState, useSyncExternalStore } from 'react';

/** `Date.now()` yang diperbarui tiap `intervalMs` (waktu relatif, status Live/Idle). */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** True selama browser melaporkan online (`navigator.onLine` + event online/offline). */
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
