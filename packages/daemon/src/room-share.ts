// Share kolaborasi live (tombol Share ala Figma): file lokal dipindah ke room `@lakar/sync` (salinan lokal
// diarsipkan lewat `onShared`) dan link
// undangan dibagikan dengan akses edit atau view. Room punya dua capability token dari sync server:
// `token` (edit) dan `viewToken` (lihat saja) — `POST {sync}/api/rooms` dengan Bearer session sign-in
// (atau `LAKAR_CLOUD_KEY`, sama dengan share snapshot). Route di bawah `/viewer/*` → guard Origin otomatis.
import type { FastifyInstance } from 'fastify';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LakarError, SLUG_PATTERN, errorMessage, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { notFound } from './errors.js';
import type { ActivityBus } from './events.js';
import { normalizeRoomServer } from './room-client.js';
import type { RoomRegistry } from './rooms.js';
import { ROOM_SLUG_PREFIX } from './rooms.js';
import { cloudAuth, cloudBase, type SessionStore } from './session.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';

/** Batas waktu panggilan ke sync server (create mengirim dokumen penuh). */
const SYNC_TIMEOUT_MS = 30_000;
/** Sidecar token room yang sudah dibuat tetapi join-nya belum selesai (retry tidak menumpuk room yatim). */
const PENDING_ROOMS_FILE = 'room-creates.json';

/**
 * Basis URL HTTP sync server tanpa garis miring ujung. `LAKAR_SYNC_URL` bila diset (`off`/`none`/`false`
 * menonaktifkan); selain itu diturunkan dari cloud: host `api.<domain>` → `sync.<domain>` (tata letak
 * deploy resmi). Cloud mati atau host lain tanpa `LAKAR_SYNC_URL` → undefined (kolaborasi tidak tersedia).
 * Hanya untuk MEMBUAT room; room yang sudah digabung selalu memakai `entry.server` miliknya.
 */
export function syncBase(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.LAKAR_SYNC_URL;
  if (raw !== undefined) {
    const v = raw.trim().replace(/\/+$/, '');
    if (!v || /^(off|none|false|disabled)$/i.test(v)) return undefined;
    return v.replace(/^ws(s?):\/\//i, 'http$1://');
  }
  const cloud = cloudBase(env);
  if (!cloud) return undefined;
  try {
    const u = new URL(cloud);
    if (!u.hostname.startsWith('api.')) return undefined;
    u.hostname = `sync.${u.hostname.slice(4)}`;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** Kredensial dan jaringan untuk `syncCall`. */
export type SyncCallOptions = { session?: SessionStore; activity?: ActivityBus; env?: NodeJS.ProcessEnv; fetchFn?: typeof fetch };

/** Origin HTTP(S) untuk REST sync dari origin WS(S) yang tersimpan di registry room. */
export const httpBaseOf = (server: string): string => server.replace(/^ws(s?):\/\//i, 'http$1://');

/** Batas ulang pindah file yang terus berubah selama diunggah. */
export const MOVE_ATTEMPTS = 3;
export const stillChanging = (slug: string) =>
  new LakarError('CONFLICT', `${slug} terus berubah selama dipindah; file lokal tidak disentuh`, { hint: 'tunggu agen atau jendela lain selesai mengubahnya, lalu coba lagi', retryable: true });

const syncMissing = () =>
  new LakarError('NOT_SUPPORTED', 'sync server untuk kolaborasi live tidak dikonfigurasi', {
    hint: 'set LAKAR_SYNC_URL di lakard ke sync server (mis. https://sync.lakar.dev), lalu coba lagi',
  });

export type RoomShareOptions = {
  docs: ReadonlyMap<string, LakarDocument>;
  store: DocStore;
  rooms: RoomRegistry;
  session?: SessionStore;
  activity?: ActivityBus;
  /** Direktori data daemon untuk sidecar pemulihan create (default: induk `store.docsDir`). */
  dataDir?: string;
  /** Path sidecar eksplisit (khusus tes). */
  stateFile?: string;
  /** Sumber konfigurasi (default `process.env`); untuk tes. */
  env?: NodeJS.ProcessEnv;
  /** Fetch ke sync server (default `fetch` global); untuk tes. */
  fetchFn?: typeof fetch;
  /**
   * Dipanggil sesudah file lokal `slug` berhasil dipindah ke room `roomSlug` (join sukses). Server memakainya
   * untuk mengarsipkan salinan lokal supaya daftar file tidak dobel. Tidak boleh melempar. `false` = file berubah sejak
   * revisi `rev` diunggah dan tidak diarsipkan; pembuatan room diulang dengan isi terbaru.
   */
  onShared?: (slug: string, roomSlug: string, rev?: number) => Promise<boolean>;
};

/** Link room untuk dialog Share: token per akses yang boleh dibagikan klien ini. */
export type RoomShareInfo = {
  slug: string;
  /** Origin sync server (ws/wss) — dipakai link undangan `#/join?server=…&token=…`. */
  server: string;
  /** Akses klien ini di room. */
  access: 'edit' | 'view';
  /** Token edit (hanya bila klien ini punya akses edit). */
  editToken?: string;
  /** Token lihat saja (dikenal bila room dibuat di sini, klien ini pemilik, atau masuk lewat link view). */
  viewToken?: string;
  /** File tim: dibuka lewat keanggotaan, jadi tidak ada token yang bisa dibagikan. */
  team?: { id: string; name: string };
};

/** `base` adalah sync server yang dikonfigurasi, satu-satunya yang boleh menerima kredensial akun. */
const isOwnSync = (base: string, env: NodeJS.ProcessEnv): boolean => {
  const own = syncBase(env);
  try {
    return own !== undefined && normalizeRoomServer(own) === normalizeRoomServer(base);
  } catch {
    return false;
  }
};

/**
 * Panggil JSON ke sync server; error dipetakan ke LakarError (daemon tidak mati). Kredensial cloud hanya ikut ke sync
 * server yang dikonfigurasi: room dari link orang lain bisa berada di server mana pun, dan server itu tidak boleh
 * menerima session akun atau mengakhirinya lewat jawaban 401.
 */
export async function syncCall(
  opts: SyncCallOptions,
  base: string,
  path: string,
  init: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: string },
): Promise<{ status: number; data: Record<string, unknown> | undefined; code?: string; message?: string; hint?: string }> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? fetch;
  const { authorization, session: used } = isOwnSync(base, env) ? await cloudAuth(opts.session, env) : { authorization: undefined, session: undefined };
  let res: Response;
  try {
    res = await fetchFn(`${base}${path}`, {
      method: init.method,
      headers: { ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(authorization ? { authorization } : {}) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new LakarError('EXEC_ERROR', timeout ? `sync server ${base} tidak merespons dalam ${SYNC_TIMEOUT_MS / 1000} detik` : `sync server ${base} tidak bisa dihubungi: ${errorMessage(e)}`, {
      hint: 'periksa koneksi dan LAKAR_SYNC_URL, lalu coba lagi',
      retryable: true,
    });
  }
  let payload: { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string; hint?: string } };
  try {
    payload = (await res.json()) as typeof payload;
  } catch {
    payload = {};
  }
  // Session basi (kedaluwarsa/dicabut): bersihkan dan kabari viewer, sama dengan share snapshot.
  if (res.status === 401 && used) {
    await opts.session?.clear().catch(() => {});
    opts.activity?.auth({ signedIn: false, reason: 'expired' });
  }
  return {
    status: res.status,
    data: res.ok && payload.ok === true ? payload.data : undefined,
    ...(payload.error?.code !== undefined ? { code: payload.error.code } : {}),
    ...(payload.error?.message !== undefined ? { message: payload.error.message } : {}),
    ...(payload.error?.hint !== undefined ? { hint: payload.error.hint } : {}),
  };
}

const CreateBody = z.object({ slug: z.string().min(1) }).strict();

/** Token room yang sudah dibuat di server tetapi join lokalnya belum berhasil. */
type PendingCreate = {
  /** Slug dokumen lokal sumber (bukan slug room `room-*`). */
  slug: string;
  /** Origin HTTP sync server tempat room dibuat. */
  server: string;
  token: string;
  viewToken?: string;
  /** Judul room apa adanya dari nama tampilan file. */
  title: string;
  createdAt: string;
  /** Revisi dokumen lokal yang diunggah; tidak ada di sidecar versi lama. */
  rev?: number;
};

const isPendingCreate = (v: unknown): v is PendingCreate => {
  const p = v as PendingCreate;
  return (
    typeof p === 'object' &&
    p !== null &&
    typeof p.slug === 'string' &&
    typeof p.server === 'string' &&
    typeof p.token === 'string' &&
    typeof p.title === 'string' &&
    typeof p.createdAt === 'string' &&
    (p.viewToken === undefined || typeof p.viewToken === 'string') &&
    (p.rev === undefined || typeof p.rev === 'number')
  );
};

/** Baca sidecar pemulihan create; file hilang/rusak → tidak ada pending (jangan pernah menggagalkan create). */
async function readPendingCreates(file: string): Promise<PendingCreate[]> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as { pending?: unknown };
    return Array.isArray(v.pending) ? v.pending.filter(isPendingCreate) : [];
  } catch {
    return [];
  }
}

/** Tulis sidecar atomik mode 0600 (tmp → fsync → rename); isinya bearer capability token. */
async function writePendingCreates(file: string, pending: readonly PendingCreate[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const h = await open(tmp, 'w');
  try {
    await h.writeFile(`${JSON.stringify({ version: 1, pending }, null, 2)}\n`, 'utf8');
    await h.sync();
  } finally {
    await h.close();
  }
  await chmod(tmp, 0o600);
  try {
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/**
 * `POST /viewer/rooms/create {slug}` → buat room dari dokumen lokal `slug` di sync server, gabung dengan token edit,
 *   dan kembalikan {@link RoomShareInfo} untuk slug room baru. Isi dokumen lokal tidak diubah; `onShared` (server)
 *   mengarsipkannya supaya file hanya tampil sekali — sebagai room.
 * `GET /viewer/rooms/:slug/share` → link room yang sedang digabung (token edit/view yang boleh dibagikan).
 */
export function registerRoomShareRoutes(app: FastifyInstance, opts: RoomShareOptions): void {
  const env = () => opts.env ?? process.env;
  /** viewToken room yang dibuat lewat daemon ini (key: token edit) — pemilik tidak perlu bertanya ke server lagi. */
  const viewTokens = new Map<string, string>();
  /** Create yang sedang berjalan per (server, slug lokal) — klik ulang/retry konkuren memakai promise yang sama. */
  const creating = new Map<string, Promise<RoomShareInfo>>();
  const stateFile = opts.stateFile ?? join(opts.dataDir ?? dirname(opts.store.docsDir), PENDING_ROOMS_FILE);
  /** Serialisasi read-modify-write sidecar pending (create untuk file lain boleh jalan bersamaan tanpa saling menimpa). */
  let stateChain: Promise<void> = Promise.resolve();
  const updatePending = async <T>(mutate: (list: PendingCreate[]) => { list: PendingCreate[]; out: T }): Promise<T> => {
    const run = stateChain.then(async () => {
      const current = await readPendingCreates(stateFile);
      const r = mutate(current);
      if (r.list !== current) await writePendingCreates(stateFile, r.list);
      return r.out;
    });
    stateChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const findPending = (server: string, slug: string) => updatePending((list) => ({ list, out: list.find((p) => p.server === server && p.slug === slug) }));
  const putPending = (pending: PendingCreate) =>
    updatePending((list) => ({ list: [...list.filter((p) => !(p.server === pending.server && p.slug === pending.slug)), pending], out: undefined }));
  /** Penghapusan pending setelah join sukses/arsip sukses adalah best-effort: token basi idempoten terhadap join yang sama. */
  const dropPending = (server: string, slug: string) =>
    updatePending((list) => ({ list: list.filter((p) => !(p.server === server && p.slug === slug)), out: undefined })).catch(() => {});

  /** Arsipkan room kosong yang join-nya gagal (DELETE disediakan sync API). Sukses/404 → pending ikut dibersihkan. */
  const archivePending = async (pending: PendingCreate): Promise<boolean> => {
    const r = await syncCall(opts, pending.server, `/api/rooms/${encodeURIComponent(pending.token)}`, { method: 'DELETE' }).catch(() => undefined);
    if (r?.status !== 200 && r?.status !== 404) return false;
    await dropPending(pending.server, pending.slug);
    return true;
  };

  /**
   * Join token hasil create dan bentuk respons dialog. Pending dibersihkan hanya sesudah join benar-benar terdaftar.
   * `undefined` = file lokal berubah sejak diunggah: room usang ditinggalkan dan diarsip, pemanggil mengulang.
   */
  const finishCreate = async (pending: PendingCreate): Promise<RoomShareInfo | undefined> => {
    if (pending.viewToken) viewTokens.set(pending.token, pending.viewToken);
    const joined = await opts.rooms.join(pending.server, pending.token, undefined, pending.title);
    if (pending.viewToken) opts.rooms.setViewToken(joined.slug, pending.viewToken);
    if ((await opts.onShared?.(pending.slug, joined.slug, pending.rev).catch(() => true)) === false) {
      opts.rooms.leave(joined.slug);
      viewTokens.delete(pending.token);
      if (!(await archivePending(pending))) await dropPending(pending.server, pending.slug);
      return undefined;
    }
    await dropPending(pending.server, pending.slug);
    const entry = opts.rooms.get(joined.slug);
    return { slug: joined.slug, server: entry?.server ?? pending.server.replace(/^http(s?):\/\//i, 'ws$1://'), access: 'edit', editToken: pending.token, ...(pending.viewToken ? { viewToken: pending.viewToken } : {}) };
  };

  /** Buat room baru atau pulihkan token pending untuk (server, slug) ini. */
  const createOnce = async (slug: string, base: string, doc: LakarDocument): Promise<RoomShareInfo | undefined> => {
    // Nama tampilan case-sensitive adalah judul room; slug kebab-case hanya fallback file lama/tanpa sidecar.
    const title = (await opts.store.readName(slug)) ?? slug;
    const existing = await findPending(base, slug);
    if (existing) {
      try {
        return await finishCreate(existing);
      } catch (e) {
        // Token pending tetap dipakai untuk retry bila room belum bisa diarsip (mis. jaringan putus); bila
        // arsip/404 berhasil, room kosong tidak tersisa dan percobaan ini lanjut membuat room baru.
        if (!(await archivePending(existing))) throw e;
      }
    }
    const r = await syncCall(opts, base, '/api/rooms', { method: 'POST', body: JSON.stringify({ title, doc }) });
    const token = typeof r.data?.token === 'string' ? r.data.token : undefined;
    const viewToken = typeof r.data?.viewToken === 'string' ? r.data.viewToken : undefined;
    if (!token) {
      // Pola yang sama dengan share snapshot: EXPORT_FAILED + hint "sign in" → viewer menampilkan CTA sign-in.
      if (r.status === 401) throw new LakarError('EXPORT_FAILED', 'sync server menolak pembuatan room: perlu sign in ke Lakar Cloud', { hint: 'sign in dari Settings → Connections, lalu coba lagi' });
      throw new LakarError(r.status >= 500 ? 'EXEC_ERROR' : 'EXPORT_FAILED', `sync server menolak pembuatan room: ${r.message ?? `HTTP ${r.status}`}`, {
        hint: r.hint ?? 'periksa versi sync server, lalu coba lagi',
        retryable: r.status >= 500,
      });
    }
    const pending: PendingCreate = { slug, server: base, token, ...(viewToken ? { viewToken } : {}), title, createdAt: new Date().toISOString(), rev: doc.rev };
    try {
      // Token disimpan SEBELUM join: crash/timeout di titik ini tidak lagi yatim tak terlacak — retry memakai token ini.
      await putPending(pending);
    } catch (e) {
      // Room sudah terlanjur dibuat tetapi tidak bisa dilacak lokal: kompensasi terbaik adalah mengarsipkannya.
      await syncCall(opts, base, `/api/rooms/${encodeURIComponent(token)}`, { method: 'DELETE' }).catch(() => undefined);
      throw new LakarError('EXEC_ERROR', `token room gagal disimpan sebelum join: ${errorMessage(e)}`, {
        hint: 'periksa izin tulis direktori data lakard, lalu coba lagi; room kosong sudah diarsipkan bila server mengizinkan',
        retryable: true,
      });
    }
    try {
      return await finishCreate(pending);
    } catch (e) {
      // Kompensasi join gagal: token belum pernah diperlihatkan pengguna, jadi room kosong boleh diarsipkan.
      // Bila DELETE juga gagal (server/jaringan mati), pending tetap ada dan retry memakai token yang sama.
      await archivePending(pending);
      throw e;
    }
  };

  const createRoom = async (slug: string, base: string): Promise<RoomShareInfo> => {
    for (let n = 0; n < MOVE_ATTEMPTS; n++) {
      const doc = opts.docs.get(slug) ?? (await peekDocument(opts.store, slug));
      if (!doc) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
      const info = await createOnce(slug, base, doc);
      if (info) return info;
    }
    throw stillChanging(slug);
  };

  app.post('/viewer/rooms/create', async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'kirim {slug} dokumen lokal' });
    const { slug } = parsed.data;
    if (!SLUG_PATTERN.test(slug)) throw notFound(`dokumen ${slug} tidak ada`, 'pakai slug dari GET /viewer/docs');
    if (opts.rooms.has(slug)) throw new LakarError('CONFLICT', `${slug} sudah berupa room bersama`, { hint: 'ambil link-nya lewat GET /viewer/rooms/:slug/share' });
    const base = syncBase(env());
    if (!base) throw syncMissing();
    const key = `${base}\n${slug}`;
    let pending = creating.get(key);
    if (!pending) {
      pending = createRoom(slug, base).finally(() => creating.delete(key));
      creating.set(key, pending);
    }
    const info = await pending;
    return reply.code(200).send({ ok: true, data: info });
  });

  app.get('/viewer/rooms/:slug/share', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!slug.startsWith(ROOM_SLUG_PREFIX) || !SLUG_PATTERN.test(slug)) throw notFound(`room ${slug} tidak ada`, 'buat room dulu lewat POST /viewer/rooms/create');
    const entry = opts.rooms.get(slug);
    if (!entry) throw notFound(`room ${slug} tidak sedang digabung`, 'gabung lewat POST /viewer/rooms/join');
    const { token } = entry.client;
    const access = entry.client.access ?? 'view';
    if (entry.team) return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, team: { id: entry.team.id, name: entry.team.name } } satisfies RoomShareInfo });
    if (access === 'view') return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, viewToken: token } satisfies RoomShareInfo });
    let viewToken = viewTokens.get(token) ?? entry.viewToken;
    // Pemilik (atau admin key) boleh membaca meta room yang membawa viewToken; editor lain hanya bisa
    // membagikan link edit yang ia pegang — 401/403/404 di sini bukan error untuk dialog.
    // PENTING: basis HTTP selalu server room yang digabung. Jangan memakai syncBase(env) di sini — daemon yang
    // bergabung ke self-hosted server sambil config cloud default aktif tidak boleh mengirim capability token
    // di path URL ke host yang salah.
    const base = httpBaseOf(entry.server);
    if (!viewToken) {
      const meta = await syncCall(opts, base, `/api/rooms/${encodeURIComponent(token)}`, { method: 'GET' }).catch(() => undefined);
      const v = meta?.data?.viewToken;
      if (typeof v === 'string' && v) {
        viewToken = v;
        viewTokens.set(token, v);
      }
    }
    if (viewToken) opts.rooms.setViewToken(slug, viewToken);
    return reply.code(200).send({ ok: true, data: { slug, server: entry.server, access, editToken: token, ...(viewToken ? { viewToken } : {}) } satisfies RoomShareInfo });
  });
}
