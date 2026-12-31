// Workspace cloud (AD-C3): `/status` `cloud:true` → viewer menyembunyikan kontrol khusus desktop (pasang MCP ke
// harness lokal, sign-in/sign-out lewat browser lokal, gate onboarding). `mcpUrl` (AD-C8) dipakai panel
// "Connect to AI" di Settings → Connections.
import { useEffect, useState } from 'react';
import { api } from './api';
import { isWebHost } from './host';

export type CloudStatus = { cloud: boolean; mcpUrl?: string };

/**
 * `{cloud:true, mcpUrl?}` bila daemon melaporkan `cloud:true`, `{cloud:false}` bila tidak (termasuk `/status` gagal
 * → dianggap bukan cloud), `undefined` selama `/status` belum terjawab. Satu `api.status()` per mount. Web client
 * tanpa lakard (`isWebHost`) langsung `{cloud:false}` tanpa request.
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
        setStatus(cloud && typeof s.mcpUrl === 'string' && s.mcpUrl !== '' ? { cloud, mcpUrl: s.mcpUrl } : { cloud });
      },
      () => alive && setStatus({ cloud: false }),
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
