// Bootstrap v1 of the web login bundle (AD-C10): the server (api/gateway) replaces the
// `<!--LAKAR_LOGIN_BOOTSTRAP-->` placeholder in `<head>` with `<script type="application/json" id="lakar-login-bootstrap">`.
// Defensive validation: a missing required field per view → generic error page; a wrongly typed optional field is dropped;
// URLs only absolute `https:`/`http:` or same-origin paths (`/x`, not `//x`) — `javascript:` etc. never
// reach `href`/`location.assign`.
// Amendment AD-C10 2026-12-31: view `mcp` (page `https://mcp.<domain>/`) with `mcp: { url, appUrl }` — a compatible
// addition (new view + optional field), `v` stays 1.

export type LoginView = 'login' | 'otp' | 'consent' | 'callback' | 'error' | 'mcp';
export type LoginProvider = 'google' | 'github' | 'email';

/** The AD-C10 contract as is (+ `mcp` amendment 2026-12-31) — do not change without bumping `v`. */
export type LoginBootstrap = {
  v: 1;
  view: LoginView;
  rid?: string;
  csrf?: string;
  clientName?: string;
  firstParty?: boolean;
  providers?: LoginProvider[];
  oauthStart?: { google?: string; github?: string };
  email?: string;
  error?: string;
  consent?: { kind: 'cimd' | 'dcr'; clientId?: string; redirectHost: string; userEmail: string; userName?: string };
  errorPage?: { title: string; detail: string; action?: { label: string; href: string } };
  /** View `mcp`: `url` = `MCP_PUBLIC_URL` (absolute), `appUrl` = `APP_PUBLIC_ORIGIN`. */
  mcp?: { url: string; appUrl: string };
};

export type BootstrapResult = { ok: true; value: LoginBootstrap } | { ok: false; reason: string };

export const BOOTSTRAP_ELEMENT_ID = 'lakar-login-bootstrap';

/** Error page when the bootstrap is missing/broken. */
export const BOOTSTRAP_ERROR_PAGE: NonNullable<LoginBootstrap['errorPage']> = {
  title: 'This page didn’t load',
  detail: 'Something went wrong with this sign-in page. Go back to the app and start again.',
};

const VIEWS: readonly LoginView[] = ['login', 'otp', 'consent', 'callback', 'error', 'mcp'];
const PROVIDERS: readonly LoginProvider[] = ['google', 'github', 'email'];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** URL safe to navigate to: absolute `https:`/`http:`, or a single-slash same-origin path (`/…`, not `//…`). */
export function safeUrl(v: unknown): string | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  // The URL parser drops tab/CR/LF (`/\t/evil.dev` → `//evil.dev`, another origin) — reject them anywhere.
  if (/[\t\n\r]/.test(s)) return undefined;
  if (s.startsWith('/')) return s.startsWith('//') || s.startsWith('/\\') ? undefined : s;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : undefined;
  } catch {
    return undefined;
  }
}

export function parseBootstrap(text: string | null | undefined): BootstrapResult {
  if (text === null || text === undefined || text.trim() === '') return { ok: false, reason: 'missing' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid JSON' };
  }
  if (!isObject(raw)) return { ok: false, reason: 'not an object' };
  if (raw.v !== 1) return { ok: false, reason: `unsupported version ${String(raw.v)}` };
  const view = raw.view;
  if (typeof view !== 'string' || !(VIEWS as readonly string[]).includes(view)) return { ok: false, reason: `unknown view ${String(view)}` };

  const value: LoginBootstrap = { v: 1, view: view as LoginView };
  const rid = str(raw.rid);
  const csrf = str(raw.csrf);
  if (rid !== undefined) value.rid = rid;
  if (csrf !== undefined) value.csrf = csrf;
  const clientName = str(raw.clientName);
  if (clientName !== undefined) value.clientName = clientName;
  if (typeof raw.firstParty === 'boolean') value.firstParty = raw.firstParty;
  if (Array.isArray(raw.providers)) {
    const seen = new Set<LoginProvider>();
    for (const p of raw.providers) if (typeof p === 'string' && (PROVIDERS as readonly string[]).includes(p)) seen.add(p as LoginProvider);
    value.providers = PROVIDERS.filter((p) => seen.has(p));
  }
  if (isObject(raw.oauthStart)) {
    const google = safeUrl(raw.oauthStart.google);
    const github = safeUrl(raw.oauthStart.github);
    const start: NonNullable<LoginBootstrap['oauthStart']> = {};
    if (google !== undefined) start.google = google;
    if (github !== undefined) start.github = github;
    value.oauthStart = start;
  }
  const email = str(raw.email);
  if (email !== undefined) value.email = email;
  const error = str(raw.error);
  if (error !== undefined) value.error = error;

  if (isObject(raw.consent)) {
    const c = raw.consent;
    const kind = c.kind === 'cimd' || c.kind === 'dcr' ? c.kind : undefined;
    const redirectHost = str(c.redirectHost);
    const userEmail = str(c.userEmail);
    if (kind !== undefined && redirectHost !== undefined && userEmail !== undefined) {
      const consent: NonNullable<LoginBootstrap['consent']> = { kind, redirectHost, userEmail };
      const clientId = str(c.clientId);
      const userName = str(c.userName);
      if (clientId !== undefined) consent.clientId = clientId;
      if (userName !== undefined) consent.userName = userName;
      value.consent = consent;
    }
  }
  if (isObject(raw.errorPage)) {
    const e = raw.errorPage;
    const title = str(e.title);
    const detail = str(e.detail);
    if (title !== undefined && detail !== undefined) {
      const page: NonNullable<LoginBootstrap['errorPage']> = { title, detail };
      if (isObject(e.action)) {
        const label = str(e.action.label);
        const href = safeUrl(e.action.href);
        if (label !== undefined && href !== undefined) page.action = { label, href };
      }
      value.errorPage = page;
    }
  }

  if (isObject(raw.mcp)) {
    // The MCP URL is copied/pasted into other clients, so it must be absolute (not a same-origin path).
    const url = safeUrl(raw.mcp.url);
    const appUrl = safeUrl(raw.mcp.appUrl);
    if (url !== undefined && !url.startsWith('/') && appUrl !== undefined) value.mcp = { url, appUrl };
  }

  // Required fields per view.
  const needsRequest = view === 'login' || view === 'otp' || view === 'consent' || view === 'callback';
  if (needsRequest && (value.rid === undefined || value.csrf === undefined)) return { ok: false, reason: `${view} needs rid and csrf` };
  if (view === 'consent' && value.consent === undefined) return { ok: false, reason: 'consent view needs consent' };
  if (view === 'error' && value.errorPage === undefined) return { ok: false, reason: 'error view needs errorPage' };
  if (view === 'mcp' && value.mcp === undefined) return { ok: false, reason: 'mcp view needs mcp' };
  return { ok: true, value };
}

/** Read the bootstrap from the document's `<script type="application/json" id="lakar-login-bootstrap">`. */
export function readBootstrap(doc: Document): BootstrapResult {
  return parseBootstrap(doc.getElementById(BOOTSTRAP_ELEMENT_ID)?.textContent);
}
