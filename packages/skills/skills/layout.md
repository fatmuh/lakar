# Lakar: layout

Structure, spacing and geometry for all screen types. Apply in the first execute; leftover spacing warnings go in the fixing one.

## Geometry

Before placing a fixed-width row, calculate once: remainder = content width − padding − gap × (n − 1); too little → fewer columns or `width:'fill'` (side visual: `width:'fill'` + `maxWidth`). Fixed-width content in a card (bar, chart, mockup, row of chips) ≤ the card's content width, the rest `width:'fill'`.

## Proximity

| Relation | Landing | Web app | Mobile |
|---|---|---|---|
| Icon ↔ text, label ↔ value | 4–8 | 4–8 | 4–8 |
| Items in a group (list rows, fields) | 12–16 | 12–16 | 12–16 |
| Between groups / cards | 24 | 16–24 | 12–16 |
| Section title ↔ content | 32–48 | 16–24 | 12–16 |
| Between sections | 96–128 | 24–32 | 24–32 |

A title + its content form one group frame; an evenly spaced column of cards, titles and lists = not grouped yet. Tight controls, roomy content.

## Structure

- Row of text + badge/icon/button: the text column is `width:'fill'` (long text inside it too), the rest hug or fixed.
- One shared left edge per surface. Symmetric padding, bottom = top (except the 34 home indicator inset); button with an icon: 2 less on the icon side. Text inset in a painted container ≥ 8 (card 12–24, pill 6).
- Overlap only in `Overlay /`. Cards with text have height `hug`; cards in a row share one height (`align:'stretch'`); bar fill width = percent × parent width.
- `space-between`/a `fill` child divides leftover space; a hug container has none → set a size. `fill` chain: every container in between is `fill` too.
- Wrong size → fix the sizing of the container that causes it; no guessed heights, `clip` or manual absolute siblings.

## Radius

Max three values per board (pills/circles free). Painted child in a padded corner: inner = outer − padding, min 6 (20 − 12 → 8); not enough → no radius or no paint on the child.
