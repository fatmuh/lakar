# Lakar: working from a selection

The user selects nodes on the Lakar viewer canvas and asks for work on them ("make responsive variants of this frame", "check the consistency of what I selected"). The viewer shows every execute commit live and records it in History; the user can keep editing while you work.

## Basic flow

1. `get_selection` without arguments → `{slug, rev, addresses, nodes:[{id, type, name, boardId, bounds}], missing?}`. Empty `nodes` → ask the user to select nodes in the viewer, then stop. `missing` = nodes already deleted: ignore them.
2. `open_doc {slug}` if the slug isn't this session's active document (`get_selection` doesn't switch documents).
3. Address nodes by `nodes[].id` (the `const SEL = [...]` line in the examples, all selected nodes), not by name. `bounds` = measured `[x,y,w,h]`, relative to the board. Execute `NOT_FOUND` on a selected id (the user deleted it) → `get_selection` again. An id with `/` = instance content: change it through the instance's `props` if a prop is bound (`update(instanceId,{props:{...get(instanceId).props,…}})`); `update` on an address with `/` = an override, only for properties without a prop; structure → the master or `detach`.
4. Write only through `execute`; source nodes stay unchanged unless asked. Ops apply to the latest rev, so user edits between your calls survive: change only the nodes you must (`update`), never delete and rebuild.
5. Call `get_selection` again only when the user refers to a new selection.

## Responsive variants

Variant = a separate board per width (documents have no media queries). No widths from the user: 390 (mobile) and 768 (tablet).

1. One execute for all selected nodes and all widths (example below): selected boards are copied, selected frames are copied into a new board; position `place(w, h, {near})`, name `<source> / <w>`, `expectedSize`; then fixed widths that are too wide → `'fill'`, horizontal padding trimmed, rows with > 2 children and grids become one column at < 600, large headings step down the `TY` scale. The starting height is generous on purpose (same area as the source board, max 4000).
2. Read `check` in the response (same as `layout_check` for the touched boards). One fixing execute: all findings + trim each variant's height to below its last child (`inspect {id, depth:1}`) + the source's bottom padding, `expectedSize` too.
3. Report: id, name and size of each variant, adjustments per width, leftover findings. `layout_check` only when there are > 20 lines of findings.

```js
const SEL = ['Aaaaaaaa']; // nodes[].id from get_selection
const W = [390, 768];
const num = (x, m) => (typeof x === 'number' ? Math.min(x, m) : x);
const cap = (p, m) => (typeof p !== 'object' || '$token' in p ? (typeof p === 'number' && p > m ? [p, m] : p) : p.map((x, i) => (i % 2 ? num(x, m) : x)));
const out = [];
for (const id of SEL) {
  const src = get(id);
  let b = src; while (b.type !== 'board') b = get(b.parentId);
  for (const w of W) {
    const mob = w < 600, h = Math.min(4000, Math.round((b.height * b.width) / w)), padX = mob ? 20 : 40;
    const p = place(w, h, { near: b.id });
    const screen = mob ? 'mobile' : b.screen === 'mobile' ? 'app' : b.screen;
    const meta = { name: `${src.name} / ${w}`, x: p.x, y: p.y, width: w, height: h, screen, expectedSize: { width: w, height: h } };
    let v;
    if (src.type === 'board') v = duplicate(src.id, meta);
    else {
      v = add(null, { type: 'board', ...meta, ...(b.fills ? { fills: b.fills } : {}) });
      const c = duplicate(src.id);
      move(c, v);
      update(c, { width: 'fill', position: null, x: null, y: null });
    }
    for (const n of find({ within: v })) {
      const patch = {};
      if (typeof n.width === 'number' && n.width > w * 0.8) patch.width = 'fill';
      if (n.padding !== undefined) patch.padding = cap(n.padding, padX);
      if (mob && n.layout === 'row' && n.childIds.length > 2) Object.assign(patch, { layout: 'column', align: 'stretch' });
      if (mob && n.layout === 'grid') patch.gridTemplateColumns = [{ fr: 1 }];
      if (mob && n.gridColumn) patch.gridColumn = null;
      if (mob && n.gridRow) patch.gridRow = null;
      if (n.type === 'text' && n.size > (mob ? 32 : 48)) Object.assign(patch, mob ? { size: 32, lineHeight: 40 } : { size: 48, lineHeight: 56 });
      if (Object.keys(patch).length) update(n.id, patch);
    }
    out.push(v);
  }
}
keep.variants = out;
out;
```

## Consistency check

Read-only (a snippet without changing ops adds no rev); results are in `data.value`. Report per finding: node (name + id), current value, proposal. Fix only when asked, in one execute.

- `literal`: a similar node (same name, property and parent name prefix, e.g. `Card / …`) uses `{$token}`, or the value equals a document token (`getTokens()`, board mode) of the slot's main type (color → color, radius → radius, gap → spacing), and this node is literal → use that `token`.
- `nearColors`: almost identical literal colors (channel difference ≤ 8, same alpha) with the nodes that use them → merge.
- `uneven`: similar siblings (frames with the same `layout` in the same parent) with different `gap`/`columnGap`/`rowGap`/`padding` → use the most common value.
- `offGrid`: spacing off the `core` scale (multiples of 4, plus 2 and 6).

```js
// read only
const SEL = ['Aaaaaaaa']; // nodes[].id from get_selection
const all = [...new Map(SEL.flatMap((id) => [get(id), ...find({ within: id })]).map((n) => [n.id, n])).values()];
const tok = (v) => v !== null && typeof v === 'object' && '$token' in v;
const GAPS = ['gap', 'columnGap', 'rowGap'];
const uses = [];
for (const n of all) {
  (n.fills ?? []).forEach((f) => f.type === 'solid' && uses.push([n, 'fills', f.color]));
  if (n.type === 'text' && n.color !== undefined) uses.push([n, 'color', n.color]);
  if (n.stroke) uses.push([n, 'stroke', n.stroke.color]);
  for (const p of ['radius', ...GAPS]) if (n[p] !== undefined) uses.push([n, p, n[p]]);
}
const kind = ([n, prop]) => `${n.parentId ? get(n.parentId).name.split(' / ')[0] : ''}|${n.name}|${prop}`;
const peerTok = {};
for (const u of uses) if (tok(u[2])) peerTok[kind(u)] ??= u[2].$token;
const hex = (v) => (v.length === 7 ? v + 'FF' : v).toUpperCase();
const { tokens: T, modes: M } = getTokens();
const brd = (n) => (n.parentId ? brd(get(n.parentId)) : n);
const same = (a, b) => (typeof a === 'string' && typeof b === 'string' ? hex(a) === hex(b) : a === b);
const valTok = ([n, p, v]) => Object.keys(T).find((t) => T[t].type === (p === 'radius' ? 'radius' : GAPS.includes(p) ? 'spacing' : 'color') && same(v, T[t].modes?.[brd(n).themeMode ?? M[0]] ?? T[t].value));
const literal = uses.filter((u) => !tok(u[2])).map((u) => ({ id: u[0].id, name: u[0].name, prop: u[1], value: u[2], token: peerTok[kind(u)] ?? valTok(u) })).filter((x) => x.token);
const byHex = {};
for (const [n, p, v] of uses) if (p !== 'radius' && !GAPS.includes(p) && typeof v === 'string') (byHex[hex(v)] ??= []).push(n.id);
const hexes = Object.keys(byHex);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const nearColors = [];
hexes.forEach((a, i) => hexes.slice(i + 1).forEach((c) => {
  const d = Math.max(...rgb(a).map((x, k) => Math.abs(x - rgb(c)[k])));
  if (d > 0 && d <= 8 && a.slice(7) === c.slice(7)) nearColors.push({ colors: [a, c], nodes: [...byHex[a], ...byHex[c]] });
}));
const uneven = [];
const groups = {};
for (const n of all) if (n.type === 'frame' && n.parentId) (groups[`${n.parentId}:${n.layout ?? 'none'}`] ??= []).push(n);
for (const sib of Object.values(groups)) for (const prop of [...GAPS, 'padding']) {
  const vals = [...new Set(sib.map((n) => JSON.stringify(n[prop] ?? 0)))];
  if (sib.length > 1 && vals.length > 1) uneven.push({ prop, nodes: sib.map((n) => ({ id: n.id, name: n.name, value: n[prop] ?? 0 })) });
}
const scale = (x) => typeof x !== 'number' || x % 4 === 0 || x === 2 || x === 6;
const offGrid = all.filter((n) => !GAPS.every((p) => scale(n[p])) || ![n.padding ?? 0].flat().every(scale)).map((n) => ({ id: n.id, name: n.name, gap: n.gap, padding: n.padding }));
({ checked: all.length, literal, nearColors, uneven, offGrid });
```
