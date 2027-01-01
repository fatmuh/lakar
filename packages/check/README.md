# @lakar/check

G0 gate rules over a resolved document + render measurements: LC-01a (emoji), LC-01b (glyph as icon),
LC-02a (cut by a clip), LC-05 (text < 12px), LC-12 (board size, warning: mobile width 390 and height ≥ 844, "fitting height" for long mobile boards, the old `Scroll /`+`scrollY` two-board pattern), LC-31 (painted mockup with text cut flat at the bottom edge of a section/board), LC-33 (warning: `[Skeleton] …` placeholders left on a board without `[WIP] `; placeholders and wrappers holding only placeholders are not judged by other rules, spec-skeleton-live-build), LC-32 (warning: instance override/prop/slot or master bind that refers to a master node that no longer exists or whose value is no longer valid for the master node, from `instanceIssues` of `resolveDocument`), LC-20 (covered by the bottom zone, including floating bars and filled capsules inside a transparent absolute wrapper: final content, cut units, orphaned section titles, content in the gap below a bar and between bars), LC-34 (warning: content siblings (text, icon, image, group with content) overlapping by accident outside the LC-11 domain, e.g. an absolute icon/image over text or a group; detail carries the intersection `[x,y,w,h]`), LC-35 (warning: text leaving the box of a parent frame without clip by > 1 px; detail carries the side, px, text and frame bounds; suggestion `Wrap text` `{width:'fill', wrap:'wrap'}`).

- **Related AD:** AD-8 (render touched boards + check before commit; findings do not refuse the commit).
- **Dependency direction:** `check → schema, ports`. Emoji/glyph definitions come from `@lakar/schema`.

## Main exports

- `checkBoard`, `glyphScan` (glyph findings without rendering + `allowGlyphs`), `sortFindings`, `boundsOf`.
- Single rules: `lc01a`, `lc01b`, `lc02a`, `lc05`, `lc12`, `lc20` (bottom zone: `bottomZone`), `lc34`, `lc35`; `touchedBoards`, `changedNodeIds`.

## Limits

- Pure, no IO.
- Finding text and hints use only product rule language (C7, `tests/check-c7.test.ts`).
- Agents see finding text; change it only on purpose.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/check
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).

- **Related AD:** AD-8 (render touched boards + check before commit; findings do not refuse the commit).
- **Dependency direction:** `check → schema, ports`. Emoji/glyph definitions come from `@lakar/schema`.

## Main exports

- `checkBoard`, `glyphScan` (glyph findings without rendering + `allowGlyphs`), `sortFindings`, `boundsOf`.
- Single rules: `lc01a`, `lc01b`, `lc02a`, `lc05`, `lc12`, `lc20` (bottom zone: `bottomZone`), `lc34`, `lc35`; `touchedBoards`, `changedNodeIds`.

## Limits

- Pure, no IO.
- Finding text and hints use only product rule language (C7, `tests/check-c7.test.ts`).
- Agents see finding text; change it only on purpose.

## Tests

```bash
/opt/node-26/bin/pnpm build
/opt/node-26/bin/pnpm exec vitest run packages/check
```

All repo tests: `/opt/node-26/bin/pnpm test` (from the root).
