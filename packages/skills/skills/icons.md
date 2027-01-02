# Lakar: icons

## Rules

- An icon is always an `icon` node: `add(p, {type:'icon', lib:'lucide', icon:'arrow-right', size:20, color})`. The icon name goes in `icon`; `name` is the layer name (default `Icon / <lib> / <icon>`).
- **lucide** for all UI icons. **simple-icons** only for brand logos (social links, integrations): `{lib:'simple-icons', icon:'whatsapp'}`, default color = brand color. One UI icon library per board.
- Sizes 16 / 20 / 24 / 32, stroke 2 (default). The color follows the text beside it, or the accent for active states. Icons in a container: 24 in a 48 tint container (landing features), 20 in a 40 container (mobile lists).
- Rating stars: `{icon:'star', filled:true}`; empty stars read as zero. Check marks in feature lists: `check`.
- Local payment logos (QRIS, GoPay, OVO, DANA): text or a text badge; don't redraw them from paths.
- The user's own icons (SVGs from the project or a product logo): add them first with the `add_icons` tool, then `{type:'icon', lib:'custom', icon:'<name>'}`. Those already in the file: `iconSearch('*', {lib:'custom'})`.
- Not sure of a name? `iconSearch('keywords', {lib:'lucide', limit:5})` in a snippet or the `icon_search` tool. Wrong name → ICON_UNKNOWN + 3 suggestions; choose one, don't fall back to emoji/symbols.

## Concept → canonical lucide name (installed)

| Concept | lucide |
|---|---|
| home | `house` |
| search | `search` |
| notifications | `bell` |
| profile / account | `user` |
| users / team | `users` |
| empty profile photo | `circle-user` |
| add member | `user-plus` |
| settings | `settings` |
| menu | `menu` |
| more (horizontal) | `ellipsis` |
| more (vertical) | `ellipsis-vertical` |
| close | `x` |
| add | `plus` |
| subtract | `minus` |
| tick / included feature | `check` |
| done / success | `circle-check` |
| task list | `list-checks` |
| back | `arrow-left` |
| continue | `arrow-right` |
| outbound link | `arrow-up-right` |
| open in new tab | `external-link` |
| chevron right | `chevron-right` |
| chevron left | `chevron-left` |
| open options | `chevron-down` |
| sign out | `log-out` |
| date | `calendar` |
| time | `clock` |
| duration / countdown | `timer` |
| history | `rotate-ccw-clock` |
| location | `map-pin` |
| navigation | `navigation` |
| phone | `phone` |
| email | `mail` |
| chat | `message-circle` |
| send | `send` |
| share | `share-2` |
| favorite | `heart` |
| rating | `star` |
| save | `bookmark` |
| like | `thumbs-up` |
| cart | `shopping-cart` |
| shopping | `shopping-bag` |
| card | `credit-card` |
| wallet / balance | `wallet` |
| receipt / bill | `receipt` |
| cash | `banknote` |
| price / label | `tag` |
| discount | `percent` |
| gift | `gift` |
| delivery | `truck` |
| package | `package` |
| store | `store` |
| QR code | `qr-code` |
| scan | `scan-line` |
| bar chart | `chart-column` |
| line chart | `chart-line` |
| pie chart | `chart-pie` |
| up | `trending-up` |
| down | `trending-down` |
| dashboard | `layout-dashboard` |
| list | `list` |
| grid | `layout-grid` |
| table | `table` |
| document | `file-text` |
| folder | `folder` |
| download | `download` |
| upload | `upload` |
| image | `image` |
| camera | `camera` |
| video | `video` |
| play | `play` |
| pause | `pause` |
| microphone / speaking practice | `mic` |
| audio / listening | `headphones` |
| lessons / course | `book-open` |
| education | `graduation-cap` |
| idea | `lightbulb` |
| automatic / AI | `sparkles` |
| fast / energy | `zap` |
| streak / hot | `flame` |
| goal | `target` |
| winner / achievement | `trophy` |
| award | `award` |
| safe / protected | `shield-check` |
| locked | `lock` |
| show | `eye` |
| hide | `eye-off` |
| filter | `funnel` |
| adjust | `sliders-horizontal` |
| sort | `arrow-up-down` |
| reload | `refresh-cw` |
| edit | `pen` |
| delete | `trash` |
| copy | `copy` |
| link | `link` |
| language / web | `globe` |
| light mode | `sun` |
| dark mode | `moon` |
| wifi | `wifi` |
| signal | `signal` |
| battery | `battery-full` |
| info | `info` |
| error alert | `circle-exclamation-point` |
| warning | `triangle-exclamation-point` |
| failed | `circle-x` |
| help | `circle-question-mark` |
| coffee | `coffee` |
| food | `utensils` |
| health | `stethoscope` |
| medicine | `pill` |
| fitness | `dumbbell` |
| lodging | `bed` |
| car | `car` |
| flight | `plane` |
| building / office | `building-complex` |
| work | `briefcase` |
| verified | `badge-check` |

## Old aliases → canonical

Aliases are still accepted and stored under the canonical name, but write the canonical name directly.

| Alias | Canonical |
|---|---|
| `home` | `house` |
| `more-horizontal` | `ellipsis` |
| `more-vertical` | `ellipsis-vertical` |
| `alert-circle`, `circle-alert` | `circle-exclamation-point` |
| `alert-triangle` | `triangle-exclamation-point` |
| `help-circle` | `circle-question-mark` |
| `x-circle` | `circle-x` |
| `check-circle-2` | `circle-check` |
| `user-circle` | `circle-user` |
| `filter` | `funnel` |
| `trash-2` | `trash` |
| `edit` | `square-pen` |
| `line-chart` | `chart-line` |
| `pie-chart` | `chart-pie` |
| `history` | `rotate-ccw-clock` |
| `building-2` | `building-complex` |

## Brand logos (simple-icons)

`whatsapp`, `instagram`, `facebook`, `x`, `tiktok`, `youtube`, `telegram`, `github`, `figma`, `spotify`, `gmail`, `googlemaps`, `shopee`. LinkedIn is not available: use text.

```js
const b = add(null, {type:'board', name:'Icons / Example · mobile · Clear', x:0, y:0, width:390, height:844, screen:'mobile'});
const row = add(b, {type:'frame', name:'Icon row', layout:'row', gap:16, padding:20, align:'center'});
const box = add(row, {type:'frame', name:'Icon container', layout:'row', width:48, height:48, radius:12, justify:'center', align:'center', fills:[{type:'solid', color:'#0F766E14'}]});
add(box, {type:'icon', lib:'lucide', icon:'truck', size:24, color:'#0F766E'});
const rating = add(row, {type:'frame', name:'Rating', layout:'row', gap:4, align:'center'}); // stars + text value
for (let i = 0; i < 5; i++) add(rating, {type:'icon', name:'Star '+(i+1), lib:'lucide', icon:'star', size:16, color:'#F5B700', filled:true});
add(rating, {type:'text', name:'Value', content:'4.8', family:'Inter', size:14, lineHeight:20, weight:600, color:'#101828'});
add(row, {type:'icon', lib:'simple-icons', icon:'whatsapp', size:24});
const [m] = iconSearch('receipt', {lib:'lucide', limit:1});
add(row, {type:'icon', lib:m.lib, icon:m.icon, size:20, color:'#475467'});
```
