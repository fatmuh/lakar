# Lakar: web apps and dashboards

Board exactly the requested size (default `1440 × 900`, `screen:'app'`; `width`/`height` in `create_board`), content fits without scrolling; long dashboard → `height:'hug'`. Tablet (< 1000): icon rail 72, padding 24, KPIs in 2 columns, panels stacked. Screens ≥ 1920 (TV): type ×1.25–1.5. Board child: one `Row` `App` (`width:'fill'`, `height:'fill'`, `align:'stretch'`) holding the sidebar + workspace.

## Structure

- **Page background** neutral, shifted 2–4% toward the accent hue (e.g. `#F3F6F5` for teal); white cards with a 1 px line + sm shadow.
- **Sidebar 248** (padding 16, white, right line): logo + name, then navigation groups with an `overline` t3 label. Items 40 (icon 20 + label, radius 8); active = solid accent fill + `C.on` icon/text, not just a tint or bold. Counts = sm `Badge` at the item's right. Bottom: organization/user.
- **Workspace** padding 32, gap 24. **Header 48–64:** `title-lg` screen title + t2 context line; right: context pickers (period, branch) as 40 `Input /` with `chevron-down`, search, one primary button.
- **KPIs** in one row of 3–4 cards: one main KPI with a `C.deep` (or accent) fill, light text, the largest value, a sparkline or small area; the others white or tinted. Each KPI: label, tabular `KPI / Value` + small t3 unit, delta `Badge` + comparison. KPI cards aren't twins: size, fill or mini chart differs.
- **Varied charts,** form follows data: stacked/grouped bars for composition (`rect`, top corners 4), gradient area for trends (accent to transparent under the line), sparklines in KPIs. A single thin line is only a supplement. Axis labels caption t3; the current/peak value is marked (today's bar solid, others lighter).
- **Tables** (cell structure: `ui`): numbers with small units; status = `Badge` with a dot (`dot`); problem rows tinted warning/danger; relative time ("2 hours ago").
- **State panel** (if there is room): what needs action (overdue, running low, awaiting approval) with status icon and time.
- Card grid: frame `layout:'grid'` + `gridTemplateColumns:[{fr:1},{fr:1},{fr:1}]` (wide card `gridColumn:{span:2}`), gap 24, card padding 20–24, radius 12. Bottom row and charts `height:'fill'` (use the full height).

## Signs of dashboard slop

All cards white + thin line + one blue accent; thin line charts without area or legend; KPIs without delta and comparison; sidebar without a firm active marker; four twin KPIs; tables without states; large empty space at the bottom.

## Execute flow

In steps (live): `create_board` (`Sidebar` = left column, the last area fills the remaining height), then one block per execute with `Build` in place: palette + sidebar; header; KPIs; bottom row; finally all `check` + review findings together.

## Tested example

Operations dashboard of a laundry chain, Dense archetype (signature move: main KPI on a dark brand field with a sparkline, daily volume stacked by service; the table shows states):

```text
create_board({"kind":"app","name":"Foldwell / Overview","sections":["Sidebar","Header","KPI","Bottom row"]})
```

```js
Palette({sub:'#F3F6F5',field:'#E3F1EF',acc2:'#7C3AED',data:['#0F766E','#5EB8AE','#7C3AED']},{h:'Inter',b:'Inter',m:'IBM Plex Mono'});
update(keep.board,{fills:fill(C.sub)});
// Sidebar: labeled groups, active item = solid accent fill
const sb=Build(keep.s.sidebar,{padding:16,gap:24,fills:fill(C.bg),stroke:{...line(),sides:['right']}});
const lg=Row(sb,'Logo',{gap:12,padding:[4,8]});
const mk=Row(lg,'Logo / Mark',{width:32,height:32,radius:8,justify:'center',fills:fill(C.acc)}); I(mk,'shirt',18,C.on);
T(lg,'Wordmark','Foldwell','h4');
for(const [g,items] of [['Operations',[['layout-dashboard','Overview',1,''],['shopping-bag','Orders',0,'12'],['truck','Pickups',0,'']]],['Reports',[['chart-column','Revenue',0,''],['users','Customers',0,'']]]]){
 const gr=F(sb,'Group / '+g,{width:'fill',gap:4});
 T(Row(gr,'Group label',{padding:[0,12,4,12]}),'Label',g.toUpperCase(),'overline',{color:C.t3});
 for(const [ic,l,on,n] of items){const it=Row(gr,'Nav / '+l,{width:'fill',height:40,gap:12,padding:[0,12],radius:8,fills:fill(on?C.acc:C.bg)});
  I(it,ic,20,on?C.on:C.t2); T(it,'Label',l,'label',{width:'fill',color:on?C.on:C.t1}); if(n) Badge(it,n,'neutral');}
}
```

Header:

```js
const hd=Build(keep.s.header,{layout:'row',align:'center',justify:'space-between'});
const ht=F(hd,'Title',{gap:4}); T(ht,'Title','Today’s overview','title-lg'); T(ht,'Context','Thursday, May 14 · 3 stores open','body-sm',{color:C.t2});
const ha=Row(hd,'Actions',{gap:12});
const sel=Row(ha,'Input / Store',{height:40,gap:8,padding:[0,12],radius:8,fills:fill(C.bg),stroke:line('#7D8798')}); // control border ≥ 3:1
I(sel,'store',16,C.t2); T(sel,'Value','All stores','body-sm'); I(sel,'chevron-down',16,C.t2);
Btn(ha,'New order','primary',{height:40,padding:[0,16]});
```

KPIs (palette from `keep`): the main one on a dark field + sparkline, the others white with a delta chip:

```js
const kp=Build(keep.s.kpi,{layout:'row',gap:24,align:'stretch'});
const k1=F(kp,'Card / Laundry processed',{width:360,padding:24,gap:12,radius:12,fills:fill(C.deep)});
T(k1,'Label','Laundry processed','label',{color:'#BFE3DE'});
const kr=Row(k1,'Value',{width:'fill',gap:16,justify:'space-between'});
const kv=Row(kr,'Number',{gap:6,align:'end'}); T(kv,'KPI / Value','486','title-lg',{size:40,lineHeight:48,color:C.on,numeric:'tabular'}); T(kv,'Unit','kg','body',{color:'#BFE3DE'});
add(kr,{type:'path',name:'Sparkline',d:'M0 34 L24 30 L48 32 L72 22 L96 24 L120 12 L144 6',viewBox:[0,0,144,40],width:144,height:40,stroke:{color:'#5EEAD4',width:2,align:'center'}});
Badge(k1,'+8.2% vs last Thursday','success','trending-up','sm',C.deep);
for(const [l,v,u,d,tone,ic] of [['New orders','73','orders','+11 vs yesterday','success','trending-up'],['Ready for pickup','28','orders','4 overdue','warning','clock'],['Average turnaround','21.4','hours','−2.1 hours vs target','success','trending-down']]){
 const k=F(kp,'Card / '+l,{width:'fill',padding:24,gap:12,radius:12,fills:fill(C.bg),stroke:line()});
 T(k,'Label',l,'label',{color:C.t2});
 const r=Row(k,'Value',{gap:6,align:'end'}); T(r,'KPI / Value',v,'title-lg',{size:40,lineHeight:48,numeric:'tabular'}); T(r,'Unit',u,'body',{color:C.t3});
 Badge(k,d,tone,ic);
}
```

The bottom row fills the remaining height: bars stacked by service + a table with states:

```js
const bw=Build(keep.s.bottomRow,{layout:'row',height:'fill',gap:24,align:'stretch'});
const ch=F(bw,'Card / Daily volume',{width:'fill',padding:24,gap:20,radius:12,fills:fill(C.bg),stroke:line()});
const chh=Row(ch,'Header',{width:'fill',justify:'space-between'});
T(chh,'Title','7-day volume by service (kg)','h4');
const lgd=Row(chh,'Legend',{gap:16});
for(const [n,c] of [['Wash and iron',C.data[0]],['Dry clean',C.data[1]],['Express',C.data[2]]]){const it=Row(lgd,'Legend / '+n,{gap:6});
 add(it,{type:'ellipse',name:'Dot',width:8,height:8,fills:fill(c)}); T(it,'Text',n,'caption',{color:C.t2});}
const bars=Row(ch,'Bars',{width:'fill',height:'fill',gap:20,align:'stretch'});
for(const [d,s1,s2,s3,now] of [['Fri',212,96,40],['Sat',248,120,52],['Sun',176,88,28],['Mon',230,104,44],['Tue',224,110,38],['Wed',240,116,46],['Thu',258,128,60,1]]){
 const col=F(bars,'Day / '+d,{width:'fill',gap:8,align:'center',justify:'end'});
 const st=F(col,'Stack',{width:'fill',radius:[4,4,0,0],clip:true});
 for(const [h,c] of [[s3,C.data[2]],[s2,C.data[1]],[s1,C.data[0]]]) add(st,{type:'rect',name:'Series',width:'fill',height:Math.round(h*0.8),fills:fill(now?c:c+'99')});
 T(col,'Label',d,'caption',{color:now?C.t1:C.t3});
}
const tb=F(bw,'Card / Ready for pickup',{width:520,padding:[24,0],gap:12,radius:12,fills:fill(C.bg),stroke:line()});
T(Row(tb,'Head',{width:'fill',padding:[0,24]}),'Title','Ready for pickup','h4');
const th=Row(tb,'Table header',{width:'fill',height:40,padding:[0,24],gap:16,fills:fill(C.sub)});
for(const [h,w,a] of [['Customer','fill','left'],['Weight',64,'right'],['Status',132,'right']]) T(F(th,'Cell / '+h,{width:w}),'Column',h,'caption',{width:'fill',align:a,color:C.t3}); // cell = frame
for(const [n,m,kg,st,tone,bad] of [['Elena Duarte','Market Street · 3 days','6.4','2 days late','warning',1],['Marcus Oyelaran','Hill Road · 5 hours','4.2','Ready','success',0],['Maple House 12','Delivery 4 pm · 1 hour','11.8','Scheduled','accent',0],['Tom Whitfield','Market Street · 2 days','3.6','1 day late','warning',1],['Salon Wren','Delivery 6:30 pm · 3 hours','9.2','Scheduled','accent',0],['Priya Raman','Dock Lane · 40 minutes','5.0','Ready','success',0]]){
 const r=Row(tb,'Row / '+n,{width:'fill',height:56,padding:[0,24],gap:16,fills:fill(bad?C.warn+'14':C.bg),stroke:{...line(),sides:['bottom']}});
 const tx=F(r,'Text',{width:'fill',gap:2}); T(tx,'Name',n,'label'); T(tx,'Meta',m,'caption',{color:bad?C.t2:C.t3});
 T(F(r,'Cell / Weight',{width:64}),'Weight',kg+' kg','body-sm',{width:'fill',align:'right',numeric:'tabular'});
 const sc=Row(r,'Status',{width:132,justify:'end'}); Badge(sc,st,tone,'dot');
}
keep.board
```
