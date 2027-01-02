// Interface contracts only (hexagonal). `ports` does not depend on any other package,
// so the document type is passed as a generic parameter by the caller.
export const PACKAGE = '@lakar/ports';

/** Rendered bounds of one node, relative to the board's border box (float, CSS px). */
export type NodeBounds = { id: string; x: number; y: number; width: number; height: number };
/** Box relative to the board's border box (CSS px). */
export type InkRect = { x: number; y: number; width: number; height: number };
/**
 * A measured text line. `ink` = union of the glyph boxes (Range) from the first to the last non-space character, relative
 * to the board; vertically, each line uses its line box (line-height). Can exceed the element bounds (e.g. `pre` text in
 * a narrow column). Empty or whitespace-only text: no `ink`.
 */
export type TextMeasure = { id: string; lines: number; lineHeight: number; ink?: InkRect };
/** Board measurement (AD-5): board size + the bounds of every child node (DOM order = document order). */
export type BoardMeasure = { width: number; height: number; nodes: NodeBounds[]; texts: TextMeasure[] };

/** Measure options: `allowGlyphs` = code points that may fall outside the font's coverage (geometry only, AD-8). */
export type MeasureOptions = { allowGlyphs?: readonly number[] };

/**
 * Screenshot options: `nodeId` = capture only that node's element (inside board `boardId`);
 * `scale` = device pixel ratio (2 = a real DPR 2 render, not an upscale). Defaults to scale 1 and the whole board.
 */
export type ScreenshotOptions = { nodeId?: string; scale?: 1 | 2; /** Animation seek in ms for a deterministic poster (v17); no value = the default poster. */ time?: number };

/** Video export container. mp4 = opaque H.264; webm = VP9 with alpha. */
export type VideoFormat = 'mp4' | 'webm';

/** Minimal abort signal (structural; matches the DOM/Node AbortSignal without pulling the DOM lib into ports). */
export type VideoAbortSignal = { readonly aborted: boolean };

/** Video options: frame i is frozen at time i/fps with the same mechanism as screenshot(time). */
export type VideoOptions = {
  nodeId?: string;
  scale?: 1 | 2;
  format?: VideoFormat;
  /** Seconds, finite 1..150 (default 10). */
  durationSeconds?: number;
  /** Frames per second, integer 1..60 (default 30). */
  fps?: number;
  /** Internal cooperative cancellation (e.g. a batch deadline); not mapped directly to an HTTP parameter. */
  signal?: VideoAbortSignal;
};

/** Rendered + encoded video; `durationSeconds` is the duration of the actual frame grid (frames/fps). */
export type VideoResult = {
  data: Uint8Array;
  width: number;
  height: number;
  format: VideoFormat;
  codec: 'avc' | 'vp9';
  fps: number;
  frames: number;
  durationSeconds: number;
};

/** Render pool statistics (AD-18) for `status`. `ready` = live pages ready to lease. */
export type RenderStatus = {
  size: number;
  ready: number;
  idle: number;
  busy: number;
  waiting: number;
  recreated: number;
  peakBusy: number;
  browserVersion?: string;
  lastError?: string;
};

/** Render a (resolved) document → PNG / board measurement. Adapter: headless Chromium in the daemon. */
export interface RenderPort<Doc = unknown> {
  /** PNG (scale 1 = CSS px) of board `boardId` or node `opts.nodeId`. On failure → LakarError `RENDER_FAILED` (retryable). */
  screenshot(doc: Doc, boardId: string, opts?: ScreenshotOptions): Promise<Uint8Array>;
  /**
   * Render + measure board `boardId` (input for check). Same errors as `screenshot`
   * (FONT_MISSING / NOT_FOUND / ICON_UNKNOWN / RENDER_FAILED).
   */
  measure(doc: Doc, boardId: string, opts?: MeasureOptions): Promise<BoardMeasure>;
  /** Frame-stepped video (optional; older adapters/fakes may not support it). */
  video?(doc: Doc, boardId: string, opts?: VideoOptions): Promise<VideoResult>;
  /** Pool statistics (optional; adapters without a pool and test fakes may not have it). */
  status?(): RenderStatus;
}

/** One icon search result (structural; same as `IconMatch` in @lakar/schema). */
export type IconCatalogMatch<Lib extends string = string> = {
  lib: Lib;
  icon: string;
  tags?: string[];
  title?: string;
  /** Present when `icon` is an alias: the canonical name of that icon. */
  aliasOf?: string;
};

/**
 * Icon catalog (AD-9). Adapter: `IconCatalog` in `@lakar/icons` (the installed lucide-static + simple-icons).
 * Exec uses it to canonicalize icon nodes and for `iconSearch`; the daemon uses it for render glyphs.
 */
export interface IconCatalogPort<Lib extends string = string, Glyph = unknown> {
  /** Installed library version per lib, e.g. `{lucide: '1.74.0', 'simple-icons': '16.38.0'}`. */
  readonly versions: Readonly<Record<Lib, string>>;
  /** Canonical name (aliases are converted) + version. Unknown → LakarError `ICON_UNKNOWN` (3 suggestions). */
  canonical(lib: Lib, icon: string): { icon: string; version: string };
  /** Search icons (sorted by score). Invalid query/options → LakarError `SCHEMA_INVALID`. */
  search(query: string, opts?: { lib?: Lib; limit?: number }): IconCatalogMatch<Lib>[];
  /** Icon drawing data, or undefined when the icon is unknown. */
  glyph(lib: Lib, icon: string): Glyph | undefined;
}

/** A stock photo already imported into the asset store (AD-10): used by the snippet function `photo(ref)`. */
export type PhotoInfo = {
  /** sha256 of the asset in the store (used in the fill `{type:'image', assetId, fit}`). */
  assetId: string;
  width: number;
  height: number;
  /** Ready-to-use credit line. */
  credit: string;
  license: string;
  creator: string;
  sourcePageUrl: string;
};

/**
 * Library of imported photos (synchronous; AD-7). Adapter: the daemon's `PhotoService`, which imports the literal refs
 * in a snippet before the snippet runs. Ref not imported yet → undefined.
 */
export interface PhotoLibraryPort {
  resolve(ref: string): PhotoInfo | undefined;
}

/** Token value from a CSS variables import (the JSON shape of `TokenDef` in @lakar/schema; ports does not depend on schema). */
export type CssTokenValue = string | number;

/** One CSS variable that becomes a typed token. `cssVarName(token) === variable` always holds (AD-11). */
export type CssVariableEntry = {
  /** Source variable name, e.g. `--colors-bg`. */
  variable: string;
  /** Token name, e.g. `colors.bg`. */
  token: string;
  /** Token type (one of `TOKEN_TYPES`). */
  type: string;
  value: CssTokenValue;
  /** Per-mode values that differ from `value`. */
  modes?: Record<string, CssTokenValue>;
  /** `update` = a token with the same name is already in the document (its definition is replaced; refs stay). */
  status: 'new' | 'update';
};

/** Why a variable/selector was skipped (stable code; `detail` = a short English sentence for the UI). */
export type CssVariableSkipReason = 'invalid-name' | 'invalid-mode' | 'unsupported-selector' | 'unsupported-value' | 'mixed-values';

export type CssVariableSkip = { source: string; reason: CssVariableSkipReason; detail: string };

/** Result of parsing CSS variables: typed tokens, the planned `tokenModes` (null = unchanged), and what was skipped. */
export type CssVariablesImport = { entries: CssVariableEntry[]; tokenModes: string[] | null; skipped: CssVariableSkip[] };

/** Document state the parser uses: the existing tokens and `tokenModes`. */
export type CssVariablesParseOptions = {
  /** Document tokens: the type decides renames/retyping; `value`/`modes` are used to merge tokens of the same type. */
  tokens?: Readonly<Record<string, { readonly type: string; readonly value?: CssTokenValue; readonly modes?: Readonly<Record<string, CssTokenValue>> }>>;
  modes?: readonly string[];
};

/**
 * Pure CSS variables parser (epic token-tema story 2). Adapter: `parseCssVariables` in @lakar/render (next to
 * `cssVarName`, AD-5/AD-11), injected into `execute` by the daemon because exec does not depend on render (AD-17).
 */
export interface CssVariablesPort {
  parse(css: string, opts?: CssVariablesParseOptions): CssVariablesImport;
}

// ---------------------------------------------------------------------------
// W3C DTCG tokens (epic adopsi-open-pencil story 9)
// ---------------------------------------------------------------------------

/** Token value from a DTCG import, already in Lakar form (`string|number`, e.g. `"#RRGGBB"` or `16`). */
export type DtcgTokenValue = string | number;

/** One DTCG token that becomes a typed Lakar token. Token name = the group path joined with `.`. */
export type DtcgEntry = {
  /** DTCG path (same as `token`). */
  path: string;
  /** Token name, e.g. `colors.accent`. */
  token: string;
  /** Token type (one of `TOKEN_TYPES`). */
  type: string;
  value: DtcgTokenValue;
  /** Per-mode values that differ from `value` (from `$extensions.mode`). */
  modes?: Record<string, DtcgTokenValue>;
  /** Raw alias target `{a.b}` when `$value` is a token reference (the Alias column in the UI). */
  alias?: string;
  /** `update` = a token with the same name is already in the document (its definition is replaced; refs stay). */
  status: 'new' | 'update';
};

/** Why a token was skipped (stable code; `detail` = a short English sentence for the UI). */
export type DtcgSkipReason = 'invalid-name' | 'invalid-mode' | 'unsupported-type' | 'unsupported-value' | 'unknown-alias';

export type DtcgSkip = { source: string; reason: DtcgSkipReason; detail: string };

/** Result of parsing DTCG JSON: typed tokens, the planned `tokenModes` (null = unchanged), and what was skipped. */
export type DtcgImport = { entries: DtcgEntry[]; tokenModes: string[] | null; skipped: DtcgSkip[] };

/** Document state the parser uses: the existing tokens (`update` status) and `tokenModes`. */
export type DtcgParseOptions = {
  tokens?: Readonly<Record<string, { readonly type: string; readonly value?: DtcgTokenValue; readonly modes?: Readonly<Record<string, DtcgTokenValue>> }>>;
  modes?: readonly string[];
};

/**
 * Pure W3C DTCG JSON parser. Adapter: `parseDtcgTokens` in @lakar/codegen (next to `dtcgTokensJson`; export and import
 * use the same module), injected into `execute` by the daemon like `CssVariablesPort`. Broken input (not a JSON
 * object) → `LakarError` `SCHEMA_INVALID`.
 */
export interface DtcgPort {
  parse(input: unknown, opts?: DtcgParseOptions): DtcgImport;
}
