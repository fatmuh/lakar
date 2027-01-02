// Cloud workspace (AD-C3): `/status` `cloud:true` → the viewer hides desktop-only controls (installing MCP into a local
// harness, sign-in/out through a local browser, onboarding gate). `mcpUrl` (AD-C8) is used by the
// "Connect to AI" panel in Settings → Connections. `knownCloudStatus` keeps the last successfully read status so that
// surfaces rendered while lakard is unreachable (offline banner, Copy link) still know this is a cloud workspace.
import { useEffect, useState } from 'react';
import { api } from './api';
import { isWebHost } from './host';

export type CloudStatus = { cloud: boolean; mcpUrl?: string };

/** Last cloud status successfully read by `useCloudStatus` (module cache; a failed `/status` does not overwrite it). */
let known: CloudStatus | undefined;

/**
 * Synchronous reader of the last known cloud status (undefined when `/status` was never answered in this window).
 * Deliberately not used as the initial state of `useCloudStatus` (test cases in one file could leak through the cache).
 */
export function knownCloudStatus(): CloudStatus | undefined {
  return known;
}

/** Tests only: clear the `knownCloudStatus` cache. */
export function resetKnownCloudStatus(): void {
  known = undefined;
}

/**
 * `{cloud:true, mcpUrl?}` when the daemon reports `cloud:true`, `{cloud:false}` when not, `undefined` while `/status`
 * is unanswered. `/status` fails → the last successful status (`knownCloudStatus`) if any, otherwise treated as
 * not cloud (`{cloud:false}`); so a briefly unreachable cloud workspace does not turn half desktop.
 * One `api.status()` per mount. A web client without lakard (`isWebHost`) is `{cloud:false}` right away without a request.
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
 * `true` when the daemon reports `cloud:true`, `false` when not, `undefined` while `/status` is unanswered
 * (derived from `useCloudStatus`, same semantics).
 */
export function useCloudWorkspace(): boolean | undefined {
  return useCloudStatus()?.cloud;
}
