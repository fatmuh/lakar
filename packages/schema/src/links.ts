// Link viewer satu sumber (AD-C6): hash `#/d/<slug>` dipakai viewer (`docHash`) dan URL lengkap dipakai MCP
// untuk link "Open in Lakar" di workspace cloud (`LAKAR_PUBLIC_ORIGIN`).

/** Hash route Viewer untuk dokumen `slug`: `#/d/<slug>` (slug di-encode). */
export const viewerDocHash = (slug: string): string => `#/d/${encodeURIComponent(slug)}`;

/** URL viewer untuk dokumen `slug` di bawah `origin` (skema+host+port): `<origin>/app/#/d/<slug>`. */
export const viewerDocUrl = (origin: string, slug: string): string => `${origin.replace(/\/+$/, '')}/app/${viewerDocHash(slug)}`;
