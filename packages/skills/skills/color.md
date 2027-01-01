# Lakar: color

## Color roles

- Accent = main action, active state, links, main series; ±10% of the board area, not titles or rows of icons.
- Other valid roles: brand field `field` (light tint) or `deep` (dark accent) behind highlighted sections/cards, not flat gray; one companion `acc2`, one fixed meaning (achievement, rating, category); status for direction and state. Companion and status appear ≥ 2 times with the same meaning.
- At most 2 non-status hues outside the category palette. Red only for errors and destructive actions; status hues ≥ 15° from the accent hue.
- On tint/`field`, secondary text is `t2`. On other colored surfaces, secondary text = a shade of the surface hue (explicit hex, not alpha), not gray.

## Effect field

Only when the request/brand asks for an expressive mood; ≤ 1 per board/screen, at the brand focus; otherwise a plain brand field. Layers: neutral `fills` → `mesh` (accent, ≤ 1 companion, neutral) → a meaningful structure that repeats across the field (`path` waves from a loop, contours/rings, grid/particles; stepped alpha ±6–50%, 1–2 firm lines) → `noise` 0.04–0.08 → on dark, one brand glow behind the focus is fine (blur ≥ 40, opacity ≤ 35%), not on buttons.

Text sits in a calm zone: the structure dips there, then a **veil ellipse** as the last child of the effect's `Crop /`: an `ellipse` filled with the field's background color + alpha `B3`–`E6`, blur 32–64, covering all four corners of every text box. Alternative, also for product snippets: a solid panel.
