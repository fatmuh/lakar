# Lakar: accessibility

WCAG 2.2 AA; contrast is measured after compositing, against the worst mix under the text (`check` reports the ratio).

- Control borders (`Input /`, `Radio /`, `Checkbox /`): line `#7D8798` on light, `#646B78` on dark; `C.line2` only for secondary buttons.
- Icons without a text label ≥ 3:1; an icon beside the text that explains it counts as labeled.
- Rating = `star` with `filled:true` in `acc2` + the value as text on the same line (`4.8 · 1,284 reviews`).
- `acc2`, yellow, orange and amber are not small-text colors: use them for labeled icons or fields.
- Text over a photo/gradient/effect: a solid scrim with alpha ≥ 0.5 between image and text (dark layer on photos; veil ellipse on effects).
- Paragraphs 16 on landing and mobile, 14 in apps and inside cards. Mobile: targets ≥ 44 × 44, ≥ 8 apart; a text `Link /` = a 44-high frame (`justify:'center'`) holding the text.
- Status is never color alone: add text or an icon (`circle-check`, `triangle-exclamation-point`, `lock`).
