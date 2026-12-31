// Workspace cloud (AD-C3): `/status` `cloud:true` → viewer menyembunyikan kontrol khusus desktop (pasang MCP ke
// harness lokal, sign-in/sign-out lewat browser lokal, gate onboarding). `mcpUrl` (AD-C8) dipakai panel
// "Connect to AI" di Settings → Connections. `knownCloudStatus` menyimpan status terakhir yang berhasil dibaca agar
// permukaan yang dirender saat lakard tak terjangkau (banner offline, Copy link) tetap tahu ini workspace cloud.
import { useEffect, useState } from 'react';
import { api } from './api';
import { isWebHost } from './host';

export type CloudStatus = { cloud: boolean; mcpUrl?: string };

/** Status cloud terakhir yang berhasil dibaca `useCloudStatus` (cache modul; `/status` gagal tidak menimpanya). */
let known: CloudStatus | undefined;

/**
 * Pembaca sinkron status cloud terakhir yang diketahui (undefined bila `/status` belum pernah terjawab di jendela ini).
 * Sengaja tidak dipakai sebagai state awal `useCloudStatus` (kasus tes dalam satu file bisa bocor lewat cache).
 */
export function knownCloudStatus(): CloudStatus | undefined {
  return known;
}

/** Khusus tes: kosongkan cache `knownCloudStatus`. */
export function resetKnownCloudStatus(): void {
  known = undefined;
}

/**
 * `{cloud:true, mcpUrl?}` bila daemon melaporkan `cloud:true`, `{cloud:false}` bila tidak, `undefined` selama `/status`
 * belum terjawab. `/status` gagal → status terakhir yang berhasil (`knownCloudStatus`) bila ada, selain itu dianggap
 * bukan cloud (`{cloud:false}`); jadi workspace cloud yang sempat tak terjangkau tidak berubah jadi setengah desktop.
 * Satu `api.status()` per mount. Web client tanpa lakard (`isWebHost`) langsung `{cloud:false}` tanpa request.
 */
export function useCloudStatus(): CloudStatus | undefined {
  const [status, setStatus] = useState<CloudStatus | undefined>(() => (isWebHost() ? { cloud: false } : undefined));
  useEffect(() => {
    if (isWebHost()) return;
    let alive = true;
    api.status().then(
      (s) => {
        if (!alive) return;
        const cloud = s.cloud === true;
        const next: CloudStatus = cloud && typeof s.mcpUrl === 'string' && s.mcpUrl !== '' ? { cloud, mcpUrl: s.mcpUrl } : { cloud };
        known = next;
        setStatus(next);
      },
      () => alive && setStatus(known ?? { cloud: false }),
    );
    return () => {
      alive = false;
    };
  }, []);
  return status;
}

/**
 * `true` bila daemon melaporkan `cloud:true`, `false` bila tidak, `undefined` selama `/status` belum terjawab
 * (turunan `useCloudStatus`, semantik sama).
 */
export function useCloudWorkspace(): boolean | undefined {
  return useCloudStatus()?.cloud;
}
