# Lakar: variants

Optional, for when the user asks for several variations, alternatives or options ("make 3 hero variations", "give me alternatives for the price card"). Responsive variants per width are in `selection`, not here. The value of this skill is **different directions**: three colors of one idea teach nothing when compared.

## Rules

1. **One thing per round.** A request as big as "the whole dashboard" is narrowed to the most decisive part (hero, price card, onboarding screen). Name the choice and why, offer the rest as the next round.
2. **Differ on named axes.** 3 variants by default, max 5. Before drawing, write each variant's name + axis: layout, density, personality (`core` archetypes), focal point, or how data is shown. Names describe a direction ("Quiet", "Editorial", "Dense"), not "Option A/B/C". Two variants that differ only in accent color or copy = one direction; replace one.
3. **Every variant could ship.** Real content (no lorem), states and numbers with a comparison, clean `check` like any design. Sharing document tokens doesn't make variants alike; the difference is in the structure.
4. **Full size, real context.** One board per variant, as wide as the target (landing board: height = bottom of the content, follow the exact height from `LC-12`), with plausible neighbors (a price card among other tiers, a toast over a page). Not thumbnails lined up in one board.
5. **The source stays unchanged.** Variants of a selection = new boards beside the source; the source nodes stay.

## Flow

1. Plan: a table of names + axes (≤ 5 lines), then build. One execute per variant (built-in prelude helpers; the variant's palette with `Palette(…)` at the top of the snippet); from the 2nd board on `place(w,h,{near:<previous board>})`, name `<Product> / <Part> · <Direction>`.
2. Read `check` in every response; combine fixes in one last execute for all variants.
3. `screenshot` each board, check again that the directions really differ. Variants that turned out alike are cut and mentioned; two clear directions beat three forced ones.
4. Report and stop. The choice is the user's; don't pick a favorite in the table:

```text
| # | Variant | Axis | Right when | Cost |
| 1 | Quiet | lines, no shadow, dense | the tool is used daily | least memorable |
| 2 | Editorial | large type, generous space | the moment needs weight | takes height |
```

## After the choice

- "use <variant>" → tidy that board (drop the direction from its name if asked). Delete the other boards only if the user asks.
- "develop <variant>" → a new round: 3 new directions that branch off around that variant.
- Asked which one you would choose: answer with reasons from the product's personality and how often it is used, not taste alone.

Adapted from Emil Kowalski's `prototype` skill (MIT), see `packages/skills/NOTICE.md`.
