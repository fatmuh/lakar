// Shared icon data types (AD-9): the catalog (`@lakar/icons`), exec, daemon, and render use them.
// No IO. Render receives glyphs as JSON data (through render options), not by importing an icon library.

/** v1 icon libraries. Lucide = UI icons; Simple Icons = brand logos only. */
export const ICON_LIBS = ['lucide', 'simple-icons'] as const;
export type IconLib = (typeof ICON_LIBS)[number];

/** Document-owned icon library (v25, spec-custom-icons): the drawings are in `doc.icons`, not in the catalog. */
export const CUSTOM_ICON_LIB = 'custom';
/** All valid `lib` values of an icon node: installed catalogs and document icons. */
export const NODE_ICON_LIBS = [...ICON_LIBS, CUSTOM_ICON_LIB] as const;
export type NodeIconLib = (typeof NODE_ICON_LIBS)[number];

/** Icon search (`icon_search`, `iconSearch`, catalog): default and maximum number of results. */
export const ICON_SEARCH_DEFAULT_LIMIT = 10;
export const ICON_SEARCH_MAX_LIMIT = 50;

/** Canonical icon name: lowercase letters/digits, `-` and `_` (some simple-icons slugs use `_`). */
export const ICON_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/** One SVG glyph element: `[tag, attributes]`, e.g. `['path', {d: 'M3 10…'}]`. */
export type IconGlyphNode = readonly [tag: string, attrs: Readonly<Record<string, string>>];

/**
 * Drawing data of one icon (serializable). `kind: 'stroke'` (lucide) is drawn with stroke `color`;
 * `kind: 'fill'` (simple-icons) is filled with `color` (default `brandColor`).
 */
export type IconGlyph = {
  lib: NodeIconLib;
  icon: string;
  viewBox: readonly [number, number, number, number];
  kind: 'stroke' | 'fill';
  nodes: readonly IconGlyphNode[];
  /** Default color `#RRGGBB`: brand color (simple-icons) or the original color of a one-color icon (custom). */
  brandColor?: string;
};

/** One `iconSearch` result. `aliasOf` is set when an alias matched (value = canonical name). */
export type IconMatch = {
  lib: NodeIconLib;
  icon: string;
  tags?: string[];
  title?: string;
  aliasOf?: string;
};

/** Icon key `"lib/icon"` (render glyph map, ref list). */
export const iconKey = (lib: string, icon: string): string => `${lib}/${icon}`;
