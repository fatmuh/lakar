// Link viewer satu sumber (AD-C6): hash `#/d/<slug>` dipakai viewer (`docHash`) dan URL lengkap dipakai MCP
// untuk link "Open in Lakar" di workspace cloud (`LAKAR_PUBLIC_ORIGIN`).

/** Hash route Viewer untuk dokumen `slug`: `#/d/<slug>` (slug di-encode). */
export const viewerDocHash = (slug: string): string => `#/d/${encodeURIComponent(slug)}`;

/**
 * URL viewer workspace cloud untuk dokumen `slug` di bawah `origin` (skema+host+port): `<origin>/#/d/<slug>`. Gateway
 * cloud menyajikan viewer di root `/` (spec-web-root-url); `/app/` adalah path lakard lokal (desktop), yang tidak
 * memakai helper ini (`docLink` viewer). `origin` dimaksudkan sebagai origin gateway web cloud (`LAKAR_PUBLIC_ORIGIN`,
 * yang menyajikan viewer di root `/`), jadi link hanya hidup di balik gateway tersebut.
 */
export const viewerDocUrl = (origin: string, slug: string): string => `${origin.replace(/\/+$/, '')}/${viewerDocHash(slug)}`;
