// Token resolution (AD-11, AD-16): the token stage of the `resolveDocument` pipeline (resolve.ts, AD-10); consumers outside schema
// call `resolveDocument`, not these functions (except codegen later, which uses this stage separately).
// The slot kind ↔ token type table (AD-11) is also here, the only source for type validation and type inference.
import { z } from 'zod';
import { hasInstances } from './component-issues.js';
import { LakarError } from './errors.js';
import {
  ExpandedLakarDocument,
  LakarDocument,
  TokenModes,
  Tokens,
  tokenModeIssues,
  zodToLakarError,
  type BoardNode,
  type EllipseNode,
  type ExpandedBoardNode,
  type ExpandedChildNode,
  type ExpandedDocument,
  type ExpandedFrameNode,
  type Fill,
  type IconNode,
  type LakarDocument as Doc,
  type PathNode,
  type RectNode,
  type Shadow,
  type Stroke,
  type TextNode,
  type TokenRef,
  type TokenType,
} from './nodes.js';

/** Recursive mapped type: removes the `TokenRef` branch from every `tok()` slot. */
export type Resolved<T> = T extends TokenRef ? never : T extends object ? { [K in keyof T]: Resolved<T[K]> } : T;

/** Resolved document (result of `resolveDocument`): instances expanded (AD-12) and token refs replaced by values. */
export type ResolvedDocument = Resolved<ExpandedDocument>;
export type ResolvedBoardNode = Resolved<ExpandedBoardNode>;
export type ResolvedChildNode = Resolved<ExpandedChildNode>;
export type ResolvedFrameNode = Resolved<ExpandedFrameNode>;
export type ResolvedTextNode = Resolved<TextNode>;
export type ResolvedRectNode = Resolved<RectNode>;
export type ResolvedEllipseNode = Resolved<EllipseNode>;
export type ResolvedPathNode = Resolved<PathNode>;
export type ResolvedIconNode = Resolved<IconNode>;
export type ResolvedFill = Resolved<Fill>;
export type ResolvedStroke = Resolved<Stroke>;
export type ResolvedShadow = Resolved<Shadow>;

export type TokenRefLocation = { path: (string | number)[]; token: string };

const isTokenRef = (v: unknown): v is TokenRef =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as { $token?: unknown }).$token === 'string';

/** All `{$token}` references inside a JSON value, with their paths (in order of appearance). */
export function findTokenRefs(value: unknown): TokenRefLocation[] {
  const out: TokenRefLocation[] = [];
  const walk = (v: unknown, path: (string | number)[]) => {
    if (isTokenRef(v)) {
      out.push({ path, token: v.$token });
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => walk(x, [...path, i]));
    } else if (typeof v === 'object' && v !== null) {
      for (const [k, x] of Object.entries(v)) walk(x, [...path, k]);
    }
  };
  walk(value, []);
  return out;
}

function distance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(up + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/** Up to 3 closest token names (used for TOKEN_UNKNOWN suggestions). */
export function suggestTokens(name: string, known: Iterable<string>, limit = 3): string[] {
  return [...known]
    .map((k) => ({ k, d: distance(name, k) }))
    .sort((a, b) => a.d - b.d || a.k.localeCompare(b.k))
    .slice(0, limit)
    .map((x) => x.k);
}

/** Throws TOKEN_UNKNOWN when a reference points at an undefined token (all names are reported). */
export function assertTokensKnown(doc: Doc): void {
  const tokens = doc.tokens ?? {};
  const unknown = [...new Set(findTokenRefs(doc.pages).map((r) => r.token).filter((t) => !Object.hasOwn(tokens, t)))];
  if (unknown.length === 0) return;
  const known = Object.keys(tokens);
  const parts = unknown.map((t) => {
    const s = suggestTokens(t, known);
    return s.length ? `${t} (mungkin: ${s.join(', ')})` : t;
  });
  throw new LakarError('TOKEN_UNKNOWN', `unknown token: ${parts.join('; ')}`, {
    hint: known.length
      ? 'use a token name from document.tokens, or write the value directly'
      : 'the document has no tokens yet; write the value directly (e.g. "#1A1A1A", 16) or define tokens first',
  });
}

// ---------------------------------------------------------------------------
// Tabel jenis-slot ↔ tipe-token (AD-11)
// ---------------------------------------------------------------------------

/**
 * One `tok()` slot: slot name (for messages), accepted token types, and the primary type (used by type
 * inference in the v2 → v3 migration and when flat `setTokens` creates a new token).
 */
export type TokenSlot = { slot: string; accepts: readonly TokenType[]; primary: TokenType };

/** Length group: tokens of these types may be used in any length slot. */
export const LENGTH_TOKEN_TYPES = ['radius', 'spacing', 'container', 'breakpoint'] as const satisfies readonly TokenType[];

const COLOR_ACCEPTS = ['color'] as const satisfies readonly TokenType[];
const slot = (name: string, accepts: readonly TokenType[], primary: TokenType = accepts[0]!): TokenSlot => ({ slot: name, accepts, primary });
const colorSlot = (name: string) => slot(name, COLOR_ACCEPTS);
const lengthSlot = (name: string, primary: TokenType = 'spacing') => slot(name, LENGTH_TOKEN_TYPES, primary);

const LENGTH_KEYS = new Set(['gap', 'columnGap', 'rowGap', 'padding', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight']);

/**
 * Slot of a token ref: `nodeType` = type of the owner node, `propPath` = path of the ref inside the node
 * (e.g. `['fills', 0, 'stops', 1, 'color']`, `['padding', 2]`, `['size']`). Undefined when the path is not a token slot.
 */
export function tokenSlot(nodeType: string, propPath: readonly (string | number)[]): TokenSlot | undefined {
  const [key, ...rest] = propPath;
  if (typeof key !== 'string') return undefined;
  switch (key) {
    case 'fills':
      if (rest.at(-1) === 'color') return colorSlot(rest[1] === 'stops' ? 'fills.stops.color' : 'fills.color');
      if (rest[1] === 'colors') return colorSlot('fills.colors');
      return undefined;
    case 'shadows':
      return rest.at(-1) === 'color' ? colorSlot('shadows.color') : undefined;
    case 'stroke':
      if (rest[0] === 'color') return colorSlot('stroke.color');
      if (rest[0] === 'width') return lengthSlot('stroke.width');
      return undefined;
    case 'color':
      return colorSlot('color');
    // runs[i].style.<prop> (v15): slot = the slot of the same property at text node level.
    case 'runs':
      return rest[1] === 'style' && rest.length === 3 ? tokenSlot(nodeType, [rest[2]!]) : undefined;
    case 'radius':
      return lengthSlot('radius', 'radius');
    case 'size':
      return nodeType === 'text' ? slot('size', ['fontSize']) : lengthSlot('size');
    case 'family':
      return slot('family', ['fontFamily']);
    case 'weight':
      return slot('weight', ['fontWeight']);
    case 'lineHeight':
      return slot('lineHeight', ['lineHeight']);
    case 'letterSpacing':
      return slot('letterSpacing', ['letterSpacing']);
    default:
      return LENGTH_KEYS.has(key) ? lengthSlot(key) : undefined;
  }
}

/**
 * One token ref use in the page tree. `path` from the document root (`['pages', 0, 'children', 1, ...]`),
 * `page`/`board` = owner board indexes (theme mode), `slot` from `tokenSlot` (undefined = not a token slot).
 */
export type TokenUse = TokenRefLocation & { nodeType: string; propPath: (string | number)[]; slot: TokenSlot | undefined; page: number; board: number };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** All token refs in `pages` with their owner nodes and slots (document order). Tolerant of raw input. */
export function findTokenUses(pages: unknown): TokenUse[] {
  const out: TokenUse[] = [];
  const visit = (node: unknown, path: (string | number)[], page: number, board: number) => {
    if (!isObj(node)) return;
    const nodeType = typeof node.type === 'string' ? node.type : '';
    for (const [k, v] of Object.entries(node)) {
      if (k === 'children') continue;
      for (const ref of findTokenRefs(v)) {
        const propPath = [k, ...ref.path];
        out.push({ path: [...path, ...propPath], token: ref.token, nodeType, propPath, slot: tokenSlot(nodeType, propPath), page, board });
      }
    }
    if (Array.isArray(node.children)) node.children.forEach((c, i) => visit(c, [...path, 'children', i], page, board));
  };
  if (Array.isArray(pages)) {
    pages.forEach((p, pi) => {
      if (isObj(p) && Array.isArray(p.children)) p.children.forEach((b, bi) => visit(b, ['pages', pi, 'children', bi], pi, bi));
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Resolusi
// ---------------------------------------------------------------------------

/**
 * Effective mode of a board (AD-11): `forced` (mode forced by the resolve option) ?? `board.themeMode` ??
 * the first `tokenModes` element. Exactly the mode selection in `resolveTokens`, exported for
 * read-only introspection (spec-perceptual-parity) so consumers do not copy the logic.
 */
export function tokenModeOf(board: { themeMode?: string | undefined } | undefined, tokenModes: readonly string[] | undefined, forced?: string): string | undefined {
  return forced ?? board?.themeMode ?? tokenModes?.[0];
}

/**
 * Value of token `def` in `mode`: `modes[mode]` when present, otherwise the base `value` (AD-11 fallback).
 * Exactly the ref replacement in `resolveTokens`; used for read-only token provenance.
 */
export function tokenValueAt(def: { value: unknown; modes?: Readonly<Record<string, unknown>> | undefined }, mode: string | undefined): unknown {
  return mode !== undefined && def.modes && Object.hasOwn(def.modes, mode) ? def.modes[mode] : def.value;
}

export type ResolveTokensOptions = {
  /** Forces one mode for all boards (must be in `tokenModes`). Default: the board `themeMode`, then the first mode. */
  mode?: string;
};

const TokenHead = z.object({ tokens: Tokens.optional(), tokenModes: TokenModes.optional() });
const MODE_HINT = 'register modes with setTokenModes(["light","dark"]), then use those names in token.modes and board.themeMode';

/**
 * Replaces every `{$token}` with its value for the board's effective mode (`opts.mode` ?? `board.themeMode` ??
 * `tokenModes[0]`; value = `modes[mode]` ?? `value`), then parses again with the same schema. Before that, token types
 * are checked against the slot table (a `color` token in `padding` → SCHEMA_INVALID). Input not mutated.
 */
export function resolveTokens(doc: ExpandedDocument, opts?: ResolveTokensOptions): ResolvedDocument;
/** Stored document that still has instances (codegen): instances stay intact, only token refs are replaced. */
export function resolveTokens(doc: Doc, opts?: ResolveTokensOptions): Resolved<Doc>;
export function resolveTokens(doc: Doc, opts: ResolveTokensOptions = {}): ResolvedDocument | Resolved<Doc> {
  assertTokensKnown(doc);
  const head = TokenHead.safeParse({ tokens: doc.tokens, tokenModes: doc.tokenModes });
  if (!head.success) throw zodToLakarError(head.error, 'invalid token');
  const tokens = doc.tokens ?? {};
  const modes = doc.tokenModes;
  if (opts.mode !== undefined && !(modes ?? []).includes(opts.mode)) {
    throw new LakarError(
      'SCHEMA_INVALID',
      `resolveTokens: mode ${JSON.stringify(opts.mode)} ${modes ? `is not in tokenModes [${modes.join(', ')}]` : 'unknown (the document has no tokenModes)'}`,
      { hint: MODE_HINT },
    );
  }
  const modeIssues = tokenModeIssues(doc);
  if (modeIssues.length) {
    throw new LakarError('SCHEMA_INVALID', `invalid mode: ${modeIssues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, { hint: MODE_HINT });
  }
  const wrong = findTokenUses(doc.pages).filter((u) => u.slot && !u.slot.accepts.includes(tokens[u.token]!.type));
  if (wrong.length) {
    const parts = wrong.map((u) => `${u.path.join('.')}: token ${u.token} has type ${tokens[u.token]!.type}, slot ${u.slot!.slot} only accepts ${u.slot!.accepts.join('|')}`);
    throw new LakarError('SCHEMA_INVALID', `wrong token type: ${parts.join('; ')}`, {
      hint: 'use a token whose type the slot accepts (colors → color, radius/gap/padding/size → radius|spacing|container|breakpoint, text → fontSize/fontFamily/fontWeight/lineHeight/letterSpacing), or write the value directly',
    });
  }
  const valueOf = (name: string, mode: string | undefined): unknown => tokenValueAt(tokens[name]!, mode);
  const replace = (v: unknown, mode: string | undefined): unknown => {
    if (isTokenRef(v)) return valueOf(v.$token, mode);
    if (Array.isArray(v)) return v.map((x) => replace(x, mode));
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, replace(x, mode)]));
    return v;
  };
  const modeOf = (b: BoardNode | undefined) => tokenModeOf(b, modes, opts.mode);
  const pages = doc.pages.map((p) => ({ ...p, children: p.children.map((b) => replace(b, modeOf(b.type === 'board' ? b : undefined))) }));
  const resolved = { ...doc, pages };
  // Expanded document (ids may be composite addresses, no instances) or stored document with instances.
  const r = (hasInstances(doc) ? LakarDocument : ExpandedLakarDocument).safeParse(resolved);
  if (!r.success) {
    const refs = findTokenRefs(doc);
    const culprits = r.error.issues.flatMap((i) => {
      const under = (p: (string | number)[]) => i.path.every((seg, k) => String(p[k]) === String(seg));
      // Effective value: the mode of the board that owns the ref (path `pages.<p>.children.<b>...`) or the forced mode.
      const board = (path: (string | number)[]) => {
        const b = doc.pages[Number(path[1])]?.children[Number(path[3])];
        return b?.type === 'board' ? b : undefined;
      };
      return refs
        .filter((ref) => under(ref.path))
        .map((ref) => `${ref.path.join('.')} ← ${ref.token}=${JSON.stringify(valueOf(ref.token, modeOf(board(ref.path))))}`);
    });
    const e = zodToLakarError(r.error, 'wrong token type');
    throw new LakarError('SCHEMA_INVALID', culprits.length ? `${e.message} [${[...new Set(culprits)].join('; ')}]` : e.message, {
      hint: 'the token value does not fit the slot that uses it; use a token of a fitting type (hex color, px number)',
    });
  }
  return r.data as ResolvedDocument;
}
