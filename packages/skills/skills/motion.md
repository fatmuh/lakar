# Lakar: motion

Optional: animation, hover, scroll or pointer effects, or a playable copy of a site.

## When

- Animate to explain: what appeared, what reacts, what belongs together, progress. At most one signature moment per screen.
- Don't animate daily work (tables, forms, keyboard actions), long text, or everything at once.
- **The resting board is the final state.** Finish the design first, then add motion. Entrances and scroll keyframes end on the layer's own values (opacity 1, translate [0,0]), so PNGs, `check` and reduced motion show the finished design.

## Values

- Interactions 150–250 ms; entrances 300–600 ms; stagger 60–100 ms, ≤ 6 items; exits shorter than entrances (about ⅔).
- Easing: entrances `{cubicBezier:[0.22,1,0.36,1]}` or `easeOut`; movement on screen `easeInOut`; endless and scroll `linear`. Travel 12–32 px; scale from 0.95, not 0.
- Prefer opacity, translate, scale, rotate. `width`/`height` push siblings; large `blur` is slow.

## Recipes

Sample layers; in your design, use your own ids:

```js
const p=place(1440,600),b=add(null,{type:'board',name:'Example / Motion · landing · Clear',x:p.x,y:p.y,width:1440,height:'hug',screen:'landing',fills:fill(C.bg)});
const s=F(b,'Section / Motion',{width:'fill',padding:[64,80],gap:48});
const title=T(s,'Title','Every parcel on one map','h2');
const route=add(s,{type:'path',name:'Shape / Route',d:'M0 20 C 320 -20 640 60 960 20',viewBox:[0,0,960,40],width:960,height:40,stroke:{color:C.acc,width:2,align:'center'}});
const row=Row(s,'Cards',{width:'fill',gap:24});
const cards=['Picked up','In transit','Delivered'].map(n=>{const c=Row(row,'Card / '+n,{width:'fill',padding:24,gap:12,radius:12,fills:fill(C.bg),stroke:line()});
 T(c,'Title',n,'h4',{width:'fill'});return [c,I(c,'arrow-right',20,C.acc)];});
keep.m={s,title,route,cards};
```

Entrance on load, staggered reveal in view, line that draws itself, hover that returns smoothly (`revert`) and an icon moved by its parent's hover (`hoverUp:1`):

```js
const m=keep.m,out={cubicBezier:[0.22,1,0.36,1]},kf=(a,z)=>({steps:[{offset:0,props:a},{offset:1,props:z}]});
setKeyframes({rise:kf({opacity:0,translate:[0,20]},{opacity:1,translate:[0,0]}),draw:kf({trim:[0,0]},{trim:[0,1]}),
 lift:kf({translate:[0,0]},{translate:[0,-4],shadows:[{x:0,y:12,blur:24,color:'#1018281F'}]}),nudge:kf({translate:[0,0]},{translate:[4,0]})});
update(m.title,{animations:[{keyframesRef:'rise',trigger:'load',durationMs:500,easing:out}]});
update(m.route,{animations:[{keyframesRef:'draw',trigger:'inView',durationMs:900,easing:'easeInOut'}]});
m.cards.forEach(([c,icon],i)=>{
 update(c,{animations:[{keyframesRef:'rise',trigger:'inView',durationMs:450,delayMs:i*80,easing:out},{keyframesRef:'lift',trigger:'hover',revert:true,durationMs:200}]});
 update(icon,{animations:[{keyframesRef:'nudge',trigger:'hover',hoverUp:1,revert:true,durationMs:200}]});});
```

Scroll progress bar, parallax that settles mid-screen, and tilt toward the pointer (one axis on a wrapper, the other on the card: two `rotate` animations on one layer don't add up in the browser):

```js
const m=keep.m,kf=(a,z)=>({steps:[{offset:0,props:a},{offset:1,props:z}]}),tilt=(x,y,a)=>({rotate:{x,y,z:0,angle:a}});
setKeyframes({grow:kf({scale:[0,1]},{scale:[1,1]}),settle:kf({translate:[0,48]},{translate:[0,0]}),'tilt-x':kf(tilt(0,1,-6),tilt(0,1,6)),'tilt-y':kf(tilt(1,0,6),tilt(1,0,-6))});
const bar=add(get(m.s).parentId,{type:'rect',name:'Overlay / Progress',position:'absolute',x:0,y:0,width:1440,height:4,fills:fill(C.acc)});
update(bar,{animations:[{keyframesRef:'grow',trigger:'scroll',origin:[0,0],scroll:{source:'page',range:[0,2400]}}]}); // px scrolled
const wrap=F(m.s,'Tilt',{width:480}),card=F(wrap,'Card / Tilt',{width:'fill',padding:32,gap:8,radius:16,fills:fill(C.deep)});
T(card,'Title','Live position','h4',{color:C.on});T(card,'Meta','Updated 12 seconds ago','body-sm',{color:C.on});
const ptr=(k,axis)=>({keyframesRef:k,trigger:'pointer',perspective:800,pointer:{axis,smoothMs:200}});
update(wrap,{animations:[{keyframesRef:'settle',trigger:'scroll',scroll:{range:[0,0.5],smoothMs:120}},ptr('tilt-x','x')]});
update(card,{animations:[ptr('tilt-y','y')]});
```

Follow the pointer: two `translate` animations on one layer, x and y, with `area:'board'`; the second has `composition:'add'`. Endless marquee: two equal copies, each at least as wide as the window, moved by exactly one copy (gaps included):

```js
const win=Row(keep.m.s,'Crop / Marquee',{width:'fill',clip:true}),track=Row(win,'Track',{});
for(let k=0;k<2;k++)for(const n of ['Leeds','Austin','Porto','Cork','Lyon','Oslo','Ghent']){const c=Row(track,'City / '+n,{width:200,height:40});T(c,'Name',n,'label',{color:C.t2});}
setKeyframes({marquee:{steps:[{offset:0,props:{translate:[0,0]}},{offset:1,props:{translate:[-1400,0]}}]}}); // 7 × 200
update(track,{animations:[{keyframesRef:'marquee',durationMs:28000,easing:'linear',iterations:'infinite',posterTimeMs:0}]});
```

## Limits and checking

- 512 keyframes per document, 16 animations per layer; keyframe colors are hex, not tokens. Share one keyframes name between layers. Units: `setKeyframes` in `api`.
- Tools: `list_animation_presets` (12 ready presets), `set_keyframes`, `set_animation` (replaces a layer's whole list).
- `screenshot` renders the resting state: it must look finished. Motion itself: ask the user to press Play or Present, and say what to try.

## Copy motion from a site

1. `import_url({url, motion})`: `'static'` = a still board (default), `'playable'` = a board whose layers carry the site's motion, `'both'` = one of each. The result has `report.motion` `{exact, approximated, skipped}` and `report.live` `[{nodeId, kind, x, y, width, height}]`.
2. Tidy names: layers by role, keyframes by effect (`renameKeyframe(from, to)`). Repair `approximated` motion by hand with the recipes above; tell the user what was `skipped` and why.
3. `report.live` lists canvas, WebGL and particles: they arrive as a still image. Rebuild the effect with your own code: `write_prototype` with the same width and height, x/y on the canvas over that image (board x, y + the node's bounds from `inspect`), then `screenshot_prototype`. Never copy the site's scripts.
