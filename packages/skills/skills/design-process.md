# Lakar: design-process

How design work runs in Lakar. Read once per session before the first design. Long conversation or context full of tool output → reread `design-process`; don't work from a blurry memory.

This skill sets order and attitude. Helpers/syntax: `core`; detailed rules: the eight domains.

## Required flow

1. Cheap orientation.
2. Short design brief to the user.
3. Build in small, visible steps.
4. Six-lens review of each part.
5. Fix in place.
6. Close with check, visual_diff, export, summary.

## 1. Cheap orientation

Big picture first; detail only where you will touch.

- Read the required skills; add `selection` when work centers on the user's selection.
- `open_doc {}` + `get_selection`: selected board/node = main context.
- `get_page_tree` depth 2 = cheap map of pages/boards/groups; `list_boards` for size, position, height mode, `[WIP]`.
- `inspect` the target at the smallest depth; screenshot once you know what to judge, not to orient first.
- Existing design: note tokens, masters/instances, naming, theme modes, spacing scale, copy tone.
- Tokens: read-only execute `getTokens()`; use the existing `{$token:…}`, don't create a parallel palette.
- Fonts: `list_fonts` before choosing; family and weight must be installed.
- The file's system: read-only execute `analyze({scope…})` for the spread of colors, type, spacing and repeated structures.
- Ask only about brand/product decisions missing from the file that would change the direction.

## 2. Brief before changes

Before the first design change (a writing `execute`, `paste`, import, other writing tools; not `create_board`), post a short brief to the user. One brief per direction; direction changes → post a new one before the next change.

```text
Concept: <visual direction + why it fits the product>
Palette: #RRGGBB background · #RRGGBB surface · #RRGGBB main text · #RRGGBB secondary text · #RRGGBB accent · #RRGGBB companion/status
Type: <display/body> · display <size/lh/weight> · title <size/lh/weight> · body <size/lh/weight>
Rhythm: spacing unit <n> · card padding <range> · radius <range>
Plan: <3–6 areas/sections to build or change>
```

- Palette of 5–6 hex colors, each with a job; existing tokens as `<token name> = effective hex`.
- Token exists → use it; role missing → add a token, not repeated loose hex.
- The type scale follows `core` or the file's system. The spacing unit is usually 4/8; large gaps are multiples of it.
- Small revision: one or two lines, still with values before → after + reason.
- The brief is transparency, not a request for approval; direction clear → continue.

## 3. Small, visible steps

The user judges the process by the growing canvas.

- New design: follow the screen type's skill. `create_board` first, then one visual group per execute, mobile included.
- Visual group = a whole unit: navbar, hero text, hero visual, section header, one row of cards, one panel, one form.
- Not one node; not a whole screen.
- Existing design: one target area per execute; areas outside the brief don't change.
- Repeated items: perfect the first, fix its findings, only then `duplicate`/instance from a master.
- `update` for values, `move` for parent/order, `duplicate` for structural variations; stable IDs keep comments, selection and history.
- One execute = one coherent intent + a clear history label.
- Something visible every few seconds: a skeleton fills, a component appears, spacing improves, copy becomes real.
- `[WIP]` stays until the closing review.

## 4. Exact values

Screenshots judge looks; inspection tools know sizes.

- Position, size, gap, padding, radius, font, color, bounds: `inspect`, the check in the execute response, `list_fonts`, read-only execute (`getTokens()`, `analyze`).
- No “looks like 24 px” from an image; read the stored value or rendered bounds.
- Calculate before fixed columns/rows: content width − padding − gaps. Doesn't fit → change the system, not the number.
- Misaligned → compare x/width/padding; cramped → compare the gap with the scale.
- Contrast: from `check` or computed from composited hex, not by eye.
- Screenshots are for balance, focus, density, texture, product feel.

## 5. Running six-lens review

After each section/large group: `screenshot` the board or its densest node. Judge like a senior designer: fast, specific, undefensive.

Exactly six lines: `ok` or `node: before → after · reason`.

| Lens | Question |
|---|---|
| Space | Consistent spacing scale, groups formed by proximity, no dead space? |
| Type | Clear hierarchy, size/line-height fit the role, good wrapping, no orphans? |
| Contrast | Enough contrast for text, controls and meaningful icons on their background? |
| Alignment | Repeated edges, centers, columns, baselines line up? |
| Fit | Nothing cut, overflowing or overlapping; survives long text/numbers? |
| Variety | One focus, lively rhythm, repeated patterns not monotonous/template-like? |

Example:

```text
Space: Card / Price — gap 10 → 12 · spacing scale
Type: ok
Contrast: Status caption — #8A92A0 → #B4BAC5 · ratio too low
Alignment: ok
Fit: Table / Longest row — number cut off · column needs fill
Variety: Three feature cards — same treatment · give the main one emphasis
```

- Visual findings come from the screenshot; fix values from inspection.
- Fix findings in a repeated pattern before adding new parts.
- The final review still belongs to the `review` skill.

## 6. Craft floor

More specific domain rules win; this is the minimum.

- Normal text contrast ≥ 4.5:1; large text (≥ 24 px, or ≥ 19 px bold) ≥ 3:1; meaningful icons/control borders ≥ 3:1.
- `core` spacing scale: 0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128; 2/6 only in small components.
- Proximity: related items close, groups further apart. Spacing is structure.
- One shared left edge per surface; symmetric padding unless the platform requires otherwise; repeated items share edges/sizes.
- Columns of repeated rows line up; compared numbers are tabular when available; labels don't shift between rows.
- Controlled palette: strong neutrals, one main accent, at most one non-status companion, consistent status colors. Accent ±10% of the area.
- Controlled type: ±5 sizes, 2–3 weights, one role per size.
- Real copy in the user's language: names, numbers, dates and statuses that make sense for the product. Lorem ipsum/generic placeholders are not design.
- Icons are always catalog `icon` nodes; emoji/Unicode glyphs are not icons, bullets or illustrations.
- One main action per screen/section; every button looks important = hierarchy not done.
- Realistic isn't busy: complete data, no ornament without a function.

## 7. Fix in place

An existing design is working material. Don't rebuild from scratch over spacing, color, a small structure or one component.

1. Name the problem: node, property, current value, target value.
2. Find the smallest cause with `inspect`/`check`: parent, fill, token, sizing, content.
3. `update` for a wrong value.
4. `move` for a wrong order/parent.
5. `duplicate` for variations of a structure that is already right.
6. `replace` only when the node's identity is wrong but its position/ID must survive.
7. `remove` only for elements that really aren't needed.
8. After fixing: read the new `check`; `visual_diff` proves only the intended area changed.

`undo` only for your own clearly wrong step with no later edits by others. Undo refused/the user has edited → fix forward with a new execute.

## 8. Existing designs

- Tell “change this” from “clean up everything”; out of scope, imperfect values stay the user's.
- Follow the file's system: tokens, fonts, radius, spacing scale, naming, components, tone of copy.
- Extend the system only for a role that doesn't exist; no second palette/spacing/card style.
- Component master = source of structure; fill instances through `props`, override only properties without a prop.
- The user's selection = the limit of the work; outside it, only read for context.
- Small changes keep diffs small; `visual_diff` is the proof.

## 9. Closing

Done = ready for the user to judge.

1. No empty skeletons left; `[WIP]` comes off only in the closing execute, after the review.
2. Run the `review` skill (screenshot, visual questions, `fix_check`, one fixing execute, `visual_diff`).
3. Existing design: every `visual_diff` region can be explained.
4. `export` a PNG as in `core`.
5. Summary: what changed, key values, check result, honest leftovers.

A check error that survives three different attempts → stop: the board stays `[WIP]`; report error, node, next hypothesis.

## 10. Signs the process went wrong

Return to the flow when: big execute before the brief · new font/color without reading fonts/tokens · size guessed from an image · rough item duplicated · area rebuilt when `update`/`move` was enough · whole screen in one execute · six lenses filled with praise.

Unsure these rules are still fresh in context → reread `design-process` now.
