# Lakar: break-ui

Optional, in the review step or on request ("test worst-case data", "find edge cases", "try long names"). A design that is tidy with sample data often breaks with real data. One job: fill a copy of the board with the worst plausible data, then report what breaks and how to fix it. It doesn't redesign (that is `variants`) and doesn't judge taste (that is `review`).

## Rules

1. Plausible, not random. `aaaaaaaa…` and 5,000-letter names prove nothing. Use values users really produce, or limits from the request or brief.
2. Change data, not components. In the copy only text `content` and the number of items change; sizes, layout and colors stay. The source board isn't touched.
3. One set, many failures. Spread them over rows: row 1 long name, row 2 long email, row 3 one-letter name.
4. Report first, fix on request. Some findings are design decisions (wrap or cut?).
5. Only scripts the installed fonts cover (Latin + diacritics). Emoji (LC-01a) and CJK/Arabic (FONT_MISSING) can't be tested: write "not tested".
6. Theme modes: document with ≥ 2 modes (`getTokens().modes`) → one copy (Flow 2) per other mode, only `themeMode` differs; check the geometry, not just the colors.
7. Masters: instances in the copy follow the source master → worst values through instance `props`; a fix in the master reaches every instance, so recheck every board that uses it.

## Flow

1. **Map.** `find({type:'text', within:board})`, then note the text that comes from data: names, emails, roles, numbers, counts, dates, badge and button labels, list contents (list length is a value too).
2. **Copy.** One execute: `const s=get(board), p=place(s.width,s.height,{near:board})`, then `duplicate(board,{name:'<name> · Worst case', x:p.x, y:p.y})`. Fill the copy's text with `update(id,{content})` (find nodes with `find({name, within:copy})`). Lists: one more copy for **Empty** (items removed, empty state shown) if the list can be empty, and **One** (a single item, count exactly 1).
3. **Break.** Read `check` in the response (LC-02a/b/c, LC-03, LC-11, LC-31, LC-34, LC-35 = broken; the exact-height `LC-12` on a copy is not a finding, the copy keeps the source height on purpose), then `screenshot` the copy + zoom `scale:2` on the densest row.
4. **Report and stop.** Table below. The copies stay as regression tests until the user asks to delete them.
5. **Fix on request** ("fix all", "fix 1, 3"): change the source board, repeat the same fix in the copy, make sure both are clean.

## Worst values

| Kind | Value | What usually breaks |
|---|---|---|
| Long name | `Alexandria Wilhelmina Featherstonehaugh-Montgomery` | single line overflows, initials |
| Single/short name | `Cher`, `Jo`, `J` | empty column, one-letter initials |
| Titles | `Prof. Dr. Ing. Bernard Hart, M.Sc.` | periods and commas break the line |
| Email | `bartholomew.fitzgerald@northwind-industries-holdings.example.com` | no spaces: pushes siblings out |
| Job title | `Senior Product Design Engineer, Platform Infrastructure` | secondary slot takes three lines |
| Badge | `Waiting for document verification` | badge stretches, title squeezed |
| Money | `$1,250,000,000.00`, `−$48,500` | number column too narrow |
| Counts | `0`, `1`, `1,284`, `99+` | empty state, singular, thousands separator |
| Date | `Wednesday, September 30, 2026 · 11:59 PM EST` | one-line meta |
| Optional field | empty | orphaned row or leftover `—` |
| Translated copy | `Benachrichtigungseinstellungen`, `1 members` | label stretches, wrong plural |

## Signs and fixes

| What you see | Cause | Fix |
|---|---|---|
| One-line text overflows (LC-02b/LC-03) | text without `width` (doesn't wrap) | `width:'fill'`, or cut the content with "…" |
| Action at the row end pushed out or cut | middle column hug or fixed | text column `width:'fill'`, action fixed width |
| Long badge squeezes the title | both hug | decide which yields: title `fill`, badge hug |
| Avatar or icon floats mid-way beside a three-line name | row `align:'center'` | `align:'start'` if the text can wrap |
| Last line cut in a card (LC-31/LC-02a) | fixed card height | height follows content, or a deliberate `Scroll /` |
| Grid cards of unequal height | descriptions differ in length | stretch (`align:'stretch'`), cut content to 2 lines |
| Numbers don't line up | proportional figures | `numeric:'tabular'`, fixed right-aligned column |
| Button breaks with a long label | fixed width | width from padding (hug) + `minWidth` |
| Diacritics cut off | lineHeight too tight | the `TY` token's lineHeight |

**Wrap, cut or limit** per field, not globally. Wrap values that identify something (names, titles in detail views). Cut at the end for secondary meta (roles, message previews). Cut in the middle when values differ at the end (file names, emails on one domain). Limit card excerpts to 2 lines. Numbers, prices and dates are never cut. The document model has no automatic ellipsis: write the shortened content with "…" and state the rule in the report.

## Report

```text
| # | Level | Node | Worst value | What happens | Fix |
| 1 | Broken | Item / Email (Ab12Cd34) | bartholomew.…@….example.com | ••• button pushed out | Text width:'fill'; action width 40 |
```

Levels: **Broken** (unreadable, action unreachable, wrong data), **Ugly** (readable but looks wrong), **Fragile** (not broken yet, one step away). Then: decisions for the user (one line each + advice), what held up, where the copies are, and "Reply `fix all` or `fix 1, 3`".

Adapted from Emil Kowalski's `break-ui` skill (MIT), see `packages/skills/NOTICE.md`.
