# Lakar: review

## Steps

1. `screenshot` each board, then `screenshot({nodeId, scale:2})` of one densest area (table, list with badges, KPI card; IDs from `created`/`keep`).
2. Answer six questions from the image: `ok` or `node: before → after · reason`, no prose.
3. `fix_check` (safe `check` fixes), then one fixing execute: findings + the suggestions you judged; `visual_diff`: only the areas with findings changed.
4. After a board's `themeMode` changes: `screenshot` again, check the geometry (wrapping, width, height), not just the colors.

## Six questions

1. Whole: any text cut, overflowing, overlapping or orphaned? Does it survive names and numbers 2× longer?
2. Tidy: left edges aligned, clear groups, badges/icons/buttons in proportion and centered, no dead space?
3. Readable: small text, text on tint, text over photos/effects?
4. Numbers: totals, percents, counts, date ↔ weekday agree across elements?
5. Blur and skeleton: does one focus survive blurring; does the structure tell a story, no flat part or empty slot?
6. Swap: does it look like a stock template? Change one thing specific to the product.

## Slop to look for

Purple-blue gradient/mesh without a brand reason; three identical cards with round icons; generic headline without a claimed result; bombastic round statistics; warm cream background; blur/glass/glow everywhere; generic button on every card; illustration/mascot from paths; gray boxes instead of content; gradient text; accent line > 1 px on a card's side; glow without offset; 01/02/03 labels that aren't a sequence; an overline on every section; a strip of 3–4 numbers under the hero; all cards the same length.
