// fix_check route (spec-check-autofix): `POST /viewer/fix-check` for MCP sessions (the session's active document).
// Flow: full check without per-rule limits (rev N) → fix plan (`planFixes`: safe fixes, first suggestion when
// `suggestions`) → under the document lock: drop stale fixes (document changed since rev N and the target differs), fixes on
// token-bound properties, and fixes rejected by core ops → all remaining fixes applied via `applyOps` as ONE
// transaction (one rev, one history entry = one undo step) → render + recheck the checked boards → commit
// (unless `dryRun`). Render error → not committed (like execute).
import type { FastifyInstance } from 'fastify';
import { capWarnings, findingKey, planFixes, sortFindings, staleFixes, touchedBoards, type PlannedFix, type SkippedFix } from '@lakar/check';
import { applyOps, transact, type DocumentLocks } from '@lakar/core';
import type { RenderPort } from '@lakar/ports';
import { iconRefs } from '@lakar/render';
import {
  G0_RULE_IDS,
  LakarError,
  SESSION_HEADER,
  findBoard,
  resolveDocument,
  summarizeFindings,
  type DocOp,
  type Finding,
  type LakarDocument,
  type ResolvedDocument,
} from '@lakar/schema';
import { z } from 'zod';
import { assertIconRefs } from './custom-icons.js';
import { runCheck, type BoardCheck } from './check.js';
import type { AgentSteps } from './agent-undo.js';
import type { CheckLedger } from './checks.js';
import { notFound } from './errors.js';
import type { HugHeights } from './hug-heights.js';
import { locateNode } from './inspect.js';
import { NO_ACTIVE_DOC_HINT, authorOf, type Sessions } from './sessions.js';
import type { DocStore } from './store.js';
import { ignoredStylesAfter } from './ignored-styles.js';

/** fix_check commit history label. */
export const FIX_CHECK_DESCRIPTION = 'Apply check fixes';

const FixCheckBody = z
  .object({
    boardId: z.string().min(1).optional(),
    codes: z.array(z.enum(G0_RULE_IDS as [string, ...string[]])).optional(),
    suggestions: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .optional();
const FIX_CHECK_HINT = `send {boardId?, codes?: [${G0_RULE_IDS.slice(0, 3).join(', ')}, …], suggestions?: boolean, dryRun?: boolean}`;

export type FixCheckRoutesOptions = {
  docs: Map<string, LakarDocument>;
  store: DocStore;
  docLocks: DocumentLocks;
  sessions: Sessions;
  render: RenderPort<ResolvedDocument>;
  hugs: HugHeights;
  checks: CheckLedger;
  /** Agent write hook (agent undo + visual_diff base). */
  agentSteps: AgentSteps;
  icons: { canonical(lib: string, icon: string): unknown };
  /** Joined `@lakar/sync` rooms: fixes are committed as ops through the room client (no local snapshot/undo). */
  rooms?: { doc(slug: string): LakarDocument | undefined; get(slug: string): { client: { commitOps(ops: unknown[], description?: string): Promise<{ doc: LakarDocument; refs: Record<string, string> }> } } | undefined };
};

/** The property patched by the op still holds a token ref (`{$token}`) in the stored document → the fix would break the token. */
export function tokenBoundKey(stored: LakarDocument, op: DocOp): string | undefined {
  if (op.op !== 'update') return undefined;
  // Composite address (instance contents) = per-instance override; the master is not touched.
  const hit = locateNode(stored, op.id);
  if (!hit) return undefined;
  const node = hit.node as unknown as Record<string, unknown>;
  return Object.keys(op.patch).find((k) => JSON.stringify(node[k] ?? null).includes('"$token"'));
}

/** Findings per board limited like layout_check (3 warnings/infos per rule per board), board order kept. */
function capped(byBoard: ReadonlyMap<string, Finding[]>): { findings: Finding[]; boards: Map<string, Finding[]> } {
  const boards = new Map<string, Finding[]>();
  for (const [id, list] of byBoard) boards.set(id, capWarnings(list));
  return { findings: sortFindings([...boards.values()].flat()), boards };
}

export function registerFixCheckRoutes(app: FastifyInstance, opts: FixCheckRoutesOptions): void {
  const { docs, store, docLocks, sessions, render, hugs, checks, agentSteps, icons, rooms } = opts;

  app.post('/viewer/fix-check', async (req, reply) => {
    const session = sessions.require(req.headers[SESSION_HEADER]);
    const slug = session.activeSlug;
    const room = slug ? rooms?.get(slug) : undefined;
    if (!slug || !(docs.get(slug) ?? rooms?.doc(slug))) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
    const parsed = FixCheckBody.safeParse(req.body ?? undefined);
    if (!parsed.success) {
      throw new LakarError('SCHEMA_INVALID', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), { hint: FIX_CHECK_HINT });
    }
    const body = parsed.data ?? {};
    const dryRun = body.dryRun === true;

    // 1. Full check at rev N (no lock; the document is immutable), without per-rule limits so all fixes are visible.
    const base = (docs.get(slug) ?? rooms?.doc(slug))!;
    const baseResolved = resolveDocument(base);
    let boardIds: string[];
    if (body.boardId !== undefined) {
      if (!findBoard(baseResolved, body.boardId)) {
        throw notFound(`board ${body.boardId} does not exist in document ${slug}`, 'use a board ID from list_boards, or call fix_check without boardId for all boards');
      }
      boardIds = [body.boardId];
    } else boardIds = baseResolved.pages.flatMap((p) => p.children.filter((b) => b.type === 'board').map((b) => b.id));
    for (const id of boardIds) assertIconRefs(icons, baseResolved, iconRefs(findBoard(baseResolved, id)!));
    const before = await runCheck(render, baseResolved, boardIds, hugs.known(baseResolved), { cap: false });
    hugs.record(baseResolved, before.measures);
    const { planned, skipped: conflicts } = planFixes(before.findings, { codes: body.codes, suggestions: body.suggestions === true });

    // 2. Under the lock: filter stale/token/invalid, apply the rest as one transaction, recheck, commit.
    const out = await docLocks.run(slug, async () => {
      const current = docs.get(slug) ?? rooms?.doc(slug);
      if (!current || session.activeSlug !== slug) throw new LakarError('NO_ACTIVE_DOC', 'this session has no active document yet', { hint: NO_ACTIVE_DOC_HINT });
      const currentResolved = current === base ? baseResolved : resolveDocument(current);
      const { fresh, stale } = staleFixes(planned, baseResolved, currentResolved);
      const skipped: SkippedFix[] = [...conflicts, ...stale];
      const usable: PlannedFix[] = [];
      for (const it of fresh) {
        const key = it.ops.map((op) => tokenBoundKey(current, op)).find((k) => k !== undefined);
        if (key !== undefined) skipped.push({ ...it, reason: 'token', detail: `${key} is bound to a token; change the token or the binding instead` });
        else usable.push(it);
      }
      // Sequential validation on an in-memory copy: fixes rejected by core ops are skipped, the rest will pass together.
      const applied: PlannedFix[] = [];
      let acc = current;
      for (const it of usable) {
        try {
          acc = (await transact(acc, { sessionId: session.id, description: FIX_CHECK_DESCRIPTION }, (tx) => applyOps(tx, it.ops))).doc;
          applied.push(it);
        } catch (e) {
          if (!(e instanceof LakarError)) throw e;
          skipped.push({ ...it, reason: 'invalid', detail: `${e.code}: ${e.message}` });
        }
      }
      if (!applied.length) {
        const shown = capped(before.byBoard);
        return { rev: current.rev, applied, skipped, boards: boardSummaries(before.boards, shown.boards), remaining: shown.findings, newFindings: [] as Finding[] };
      }
      const flatOps = applied.flatMap((it) => it.ops);
      const committed = await transact(current, { sessionId: session.id, description: FIX_CHECK_DESCRIPTION }, (tx) => applyOps(tx, flatOps));
      // Room: the same ops are committed to the sequencer; same content as the deterministic preview, rev from the broadcast.
      const roomOutcome = room && !dryRun ? await room.client.commitOps(flatOps, FIX_CHECK_DESCRIPTION) : undefined;
      const committedDoc = roomOutcome?.doc ?? committed.doc;
      const ignoredStyles = ignoredStylesAfter(committedDoc, committed.updates, committed.value.refs, roomOutcome?.refs);
      const after = resolveDocument(committedDoc);
      // Review 33-4: the lock is held during render, so only boards changed since the check (this fix or another write)
      // are rendered again; other boards use the first check results. A fix on the board itself (position/size, LC-12) changes
      // collisions of other boards → all boards are rechecked. Missing boards (guarded) are skipped.
      const live = boardIds.filter((id) => findBoard(after, id));
      const changed = new Set(touchedBoards(baseResolved, after));
      const boardLevel = applied.some((it) => it.ops.some((op) => 'id' in op && findBoard(after, op.id) !== undefined));
      const recheck = boardLevel ? live : live.filter((id) => changed.has(id));
      const ran = recheck.length ? await runCheck(render, after, recheck, hugs.known(currentResolved)) : undefined;
      const shownBefore = capped(before.byBoard);
      const reusedSummaries = boardSummaries(before.boards, shownBefore.boards);
      const boards = live.map((id) => ran?.boards.find((b) => b.id === id) ?? reusedSummaries.find((b) => b.id === id)!);
      const findings = sortFindings(live.flatMap((id) => ran?.byBoard.get(id) ?? shownBefore.boards.get(id) ?? []));
      const old = new Set(before.findings.map(findingKey));
      const remaining = findings.filter((f) => old.has(findingKey(f)));
      const newFindings = findings.filter((f) => !old.has(findingKey(f)));
      if (!dryRun) {
        if (room) {
          if (ran) {
            checks.record(committedDoc.id, current.rev, committedDoc.rev, ran.boards);
            hugs.record(after, ran.measures, current.rev);
          }
        } else {
          await store.commit(slug, committedDoc, { ...committed.entry!, ...authorOf(session) });
          docs.set(slug, committedDoc);
          if (ran) {
            checks.record(committedDoc.id, current.rev, committedDoc.rev, ran.boards);
            hugs.record(after, ran.measures, current.rev);
          }
          // Single agent write hook (spec-agent-visual-diff X1): fix_check = one agent undo step, and the base of
          // visual_diff {} = rev before fix_check.
          agentSteps.onAgentWrite(session, committedDoc.id, current.rev, committedDoc.rev, committed.inverse, FIX_CHECK_DESCRIPTION);
        }
      }
      return { rev: dryRun ? current.rev : committedDoc.rev, applied, skipped, boards, remaining, newFindings, ...(ignoredStyles.length ? { ignoredStyles } : {}) };
    });

    const all = [...out.remaining, ...out.newFindings];
    return reply.code(200).send({
      ok: true,
      data: {
        docId: base.id,
        slug,
        rev: out.rev,
        dryRun,
        boards: out.boards,
        summary: summarizeFindings(all),
        applied: out.applied,
        skipped: out.skipped,
        remaining: out.remaining,
        newFindings: out.newFindings,
        ...(out.ignoredStyles ? { ignoredStyles: out.ignoredStyles } : {}),
      },
    });
  });
}

/** Board summary from the displayed findings (limited). */
function boardSummaries(boards: readonly BoardCheck[], shown: ReadonlyMap<string, Finding[]>): BoardCheck[] {
  return boards.map((b) => ({ ...b, summary: summarizeFindings(shown.get(b.id) ?? []) }));
}
