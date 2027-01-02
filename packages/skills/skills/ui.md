# Lakar: ui

## Controls

- Primary button 48 (toolbar 40); secondary outline/sub background; ghost accent text. IconButton 44 (desktop 40) and chip 32, radius full.
- `Badge` sm by default (rows, lists, tables, meta); md only beside a title ≥ 18 or in a card header. On a dark surface in a light board: 6th argument = the surface color (e.g. `C.deep`).
- Icon container: tint + accent icon, or solid accent + `C.on` icon (emphasis). Avatar 32/40/48 = photo of the person (small initials as fallback). Logo: 32 accent container + icon + h4 wordmark, not a path.

## Forms

Label above the field (`label`, gap 8); `Input /` 48 radius 8; placeholder `t3`; help text `body-sm` `t2` below; 16 between fields. Error = danger line + `circle-exclamation-point` + danger `body-sm` message below.

## Cards and depth

- Card: padding 24 (mobile 16), radius 12, border; the header may hold a metric `Badge`. Inside a card: rows or tint fields, not more cards; section titles sit outside cards.
- One personality per board: radius, density and one kind of depth (line, shadow or tonal); daily tools firm, consumer products soft. Layered shadows fall downward: a 1 px low-alpha ring (`spread:1`) + 2–3 layers with growing blur and shrinking alpha.
- Feature card: card → panel → product fragment; the panel fills the lower 60–65% and is cut by the card edge (`Crop /`).

## Tables

Header 40 (`caption` `t3` on `sub`), rows 56 (dense 44) with a bottom line. Each cell = a frame (fixed width or `width:'fill'`) holding its text, same column widths in header and rows; numbers right-aligned, tabular.

## Photos

- Required for real content (people, places, food, products, media): heroes, covers, content cards, thumbnails, avatars; not for feature icons. Queries are 2–3 visual English nouns (`coffee beans bag`; people = `<role> portrait`). Choose from previews: clear subject, in color, contemporary, different per item.
- `const p=photo('<ref>')` (literal) → `fills:[{type:'image',assetId:p.assetId,fit:'cover'}]` on a fixed-size `Image / …`; at most 6 new photos per execute; credits only in the summary. Content photos get a 1 px inner line `#0000001A` (light) / `#FFFFFF1A` (dark); logos don't.

## Tested example

List rows with states: fill text column, `t2` meta on tint, `Badge` sm, concentric icon container (radius 20 = 8 + padding 12); `Badge` on `C.deep` uses the 6th argument:

```js
const p=place(390,334);
const b=add(null,{type:'board',name:'Example / Loans · mobile · Clear',x:p.x,y:p.y,width:390,height:334,screen:'mobile',expectedSize:{width:390,height:334},fills:fill(C.bg)});
const list=F(b,'Loan list',{width:'fill',padding:20,gap:8});
for(const [ic,j,m,st,tone] of [['book-open','The Salt Road','Due Nov 21 · 3 days left','On loan','accent'],['clock','Paper Harbor','2 days late · $4.00 fine','Overdue','danger'],['circle-check','A Field of Lanterns','Returned Nov 9','Done','success']]){
 const hot=tone==='accent';
 const r=Row(list,'Item / '+j,{width:'fill',gap:12,padding:12,radius:20,fills:fill(hot?C.tint:C.bg),stroke:line(hot?C.acc:C.line)});
 const w=Row(r,'Icon',{width:40,height:40,radius:8,justify:'center',fills:fill(hot?C.acc:C.sub)}); I(w,ic,20,hot?C.on:C.t2);
 const tx=F(r,'Text',{width:'fill',gap:2});
 T(tx,'Title',j,'label',{width:'fill'}); T(tx,'Meta',m,'body-sm',{width:'fill',color:C.t2});
 Badge(r,st,tone);
}
const hl=Row(list,'Highlight / Membership',{width:'fill',gap:12,padding:16,radius:20,fills:fill(C.deep)});
T(hl,'Text','Member until March 2027','label',{width:'fill',color:C.on});
Badge(hl,'Premium','accent','star','sm',C.deep);
b
```
