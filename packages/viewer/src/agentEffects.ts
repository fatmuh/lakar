// Canvas effects while an agent works (spec-canvas-agent-effects, design section 04 "Agents at work"). Pure, no DOM:
// color per agent session, choice and schedule of staggered reveal units, fade queue per board/rev, Follow camera to new sections,
// exiting cursors, and "Generating" boards. The DOM part (Web Animations) is in agentFx.ts.
import { harnessColor, type SessionView } from './activity.js';

/**
 * Agent color palette (CSS classes of the same name, app.css). `lakar` = Lakar accent: color of the first agent whatever its harness
 * (spec-agent-scan-build). `codex` = Codex identity color (History, comments) and reserve.
 */
export const AGENT_COLORS = ['lakar', 'violet', 'emerald', 'pink', 'codex'] as const;
export type AgentColor = (typeof AGENT_COLORS)[number];
const EXTRA: readonly AgentColor[] = ['violet', 'emerald', 'pink'];

/** Small stable string hash (32-bit FNV-1a). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Identity color of a harness (comment author; Live session colors use `assignAgentColors`): Codex → `codex`;
 * Claude, an MCP client without a harness name, or no identity → `lakar`; other harnesses → one of the extra colors from a hash of the name (stable across sessions).
 */
export function preferredColor(who: string | undefined): AgentColor {
  if (harnessColor(who) === 'codex') return 'codex';
  const w = who?.toLowerCase() ?? '';
  if (!w || w.includes('claude') || w === 'lakar-mcp') return 'lakar';
  return EXTRA[hash(w) % EXTRA.length]!;
}

export type ColorSession = { id: string; createdAt: string };

/**
 * Color per session: ordered by `createdAt` (then id), each session takes the next free color in `AGENT_COLORS`. A single
 * agent is always `lakar`; palette used up → `lakar` (duplicates allowed).
 */
export function assignAgentColors(sessions: readonly ColorSession[]): Map<string, AgentColor> {
  const sorted = [...sessions].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Map(sorted.map((s, i) => [s.id, AGENT_COLORS[i] ?? 'lakar']));
}

/**
 * Live session colors of a document (`views` from `sessionsForSlug`): one source for the canvas cursor, Layers, the Activity
 * panel and the Live badge, so the second session is violet everywhere. Idle sessions take no share.
 */
export function liveSessionColors(views: readonly SessionView[]): Map<string, AgentColor> {
  return assignAgentColors(views.filter((v) => v.live).map((v) => ({ id: v.session.id, createdAt: v.session.createdAt })));
}

/** A session's color: the Live session color if any, otherwise `lakar` (idle/ended session). */
export function sessionColor(colors: ReadonlyMap<string, AgentColor>, session: { id: string }): AgentColor {
  return colors.get(session.id) ?? 'lakar';
}

/** CSS value of an agent color (tokens.css token) for inline styles that cross the shadow root. */
export const agentVar = (color: AgentColor): string => (color === 'codex' ? 'var(--codex)' : `var(--agent-${color})`);

/** Age of a fade queue entry: past this a newly mounted board no longer plays the effect. */
export const FADE_TTL_MS = 10_000;
/** Clock tolerance: an execute finishing shortly before the canvas opened still counts as "already there" (no effect). */
export const FADE_SINCE_SLACK_MS = 1_000;

/**
 * Ids that have no ancestor in the `ids` set (children of new nodes follow their parent, not animated on their own).
 * `parentOf` returns the parent id (undefined at the root). Original order kept, at most `max`.
 */
export function topmost(ids: readonly string[], parentOf: (id: string) => string | undefined, max = Number.POSITIVE_INFINITY): string[] {
  const set = new Set(ids);
  const out: string[] = [];
  for (const id of ids) {
    let p = parentOf(id);
    let nested = false;
    // The step limit guards against cycles (there should be none in the document tree).
    for (let guard = 0; p !== undefined && guard < 256; guard++) {
      if (set.has(p)) {
        nested = true;
        break;
      }
      p = parentOf(p);
    }
    if (!nested && !out.includes(id)) out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

// ---- Staggered reveal (spec-progressive-live-build) ----
// New nodes of one execute no longer appear as one block: new roots (`topmost`) are split into "blocks" (rows,
// cards, titles, images) in document order, then the blocks enter one by one from top to bottom. Split containers
// (new board, page wrapper, sections) become "shells": only a short opacity fade, so a section background does not jump in
// before its content.

/** Max units animated per reveal (not thousands of leaves). */
export const REVEAL_MAX_UNITS = 32;
/** Max split depth from a new root: board → page → section → row/grid → card. */
export const REVEAL_MAX_DEPTH = 4;
/** A node with ≤ this many descendants stays one unit (button, badge, icon + text). */
export const REVEAL_ATOM = 3;
/** Duration of one unit, max delay between units, and total reveal limit (ms). Research: g-build 650ms, Paper 300ms. */
export const REVEAL_MS = 600;
export const REVEAL_STEP_MS = 60;
export const REVEAL_TOTAL_MAX_MS = 1500;
/** Shell fade duration (opacity only). */
export const REVEAL_SHELL_MS = 240;

/** Result of picking units: units in document order, and shells with the index of the first unit inside them. */
export type RevealPick<T> = { units: T[]; shells: { node: T; first: number }[] };

/**
 * Split new roots into reveal units. Start from `roots` (document order); while the budget allows, the largest unit
 * (descendant count `size`) that can still be split (depth < `maxDepth`, has children, larger than an atom, and
 * the result is ≤ `max` units) is replaced by its children in place, so document order is kept. Split nodes
 * become shells. Pure: `kids` and `size` are provided by the caller (DOM in agentFx.ts, plain objects in tests).
 */
export function revealUnits<T>(
  roots: readonly T[],
  kids: (t: T) => readonly T[],
  size: (t: T) => number,
  opts: { max?: number; maxDepth?: number; atom?: number } = {},
): RevealPick<T> {
  const max = opts.max ?? REVEAL_MAX_UNITS;
  const maxDepth = opts.maxDepth ?? REVEAL_MAX_DEPTH;
  const atom = opts.atom ?? REVEAL_ATOM;
  type Item = { node: T; depth: number; shells: number[] };
  // Roots exceed the budget: only the first `max` roots are animated; the rest show at once.
  let items: Item[] = roots.slice(0, max).map((node) => ({ node, depth: 0, shells: [] }));
  const shells: { node: T; first: number }[] = [];
  for (;;) {
    let best = -1;
    let bestSize = -1;
    items.forEach((it, i) => {
      if (it.depth >= maxDepth) return;
      const s = size(it.node);
      if (s <= atom || s <= bestSize) return;
      const k = kids(it.node).length;
      if (k === 0 || items.length - 1 + k > max) return;
      best = i;
      bestSize = s;
    });
    if (best < 0) break;
    const it = items[best]!;
    const shell = shells.push({ node: it.node, first: Number.POSITIVE_INFINITY }) - 1;
    const children = kids(it.node).map((node) => ({ node, depth: it.depth + 1, shells: [...it.shells, shell] }));
    items = [...items.slice(0, best), ...children, ...items.slice(best + 1)];
  }
  items.forEach((it, i) => {
    for (const s of it.shells) shells[s]!.first = Math.min(shells[s]!.first, i);
  });
  return { units: items.map((it) => it.node), shells: shells.map((s) => ({ node: s.node, first: Number.isFinite(s.first) ? s.first : 0 })) };
}

/**
 * Schedule for revealing `n` units: delay between units `REVEAL_STEP_MS`, compressed so the last unit finishes ≤
 * `REVEAL_TOTAL_MAX_MS` (a large execute does not make the user wait).
 */
export function revealSchedule(n: number): { step: number; duration: number; total: number } {
  const duration = REVEAL_MS;
  const step = n <= 1 ? 0 : Math.min(REVEAL_STEP_MS, (REVEAL_TOTAL_MAX_MS - duration) / (n - 1));
  return { step, duration, total: n <= 0 ? 0 : (n - 1) * step + duration };
}

// ---- Scan and Build (spec-agent-scan-build) ----

/** Minimum reveal area (board px) for a build line to be drawn; smaller → reveal only. */
export const BUILD_MIN_HEIGHT = 48;
/** Time for the build line to go down an area `height` board px tall; plus one unit it stays ≤ `REVEAL_TOTAL_MAX_MS`. */
export const buildSweepMs = (height: number): number => Math.round(Math.min(REVEAL_TOTAL_MAX_MS - REVEAL_MS, 300 + height * 0.6));
/** One scan cycle (sweep + pause) for a board/node `height` board px tall: tall ones do not sweep too fast. */
export const scanMs = (height: number): number => Math.round(Math.min(4200, 1600 + height * 0.8));

type Box = readonly [number, number, number, number];
/** Unit delay (ms) = when the build line passes its vertical middle. */
export const buildDelay = (unit: Box, region: Box, sweep: number): number =>
  region[3] <= 0 ? 0 : Math.round(Math.min(1, Math.max(0, (unit[1] + unit[3] / 2 - region[1]) / region[3])) * sweep);

/** Union of boxes (undefined when empty). */
export function unionBox(boxes: readonly Box[]): [number, number, number, number] | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((b) => b[0]));
  const y = Math.min(...boxes.map((b) => b[1]));
  return [x, y, Math.max(...boxes.map((b) => b[0] + b[2])) - x, Math.max(...boxes.map((b) => b[1] + b[3])) - y];
}

/** Drop highlights that are inside another new node on the same board; `keep` (node tagged Added) always shows. */
export function outerChanges<C extends { id: string; boardId: string; rect: Box; created: boolean }>(changed: readonly C[], keep?: string): C[] {
  const inside = (a: Box, b: Box) => a[0] >= b[0] && a[1] >= b[1] && a[0] + a[2] <= b[0] + b[2] && a[1] + a[3] <= b[1] + b[3];
  return changed.filter((c, i) => c.id === keep || !changed.some((o, j) => j !== i && o.created && o.boardId === c.boardId && inside(c.rect, o.rect) && (j < i || !inside(o.rect, c.rect))));
}

// ---- Follow agent to new sections (spec-progressive-live-build) ----

/** Document area (page coordinates). */
export type Region = { x: number; y: number; width: number; height: number };
type Cam = { x: number; y: number; z: number };
const FOLLOW_PAD = 56;
/** Space on top for the board label. */
const FOLLOW_LABEL = 24;

/** Is the area fully visible in a `w × h` viewport with camera `c`? */
export function regionVisible(r: Region, c: Cam, w: number, h: number): boolean {
  const left = c.x + r.x * c.z;
  const top = c.y + r.y * c.z;
  return left >= 0 && top >= 18 && left + r.width * c.z <= w && top + r.height * c.z <= h;
}

/**
 * Follow camera for a new section: the current zoom is kept unless the area width does not fit (no zoom-out
 * for height). An area that fits the viewport height → centred; taller → its top edge under the board label, so
 * the start of the new section shows.
 */
export function followCamera(r: Region, c: Cam, w: number, h: number, zoom: { min: number; max: number }): Cam {
  const z = Math.min(zoom.max, Math.max(zoom.min, Math.min(c.z, (w - FOLLOW_PAD * 2) / Math.max(1, r.width))));
  const x = w / 2 - (r.x + r.width / 2) * z;
  const fits = r.height * z <= h - FOLLOW_PAD * 2 - FOLLOW_LABEL;
  const y = fits ? h / 2 - (r.y + r.height / 2) * z + FOLLOW_LABEL / 2 : FOLLOW_PAD + FOLLOW_LABEL - r.y * z;
  return { x, y, z };
}

// ---- Paced Follow for many small executes (spec-skeleton-live-build) ----

/** Minimum interval between Follow camera pans; targets arriving sooner are merged (the newest is used). */
export const FOLLOW_SETTLE_MS = 1200;
/** Share of the viewport height that shows enough of a tall block (a small block must be fully visible). */
const FOLLOW_VISIBLE_H = 0.4;
/** Share of the viewport width enough for a wide area (a section as wide as the board). */
const FOLLOW_VISIBLE_W = 0.8;

/**
 * The area is visible enough that Follow need not move the camera: the visible part (below the board label)
 * ≥ min(area height, 40% viewport) and ≥ min(area width, 80% viewport). A small block in a section already
 * visible → stay; a block cut by an edge or off screen → pan.
 */
export function regionInView(r: Region, c: Cam, w: number, h: number): boolean {
  const left = c.x + r.x * c.z;
  const top = c.y + r.y * c.z;
  const rw = r.width * c.z;
  const rh = r.height * c.z;
  const visW = Math.min(left + rw, w) - Math.max(left, 0);
  const visH = Math.min(top + rh, h) - Math.max(top, 18);
  return visW >= Math.min(rw, w * FOLLOW_VISIBLE_W) - 1 && visH >= Math.min(rh, (h - 18) * FOLLOW_VISIBLE_H) - 1;
}

/** The board (or area) intersects the viewport at all. */
export function regionTouchesView(r: Region, c: Cam, w: number, h: number): boolean {
  const left = c.x + r.x * c.z;
  const top = c.y + r.y * c.z;
  return left < w && top < h && left + r.width * c.z > 0 && top + r.height * c.z > 0;
}

/** Remaining wait before the next Follow pan may start (0 = now). */
export const followWait = (lastPanAt: number | undefined, now: number): number => (lastPanAt === undefined ? 0 : Math.max(0, lastPanAt + FOLLOW_SETTLE_MS - now));

/** Fade plan from one agent execute: key (callId), resulting rev, finish time, and ids of created nodes. */
export type FadePlan = { key: string; rev: number; endMs: number; ids: readonly string[] };

type FadeEntry = FadePlan & { at: number; boards: Set<string> };

/**
 * Fade queue per canvas. `offer` records plans whose execute finished after the canvas opened (`since`), once
 * per key. `take(board, mountRev)` returns ids from plans whose rev is loaded on that board and not yet
 * played for that board; the DOM picks the ids that really are on the board.
 */
export class FadeQueue {
  readonly #since: number;
  readonly #ttl: number;
  readonly #entries = new Map<string, FadeEntry>();
  readonly #seen = new Set<string>();
  constructor(since: number, ttl = FADE_TTL_MS) {
    this.#since = since;
    this.#ttl = ttl;
  }
  /** Record a plan; false when old (before the canvas opened), empty, or its key was already seen. */
  offer(plan: FadePlan, now: number): boolean {
    if (this.#seen.has(plan.key)) return false;
    this.#seen.add(plan.key);
    if (!plan.ids.length || plan.endMs < this.#since - FADE_SINCE_SLACK_MS || now - plan.endMs > this.#ttl) return false;
    this.#entries.set(plan.key, { ...plan, at: now, boards: new Set() });
    return true;
  }
  /**
   * Ids to fade in on board `boardId` just mounted from document rev `mountRev`, one group per
   * execute (Canvas merges them into one reveal per mount).
   */
  take(boardId: string, mountRev: number, now: number): string[][] {
    const out: string[][] = [];
    for (const [key, e] of this.#entries) {
      if (now - e.at > this.#ttl) {
        this.#entries.delete(key);
        continue;
      }
      if (mountRev < e.rev || e.boards.has(boardId)) continue;
      e.boards.add(boardId);
      out.push([...e.ids]);
    }
    return out;
  }
  /** Mark plans as already present without playing them (`hello` snapshot after a reconnect). */
  prime(plans: readonly FadePlan[]): void {
    for (const p of plans) this.#seen.add(p.key);
  }
  get size(): number {
    return this.#entries.size;
  }
}

/** An item shown, `goneAt` = when it disappeared from the current list (playing its exit animation). */
export type Shown<T> = { key: string; value: T; goneAt?: number };

/**
 * Display list where just-removed items stay for `exitMs` (cursor exit animation). Current items first
 * (`current` order), then exiting items; an item that returns before it is gone becomes active again.
 */
export function withExiting<T>(prev: readonly Shown<T>[], current: readonly T[], keyOf: (t: T) => string, now: number, exitMs: number): Shown<T>[] {
  const out: Shown<T>[] = current.map((value) => ({ key: keyOf(value), value }));
  const live = new Set(out.map((s) => s.key));
  for (const p of prev) {
    if (live.has(p.key)) continue;
    const goneAt = p.goneAt ?? now;
    if (now - goneAt < exitMs) out.push({ key: p.key, value: p.value, goneAt });
  }
  return out;
}

/**
 * Boards being worked on → the first presence pointing at them: working (a call is running), then building (a
 * `[WIP] ` board between executes, spec-progressive-live-build). Working wins when two sessions point at the same board.
 */
export function generatingBoards<P extends { working: boolean; building?: boolean | undefined; boardId: string }>(presence: readonly P[]): Map<string, P> {
  const out = new Map<string, P>();
  for (const p of presence) if (p.working && !out.has(p.boardId)) out.set(p.boardId, p);
  for (const p of presence) if (p.building && !out.has(p.boardId)) out.set(p.boardId, p);
  return out;
}

/** Label text of a board being worked on ("✦ Generating · name" design). */
export const generatingText = (boardName: string): string => `✦ Generating · ${boardName}`;
