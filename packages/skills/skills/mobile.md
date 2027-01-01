# Lakar: mobile app

Board 390 wide (`screen:'mobile'`), 844 tall or more; board children stack in a column (no `layout`).

Dark mode (Night): `Palette({bg,sub:surface,line,line2,t1,t2,t3` from the dark neutrals`, acc` dark variant`, tint, field:raised, deep, on:'#0B0C0F', ok:'#4ADE80', warn:'#FBBF24', bad:'#F87171', acc2, data})`; cards = surface.

## Height and bottom zone

The board is `height:'hug'` while you build (`create_board`), then locked in the last execute: `H` = `measuredHeight`, at least 844 (more content → ONE board `390 × H`, no `duplicate`, `scrollY`, `Scroll /`). Zones from H: `Overlay / Tab bar` y `H-98`, action bar y `H-34-height`, home indicator y `H-34`; the last content ends ≥ 24 above them. Other phones (360, 412, 430): width as requested, same rules.

## Structure

- **Status bar** 54 (exact name `Status bar`): time left, `signal`/`wifi`/`battery-full` 16 right, horizontal padding 24. **Home indicator** 34 (exact name), a centered 134 × 5 line.
- **One wrapper** `Content` (column, `width:'fill'`, horizontal padding 20; children add none of their own).
- **Header** ≤ 64: avatar photo 40 (if there is a user) + greeting `title` (or screen title `title-lg`) + at most two 44 `IconButton /`; same title style across a flow. Section header: h4 + accent `Link /` right.
- **Cards/lists:** card padding 16–20; highlight on a brand field + metric `Badge`. List rows 56–72: thumbnail 48–56 (40 icon container only for actions/settings), label title + body-sm meta, state on the right (done = success `circle-check`, upcoming = chevron).
- **Photos:** covers/thumbnails of real content = photos; text on top gets a dark layer. Top visual ≤ ±280 tall.
- **No duplication:** an item appears once per screen; a docked bar shows what is running → the highlight shows something else (next up, summary).
- **Rings/charts** from `ellipse` arcs: track (`inner`, tint) + progress (`startDeg`, `sweepDeg` = percent × 360) in a `layout:'none'` frame; one arc per series + a value / target legend.
- **Tab bar** 3–5 items: icon 24 + `tab` label; active = accent + tint pill. Floating = absolute `Overlay / Tab bar` (width 350, x 20). A bar docked above it = raised `Overlay /` + thin accent progress. **Fixed bottom bar** = `Overlay / Bottom bar` padding 16 20, total + 56 fill button.
- **First screen** (844) holds the core of the request: main action, key content, the start of each part. Lists show ≥ 3 whole items; no half-visible cards.
- **Effect field** (`color`): in onboarding, a cover or the highlight card; `path` waves, `ellipse` rings or particles.

## Execute flow

`create_board` (`height:'hug'` board, wrapper `Content` = `keep.w`), then one block per execute: palette + status bar + header; highlight; one list/section; … Don't guess the height: the last execute locks `height` from `measuredHeight` and places the bottom bar at `H-98` (no bar: only the Home indicator at `H-34`). `LC-12` then asks for an exact height N → `update(b,{height:N})` + move the zones to N.

## Tested example

Home of a language course app, Friendly archetype (signature move: weekly goal ring split by skill, tied directly to the continue button; lists show states):

```text
create_board({"kind":"mobile","name":"Lingo / Home","sections":["Status bar","Header","Card / Goal","Lessons today","Review hard words","Tab bar"]})
```

```js
Palette({acc:'#4F46E5',tint:'#4F46E514',field:'#EEF0FE',deep:'#312E81',acc2:'#A16207',data:['#4F46E5','#8B93F8','#A16207']},{h:'DM Sans',b:'DM Sans',m:'DM Mono'});
update(keep.board,{fills:fill(C.bg)});
const sb=Build(keep.s.statusBar,{layout:'row',height:54,padding:[0,24],align:'center',justify:'space-between'});
T(sb,'Time','09:41','label');
const sig=Row(sb,'Signal',{gap:6}); for(const i of ['signal','wifi','battery-full']) I(sig,i,16,C.t1);
const hd=Build(keep.s.header,{layout:'row',align:'center',justify:'space-between'});
const hi=F(hd,'Greeting',{gap:4});
T(hi,'Day','Thursday, May 14','body-sm',{color:C.t3});
T(hi,'Title','Hi, Priya','title');
const ib=Row(hd,'IconButton / Notifications',{width:44,height:44,radius:9999,justify:'center',stroke:line()});
I(ib,'bell',20,C.t1);
```

Highlight card: split ring + comparison. Effects only when an expressive mood is asked for; otherwise plain `fill(C.field)`:

```js
const card=Build(keep.s.goal,{padding:16,gap:16,radius:24,clip:true,shadows:[{x:0,y:4,blur:16,color:'#10182814'}],
 fills:[...fill(C.field),{type:'mesh',columns:2,rows:2,colors:['#DDE1FD',C.field,C.field,'#F5ECD7']},{type:'noise',opacity:0.05,seed:3}]});
const fx=F(card,'Crop / Contours',{position:'absolute',x:0,y:0,width:350,height:224,layout:'none',clip:true});
for(let i=0;i<9;i++){const r=64+i*20;
 add(fx,{type:'ellipse',name:'Contour / '+(i+1),position:'absolute',x:64-r,y:64-r,width:2*r,height:2*r,stroke:{color:C.acc+(48-i*4).toString(16).padStart(2,'0'),width:1,align:'center'}});}
// Veil ellipse (last child of Crop) under all card text
add(fx,{type:'ellipse',name:'Veil',position:'absolute',x:-56,y:-24,width:464,height:220,blur:32,fills:fill(C.field+'B3')});
const top=Row(card,'Top',{width:'fill',gap:20});
const ring=F(top,'Ring / Goal',{layout:'none',width:96,height:96});
add(ring,{type:'ellipse',name:'Track',width:96,height:96,inner:0.8,fills:fill('#4F46E524')});
let deg=0; // 90 of 150 minutes = 60%: listening 45 (30%), speaking 30 (20%), vocabulary 15 (10%)
for(const [n,pct,c] of [['Listening',30,C.data[0]],['Speaking',20,C.data[1]],['Vocabulary',10,C.data[2]]]){
 add(ring,{type:'ellipse',name:'Series / '+n,width:96,height:96,inner:0.8,startDeg:deg,sweepDeg:pct*3.6,fills:fill(c)}); deg+=pct*3.6;
}
const mid=F(ring,'Center',{position:'absolute',x:0,y:0,width:96,height:96,justify:'center',align:'center'});
T(mid,'KPI / Value','60%','title',{numeric:'tabular'});
const lg=F(top,'Legend',{width:'fill',gap:4});
T(lg,'Label','Study minutes this week','body-sm',{color:C.t2});
T(lg,'Value','90 of 150','h4',{numeric:'tabular'});
Badge(lg,'+20 vs last week','success','trending-up');
const sr=Row(card,'Series',{width:'fill',gap:12});
for(const [n,v,c] of [['Listening','45',C.data[0]],['Speaking','30',C.data[1]],['Vocabulary','15',C.data[2]]]){
 const it=Row(sr,'Legend / '+n,{gap:6}); add(it,{type:'ellipse',name:'Dot',width:8,height:8,fills:fill(c)});
 T(it,'Text',n+' '+v,'caption',{color:C.t2});
}
Btn(card,'Continue Unit 4','primary',{width:'fill'});
```

Section = header + a list that shows states; lists with the same pattern may share one execute:

```js
const Sec=(id,t,rows)=>{const sec=Build(id,{gap:12});
 const sh=Row(sec,'Section header',{width:'fill',justify:'space-between'});
 T(sh,'Title',t,'h4'); T(Row(sh,'Link / All',{height:44,justify:'center'}),'Label','See all','label',{color:C.acc}); // 44 target
 const list=F(sec,'List',{width:'fill',gap:8});
 for(const [ic,j,m,st] of rows){const on=st==='next', off=st==='done'||st==='lock';
  const r=Row(list,'Item / '+j,{width:'fill',gap:12,padding:12,radius:20,fills:fill(on?C.tint:C.bg),stroke:line(on?C.acc:C.line)});
  const box=Row(r,'Icon',{width:40,height:40,radius:8,justify:'center',fills:fill(on?C.acc:off?C.sub:C.tint)}); I(box,ic,20,on?C.on:off?C.t3:C.acc);
  const tx=F(r,'Text',{width:'fill',gap:2});
  T(tx,'Title',j,'label',{color:off?C.t2:C.t1}); T(tx,'Meta',m,'body-sm',{color:on?C.t2:C.t3});
  if(on) Badge(r,'Up next','accent'); else I(r,{done:'circle-check',todo:'chevron-right',lock:'lock'}[st],20,st==='done'?C.ok:C.t3);}};
Sec(keep.s.lessonsToday,'Lessons today',[['headphones','Listening: at the station','Unit 4 · 12 min · 92%','done'],['message-circle','Buying a train ticket','Unit 4 · 15 min','next'],['book-open','Travel vocabulary','Unit 4 · 8 min','todo'],['list-checks','Unit quiz','Unit 4 · 10 questions','lock']]);
Sec(keep.s.reviewHardWords,'Review hard words',[['repeat','Directions and platforms','14 words · 3 days ago','todo'],['ticket','Prices and tickets','9 words · 5 days ago','todo'],['clock','Departure times','11 words · last week','todo']]);
```

Lock the height + floating tab bar (active tab = accent + tint pill) + home indicator:

```js
const b=keep.board,H=Math.max(844,get(b).measuredHeight); // content + 24 + tab bar skeleton 98
update(b,{height:H}); remove(keep.s.tabBar);
const tb=Row(b,'Overlay / Tab bar',{position:'absolute',x:20,y:H-98,width:350,height:64,padding:[0,8],radius:24,fills:fill(C.bg),stroke:line(),shadows:[{x:0,y:4,blur:16,color:'#10182814'}]});
for(const [ic,l,on] of [['house','Home',1],['book-open','Courses',0],['mic','Practice',0],['user','Profile',0]]){
 const t=F(tb,'Tab / '+l,{width:'fill',height:48,gap:2,justify:'center',align:'center',radius:9999,fills:fill(on?C.tint:C.bg)});
 I(t,ic,24,on?C.acc:C.t3); T(t,'Label',l,'tab',{color:on?C.acc:C.t3});
}
const hm=Row(b,'Home indicator',{position:'absolute',x:0,y:H-34,width:390,height:34,justify:'center'});
add(hm,{type:'rect',name:'Line',width:134,height:5,radius:9999,fills:fill(C.t1)});
b
```
