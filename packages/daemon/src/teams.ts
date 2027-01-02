// Teams (spec-teams): `/viewer/teams*` proxy to the `@lakar/sync` team API with the account session, plus two actions that touch
// this daemon: opening a team file (a room connected with the session) and moving a local file to a team. The viewer never
// holds the session. Every route is registered explicitly: no free-form path is forwarded to the sync server.
import type { FastifyInstance, FastifyReply } from 'fastify';
import { LakarError, SLUG_PATTERN, type LakarDocument } from '@lakar/schema';
import { z } from 'zod';
import { notFound } from './errors.js';
import { normalizeRoomServer } from './room-client.js';
import { MOVE_ATTEMPTS, stillChanging, syncBase, syncCall, type SyncCallOptions } from './room-share.js';
import type { RoomRegistry, RoomTeam } from './rooms.js';
import { cloudAuth, type SessionStore } from './session.js';
import type { DocStore } from './store.js';
import { peekDocument } from './viewer.js';

export type TeamRoutesOptions = SyncCallOptions & {
  docs: ReadonlyMap<string, LakarDocument>;
  store: DocStore;
  rooms: RoomRegistry;
  /** Archive the local copy after the file moved to a team (same as live Share); `false` = file changed since `rev`. Must not throw. */
  onShared?: (slug: string, roomSlug: string, rev?: number) => Promise<boolean>;
};

const Name = z.string().trim().min(1).max(80);
const Title = z.string().trim().min(1).max(200);
const Role = z.enum(['editor', 'viewer']);
const NameBody = z.object({ name: Name }).strict();
const TitleBody = z.object({ title: Title }).strict();
const RoleBody = z.object({ role: Role }).strict();
const InviteBody = z.object({ role: Role, reset: z.boolean().optional() }).strict();
const TokenBody = z.object({ token: z.string().min(1).max(200), server: z.string().max(2048).optional() }).strict();
const MoveBody = z.object({ slug: z.string().min(1) }).strict();

type SyncResult = Awaited<ReturnType<typeof syncCall>>;
type RemoteFile = { id: string; title: string };

const parse = <S extends z.ZodType>(schema: S, body: unknown): z.infer<S> => {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  throw new LakarError('SCHEMA_INVALID', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: 'send a body that matches the team route' });
};

const seg = encodeURIComponent;
const isFile = (v: unknown): v is RemoteFile => typeof v === 'object' && v !== null && typeof (v as RemoteFile).id === 'string' && typeof (v as RemoteFile).title === 'string';
const teamNameOf = (data: Record<string, unknown> | undefined): string | undefined => {
  const name = (data?.team as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' ? name : undefined;
};

/**
 * Session header for team room WS. Account session only (not `LAKAR_CLOUD_KEY`), and only to the configured sync
 * server; other servers → undefined.
 */
export async function teamAuthorization(server: string, session: SessionStore | undefined, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const base = syncBase(env);
  if (!base || normalizeRoomServer(base) !== server) return undefined;
  const used = await cloudAuth(session, env);
  return used.session ? used.authorization : undefined;
}

export function registerTeamRoutes(app: FastifyInstance, opts: TeamRoutesOptions): void {
  const env = () => opts.env ?? process.env;
  const base = (): string => {
    const b = syncBase(env());
    if (b) return b;
    throw new LakarError('NOT_SUPPORTED', 'no sync server is configured for teams', { hint: 'set LAKAR_SYNC_URL in lakard to a sync server, then try again' });
  };

  /** Forward the sync server answer as is (status + code), so the viewer can tell quota, permission, and 404 apart. */
  const relay = (reply: FastifyReply, r: SyncResult) =>
    r.data
      ? reply.code(200).send({ ok: true, data: r.data })
      : reply.code(r.status >= 400 ? r.status : 502).send({
          ok: false,
          error: { code: r.code ?? (r.status === 401 ? 'UNAUTHORIZED' : 'EXEC_ERROR'), message: r.message ?? `sync server answered HTTP ${r.status}`, hint: r.hint ?? '', retryable: r.status >= 500 },
        });
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => syncCall(opts, base(), path, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  /** This account's team room token; same sync server as its REST API. */
  const mountFile = async (teamId: string, teamName: string, file: RemoteFile): Promise<string> => {
    const account = (await opts.session?.load().catch(() => undefined))?.user.id;
    if (!account) throw new LakarError('FORBIDDEN', 'team files need a signed-in account', { hint: 'sign in to Lakar Cloud, then try again' });
    const team: RoomTeam = { id: teamId, name: teamName, userId: account };
    const joined = await opts.rooms.join(base(), file.id, undefined, file.title, team);
    return joined.slug;
  };

  app.get('/viewer/teams', async (_req, reply) => {
    const send = (data: Record<string, unknown>) => reply.code(200).send({ ok: true, data });
    const server = syncBase(env());
    if (!server) return send({ available: false, signedIn: false, teams: [] });
    const r = await syncCall(opts, server, '/api/teams', { method: 'GET' });
    if (r.data) return send({ available: true, signedIn: true, server, teams: Array.isArray(r.data.teams) ? r.data.teams : [] });
    if (r.status === 401) return send({ available: true, signedIn: false, server, teams: [] });
    // 404 = sync server without teams, 501 = server without accounts, 403 = admin key only (self-host): the Teams section is hidden.
    if (r.status === 404 || r.status === 501 || r.status === 403) return send({ available: false, signedIn: false, teams: [] });
    return relay(reply, r);
  });
  app.post('/viewer/teams', async (req, reply) => relay(reply, await call('POST', '/api/teams', parse(NameBody, req.body))));

  app.get<{ Params: { id: string } }>('/viewer/teams/:id', async (req, reply) => {
    const { id } = req.params;
    const r = await call('GET', `/api/teams/${seg(id)}`);
    if (!r.data) return relay(reply, r);
    const name = teamNameOf(r.data) ?? 'Team';
    const files = (Array.isArray(r.data.files) ? r.data.files : []).filter(isFile).map((f) => {
      const mounted = opts.rooms.teamFile(id, f.id);
      if (mounted && opts.rooms.setTeamFile(mounted.slug, f.title, name)) opts.activity?.change({ kind: 'folders', slug: mounted.slug });
      return mounted ? { ...f, slug: mounted.slug } : f;
    });
    return reply.code(200).send({ ok: true, data: { ...r.data, files } });
  });
  app.patch<{ Params: { id: string } }>('/viewer/teams/:id', async (req, reply) => relay(reply, await call('PATCH', `/api/teams/${seg(req.params.id)}`, parse(NameBody, req.body))));
  app.delete<{ Params: { id: string } }>('/viewer/teams/:id', async (req, reply) => {
    const r = await call('DELETE', `/api/teams/${seg(req.params.id)}`);
    if (r.data) opts.rooms.leaveTeams((t) => t.id === req.params.id);
    return relay(reply, r);
  });
  app.post<{ Params: { id: string } }>('/viewer/teams/:id/leave', async (req, reply) => {
    const r = await call('POST', `/api/teams/${seg(req.params.id)}/leave`, {});
    if (r.data) opts.rooms.leaveTeams((t) => t.id === req.params.id);
    return relay(reply, r);
  });

  app.patch<{ Params: { id: string; userId: string } }>('/viewer/teams/:id/members/:userId', async (req, reply) =>
    relay(reply, await call('PATCH', `/api/teams/${seg(req.params.id)}/members/${seg(req.params.userId)}`, parse(RoleBody, req.body))),
  );
  app.delete<{ Params: { id: string; userId: string } }>('/viewer/teams/:id/members/:userId', async (req, reply) =>
    relay(reply, await call('DELETE', `/api/teams/${seg(req.params.id)}/members/${seg(req.params.userId)}`)),
  );

  app.get<{ Params: { id: string } }>('/viewer/teams/:id/invites', async (req, reply) => relay(reply, await call('GET', `/api/teams/${seg(req.params.id)}/invites`)));
  app.post<{ Params: { id: string } }>('/viewer/teams/:id/invites', async (req, reply) => relay(reply, await call('POST', `/api/teams/${seg(req.params.id)}/invites`, parse(InviteBody, req.body))));
  app.delete<{ Params: { id: string; role: string } }>('/viewer/teams/:id/invites/:role', async (req, reply) =>
    relay(reply, await call('DELETE', `/api/teams/${seg(req.params.id)}/invites/${seg(parse(Role, req.params.role))}`)),
  );

  /** An invite from another sync server cannot be accepted here: the account session only works for our own server. */
  const inviteToken = (body: unknown): string => {
    const { token, server } = parse(TokenBody, body);
    if (server !== undefined) {
      let same = false;
      try {
        same = normalizeRoomServer(server) === normalizeRoomServer(base());
      } catch {
        same = false;
      }
      if (!same) throw new LakarError('CONFLICT', 'this team invite comes from another sync server', { hint: 'open the invite in an app connected to that server' });
    }
    return token;
  };
  app.post('/viewer/team-invites/preview', async (req, reply) => relay(reply, await call('POST', '/api/team-invites/preview', { token: inviteToken(req.body) })));
  app.post('/viewer/team-invites/accept', async (req, reply) => relay(reply, await call('POST', '/api/team-invites/accept', { token: inviteToken(req.body) })));

  /** Move in progress per (team, slug): a repeated click uses the same result instead of making a second file. */
  const moving = new Map<string, Promise<{ result?: SyncResult; slug?: string }>>();
  const moveOnce = async (teamId: string, slug: string): Promise<{ result?: SyncResult; slug?: string }> => {
    const doc = opts.docs.get(slug) ?? (await peekDocument(opts.store, slug));
    if (!doc) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    const title = (await opts.store.readName(slug)) ?? slug;
    const detail = await call('GET', `/api/teams/${seg(teamId)}`);
    if (!detail.data) return { result: detail };
    const created = await call('POST', `/api/teams/${seg(teamId)}/files`, { title, doc });
    const file = created.data?.file;
    if (!isFile(file)) return { result: created.data ? { status: 502, data: undefined } : created };
    let roomSlug: string;
    try {
      roomSlug = await mountFile(teamId, teamNameOf(detail.data) ?? 'Team', file);
    } catch (e) {
      // The local file is still intact; remove the team copy so the next attempt does not pile up duplicates.
      await call('DELETE', `/api/teams/${seg(teamId)}/files/${seg(file.id)}`).catch(() => undefined);
      throw e;
    }
    if ((await opts.onShared?.(slug, roomSlug, doc.rev).catch(() => true)) === false) {
      // Edited while uploading: the team copy is stale, remove it and repeat with the latest content.
      if (opts.rooms.has(roomSlug)) opts.rooms.leave(roomSlug);
      await call('DELETE', `/api/teams/${seg(teamId)}/files/${seg(file.id)}`).catch(() => undefined);
      return {};
    }
    return { slug: roomSlug };
  };
  const moveFile = async (teamId: string, slug: string): Promise<{ result?: SyncResult; slug?: string }> => {
    for (let n = 0; n < MOVE_ATTEMPTS; n++) {
      const out = await moveOnce(teamId, slug);
      if (out.result || out.slug) return out;
    }
    throw stillChanging(slug);
  };
  app.post<{ Params: { id: string } }>('/viewer/teams/:id/files', async (req, reply) => {
    const { slug } = parse(MoveBody, req.body);
    if (!SLUG_PATTERN.test(slug)) throw notFound(`document ${slug} does not exist`, 'use a slug from GET /viewer/docs');
    if (opts.rooms.has(slug)) throw new LakarError('CONFLICT', `${slug} is already a shared file`, { hint: 'only local files can be moved to a team' });
    const key = `${req.params.id}\n${slug}`;
    let job = moving.get(key);
    if (!job) {
      job = moveFile(req.params.id, slug).finally(() => moving.delete(key));
      moving.set(key, job);
    }
    const out = await job;
    return out.result ? relay(reply, out.result) : reply.code(200).send({ ok: true, data: { slug: out.slug } });
  });

  app.post<{ Params: { id: string; fileId: string } }>('/viewer/teams/:id/files/:fileId/open', async (req, reply) => {
    const { id, fileId } = req.params;
    const mounted = opts.rooms.teamFile(id, fileId);
    if (mounted) return reply.code(200).send({ ok: true, data: { slug: mounted.slug } });
    // Title and team name come from the server, not from the caller's claim.
    const detail = await call('GET', `/api/teams/${seg(id)}`);
    if (!detail.data) return relay(reply, detail);
    const file = (Array.isArray(detail.data.files) ? detail.data.files : []).filter(isFile).find((f) => f.id === fileId);
    if (!file) throw notFound('team file does not exist', 'reload the team file list');
    return reply.code(200).send({ ok: true, data: { slug: await mountFile(id, teamNameOf(detail.data) ?? 'Team', file) } });
  });

  app.patch<{ Params: { id: string; fileId: string } }>('/viewer/teams/:id/files/:fileId', async (req, reply) => {
    const { id, fileId } = req.params;
    const r = await call('PATCH', `/api/teams/${seg(id)}/files/${seg(fileId)}`, parse(TitleBody, req.body));
    const mounted = opts.rooms.teamFile(id, fileId);
    if (isFile(r.data?.file) && mounted?.team && opts.rooms.setTeamFile(mounted.slug, r.data.file.title, mounted.team.name)) opts.activity?.change({ kind: 'folders', slug: mounted.slug });
    return relay(reply, r);
  });
  app.delete<{ Params: { id: string; fileId: string } }>('/viewer/teams/:id/files/:fileId', async (req, reply) => {
    const { id, fileId } = req.params;
    const r = await call('DELETE', `/api/teams/${seg(id)}/files/${seg(fileId)}`);
    const mounted = r.data ? opts.rooms.teamFile(id, fileId) : undefined;
    if (mounted) opts.rooms.leave(mounted.slug);
    return relay(reply, r);
  });
}
