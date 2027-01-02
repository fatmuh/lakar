// Document migration between schema versions (AD-2). Pure: only checks `schemaVersion` and runs the
// chain of n→n+1 steps; full validation stays with `LakarDocument`. Writing the migrated result back is in the daemon.
import { LakarDocument, LakarError, SCHEMA_VERSION, zodToLakarError, type LakarDocument as Doc } from '@lakar/schema';
import { host } from './host.js';
import { isPlainObject } from './object.js';
import { inferTokens } from './tokens-infer.js';

export type RawDocument = Record<string, unknown>;
/** One step: document version n → document version n+1. May mutate its argument (already a copy). */
export type Migration = (doc: RawDocument) => RawDocument;
/** Key n = step n→n+1. */
export type MigrationRegistry = Readonly<Record<number, Migration>>;

/**
 * Official migration registry.
 * - 1 → 2 (story 22): v2 only adds fill types (`conic`, `noise`, `mesh`); v1 documents are valid as they are, so the step is
 *   identity and only bumps `schemaVersion`. A v1 reader cannot open v2 (new fills), so the version goes up.
 * - 2 → 3 (epic model-dokumen story 2, AD-11): flat tokens become `{type, value}` through `inferTokens` (type from the
 *   slot that refers to them most; refs from other slots are detached to literal values, so the look stays). No
 *   `tokenModes`/`modes`. Documents without `tokens` only bump the version. Pure: input not mutated.
 * - 3 → 4 (epic editor-canvas story 7, AD-13): v4 only adds `layout:'grid'`, grid tracks, `columnGap`/`rowGap`,
 *   and `gridColumn`/`gridRow`; v3 documents are valid as they are, so the step is identity and bumps the version.
 * - 4 → 5 (epic komponen story 2, AD-12): v5 only adds the master `component` and the `instance` node type; v4 documents
 *   are valid as they are, so the step is identity and bumps the version.
 * - 5 → 6 (epic paste-vektor story 2, AD-14): v6 only adds typed vector attributes and `svg` on `path` nodes;
 *   v5 documents are valid as they are, so the step is identity and bumps the version.
 * - 6 → 7 (epic paste-vektor story 4, AD-1): v7 only adds the optional semantic `tag` on frames and text;
 *   v6 documents are valid as they are, so the step is identity and bumps the version.
 * - 7 → 8 (spec-board-hug-height): v8 only allows `height:'hug'` on boards; v7 boards always have a numeric height
 *   and keep it (not changed to hug), so the step is identity and bumps the version.
 * - 8 → 9 (story flex-wrap, epic adopsi-open-pencil): v9 only adds `wrap?:boolean` on frames; v8 documents
 *   are valid as they are, so the step is identity and bumps the version.
 * - 9 → 10 (epic kolaborasi-agen story 9.3): v10 only adds optional `comments` at the document root; v9 documents
 *   are valid as they are, so the step is identity and bumps the version.
 * - 10 → 11 (spec-section-groups): v11 only adds optional `section` on boards; v10 documents are valid as they are,
 *   so the step is identity and bumps the version.
 * - 11 → 12 (spec-comment-to-fix): v12 only adds optional `fixRequest` on comment threads; v11 documents
 *   are valid as they are, so the step is identity and bumps the version.
 * - 12 → 13 (spec-prototype-mode): v13 only adds optional `interactions` on child nodes/boards and optional `flows`
 *   at the document root; v12 documents are valid as they are, so the step is identity and bumps the version.
 * - 13 → 14 (spec-resize-constraints): v14 only adds optional `constraints` on `position:'absolute'` child nodes;
 *   v13 documents are valid as they are, so the step is identity and bumps the version.
 * - 14 → 15 (spec-rich-text): v15 only adds optional `decoration`/`runs` on text nodes; v14 documents are valid
 *   as they are, so the step is identity and bumps the version.
 * - 15 → 16 (spec-variant-set): v16 only adds optional `variantOf` on masters and optional `variant` on
 *   instances; v15 documents are valid as they are, so the step is identity and bumps the version.
 * - 16 → 17 (spec-animation): v17 only adds optional `keyframes`/`animations`/perspective; v16 documents
 *   are valid as they are, so the step is identity and bumps the version.
 * - 17 → 18 (spec-prototype-interactions): v18 only widens the optional interaction/transition shapes;
 *   v17 documents are valid as they are, so the step is identity and bumps the version.
 * - 18 → 19 (spec-breakpoints): v19 only adds optional `breakpoint` on boards; v18 documents are valid as they
 *   are, so the step is identity and bumps the version.
 * - 19 → 20 (spec-free-canvas-nodes): v20 only allows free (non-board) nodes on a page; v19 documents only
 *   have boards on pages and stay valid, so the step is identity and bumps the version.
 * - 20 → 21 (spec-code-prototype): v21 only adds optional `codePrototypes` at the document root; v20 documents are valid
 *   as they are, so the step is identity and bumps the version.
 * - 21 → 22 (spec-prototype-polish): v22 only adds optional `prototype` on comment threads; v21 documents are valid
 *   as they are, so the step is identity and bumps the version.
 * - 22 → 23 (spec-app-preview): v23 only adds optional `url` on code prototypes; v22 documents are valid as they are.
 * - 23 → 24 (spec-app-bridge): v24 only adds optional `path` on prototype comment pins; v23 documents are valid as they are.
 * - 24 → 25 (spec-custom-icons): v25 only adds optional `icons` and `lib: 'custom'`; v24 documents are valid as they are.
 */
export const MIGRATIONS: MigrationRegistry = Object.freeze({
  1: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 2 }),
  2: (d: RawDocument): RawDocument => {
    if (!isPlainObject(d.tokens)) return { ...d, schemaVersion: 3 };
    const { tokens, pages } = inferTokens(d.tokens, d.pages);
    return { ...d, schemaVersion: 3, tokens, pages };
  },
  3: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 4 }),
  4: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 5 }),
  5: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 6 }),
  6: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 7 }),
  7: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 8 }),
  8: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 9 }),
  9: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 10 }),
  // 10 → 11 (spec-section-groups): v11 only adds `section?` on boards; v10 documents are valid as they are.
  10: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 11 }),
  // 11 → 12 (spec-comment-to-fix): v12 only adds `fixRequest?` on comment threads; v11 documents are valid as they are.
  11: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 12 }),
  // 12 → 13 (spec-prototype-mode): v13 only adds `interactions?`/`flows?`; v12 documents are valid as they are.
  12: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 13 }),
  // 13 → 14 (spec-resize-constraints): v14 only adds `constraints?` on absolute children; v13 documents are valid as they are.
  13: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 14 }),
  // 14 → 15 (spec-rich-text): v15 only adds `decoration?`/`runs?` on text; v14 documents are valid as they are.
  14: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 15 }),
  // 15 → 16 (spec-variant-set): v16 only adds `variantOf?`/`variant?`; v15 documents are valid as they are.
  15: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 16 }),
  // 16 → 17 (spec-animation): v17 only adds optional animations; v16 documents are valid as they are.
  16: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 17 }),
  // 17 → 18 (spec-prototype-interactions): v18 only widens optional interactions/transition; v17 documents are valid as they are.
  17: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 18 }),
  // 18 → 19 (spec-breakpoints): v19 only adds optional breakpoint metadata; v18 documents are valid as they are.
  18: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 19 }),
  // 19 → 20 (spec-free-canvas-nodes): free nodes on a page are optional; v19 documents are valid as they are.
  19: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 20 }),
  // 20 → 21 (spec-code-prototype): v21 only adds `codePrototypes?`; v20 documents are valid as they are.
  20: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 21 }),
  // 21 → 22 (spec-prototype-polish): v22 only adds `prototype?` on comment threads; v21 documents are valid as they are.
  21: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 22 }),
  // 22 → 23 (spec-app-preview): v23 only adds `url?` on code prototypes; v22 documents are valid as they are.
  22: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 23 }),
  // 23 → 24 (spec-app-bridge): v24 only adds `path?` on prototype comment pins; v23 documents are valid as they are.
  23: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 24 }),
  // 24 → 25 (spec-custom-icons): v25 only adds `icons?` and `lib: 'custom'`; v24 documents are valid as they are.
  24: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 25 }),
  // 25 → 26 (spec-import-exact): v26 only adds optional fields and loosens limits; v25 documents are valid as they are.
  25: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 26 }),
  // 26 → 27 (plan-interactive-states): v27 only adds optional `switches`/`stateStyles` and two action kinds; v26 documents are valid as they are.
  26: (d: RawDocument): RawDocument => ({ ...d, schemaVersion: 27 }),
});

export type MigrateOptions = { migrations?: MigrationRegistry; target?: number };

/**
 * Brings a raw document to version `target` (default `SCHEMA_VERSION`). Input not mutated.
 * Same version → returned as is. Newer / missing step → VERSION_MISMATCH.
 * Not an object / version not an integer ≥ 1 → SCHEMA_INVALID.
 */
export function migrateDocument(raw: unknown, opts: MigrateOptions = {}): unknown {
  const migrations = opts.migrations ?? MIGRATIONS;
  const target = opts.target ?? SCHEMA_VERSION;
  if (!isPlainObject(raw)) {
    throw new LakarError('SCHEMA_INVALID', 'invalid document: must be a JSON object', { hint: 'the document file must hold an object {schemaVersion, id, rev, pages}' });
  }
  const version = raw.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new LakarError('SCHEMA_INVALID', `invalid document: schemaVersion must be an integer ≥ 1, not ${JSON.stringify(version) ?? 'undefined'}`, {
      hint: 'a Lakar document must carry schemaVersion (current version: ' + SCHEMA_VERSION + ')',
    });
  }
  if (version > target) {
    throw new LakarError('VERSION_MISMATCH', `document schemaVersion ${version} is newer than the supported one (${target})`, {
      hint: 'update Lakar (daemon and packages) to a version that supports this document; do not edit the file by hand',
    });
  }
  if (version === target) return raw;
  for (let n = version; n < target; n++) {
    if (!Object.hasOwn(migrations, n)) {
      throw new LakarError('VERSION_MISMATCH', `no migration for schemaVersion ${n} → ${n + 1}`, {
        hint: 'this Lakar version cannot open that old document; use a Lakar version that ships its migration',
      });
    }
  }
  let cur: RawDocument = host.structuredClone(raw);
  for (let n = version; n < target; n++) {
    const out = migrations[n]!(cur);
    // A bug in a migration step (not agent input): a plain Error, not a LakarError.
    if (!isPlainObject(out) || out.schemaVersion !== n + 1) {
      throw new Error(`migration ${n} → ${n + 1} produced schemaVersion ${JSON.stringify(isPlainObject(out) ? out.schemaVersion : out)}`);
    }
    cur = out;
  }
  return cur;
}

/** External document (file): migrate to the current version, then validate. Broken → SCHEMA_INVALID. */
export function parseDocument(value: unknown, opts: Pick<MigrateOptions, 'migrations'> = {}): Doc {
  const migrated = migrateDocument(value, { migrations: opts.migrations });
  const r = LakarDocument.safeParse(migrated);
  if (!r.success) throw zodToLakarError(r.error, 'invalid document');
  return r.data;
}
