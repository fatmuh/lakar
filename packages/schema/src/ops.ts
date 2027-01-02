// JSON op shapes of the viewer ops route (AD-7) and inverse ops (AD-8). Types + limits only; node/patch/token content is validated
// by `Transaction` in @lakar/core, the same as the `execute` API. No IO.

/** Limit of ops per `POST /viewer/docs/:slug/ops` request. */
export const OPS_MAX = 1000;

/** Scope of an override reset (spec-override-engine phase 1). */
export const RESET_OVERRIDE_SCOPES = Object.freeze(['self', 'subtree', 'owner'] as const);
export type ResetOverrideScope = (typeof RESET_OVERRIDE_SCOPES)[number];

/** Pattern of local ref names (`ref` on add/duplicate, used by later ops as `"@<ref>"`). */
export const OP_REF_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

type Props = Record<string, unknown>;

/**
 * One document op. `id`/`parentId` = 8 character ID, or `"@<ref>"` for a node made by an earlier op in the
 * same request. `parentId: null` = first page (add/insert) or the board's own page (move).
 * `insert` inserts a whole stored node (with `id` and `children`) keeping its original IDs; used as the inverse of `remove`.
 * Components (AD-12): `id` on `update`/`resetOverride` may be a composite address `<instanceId>/<masterNodeId>…` (it becomes an
 * override of the outermost instance); `parentId` `<instanceId>/<slotFrameId>` on `add`/`move`/`insert` = instance slot content.
 * `"@<ref>/…"` = composite address inside a node made by an earlier op.
 */
export type DocOp =
  | { op: 'add'; parentId: string | null; node: Props; ref?: string }
  | { op: 'update'; id: string; patch: Props }
  | { op: 'replace'; id: string; node: Props }
  | { op: 'move'; id: string; parentId: string | null; index?: number }
  | { op: 'duplicate'; id: string; patch?: Props; ref?: string }
  | { op: 'remove'; id: string }
  | { op: 'insert'; parentId: string | null; node: Props; index?: number }
  | { op: 'setTokens'; tokens: Record<string, unknown> }
  | { op: 'setTokenModes'; modes: string[] | null }
  /** Replaces the whole prototype flow list (v13); `null` removes the `flows` key. */
  | { op: 'setFlows'; flows: Props[] | null }
  /** Replaces the interaction list of one node/board (v18); `null` removes the `interactions` key. */
  | { op: 'setInteractions'; id: string; interactions: Props[] | null }
  /** Renames a token along with all `{$token}` refs (epic token-tema story 2); the inverse renames it back. */
  | { op: 'renameToken'; from: string; to: string }
  /** Patches the document keyframes table (v17): a definition replaces/adds, `null` removes. */
  | { op: 'setKeyframes'; keyframes: Record<string, unknown> }
  /** Adds/replaces document icons (null = remove; an icon still in use is refused with CONFLICT). Inverse: `setIcons`. */
  | { op: 'setIcons'; icons: Record<string, unknown> }
  /** Adds/replaces document fonts (v26; null = remove, text using it falls back to registered fonts). Inverse: `setFonts`. */
  | { op: 'setFonts'; fonts: Record<string, unknown> }
  /** Renames keyframes along with all `keyframesRef` (v17); the inverse renames it back. */
  | { op: 'renameKeyframe'; from: string; to: string }
  /** Makes a node a master (`component` = `{props, slots}`) or drops master status (`null`, instances are detached). */
  | { op: 'setComponent'; id: string; component: Props | null }
  /** Removes the override at an address; without `props` = the whole entry. Optional `scope`: self (old), subtree, owner. */
  | { op: 'resetOverride'; id: string; props?: string[]; scope?: ResetOverrideScope }
  /** Replaces an instance with a regular node with new IDs (props, overrides, slots applied); `ref` → new root ID. */
  | { op: 'detach'; id: string; ref?: string }
  /** Replaces the whole document comment list (each entry = `CommentThread`); `null` removes the `comments` field. */
  | { op: 'setComments'; comments: Props[] | null }
  /**
   * Inserts a whole stored page (`{id, name, children}`) at `index` (default: end). The page ID and
   * all node IDs inside it must be unused (the payload carries IDs: deterministic replay without a seed).
   */
  | { op: 'insertPage'; page: Props; index?: number }
  /** Removes page `id` with all its boards; the last page cannot be removed. Inverse of `insertPage`. */
  | { op: 'removePage'; id: string }
  /** Renames page `id` to `name` (1–100 characters). Inverse: renamePage to the old name. */
  | { op: 'renamePage'; id: string; name: string }
  /** Canvas background color of page `id` (hex #RRGGBB/#RRGGBBAA; `null` = default background). Inverse: the old value. */
  | { op: 'setPageBackground'; id: string; background: string | null }
  /** Moves page `id` to position `index` in the `pages` list (0..n-1). Inverse: movePage to the old index. */
  | { op: 'movePage'; id: string; index: number }
  /** Adds a whole code prototype (v21); the payload carries an unused ID (deterministic replay without a seed). */
  | { op: 'addCodePrototype'; prototype: Props }
  /** Patches code prototype `id` (`name`, `x`, `y`, `width`, `height`, `html`, `sourceId`; `sourceId: null` removes it). */
  | { op: 'updateCodePrototype'; id: string; patch: Props }
  /** Removes code prototype `id`. Inverse: `addCodePrototype`. */
  | { op: 'removeCodePrototype'; id: string };

export type DocOpKind = DocOp['op'];
