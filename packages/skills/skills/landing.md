# Lakar: landing page

Board `1440` (`screen:'landing'`, `height:'hug'`): height = content; never set `height`.

## Structure

- Wrapper `Page` (column, `width:'fill'`) in the board; each `Section / …` full width, horizontal padding 80; 12-column grid, content 1280, gutter 24.
- **Navbar 72:** logo left, 3–5 body-sm `Link /`, secondary + primary button (height 40) right; bottom line.
- **Hero ≥ 640** on `C.field` or white: display headline ≤ 3 lines claiming a result; body-lg subtitle ≤ 2 lines; primary + secondary CTA; small reassurance line (guarantee, shipping). Visual = a child frame of the hero, blended into it: mood photo (`Image /` ≥ 520, radius 16–24) + 1–2 `Overlay /` data cards (required if photos are requested), or a whole product mockup (bottom padding ≥ 64; too much → fewer rows, no `Crop /`); not a framed card in its own column.
- **Effect field** (`color`): 12–24 lines/contours/particles in an absolute `Crop /` the size of the field (`clip:true`, first child), ≥ ⅔ of the width. Other sections with requested effects: a faint echo, same palette. Progress rings may be `conic`.
- **Section header:** h2 → body-lg t2, width ≤ 720; left or centered, consistently.
- **Rhythm:** neighbors differ in structure (bento, text + visual, steps, comparison table, brand field); white → `C.field` → white → `C.deep` backgrounds (light text, one section). Grids of ≥ 3 cards: one card differs in width, emphasis or non-text content.
- **Feature/step cards:** icon 24 in a 48 container, h4, body-sm, one compared detail (number, duration, price) or `Badge`. Staged flow: markers + connecting line, current stage highlighted.
- **People:** portrait photo (`Image /` 240–320) or avatar 48–64; quote with a before → after result, name, role/business, city; one highlighted (field/wider) or colored result metric.
- **Pricing/schedule:** 2–4 tiers/slots; one featured in a single way (`C.deep` + light text + md shadow, or accent border) + `Badge`, its CTA primary, others secondary. State of each option (quota, date, sold out). Price h1/display-lg tabular, `check` features, CTAs bottom-aligned (`justify:'space-between'`); same intent = same CTA label.
- **Character:** one big-number moment (`Display /` 72/80 + unit + comparison) as proof, not a stats strip; the `C.deep` section holds the strongest content (number, quote, comparison). Neighboring columns equally tall and filled, visuals as tall as their text; no half-empty section.
- **Closing CTA** (may be `Extra /`) and **footer:** logo + one sentence, 3–4 link columns, copyright; social = simple-icons logos or text.

## Execute flow

`create_board` = hug board + `Page` + all planned sections (footer last) as skeletons in `keep.s`. Then one block per execute, top down: navbar; hero text; hero visual; section header; one row of cards; …; `Build(keep.s.x,{…})` in its section's first block + `check` fixes. Close: review → fixes + drop `[WIP] ` (leftover `[Skeleton] ` → LC-33).

## Tested example

Skeleton (shortened):

```text
create_board({"kind":"landing","name":"Morning Beans / Home","sections":["Navbar","Section / Hero","Section / Features"]})
```

Navbar 72:

```js
const nav=Build(keep.s.navbar,{layout:'row',height:72,padding:[0,80],align:'center',justify:'space-between',stroke:{...line(),sides:['bottom']}});
const logo=Row(nav,'Logo',{gap:12});
const mark=Row(logo,'Logo / Mark',{width:32,height:32,radius:8,justify:'center',fills:fill(C.acc)});
I(mark,'coffee',20,C.on);
T(logo,'Wordmark','Morning Beans','h4');
const links=Row(nav,'Links',{gap:32});
for(const l of ['How it works','Origins','Pricing']) T(links,'Link / '+l,l,'body-sm',{color:C.t2,weight:500});
const act=Row(nav,'Actions',{gap:12});
Btn(act,'Sign in','secondary',{height:40,padding:[0,16]});
Btn(act,'Try a sample','primary',{height:40,padding:[0,16]});
```

Hero text on a brand field (signature move: schedule mockup below):

```js
// minHeight 876 = Crop / Contours height, fixed on purpose; effects only on request, else fill(C.field)
const hero=Build(keep.s.hero,{minHeight:876,padding:[96,80],gap:64,align:'center',clip:true,fills:[...fill(C.field),
 {type:'mesh',columns:3,rows:2,colors:['#CDE8E4',C.field,'#F4E7C8',C.field,C.field,'#D3EBE7']},{type:'noise',opacity:0.05,seed:11}]});
// 16 contours, dipping at the text zone
const fx=F(hero,'Crop / Contours',{position:'absolute',x:0,y:0,width:1440,height:876,layout:'none',clip:true});
for(let i=0;i<16;i++){const y=60+i*26,k=i%5===2;
 add(fx,{type:'path',name:'Contour '+(i+1),d:`M0 ${y} C 420 ${y+40} 300 ${y+420} 720 ${y+430} S 1020 ${y+40} 1440 ${y}`,viewBox:[0,0,1440,756],width:1440,height:756,stroke:{color:C.acc+(k?'80':(16+i*2).toString(16).padStart(2,'0')),width:k?1.5:1,align:'center'}});}
// Veil: last child of Crop, covers all hero text
add(fx,{type:'ellipse',name:'Veil',x:120,y:0,width:1200,height:560,blur:48,fills:fill(C.field+'E6')});
const copy=F(hero,'Hero / Text',{width:800,gap:24,align:'center'});
T(copy,'Overline','BEANS FOR CAFÉS','overline',{color:C.acc});
T(copy,'Headline','Fresh beans every Monday, roasted 72 hours earlier','display-lg',{width:'fill',align:'center'});
T(copy,'Subtitle','Set schedule, roast and amount per branch; billing follows use.','body-lg',{width:640,align:'center',color:C.t2});
const cta=Row(copy,'CTA',{gap:12,padding:[8,0,0,0]});
Btn(cta,'Try a sample');
Btn(cta,'See the schedule','secondary');
T(copy,'Note','First 3 deliveries ship free · stop anytime','body-sm',{color:C.t3});
```

Hero visual, whole 3-row mockup:

```js
const app=F(keep.s.hero,'Mockup / Dashboard',{width:1040,padding:24,gap:20,radius:16,fills:fill(C.bg),stroke:line(),shadows:[{x:0,y:4,blur:16,color:'#10182814'}]});
const top=Row(app,'Header',{width:'fill',justify:'space-between'});
T(top,'Title','This week’s deliveries','h4');
const meta=Row(top,'Meta',{gap:8});
Badge(meta,'36.5 kg · +4 kg vs last week','success','trending-up');
Badge(meta,'Roasted Friday','accent','flame');
const rows=F(app,'List',{width:'fill'});
// done, next (hot), warning
for(const [n,k,q,st,tone,ic,hot] of [['Terrace Café, Leeds','Gayo · medium','12 kg','Here Monday','success','circle-check',0],['Brew Room, York','Kintamani · light','8 kg','Packed','accent','package',1],['Corner Ember, Hull','Toraja · medium-dark','6.5 kg','2 days left','warning','triangle-exclamation-point',0]]){
 const r=Row(rows,'Row / '+n,{width:'fill',height:56,gap:16,padding:[0,12],radius:8,fills:fill(hot?C.tint:C.bg)});
 const w=Row(r,'Icon',{width:32,height:32,radius:8,justify:'center',fills:fill(hot?C.acc:C.sub)}); I(w,ic,16,hot?C.on:C.t2);
 // cell = frame with text (aligned columns)
 for(const [c,v,wd,o] of [['Branch',n,'fill',{weight:500}],['Beans',k,200,{color:C.t2}],['Amount',q,64,{numeric:'tabular'}]]) T(F(r,'Cell / '+c,{width:wd}),c,v,'body-sm',{width:'fill',...o});
 const sc=Row(r,'Status',{width:136,justify:'end'}); Badge(sc,st,tone);
}
```

Header:

```js
const s=Build(keep.s.features,{padding:[128,80],gap:48});
const head=F(s,'Section header',{width:720,gap:16});
T(head,'Overline','HOW IT WORKS','overline',{color:C.acc});
T(head,'Title','From roaster to bar in three days','h2',{width:'fill'});
T(head,'Description','Each delivery lists roast date, profile, recipe.','body-lg',{width:'fill',color:C.t2});
```

Bento row: wide card (compared stock + timeline) + two narrow (one emphasized), not three twins:

```js
const grid=Row(keep.s.features,'Grid',{width:'fill',gap:24,align:'stretch'});
const big=F(grid,'Card / Schedule',{width:'fill',padding:32,justify:'space-between',radius:12,fills:fill(C.field)});
const bt=F(big,'Text',{width:'fill',gap:12});
T(bt,'Title','The schedule follows each branch’s stock','h4',{width:'fill'});
T(bt,'Description','Till stock resizes the next delivery in time.','body-lg',{width:560,color:C.t2});
const st=F(big,'Stock',{width:'fill',padding:16,gap:12,radius:8,fills:fill(C.bg)});
const sr=Row(st,'Row',{width:'fill',justify:'space-between'});
T(sr,'Label','Terrace Café stock','body-sm',{color:C.t2}); Badge(sr,'3.1 of 12 kg · out Thursday','warning','triangle-exclamation-point');
const bar=Row(st,'Bar',{width:'fill',height:8,radius:9999,fills:fill(C.line)});
add(bar,{type:'rect',name:'Fill',width:196,height:8,radius:9999,fills:fill(C.warn)}); // 3.1/12 ≈ 26% × 760
const tl=Row(big,'Timeline',{width:'fill',gap:12});
for(const [d,t,on] of [['Fri','Roast',1],['Sat','Rest',1],['Sun','Pack',1],['Mon','At the café',0]]){
 const c=F(tl,'Step / '+t,{width:'fill',padding:16,gap:4,radius:8,fills:fill(on?C.bg:C.acc)});
 T(c,'Day',d,'caption',{color:on?C.t3:C.on});
 T(c,'Status',t,'label',{color:on?C.t1:C.on});
}
const side=F(grid,'Side',{width:400,gap:24});
for(const [ic,j,dsc,det,tone,hot] of [['flame','A roast profile per menu','Espresso, filter and milk get own curves.','3 profiles','accent',1],['receipt','Billing follows use','A quiet month lowers the bill.','−6% vs Q1','success',0]]){
 const k=F(side,'Card / '+j,{width:'fill',padding:24,gap:12,radius:12,stroke:line(),...(hot?{shadows:[{x:0,y:4,blur:16,color:'#10182814'}]}:{})});
 const hd=Row(k,'Head',{width:'fill',justify:'space-between'});
 const w=Row(hd,'Icon',{width:48,height:48,radius:12,justify:'center',fills:fill(hot?C.acc:C.tint)}); I(w,ic,24,hot?C.on:C.acc);
 Badge(hd,det,tone,undefined,'md');
 T(k,'Title',j,'h4');
 T(k,'Description',dsc,'body-sm',{width:'fill',color:C.t2});
}
```

Closing:

```js
update(keep.board, {name:'Morning Beans / Home · landing · Clear'});
```
