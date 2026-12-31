// Aplikasi berjalan di canvas (spec-app-preview): halaman wadah iframe dan pemeriksaan alamat.
// - `GET /viewer/app-frame` memuat alamat di iframe bersarang. Viewer hanya boleh membingkai halaman ini
//   (`frame-src` di packages/viewer/index.html), jadi prototype HTML tetap tidak bisa menavigasi iframe-nya ke situs lain.
//   Alamat diterima lewat postMessage dari viewer se-origin, bukan lewat URL. `allowAppFrame` memasang izinnya di
//   `index.html` untuk port yang sedang dipakai saja.
// - `POST /viewer/app-check` menjawab apakah alamat hidup dan boleh dibingkai: browser tidak memberi tahu halaman
//   induk saat koneksi ditolak atau `X-Frame-Options` memblokir. Khusus desktop (`cloud.ts`): di workspace cloud
//   server tidak mengambil alamat dari pengguna.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { AppUrl, LakarError } from '@lakar/schema';
import { z } from 'zod';

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const CHECK_MS = 5000;
const REDIRECTS_MAX = 5;
/** Kode error koneksi yang berarti tidak ada server di alamat itu. */
const DOWN = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'UND_ERR_CONNECT_TIMEOUT']);

/** `allow-same-origin` memberi aplikasi origin-nya sendiri (login, storage); origin lakard ditolak oleh skrip wadah. */
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads';
const SCRIPT = `const f=document.querySelector('iframe');
addEventListener('message',(e)=>{
if(parent===window||e.source!==parent||e.origin!==location.origin||typeof e.data?.lakarApp!=='string')return;
let u;try{u=new URL(e.data.lakarApp)}catch{return}
if(!/^https?:$/.test(u.protocol)||u.host===location.host||(${JSON.stringify(LOOPBACK)}.includes(u.hostname)&&u.port===location.port))return;
f.src=u.href});
addEventListener('focus',()=>f.focus());`;
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>App</title><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:#fff}</style><iframe title="App" sandbox="${SANDBOX}" allow="clipboard-write; fullscreen"></iframe><script>${SCRIPT}</script></html>`;
const CSP = `default-src 'none'; script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; style-src 'unsafe-inline'; frame-src http: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;

/** Satu sumber `frame-ancestors` mengizinkan `viewer`? Tanpa skema = skema apa pun. */
function sourceAllows(source: string, viewer: URL): boolean {
  if (source === '*' || source === viewer.protocol) return true;
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?([^/:]+|\[[^\]]+\])(?::(\d+|\*))?(?:\/.*)?$/i.exec(source);
  if (!m) return false;
  const [, scheme, host, port] = m;
  if (scheme && `${scheme.toLowerCase()}:` !== viewer.protocol) return false;
  if (host !== '*' && host!.toLowerCase() !== viewer.hostname) return false;
  return port === '*' || (port ?? '') === viewer.port;
}

/** Header respons yang melarang pembingkaian oleh `viewer`; undefined = boleh. `frame-ancestors` mengalahkan `X-Frame-Options`. */
export function frameBlocker(headers: Headers, viewer: string): 'X-Frame-Options' | 'Content-Security-Policy' | undefined {
  const ancestors = (headers.get('content-security-policy') ?? '')
    .split(/[,;]/)
    .map((d) => d.trim().split(/\s+/))
    .filter(([name]) => name?.toLowerCase() === 'frame-ancestors');
  if (ancestors.length) return ancestors.every(([, ...list]) => list.some((s) => sourceAllows(s, new URL(viewer)))) ? undefined : 'Content-Security-Policy';
  return /\b(?:deny|sameorigin)\b/i.test(headers.get('x-frame-options') ?? '') ? 'X-Frame-Options' : undefined;
}

export type AppCheck = { state: 'ok' } | { state: 'down' } | { state: 'blocked'; header: string };

export async function checkApp(url: string, viewer: string, timeoutMs = CHECK_MS): Promise<AppCheck> {
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    let at = url;
    let r: Response;
    for (let hop = 0; ; hop++) {
      r = await fetch(at, { headers: { accept: 'text/html,*/*' }, signal, redirect: 'manual' });
      void r.body?.cancel().catch(() => {});
      const to = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
      if (!to) break;
      // Hanya origin yang diizinkan pengguna yang diambil lakard; pindah origin diserahkan ke browser.
      const next = new URL(to, at);
      if (next.origin !== new URL(url).origin || hop >= REDIRECTS_MAX) return { state: 'ok' };
      at = next.href;
    }
    const header = frameBlocker(r.headers, viewer);
    return header ? { state: 'blocked', header } : { state: 'ok' };
  } catch (e) {
    // Selain gagal menyambung (kompilasi pertama yang lama, sertifikat lokal), browser yang menentukan.
    const cause = (e as { cause?: { code?: string; errors?: { code?: string }[] } }).cause;
    // `*.localhost` dikenal browser, tetapi belum tentu oleh resolver OS.
    if (cause?.code === 'ENOTFOUND' && new URL(url).hostname.endsWith('.localhost')) return { state: 'ok' };
    const codes = [cause?.code, ...(cause?.errors ?? []).map((x) => x.code)];
    return { state: codes.some((c) => c !== undefined && DOWN.has(c)) ? 'down' : 'ok' };
  }
}

const NO_FRAMES = `content="frame-src 'none'"`;
/** `index.html` viewer dengan izin membingkai halaman wadah milik daemon ini, dan hanya itu. */
export const allowAppFrame = (html: string, port: number): string =>
  html.replace(NO_FRAMES, `content="frame-src http://127.0.0.1:${port}/viewer/app-frame http://localhost:${port}/viewer/app-frame"`);

const CheckBody = z.object({ url: AppUrl }).strict();

export function registerAppPreviewRoutes(app: FastifyInstance, { port }: { port: () => number }): void {
  app.get('/viewer/app-frame', async (_req, reply) =>
    reply.header('content-security-policy', CSP).header('cache-control', 'no-cache').header('referrer-policy', 'no-referrer').type('text/html; charset=utf-8').send(PAGE),
  );
  app.post('/viewer/app-check', async (req) => {
    const body = CheckBody.safeParse(req.body);
    if (!body.success) throw new LakarError('SCHEMA_INVALID', body.error.issues.map((i) => i.message).join('; '), { hint: 'kirim {url} http(s)' });
    const u = new URL(body.data.url);
    if (LOOPBACK.includes(u.hostname) && u.port === String(port())) throw new LakarError('SCHEMA_INVALID', 'alamat ini adalah Lakar sendiri', { hint: 'pakai alamat aplikasimu' });
    return { ok: true, data: await checkApp(u.href, req.headers.origin ?? `http://127.0.0.1:${port()}`) };
  });
}
