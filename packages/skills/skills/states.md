# Lakar: states

Optional: parts that change on a click without leaving the board: carousel, tabs, accordion, menu, toggle.

## How it works

- A board holds **switches**: `update(board,{switches:[{id:'tabs',name:'Plan tabs',states:['Monthly','Yearly'],initial?,loop?,autoMs?}]})`. The list is replaced whole. `id`: letters, digits, `-`, `_`; 2–50 unique state names. `loop` lets next after the last go to the first; `autoMs` (from 500) moves it by itself while playing.
- Any layer except the board says how it looks per state: `stateStyles:[{switch,states:[…],props?,hidden?:true,durationMs?,delayMs?,easing?}]`. `props` are keyframe values (opacity, translate, rotate, scale, fill, color, width, height …; hex colors). Default 300 ms; 0 = at once.
- Clicks move it: `setInteractions(id,[{id:'8 chars',trigger:'click',action:{kind:'setSwitch',switchId,to:'Yearly'}}])`, or `step:'next'|'previous'`. `{kind:'scrollTo',nodeId}` scrolls the board to a layer.
- **The layer's own values are its look in every state without an entry.** Design the first state normally, then add entries for the other states only.
- Panels that share a place: put `hidden:true` on each panel for the *other* states. A hidden layer takes no space; the new one fades in.
- `opacity:0` keeps the space and lets clicks through.
- A switch works on its own board only; an id the board doesn't have is ignored. Instances follow the switches of the board they are on.

## Carousel

Slides in one track inside a `Crop /` window; each state moves the track by one slide plus the gap.

```js
const p=place(1200,700),b=add(null,{type:'board',name:'Example / Carousel · landing · Clear',x:p.x,y:p.y,width:1200,height:'hug',screen:'landing',fills:fill(C.bg)});
update(b,{switches:[{id:'slides',name:'Slides',states:['1','2','3'],loop:true,autoMs:6000}]});
const s=F(b,'Section / Stories',{width:'fill',padding:[64,80],gap:24}),win=Row(s,'Crop / Slides',{width:1040,clip:true}),track=Row(win,'Track',{gap:24});
['Leeds ships before noon','Porto cut returns in half','Oslo plans one week ahead'].forEach((t,i)=>{const c=F(track,'Slide / '+(i+1),{width:1040,height:320,padding:40,radius:16,justify:'end',fills:fill(C.sub)});T(c,'Title',t,'h2');});
update(track,{stateStyles:[1,2].map(i=>({switch:'slides',states:[String(i+1)],props:{translate:[-1064*i,0]},durationMs:450,easing:'easeInOut'}))});
const bar=Row(s,'Controls',{gap:12}),go=(id,key,action)=>setInteractions(id,[{id:key,trigger:'click',action:{kind:'setSwitch',switchId:'slides',...action}}]);
go(Btn(bar,'Previous','secondary'),'SlidPrev',{step:'previous'});go(Btn(bar,'Next','secondary'),'SlidNext',{step:'next'});
[1,2,3].forEach(i=>{const hit=Row(bar,'Button / Dot '+i,{width:44,height:44,justify:'center'}),on=i===1;
 const dot=add(hit,{type:'rect',name:'Dot',width:8,height:8,radius:4,fills:fill(on?C.acc:C.t3)});
 update(dot,{stateStyles:[on?{switch:'slides',states:['2','3'],props:{fill:C.t3}}:{switch:'slides',states:[String(i)],props:{fill:C.acc}}]});go(hit,'SlidDot'+i,{to:String(i)});});
```

## Tabs

```js
const p=place(800,500),b=add(null,{type:'board',name:'Example / Tabs · app · Clear',x:p.x,y:p.y,width:800,height:'hug',screen:'app',fills:fill(C.bg)}),names=['Overview','Pricing','Reviews'];
update(b,{switches:[{id:'tabs',name:'Product tabs',states:names}]});
const s=F(b,'Section / Product',{width:'fill',padding:40,gap:24}),bar=Row(s,'Tabs',{gap:8});
const text=['Tracks every parcel from pickup to door.','$24 per seat each month, billed yearly.','4.8 from 312 teams since March.'];
names.forEach((n,i)=>{const rest=names.filter(x=>x!==n);
 const tab=Row(bar,'Tab / '+n,{height:44,padding:[0,16],radius:8,fills:fill(i?C.bg:C.tint)});T(tab,'Label',n,'label');
 update(tab,{stateStyles:[{switch:'tabs',states:i?[n]:rest,props:{fill:i?C.tint:C.bg},durationMs:150}]});
 setInteractions(tab,[{id:'TabOpen'+i,trigger:'click',action:{kind:'setSwitch',switchId:'tabs',to:n}}]);
 const panel=F(s,'Panel / '+n,{width:'fill',gap:8});T(panel,'Title',n,'h3');T(panel,'Body',text[i],'body',{width:'fill'});
 update(panel,{stateStyles:[{switch:'tabs',states:rest,hidden:true,durationMs:200}]});});
```

## More

- **Toggle** (menu, accordion, FAQ): two states with `loop:true`, `states:['Closed','Open']`, and `step:'next'` on the button. The menu or answer: `stateStyles:[{switch,states:['Closed'],hidden:true}]`; the chevron: `props:{rotate:180}` for `['Open']`. One switch per accordion row that opens by itself; one switch for all rows when only one may be open.
- A menu over content is an absolute `Overlay / Menu`, last in its parent.
- In a list of `stateStyles` a later entry wins for the same value; a hover animation wins over a state.

## Checking

- `screenshot`, `check`, PNG and SVG show the initial states only. To look at another state, set `initial` to it, take the screenshot, and set it back.
- `listFlows()` → `missingTargets`: switches, states or layers that an action names but the board doesn't have.
- Clicks can't be tried from here: ask the user to press Play or Present, and say what to click.
- React export of the whole board plays like the board: states, timers, and clicks with `setSwitch`, `scrollTo` or `openLink`. Flutter, and a layer exported without its board, keep the first states.
