// One source for viewer links (AD-C6): the `#/d/<slug>` hash is used by the viewer (`docHash`) and the full URL by MCP
// for the "Open in Lakar" link in cloud workspaces (`LAKAR_PUBLIC_ORIGIN`).

/** Viewer hash route for document `slug`: `#/d/<slug>` (slug encoded). */
export const viewerDocHash = (slug: string): string => `#/d/${encodeURIComponent(slug)}`;

/**
 * Cloud workspace viewer URL for document `slug` under `origin` (scheme+host+port): `<origin>/#/d/<slug>`. The cloud
 * gateway serves the viewer at the root `/` (spec-web-root-url); `/app/` is the local lakard path (desktop), which does
 * not use this helper (viewer `docLink`). `origin` is meant to be the cloud web gateway origin (`LAKAR_PUBLIC_ORIGIN`,
 * which serves the viewer at `/`), so the link only works behind that gateway.
 */
export const viewerDocUrl = (origin: string, slug: string): string => `${origin.replace(/\/+$/, '')}/${viewerDocHash(slug)}`;
