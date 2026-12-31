// Workspace cloud (AD-C3): `/status` `cloud:true` → viewer menyembunyikan kontrol khusus desktop (pasang MCP ke
// harness lokal, sign-in/sign-out lewat browser lokal, gate onboarding).
import { useEffect, useState } from 'react';
import { api } from './api';
import { isWebHost } from './host';

/**
 * `true` bila daemon melaporkan `cloud:true`, `false` bila tidak (termasuk `/status` gagal → dianggap bukan cloud),
 * `undefined` selama `/status` belum terjawab. Satu `api.status()` per mount. Web client tanpa lakard (`isWebHost`)
 * langsung `false` tanpa request.
 */
export function useCloudWorkspace(): boolean | undefined {
  const [cloud, setCloud] = useState<boolean | undefined>(() => (isWebHost() ? false : undefined));
  useEffect(() => {
    if (isWebHost()) return;
    let alive = true;
    api.status().then(
      (s) => alive && setCloud(s.cloud === true),
      () => alive && setCloud(false),
    );
    return () => {
      alive = false;
    };
  }, []);
  return cloud;
}
