// Jembatan room `@lakar/sync` di dalam lakard (spec-collab-cloud story 5): `RoomRegistry` memegang
// `RoomClient` per room yang digabung dan memetakannya sebagai slug `room-<token6>` sehingga seluruh
// route viewer/agent berjalan pada replika lokal — baca dari replika, tulis sebagai ops ke sequencer
// room. Dokumen room hanya hidup di memori (tidak pernah masuk DocStore); keluar (`leave`) menutup
// koneksi dan membuang entri.
//
// Peristiwa klien diteruskan ke `ActivityBus` (event `change` untuk rev baru, `peers`/`presence`
// untuk chip dan kursor peer di viewer) — stream `/viewer/events` yang sama, tanpa EventSource baru.
import type { FastifyReply } from 'fastify';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { LakarError, SLUG_PATTERN, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import type { DocTransport, DocTransportOptions } from './doc-transport.js';
import { STATUS } from './errors.js';
import type { ActivityBus } from './events.js';
import type { RoomAssets, Unshared } from './room-assets.js';
import { normalizeRoomServer, RoomClient, type RoomClientOptions, type RoomPeer } from './room-client.js';

/** Prefiks slug dokumen room — pembeda dispatch dari dokumen lokal di seluruh route. */
export const ROOM_SLUG_PREFIX = 'room-';

/** Tim pemilik file room (spec-teams): aksesnya dari keanggotaan akun `userId`, bukan dari tokennya. */
export type RoomTeam = { id: string; name: string; /** Akun yang membuka file ini di perangkat ini. */ userId: string };

/** Entri room yang terdaftar. */
export type RoomEntry = {
  slug: string;
  server: string;
  client: RoomClient;
  /** Transport level-dokumen (`DocTransport` di atas replika) — route agent didelegasikan ke sini. */
  transport: DocTransport;
  joinedAt: string;
  /** Perubahan replika terakhir (diperbarui hook onDoc) — `updatedAt` di daftar dokumen. */
  updatedAt: string;
  /** Judul room yang diketahui saat create di daemon ini (protokol WS belum membawa title untuk joiner lain). */
  title?: string;
  /**
   * Token view room ini bila daemon mengetahuinya (pemilik: dari create/meta). Membuka link "can view" milik
   * sendiri lalu menggabungkannya mengembalikan entri ini, bukan file room kedua.
   */
  viewToken?: string;
  /** File tim: sambungan membawa session akun, dan entri dilepas begitu akses dicabut atau akun keluar. */
  team?: RoomTeam;
};

/** Ringkasan satu room untuk `GET /viewer/docs` dan `/viewer/documents` (field `remote`/`server`/`peers` additive). */
export type RoomSummary = {
  slug: string;
  name: string;
  rev: number;
  updatedAt: string;
  remote: true;
  server: string;
  peers: number;
  connected: boolean;
  team?: { id: string; name: string };
};

export type RoomJoinResult = { slug: string; server: string; name: string; rev: number; peers: number; connected: boolean };

export type RoomRegistryOptions = {
  /** Bus aktivitas untuk event `change`/`peers`/`presence` (opsional; tes tanpa UI boleh kosong). */
  activity?: ActivityBus;
  /** Opsi diteruskan ke `DocTransport` (katalog ikon daemon). */
  transport?: DocTransportOptions;
  /** Nama peer kita di room (default 'Lakar'). */
  name?: string;
  /** Nama peer dinamis (mis. akun cloud yang sign-in); dipakai bila join tidak membawa `name`, sebelum `name`. */
  peerName?: () => Promise<string | undefined>;
  /** Jenis peer yang dilaporkan (default 'human'). */
  kind?: 'human' | 'agent';
  /** Nama klien sesi `DocTransport` (default 'lakar-viewer'). */
  client?: string;
  /** Opsi `RoomClient` tambahan (hook tes reconnect/sendDelay). */
  clientOptions?: RoomClientOptions;
  /** Diff board tersentuh antar replika (default: `touchedBoards` + resolveDocument; tes bisa melewati). */
  touched?: (prev: LakarDocument, next: LakarDocument) => string[];
  /**
   * Slug terklaim di luar registry (dokumen lokal di memori/disk/arsip). Dipakai `#freeSlug` dua arah:
   * join tidak boleh menempelkan slug `room-*` di atas file lokal yang sudah ada.
   */
  claimed?: (slug: string) => boolean | Promise<boolean>;
  /** Dipanggil sesudah `leave` berhasil (pemilik registry melepas pin sesi/fokus/seleksi). */
  onLeave?: (slug: string) => void;
  /**
   * Sidecar keanggotaan room (`<dataDir>/rooms.json`, mode 0600 — isinya capability token). Join sukses
   * menambah entri, `leave` membuangnya, dan `restore()` menggabung ulang semuanya saat daemon mulai —
   * tanpa ini file yang sudah dipindah ke room hilang dari daftar setiap kali aplikasi ditutup.
   */
  stateFile?: string;
  /**
   * Header `Authorization` untuk room tim di `server` (ws/wss ternormalisasi). Wajib undefined untuk server selain
   * sync server yang dikonfigurasi: session akun tidak boleh sampai ke server dari link orang lain.
   */
  teamAuthorization?: (server: string) => Promise<string | undefined>;
  /** Id akun yang sedang sign-in; room tim milik akun lain tidak digabung ulang saat start. */
  accountId?: () => Promise<string | undefined>;
  /** Penyamaan gambar file bersama (spec-room-assets); tanpa ini gambar tetap di perangkat masing-masing. */
  assets?: Pick<RoomAssets, 'docChanged' | 'peersChanged' | 'beforeSend' | 'unshared' | 'close'>;
  /** Log peringatan (default console.warn). */
  log?: (message: string) => void;
};

/** Satu room yang diingat lintas restart daemon. */
type SavedRoom = { server: string; token: string; title?: string; viewToken?: string; team?: RoomTeam };

const isRoomTeam = (v: unknown): v is RoomTeam => {
  const t = v as RoomTeam;
  return typeof t === 'object' && t !== null && typeof t.id === 'string' && typeof t.name === 'string' && typeof t.userId === 'string';
};

const isSavedRoom = (v: unknown): v is SavedRoom => {
  const r = v as SavedRoom;
  return typeof r === 'object' && r !== null && typeof r.server === 'string' && typeof r.token === 'string' && (r.title === undefined || typeof r.title === 'string') && (r.viewToken === undefined || typeof r.viewToken === 'string') && (r.team === undefined || isRoomTeam(r.team));
};

/** Baca sidecar room; file hilang/rusak → kosong (tidak pernah menggagalkan start daemon). */
async function readSavedRooms(file: string): Promise<SavedRoom[]> {
  try {
    const v = JSON.parse(await readFile(file, 'utf8')) as { rooms?: unknown };
    return Array.isArray(v.rooms) ? v.rooms.filter(isSavedRoom) : [];
  } catch {
    return [];
  }
}

/** Tulis sidecar atomik mode 0600 (tmp → fsync → rename). */
async function writeSavedRooms(file: string, rooms: readonly SavedRoom[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const h = await open(tmp, 'w');
  try {
    await h.writeFile(`${JSON.stringify({ version: 1, rooms }, null, 2)}\n`, 'utf8');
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

/** Kode error join yang berarti room tidak akan pernah bisa digabung lagi (token dicabut/room diarsip). */
const GONE_CODES = new Set(['FORBIDDEN', 'NOT_FOUND', 'SCHEMA_INVALID']);

/** Waktu tunggu welcome pertama saat join (server tidak merespons → EXEC_ERROR, bukan hang). */
export const ROOM_JOIN_TIMEOUT_MS = 15_000;

/** 6 karakter pertama token → potongan slug aman (huruf kecil/angka/tanda hubung). */
const tokenSlug = (token: string): string => {
  const s = token
    .slice(0, 6)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '')
    .replace(/^-+|-+$/g, '');
  return s || 'x';
};

/**
 * Peta slug `room-*` → room aktif. `doc(slug)` mengembalikan replika terkini (dipakai `docOf` di
 * route baca); `get(slug)` untuk delegasi tulis lewat `transport`/`commitOps`.
 */
export class RoomRegistry {
  readonly #opts: RoomRegistryOptions;
  readonly #rooms = new Map<string, RoomEntry>();
  /** Join yang sedang berjalan per (server, token) — join konkuren room yang sama memakai hasil yang sama. */
  readonly #joining = new Map<string, Promise<RoomJoinResult>>();
  /** Sambungan file tim yang belum terdaftar; `leaveTeams` menandainya basi supaya tidak terdaftar sesudah akses berakhir. */
  readonly #teamJoins = new Set<{ team: RoomTeam; stale: boolean }>();
  /** `close()` sudah dipanggil: join yang selesai terlambat tidak boleh mendaftarkan room bocor. */
  #closed = false;
  /** Room tersimpan yang gagal digabung ulang karena gangguan sementara: tetap ditulis ke sidecar. */
  readonly #unrestored = new Map<string, SavedRoom>();
  /** Serialisasi tulis sidecar. */
  #saveChain: Promise<void> = Promise.resolve();

  constructor(opts: RoomRegistryOptions = {}) {
    this.#opts = opts;
  }

  /** `slug` adalah slug dokumen room (prefiks) DAN benar-benar terdaftar. */
  get(slug: string): RoomEntry | undefined {
    return this.#rooms.get(slug);
  }

  has(slug: string): boolean {
    return this.#rooms.has(slug);
  }

  /** Semua room terdaftar. */
  entries(): IterableIterator<RoomEntry> {
    return this.#rooms.values();
  }

  /** Gambar di `slug` yang tidak bisa dibagikan (kuota penuh atau ditolak server). */
  unshared(slug: string): Unshared | undefined {
    const entry = this.#rooms.get(slug);
    return entry && this.#opts.assets?.unshared(entry);
  }

  /** Replika terkini dokumen room (undefined = bukan room/belum ada welcome). */
  doc(slug: string): LakarDocument | undefined {
    return this.#rooms.get(slug)?.client.replica;
  }

  /** Slug terklaim: room terdaftar atau milik dokumen lokal (memori/disk/arsip lewat `claimed`). */
  async #taken(slug: string): Promise<boolean> {
    return this.#rooms.has(slug) || (await this.#opts.claimed?.(slug)) === true;
  }

  /** Slug bebas `room-<token6>`; tabrakan (token lain, awalan sama, atau file lokal) → akhiran `-2`, `-3`, … */
  async #freeSlug(token: string): Promise<string> {
    const base = `${ROOM_SLUG_PREFIX}${tokenSlug(token)}`;
    if (!(await this.#taken(base))) return base;
    for (let n = 2; ; n++) {
      const s = `${base}-${n}`;
      if (!(await this.#taken(s))) return s;
    }
  }

  /**
   * Gabung room: `server` = origin http(s)/ws(s) (tanpa path), `token` = capability token room.
   * Idempotent per (server, token) dengan server TERNORMALISASI (userinfo/garis miring dibuang): join
   * ulang — serial maupun konkuren — mengembalikan entri/promise yang sama. Token view yang dikenal untuk
   * room yang sudah digabung (lihat `setViewToken`) juga mengembalikan entri itu.
   * Gagal → LakarError AD-11 (token salah → FORBIDDEN; tak terjangkau → EXEC_ERROR retryable).
   */
  async join(server: string, token: string, peerName?: string, roomTitle?: string, team?: RoomTeam): Promise<RoomJoinResult> {
    let normalized: string;
    try {
      normalized = normalizeRoomServer(server);
    } catch (e) {
      throw new LakarError('SCHEMA_INVALID', e instanceof Error ? e.message : String(e), { hint: 'server = origin ws(s):// atau http(s):// tanpa path; token = capability token room' });
    }
    const existing = [...this.#rooms.values()].find((r) => r.server === normalized && (r.client.token === token || r.viewToken === token));
    if (existing) return this.#result(existing);
    const key = `${normalized} ${token}`;
    const pending = this.#joining.get(key);
    if (pending) return pending;
    const mark = team ? { team, stale: false } : undefined;
    if (mark) this.#teamJoins.add(mark);
    const p = this.#join(normalized, token, peerName, roomTitle, team, () => mark?.stale === true).finally(() => {
      this.#joining.delete(key);
      if (mark) this.#teamJoins.delete(mark);
    });
    this.#joining.set(key, p);
    return p;
  }

  /** Join satu kali per percobaan; slug yang terklaim file lokal selama jeda welcome → coba slug berikutnya. */
  async #join(server: string, token: string, peerName?: string, roomTitle?: string, team?: RoomTeam, stale: () => boolean = () => false): Promise<RoomJoinResult> {
    const name = peerName ?? (await this.#opts.peerName?.().catch(() => undefined)) ?? this.#opts.name;
    for (let attempt = 1; ; attempt++) {
      const slug = await this.#freeSlug(token);
      const entry: RoomEntry = {
        slug,
        server,
        client: undefined as unknown as RoomClient,
        transport: undefined as unknown as DocTransport,
        joinedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...(roomTitle ? { title: roomTitle } : {}),
        ...(team ? { team } : {}),
      };
      let client: RoomClient;
      try {
        client = new RoomClient(server, token, {
          name,
          kind: this.#opts.kind ?? 'human',
          client: this.#opts.client,
          slug,
          transport: this.#opts.transport,
          ...this.#opts.clientOptions,
          ...(team ? { authorization: async () => this.#opts.teamAuthorization?.(server) } : {}),
          ...(this.#opts.assets ? { beforeSend: (ops) => this.#opts.assets!.beforeSend(entry, ops) } : {}),
          hooks: {
            ...this.#opts.clientOptions?.hooks,
            onDoc: (doc, prev) => {
              entry.updatedAt = new Date().toISOString();
              this.#opts.clientOptions?.hooks?.onDoc?.(doc, prev);
              // Board tersentuh dari diff replika lama→baru (sama dengan ops.ts) supaya viewer hanya me-render ulang itu.
              let boards: string[] | undefined;
              if (prev && this.#opts.touched) {
                try {
                  boards = this.#opts.touched(prev, doc);
                } catch {
                  boards = undefined;
                }
              }
              this.#opts.activity?.change({ kind: 'edit', slug, rev: doc.rev, ...(boards ? { boards } : {}) });
              this.#opts.assets?.docChanged(entry);
            },
            onPeers: (peers, connected) => {
              this.#opts.clientOptions?.hooks?.onPeers?.(peers, connected);
              this.#opts.assets?.peersChanged(entry, peers.length, connected);
              this.#opts.activity?.peers({ slug, connected, peers, ...(client.peerId !== undefined ? { self: client.peerId } : {}) });
            },
            onPresence: (peerId, presence) => {
              this.#opts.clientOptions?.hooks?.onPresence?.(peerId, presence);
              this.#opts.activity?.presence({ slug, peerId, presence });
            },
            onFatal: (fatal) => {
              this.#opts.clientOptions?.hooks?.onFatal?.(fatal);
              this.#opts.activity?.peers({ slug, connected: false, peers: client.peerList, ...(client.peerId !== undefined ? { self: client.peerId } : {}) });
              // File tim yang aksesnya dicabut (dikeluarkan, tim/file dihapus, session mati) hilang dari daftar.
              if (team && fatal.code === 'FORBIDDEN' && this.#rooms.get(slug) === entry) this.leave(slug);
            },
          },
        });
      } catch (e) {
        throw new LakarError('SCHEMA_INVALID', e instanceof Error ? e.message : String(e), { hint: 'server = origin ws(s):// atau http(s):// tanpa path; token = capability token room' });
      }
      entry.client = client;
      entry.transport = client.backend;
      // Timer dibersihkan di `finally` (welcome bisa tiba lebih dulu — jangan biarkan reject yatim)
      // dan di-unref supaya tidak menahan proses hidup.
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          client.waitReady(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new LakarError('EXEC_ERROR', `sync server ${server} tidak merespons join (welcome tidak tiba dalam ${ROOM_JOIN_TIMEOUT_MS / 1000} detik)`, {
                    hint: 'periksa URL server dan token room, lalu coba lagi',
                    retryable: true,
                  }),
                ),
              ROOM_JOIN_TIMEOUT_MS,
            );
            timer.unref();
          }),
        ]);
      } catch (e) {
        client.close();
        const fatal = client.fatal;
        if (fatal) throw new LakarError(fatal.code, fatal.message, { hint: fatal.hint });
        throw e;
      } finally {
        clearTimeout(timer);
      }
      // Registry ditutup selama join berjalan (shutdown): jangan daftarkan klien yang tidak akan ditutup lagi.
      if (this.#closed) {
        client.close();
        throw new LakarError('EXEC_ERROR', 'lakard sedang berhenti — join dibatalkan', { hint: 'mulai ulang lakard lalu coba lagi', retryable: true });
      }
      // Balapan join-vs-buat: slug yang bebas saat `#freeSlug` bisa terklaim file lokal selama `waitReady`
      // (New file tidak memegang kunci registry) → tutup klien ini dan minta slug bebas baru.
      if (await this.#taken(slug)) {
        client.close();
        if (attempt >= 5) {
          throw new LakarError('CONFLICT', `slug ${slug} terus diperebutkan dokumen lokal`, { hint: 'tutup pembuatan file lokal yang berjalan lalu coba lagi', retryable: true });
        }
        continue;
      }
      // Sign-out, ganti akun, atau keluar dari tim selama menyambung: `leaveTeams` belum melihat entri ini, jadi akun
      // dicek ulang tepat sebelum pendaftaran (tidak ada `await` di antara cek dan `#rooms.set`).
      if (team && ((this.#opts.accountId && (await this.#opts.accountId().catch(() => undefined)) !== team.userId) || stale())) {
        client.close();
        throw new LakarError('FORBIDDEN', 'akses ke file tim berakhir selama file dibuka', { hint: 'sign in dengan akun anggota tim, lalu buka lagi' });
      }
      // Akses dicabut di antara welcome dan pendaftaran: jangan tinggalkan entri yang tidak bisa dipakai.
      if (team && client.fatal) {
        client.close();
        throw new LakarError(client.fatal.code, client.fatal.message, { hint: client.fatal.hint });
      }
      this.#rooms.set(slug, entry);
      this.#unrestored.delete(`${server} ${token}`);
      void this.#persist();
      this.#opts.activity?.change({ kind: 'create', slug });
      return this.#result(entry);
    }
  }

  #result(entry: RoomEntry): RoomJoinResult {
    const doc = entry.client.replica;
    return {
      slug: entry.slug,
      server: entry.server,
      name: entry.title ?? doc?.id ?? entry.slug,
      rev: entry.client.rev ?? 0,
      peers: entry.client.peers,
      connected: entry.client.connected,
    };
  }

  /**
   * Catat token view room `slug` (pemilik mengetahuinya dari create/meta) supaya link view milik sendiri
   * dikenali sebagai room yang sama, juga sesudah restart (disimpan di sidecar). No-op bila tidak berubah.
   */
  setViewToken(slug: string, viewToken: string): void {
    const entry = this.#rooms.get(slug);
    if (!entry || !viewToken || entry.viewToken === viewToken || entry.client.token === viewToken) return;
    entry.viewToken = viewToken;
    void this.#persist();
  }

  /** File tim yang sedang terbuka, per token room (= id file di API tim). */
  teamFile(teamId: string, token: string): RoomEntry | undefined {
    return [...this.#rooms.values()].find((r) => r.team?.id === teamId && r.client.token === token);
  }

  /** Samakan judul file dan nama tim dengan server (di-rename anggota lain). `true` bila ada yang berubah. */
  setTeamFile(slug: string, title: string, teamName: string): boolean {
    const entry = this.#rooms.get(slug);
    if (!entry?.team || (entry.title === title && entry.team.name === teamName)) return false;
    entry.title = title;
    entry.team = { ...entry.team, name: teamName };
    void this.#persist();
    return true;
  }

  /** Lepas file tim yang memenuhi `match` (keluar dari tim, sign-out, ganti akun). */
  leaveTeams(match: (team: RoomTeam) => boolean): void {
    for (const j of this.#teamJoins) if (match(j.team)) j.stale = true;
    for (const entry of [...this.#rooms.values()]) if (entry.team && match(entry.team)) this.leave(entry.slug);
    let dropped = false;
    for (const [key, r] of this.#unrestored) if (r.team && match(r.team)) dropped = this.#unrestored.delete(key) || dropped;
    if (dropped) void this.#persist();
  }

  /** Keluar room: tutup koneksi + buang entri (replika ikut dibuang — dokumen room tidak pernah ditulis ke DocStore). */
  leave(slug: string): { slug: string; server: string } {
    const entry = this.#rooms.get(slug);
    if (!entry) {
      throw new LakarError('NOT_FOUND', `room ${slug} tidak sedang digabung`, { hint: 'lihat daftar di GET /viewer/docs (entri remote) atau gabung lewat POST /viewer/rooms/join' });
    }
    this.#rooms.delete(slug);
    entry.client.close();
    void this.#persist();
    this.#opts.onLeave?.(slug);
    this.#opts.activity?.change({ kind: 'delete', slug });
    return { slug, server: entry.server };
  }

  /**
   * Tulis keanggotaan room terkini ke sidecar (best-effort, dicatat bila gagal). Tidak berjalan sesudah
   * `close()` — shutdown mengosongkan registry tetapi room tetap harus diingat untuk start berikutnya.
   */
  #persist(): Promise<void> {
    const file = this.#opts.stateFile;
    if (!file || this.#closed) return this.#saveChain;
    const list: SavedRoom[] = [
      ...[...this.#rooms.values()].map((e) => ({ server: e.server, token: e.client.token, ...(e.title ? { title: e.title } : {}), ...(e.viewToken ? { viewToken: e.viewToken } : {}), ...(e.team ? { team: e.team } : {}) })),
      ...this.#unrestored.values(),
    ];
    this.#saveChain = this.#saveChain
      .then(() => writeSavedRooms(file, list))
      .catch((e: unknown) => (this.#opts.log ?? console.warn)(`lakard: gagal menyimpan daftar room: ${e instanceof Error ? e.message : String(e)}`));
    return this.#saveChain;
  }

  /**
   * Gabung ulang semua room di sidecar (start daemon). Room yang ditolak permanen (token dicabut, room
   * diarsip) dibuang dari sidecar; gangguan sementara (server tak terjangkau) tetap diingat untuk start
   * berikutnya. Tidak pernah melempar.
   */
  async restore(): Promise<void> {
    const file = this.#opts.stateFile;
    if (!file) return;
    const saved = await readSavedRooms(file);
    if (saved.length === 0) return;
    // Diingat semua sebelum menyambung: room pertama yang siap menulis ulang sidecar, dan daemon yang ditutup di tengah
    // jalan tidak boleh kehilangan room yang belum sempat tersambung.
    const keyOf = (r: SavedRoom) => `${r.server} ${r.token}`;
    for (const r of saved) this.#unrestored.set(keyOf(r), r);
    const account = saved.some((r) => r.team) ? await this.#opts.accountId?.().catch(() => undefined) : undefined;
    await Promise.all(
      saved.map(async (r) => {
        // File tim milik akun yang sudah keluar atau berganti: tidak digabung ulang (dan dibuang dari sidecar).
        if (r.team && r.team.userId !== account) return void this.#unrestored.delete(keyOf(r));
        try {
          const joined = await this.join(r.server, r.token, undefined, r.title, r.team);
          this.#unrestored.delete(keyOf(r));
          if (r.viewToken) this.setViewToken(joined.slug, r.viewToken);
        } catch (e) {
          if (this.#closed) return;
          const code = e instanceof LakarError ? e.code : undefined;
          if (code !== undefined && GONE_CODES.has(code)) return void this.#unrestored.delete(keyOf(r));
          (this.#opts.log ?? console.warn)(`lakard: gagal menggabung ulang room ${r.title ?? ''} (${r.server}): ${e instanceof Error ? e.message : String(e)}`);
        }
      }),
    );
    await this.#persist();
  }

  /** Kirim presence klien ini ke peer room (kursor/seleksi viewer). No-op bila slug bukan room. */
  sendPresence(slug: string, presence: unknown): void {
    this.#rooms.get(slug)?.client.sendPresence(presence);
  }

  /** Ringkasan semua room aktif (urutan join) untuk daftar dokumen. */
  list(): RoomSummary[] {
    const out: RoomSummary[] = [];
    for (const entry of this.#rooms.values()) {
      out.push({
        slug: entry.slug,
        name: entry.title ?? entry.client.replica?.id ?? entry.slug,
        rev: entry.client.rev ?? 0,
        updatedAt: entry.updatedAt,
        remote: true,
        server: entry.server,
        peers: entry.client.peers,
        connected: entry.client.connected,
        ...(entry.team ? { team: { id: entry.team.id, name: entry.team.name } } : {}),
      });
    }
    return out;
  }

  /**
   * Tutup semua klien (shutdown daemon). Promise selesai sesudah tulis `rooms.json` yang masih berjalan
   * tuntas — pemanggil yang lalu menghapus/memindah dataDir (tes, shutdown) tidak bertabrakan dengan file tmp.
   */
  close(): Promise<void> {
    this.#closed = true;
    this.#opts.assets?.close();
    for (const entry of this.#rooms.values()) entry.client.close();
    this.#rooms.clear();
    return this.#saveChain;
  }
}

/** Lookup minimal yang dibutuhkan registrar route (hindari dependensi pada bentuk registry penuh). */
export type RoomLookup = {
  get(slug: string): RoomEntry | undefined;
  doc(slug: string): LakarDocument | undefined;
};

/**
 * Delegasi route agent ke `DocTransport` room lalu petakan `ApiResult` ke respons HTTP.
 * `agent` (header x-lakar-agent) dipasang ke transport room per panggilan — sesi room dipakai
 * bersama, jadi label hanya informatif (komentar/riwayat atas nama agen terakhir pemanggil).
 */
export async function roomCall(room: RoomEntry, path: string, body: unknown, reply: FastifyReply, agent?: string): Promise<unknown> {
  if (agent !== undefined) room.transport.setAgent(() => agent);
  const r = await room.client.call(path, body);
  if (r.ok) return reply.code(200).send(r);
  return reply.code(STATUS[r.error.code] ?? 500).send(r);
}

// ---------------------------------------------------------------------------
// Route `/viewer/rooms/*` (guard Origin /viewer/* di server.ts berlaku otomatis untuk non-GET)
// ---------------------------------------------------------------------------

// `title` (aditif): nama file dari link undangan (`/r/<nama>`) — protokol WS belum membawa judul room untuk joiner.
const JoinBody = z.object({ server: z.string().min(1), token: z.string().min(1), name: z.string().max(64).optional(), title: z.string().max(200).optional() }).strict();
const JOIN_HINT = 'kirim {server, token} (server = origin http(s)/ws(s) sync server, token = capability token room)';
const PresenceBody = z.object({ presence: z.unknown() }).strict();

type RoomRoutesOptions = { rooms: RoomRegistry };

/**
 * `POST /viewer/rooms/join {server, token, name?, title?}` → `{slug, server, name, rev, peers, connected}`.
 * `POST /viewer/rooms/:slug/leave` → `{slug, server}`.
 * `PUT /viewer/rooms/:slug/presence {presence}` → siarkan presence klien ini ke peer (kursor/seleksi).
 * `GET /viewer/rooms/:slug/peers` → daftar peer + status koneksi (polling awal; sisanya event `peers`).
 */
export function registerRoomRoutes(app: import('fastify').FastifyInstance, { rooms }: RoomRoutesOptions): void {
  app.post('/viewer/rooms/join', async (req, reply) => {
    const parsed = JoinBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: JOIN_HINT });
    }
    const { server, token, name, title } = parsed.data;
    const r = await rooms.join(server, token, name, title?.trim() || undefined);
    return reply.code(200).send({ ok: true, data: r });
  });

  app.post('/viewer/rooms/:slug/leave', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!SLUG_PATTERN.test(slug)) throw new LakarError('NOT_FOUND', `room ${slug} tidak ada`, { hint: 'pakai slug dari GET /viewer/docs' });
    const r = rooms.leave(slug);
    return reply.code(200).send({ ok: true, data: r });
  });

  app.put('/viewer/rooms/:slug/presence', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const parsed = PresenceBody.safeParse(req.body);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'kirim {presence} (objek bebas: {cursor:{x,y}, selection:[…], name, kind})' });
    }
    if (!rooms.has(slug)) throw new LakarError('NOT_FOUND', `room ${slug} tidak sedang digabung`, { hint: 'gabung lewat POST /viewer/rooms/join' });
    rooms.sendPresence(slug, parsed.data.presence);
    return reply.code(200).send({ ok: true, data: { slug } });
  });

  app.get('/viewer/rooms/:slug/peers', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const entry = rooms.get(slug);
    if (!entry) throw new LakarError('NOT_FOUND', `room ${slug} tidak sedang digabung`, { hint: 'gabung lewat POST /viewer/rooms/join' });
    const peers: RoomPeer[] = entry.client.peerList;
    const unshared = rooms.unshared(slug);
    return reply.code(200).send({ ok: true, data: { slug, connected: entry.client.connected, peers, self: entry.client.peerId, ...(unshared ? { unshared } : {}) } });
  });
}
