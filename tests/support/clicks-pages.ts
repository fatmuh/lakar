// Pages with controls for the import tests (plan-import-clicks): one per row of the plan's case matrix. Self-contained.
const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/24px Arial,sans-serif;color:#111;background:#fff}section{padding:40px}button{font:inherit;border:0;background:#eee;padding:8px 16px;border-radius:8px;cursor:pointer}h1,h2,p{margin:0}`;
export const page = (body: string, script = '', css = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Controls</title><style>${CSS}${css}</style></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

const SLIDES_CSS = `.view{width:600px;height:200px;overflow:hidden;position:relative;border-radius:12px}.track{display:flex;transition:transform .4s ease-in-out}.slide{flex:0 0 600px;height:200px;display:flex;align-items:center;justify-content:center;font-size:32px;color:#fff}.s1{background:#1d4ed8}.s2{background:#047857}.s3{background:#7c3aed}.bar{display:flex;gap:8px;margin-top:12px;align-items:center}.dot{width:12px;height:12px;padding:0;border-radius:6px;background:#cbd5e1}.dot.on{background:#1d4ed8}`;
const SLIDES = (more = '') => `<section class="carousel" aria-label="Stories"><div class="view"><div class="track">${[1, 2, 3].map((n) => `<div class="slide s${n}">Story ${n}</div>`).join('')}</div></div><div class="bar"><button id="prev" aria-label="Previous slide">&lsaquo;</button><button id="next" aria-label="Next slide">&rsaquo;</button>${more}</div></section>`;
const DOTS = [1, 2, 3].map((n) => `<button class="dot${n === 1 ? ' on' : ''}"></button>`).join('');

const CAROUSEL_JS = `let at=0;const t=document.querySelector('.track'),d=[...document.querySelectorAll('.dot')];const go=n=>{at=Math.max(0,Math.min(2,n));t.style.transform='translateX('+(-600*at)+'px)';d.forEach((x,i)=>x.classList.toggle('on',i===at));prev.disabled=at===0;next.disabled=at===2};next.onclick=()=>go(at+1);prev.onclick=()=>go(at-1);d.forEach((x,i)=>x.onclick=()=>go(i));go(0)`;
export const CAROUSEL = page(SLIDES(DOTS), CAROUSEL_JS, SLIDES_CSS);
export const LOOPING = page(SLIDES(), `let at=0;const t=document.querySelector('.track');const go=n=>{at=(n+3)%3;t.style.transform='translateX('+(-600*at)+'px)'};next.onclick=()=>go(at+1);prev.onclick=()=>go(at-1);setInterval(()=>go(at+1),4000)`, SLIDES_CSS);
/** Moves the scroll position, smoothly. */
export const SCROLLER = page(
  `<section><div class="view scroll"><div class="track">${Array.from({ length: 3 }, (_, i) => `<div class="slide s${(i % 3) + 1}">Card ${i + 1}</div>`).join('')}</div></div><div class="bar"><button class="prev" aria-label="Back">&larr;</button><button class="next" aria-label="Forward">&rarr;</button></div></section>`,
  `const v=document.querySelector('.view');document.querySelector('.next').addEventListener('click',()=>v.scrollBy({left:600,behavior:'smooth'}));document.querySelector('.prev').addEventListener('click',()=>v.scrollBy({left:-600,behavior:'smooth'}))`,
  SLIDES_CSS + '.scroll{overflow-x:auto}',
);
/** Far more positions than a switch keeps. */
export const LONG = page(SLIDES(), `let at=0;const t=document.querySelector('.track');next.onclick=()=>{at=(at+1)%30;t.style.transform='translateX('+(-20*at)+'px)'}`, SLIDES_CSS);

const TABS_CSS = `.tabs{display:flex;gap:4px}.tab{background:#fff;color:#64748b;border-radius:8px 8px 0 0}.tab[aria-selected=true]{background:#dbeafe;color:#1d4ed8}.panel{background:#dbeafe;padding:24px}.panel[hidden]{display:none}`;
const TABS_BODY = `<section><div class="tabs" role="tablist" aria-label="Plans">${['Monthly', 'Yearly', 'Lifetime'].map((n, i) => `<button class="tab" role="tab" aria-selected="${i === 0}" aria-controls="p${i}">${n}</button>`).join('')}</div><div id="p0" class="panel" role="tabpanel"><h2>Nine a month</h2></div><div id="p1" class="panel" role="tabpanel" hidden><h2>Ninety a year</h2><p>Two months for nothing</p></div><div id="p2" class="panel" role="tabpanel" hidden></div><p id="after">After the tabs</p></section>`;
const TABS_JS = `const tabs=[...document.querySelectorAll('.tab')];tabs.forEach((t,i)=>t.addEventListener('click',()=>{tabs.forEach((o,k)=>{o.setAttribute('aria-selected',k===i);document.getElementById('p'+k).hidden=k!==i});const p=document.getElementById('p'+i);if(i===2&&!p.textContent)setTimeout(()=>{p.innerHTML='<h2>For ever</h2>'},700)}))`;
export const TABS = page(TABS_BODY, TABS_JS, TABS_CSS);

const FAQ_CSS = `.item{border-bottom:1px solid #ccc;padding:12px 0}.item button{display:block;width:100%;text-align:left;background:none;padding:0;font-weight:600}.answer{padding-top:8px;color:#444}.answer[hidden]{display:none}details{border-bottom:1px solid #ccc;padding:12px 0}summary{list-style:none;cursor:pointer}footer{background:#111;color:#fff;padding:24px}`;
const FAQ_BODY = `<section class="faq"><div class="item"><button aria-expanded="false">How does it work?</button><div class="answer" hidden>You draw, and it plays.</div></div><div class="item"><button aria-expanded="false">Is there a free plan?</button><div class="answer" hidden>Yes, for one person.</div></div><details><summary>Where is my data?</summary><p>On your own computer.</p></details></section><footer>The end</footer>`;
const FAQ_JS = `document.querySelectorAll('.item button').forEach(b=>b.onclick=()=>{const a=b.nextElementSibling;a.hidden=!a.hidden;b.setAttribute('aria-expanded',!a.hidden)})`;
export const ACCORDION = page(FAQ_BODY, FAQ_JS, FAQ_CSS);

const MENU_CSS = `header{display:flex;gap:24px;align-items:center;padding:16px 40px;background:#f8fafc}.drop{position:relative}.list{position:absolute;top:44px;left:0;width:220px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:12px;box-shadow:0 8px 24px rgba(0,0,0,.15)}.list[hidden]{display:none}.list a{display:block;color:#111}.hero{height:400px;background:#dbeafe;position:relative}`;
const MENU_BODY = `<header><strong>Logo</strong>${['Product', 'Company'].map((n, i) => `<div class="drop"><button aria-haspopup="true" aria-expanded="false">${n}</button><div class="list" hidden><a href="/${n.toLowerCase()}/one">${n} one</a><a href="/${n.toLowerCase()}/two">${n} two</a></div></div>`).join('')}</header><section class="hero"><h1>Hero</h1></section>`;
const MENU_JS = `const d=[...document.querySelectorAll('.drop')];const set=n=>d.forEach((x,i)=>{x.children[1].hidden=i!==n;x.children[0].setAttribute('aria-expanded',i===n)});d.forEach((x,i)=>x.children[0].addEventListener('click',e=>{e.stopPropagation();set(x.children[1].hidden?i:-1)}));document.addEventListener('click',()=>set(-1))`;
export const MENU = page(MENU_BODY, MENU_JS, MENU_CSS);

export const ADDED = page(
  `<section><button id="more">Show details</button><button id="huge">Show everything</button></section>`,
  `more.onclick=()=>{if(document.querySelector('.box')){document.querySelector('.box').remove();return}const b=document.createElement('div');b.className='box';b.innerHTML='<h2>Made by a script</h2><p>It was not there before.</p>';more.parentElement.append(b)};huge.onclick=()=>{const b=document.createElement('div');for(let i=0;i<3000;i++){const p=document.createElement('p');p.textContent='Row '+i;b.append(p)}document.body.append(b)}`,
  `.box{background:#fef3c7;padding:16px;margin-top:16px}`,
);

export const DIALOG = page(
  `<section style="height:1600px;padding-top:1200px"><button id="open">See how it works</button></section>`,
  `open.onclick=()=>{const b=document.createElement('div');b.className='back';b.innerHTML='<div class="dialog" role="dialog"><h2>How it works</h2><button aria-label="Close">&times;</button></div>';b.querySelector('button').onclick=()=>b.remove();document.body.append(b)}`.replace(/\bopen\b/g, 'document.getElementById("open")'),
  `.back{position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center}.dialog{background:#fff;padding:32px;border-radius:12px;width:400px}`,
);

export const LINKS = page(
  `<nav style="display:flex;gap:16px;padding:16px"><a href="#pricing">Pricing</a><a href="#nowhere">Nowhere</a><a href="https://example.com/docs?x=1">Docs</a><a href="/about">About</a><a href="javascript:alert(1)">Script</a><a href="mailto:a@example.com">Mail</a><a href="tel:+1">Call</a></nav><section style="height:1200px"><h1>Top</h1></section><section id="pricing"><h2>Prices</h2></section>`,
);

/** Every control here would reach the server of the page, which writes down what it is asked. */
export const DANGER = page(
  `<section><button onclick="hit('buy')">Buy now</button><button onclick="hit('delete')">Delete account</button><button class="icon-trash" onclick="hit('trash')"><svg width="16" height="16"><path d="M0 0h16v16H0z"/></svg></button><button onclick="hit('share')">Teilen</button><button onclick="hit('cart')">カートに入れる</button><a role="button" href="/hit/logout">Log out</a><form action="/hit/login" method="get"><input name="user" value="me"><input name="pass" type="password"><button>Sign in</button><button type="button" onclick="hit('formbutton')">Show</button><x-more></x-more></form><label>News<button type="button" onclick="hit('label')">Open</button></label><button data-toggle="confirm" onclick="hit('confirm')"><i></i>&nbsp;</button><div id="cookie-banner"><button onclick="hit('consent')">OK</button></div><button id="fine">Show hint</button><p id="hint" hidden>A hint</p></section>`,
  `customElements.define('x-more',class extends HTMLElement{connectedCallback(){this.attachShadow({mode:'open'}).innerHTML='<button type="button">Widen</button>';this.shadowRoot.firstChild.onclick=()=>hit('shadow')}});function hit(n){fetch('/hit/'+n).catch(()=>{});navigator.sendBeacon('/hit/'+n)};fine.onclick=()=>{hint.hidden=!hint.hidden}`,
  `#hint{margin:0}`,
);

export const BREAKS = page(
  `<section><button id="away">Tour</button><button id="push">Overview</button><button id="ask">Details</button><button id="bad">Numbers</button><button id="ok">Hint</button><p id="hint" hidden>Still works</p></section>`,
  `away.onclick=()=>{location.href='/elsewhere'};push.onclick=()=>{history.pushState({},'','/overview')};ask.onclick=()=>{if(confirm('Sure?'))document.body.innerHTML=''};bad.onclick=()=>{throw new Error('broken')};ok.onclick=()=>{hint.hidden=!hint.hidden}`,
);
/** A click that empties the page, and one that never comes back. */
export const EMPTIES = page(`<section>${Array.from({ length: 12 }, (_, i) => `<p>Line ${i}</p>`).join('')}<button id="a">Overview</button></section>`, `a.onclick=()=>{document.body.innerHTML='<h1>Gone</h1>'}`);
export const HANGS = page(`<section><p>Before</p><button id="a">Overview</button></section>`, `a.onclick=()=>{for(;;);}`);
export const HOSTILE = page(`<section id="s"></section><p id="n">0</p>`, `for(let i=0;i<10000;i++){const b=document.createElement('button');b.textContent='Thing '+i;b.onclick=()=>{const p=document.createElement('p');p.textContent=Math.random();document.body.append(p)};s.append(b)}let k=0;setInterval(()=>{n.textContent=++k;const p=document.createElement('i');p.textContent='x';document.body.append(p)},10)`);
/** Slides on top of each other that fade, with a counter. */
export const FADING = page(
  `<section aria-label="Quotes"><div class="stage">${['One', 'Two', 'Three', 'Four'].map((n, i) => `<figure class="${i ? '' : 'on'}"><p>Quote ${n}</p></figure>`).join('')}</div><p><button class="arrow-left" aria-label="Previous">&lsaquo;</button><span id="count">1 / 4</span><button class="arrow-right" aria-label="Next">&rsaquo;</button></p></section>`,
  `const f=[...document.querySelectorAll('figure')];let at=0;const go=n=>{at=(n+4)%4;f.forEach((x,i)=>x.classList.toggle('on',i===at));count.textContent=(at+1)+' / 4'};document.querySelector('.arrow-right').onclick=()=>go(at+1);document.querySelector('.arrow-left').onclick=()=>go(at-1)`,
  `.stage{position:relative;height:160px;background:#eef2ff;border-radius:12px}figure{position:absolute;inset:0;margin:0;padding:24px;opacity:0;visibility:hidden;transition:opacity .5s}figure.on{opacity:1;visibility:visible}#count{display:inline-block;width:80px;text-align:center}`,
);
/** Questions whose answers are always there, rolled up; opening one closes the other. The first is open. */
export const ROLLED = page(
  `<section class="faq">${[1, 2, 3].map((n) => `<div class="q${n === 1 ? ' open' : ''}"><button aria-expanded="${n === 1}">Question ${n}<svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 4l4 4 4-4" fill="none" stroke="#111"/></svg></button><div class="a"><p>Answer ${n}, which is a little longer than the question.</p></div></div>`).join('')}</section><section style="background:#f1f5f9"><h2>After</h2></section>`,
  `const q=[...document.querySelectorAll('.q')];q.forEach(x=>x.firstChild.onclick=()=>{const was=x.classList.contains('open');q.forEach(o=>o.classList.remove('open'));if(!was)x.classList.add('open');q.forEach(o=>o.firstChild.setAttribute('aria-expanded',o.classList.contains('open')))})`,
  `.q{border-bottom:1px solid #ccc}.q button{display:flex;justify-content:space-between;align-items:center;width:100%;background:none;padding:16px 0}.q svg{transition:transform .3s}.q.open svg{transform:rotate(180deg)}.a{max-height:0;overflow:hidden;transition:max-height .3s ease}.open .a{max-height:60px}.a p{padding-bottom:16px}`,
);
/** A menu that is always there but cannot be seen, and a button that says something else once it was clicked. */
export const UNSEEN = page(
  `<header><strong>Logo</strong><div class="wrap"><button aria-haspopup="menu" aria-expanded="false" id="m">Menu</button><div class="drop2"><p>First thing</p><p>Second thing</p></div></div></header><section><p>Intro</p><div id="more" hidden><p>More words</p></div><button id="t">Show more</button><p>Below</p></section>`,
  `m.onclick=()=>{const o=m.parentElement.classList.toggle('open');m.setAttribute('aria-expanded',o)};t.onclick=()=>{more.hidden=!more.hidden;t.textContent=more.hidden?'Show more':'Show less'}`,
  `header{display:flex;gap:24px;padding:16px 40px}.wrap{position:relative}.drop2{position:absolute;top:48px;left:0;width:200px;padding:12px;background:#fff;box-shadow:0 8px 24px rgba(0,0,0,.2);border-radius:8px;opacity:0;visibility:hidden;transform:translateY(8px);transition:all .2s}.open .drop2{opacity:1;visibility:visible;transform:none}`,
);
/** One page with a carousel, tabs, questions and a menu, one under the other. */
export const TOGETHER = page(
  [MENU_BODY, SLIDES(DOTS), TABS_BODY, FAQ_BODY].join(''),
  [MENU_JS, CAROUSEL_JS, TABS_JS, FAQ_JS].map((js) => `{${js}}`).join(''),
  SLIDES_CSS + TABS_CSS + FAQ_CSS + MENU_CSS,
);
/** More than one import can hold: each button brings many things of its own, the third one the most. */
export const MANY = page(
  `<section>${[30, 40, 90, 50, 20].map((n, i) => `<div><button data-n="${n}">Part ${'ABCDE'[i]}</button></div>`).join('')}</section>`,
  `document.querySelectorAll('button').forEach((b)=>b.onclick=()=>{const d=b.parentElement;if(d.children.length>1){while(d.children.length>1)d.lastChild.remove();return}for(let i=0;i<b.dataset.n;i++){const p=document.createElement('p');p.textContent=b.textContent+' '+i;d.append(p)}})`,
);
/** More controls than are tried. */
export const CROWD = page(
  `<section>${Array.from({ length: 46 }, (_, i) => `<div><button>Part ${i}</button><p hidden>Words ${i}</p></div>`).join('')}</section>`,
  `document.querySelectorAll('button').forEach((b)=>b.onclick=()=>{b.nextElementSibling.hidden=!b.nextElementSibling.hidden})`,
);
/** Clicks that write another address over the page's own. */
export const ADDRESS = page(
  `<section><button id="one">Overview</button><p id="words" hidden>Some words</p><button id="two">Hint</button><p id="hint" hidden>A hint</p></section><p><a href="more">More</a></p><p><a href="?page=2">Second</a></p><p><a href="#end">To the end</a></p><section style="height:900px"></section><h2 id="end">The end</h2>`,
  `one.onclick=()=>{words.hidden=!words.hidden;history.pushState({},'','?tab=one')};two.onclick=()=>{hint.hidden=!hint.hidden;if(location.search)hint.textContent='Wrong address'}`,
);
/** A script gives the button the focus, which draws a ring around it also when the menu is closed again. */
export const FOCUSED = page(
  `<section><button id="m" aria-expanded="false">Versions</button><div id="list" hidden><p>Version one</p><p>Version two</p></div></section>`,
  `m.onclick=()=>{list.hidden=!list.hidden;m.setAttribute('aria-expanded',!list.hidden);m.focus()}`,
  `#m:focus{background:#fde68a;border:2px solid #111}#list{padding:12px;background:#eee}`,
);
/** A menu that follows the scroll position, above a carousel far down the page that goes on by itself. */
export const FAR = page(
  `<nav style="position:fixed;top:0;left:0;display:flex;gap:8px"><p class="spy on">Top</p><p class="spy">Below</p></nav><section style="height:1500px"></section>${SLIDES()}`,
  `addEventListener('scroll',()=>document.querySelectorAll('.spy').forEach((s,i)=>{s.classList.toggle('on',i===(scrollY>300?1:0));s.style.borderLeft=(i===(scrollY>300?1:0)?4:0)+'px solid #1d4ed8'}));let at=0;const t=document.querySelector('.track');const go=n=>{at=(n+3)%3;t.style.transform='translateX('+(-600*at)+'px)'};next.onclick=()=>go(at+1);prev.onclick=()=>go(at-1);setInterval(()=>go(at+1),4000)`,
  SLIDES_CSS + '.on{font-weight:700}',
);
/** Two carousels that go on by themselves, each at its own pace, one under the other. */
export const TWO = page(
  [1, 2].map((k) => `<section aria-label="Row ${k}" class="c"><div class="view"><div class="track">${[1, 2, 3].map((n) => `<div class="slide s${n}">Row ${k}, slide ${n}</div>`).join('')}</div></div><div class="bar">${k === 1 ? '<button class="next" aria-label="Next">&rsaquo;</button>' : ''}${DOTS}</div></section>`).join(''),
  `document.querySelectorAll('.c').forEach((c,k)=>{let at=0;const t=c.querySelector('.track'),d=[...c.querySelectorAll('.dot')],n=c.querySelector('.next');const go=i=>{at=(i+3)%3;t.style.transform='translateX('+(-600*at)+'px)';d.forEach((x,i)=>x.classList.toggle('on',i===at))};if(n)n.onclick=()=>go(at+1);d.forEach((x,i)=>x.onclick=()=>go(i));setInterval(()=>go(at+1),k?5000:3000)})`,
  SLIDES_CSS,
);
/** Goes on by itself through more slides than are watched, and is taken out of its course by the first click. */
export const LONGAUTO = page(SLIDES(), `let at=0,i=setInterval(()=>go(at+1),3000);const t=document.querySelector('.track');const go=n=>{at=(n+14)%14;t.style.transform='translateX('+(-40*at)+'px)'};const c=f=>()=>{clearInterval(i);f()};next.onclick=c(()=>go(at+1));prev.onclick=c(()=>go(at-1))`, SLIDES_CSS);
/** The first control adds a line for good; what the later ones open sits below it then. */
export const STAYS = page(
  `<section><button id="once">Show hint</button><div id="top"></div></section><section><button id="more">Show details</button></section><section><button id="other">Show numbers</button></section>`,
  `once.onclick=()=>{if(!top_.children.length)top_.innerHTML='<p style="height:120px">A hint that stays</p>'};for(const [b,t] of [[more,'The details'],[other,'The numbers']])b.onclick=()=>{const o=b.nextElementSibling;if(o)o.remove();else{const p=document.createElement('p');p.textContent=t;p.className='box';b.after(p)}}`.replace(/top_/g, 'document.getElementById("top")'),
  `.box{background:#fef3c7;padding:16px;margin-top:16px}`,
);
/** Every way a click can ask the site for something. */
export const ASKS = page(
  `<section><div class="tabs" role="tablist" aria-label="Plans"><button class="tab" role="tab" aria-selected="true">Month</button><button class="tab" role="tab" aria-selected="false">Year</button></div><p id="plan">Nine</p><img id="pic" src="/a.png" data-src="/lazy.png?v=2" alt="" width="20" height="20">
  <button id="get">Overview</button><button id="xhr">Numbers</button><button id="img">Picture</button><button id="post">Details</button><button id="broken">Notes</button><button id="lazy">Colours</button><button id="track">Hint</button><p id="hint" hidden>A hint</p><p id="notes" hidden>Some notes</p></section>`,
  `const grab=window.fetch;window.fetch=(u,o)=>u==='/hit/none'?undefined:grab(u,o);const tabs=[...document.querySelectorAll('.tab')];tabs.forEach((t,i)=>t.onclick=()=>{tabs.forEach((o,k)=>o.setAttribute('aria-selected',k===i));fetch('/hit/tab?id='+i).then(r=>r.json()).then(j=>{plan.textContent=j.title})});
  get.onclick=()=>{grab('/hit/unsubscribe/confirm?u=1').then(r=>r.json())};xhr.onclick=()=>{const x=new XMLHttpRequest();x.open('GET','/hit/cart/change');x.onload=()=>{get.textContent=JSON.parse(x.responseText).t};x.send()};img.onclick=()=>{new Image().src='/hit/vote';const l=document.createElement('link');l.rel='stylesheet';l.href='/hit/style.css?u=1';document.head.append(l);const s=document.createElement('script');s.src='/hit/run';document.head.append(s)};
  post.onclick=()=>{fetch('/hit/post',{method:'POST',body:'x'}).catch(()=>{});navigator.sendBeacon('/hit/beacon')};broken.onclick=()=>{fetch('/hit/none');notes.hidden=!notes.hidden};lazy.onclick=()=>{pic.src=pic.dataset.src};track.onclick=()=>{fetch('https://stats.example.org/hit/track').then(r=>r.json());hint.hidden=!hint.hidden}`,
  `.tabs{display:flex}[aria-selected=true]{background:#dbeafe}`,
);
/** Links that are the words of a list, a title and a paragraph; some of them must not be kept as they are. */
export const TEXTLINKS = page(
  `<ul><li><a href="/first">First page</a></li><li><a href="/account/logout">Leave</a></li><li><a href="/news/unsubscribe?u=1">News</a></li><li><a href="/docs?x=1&access_token=abc">Docs</a></li><li><a href="/verify?token=abc">Check</a></li><li><a href="http://192.168.1.1/router">Router</a></li><li><a href="https://me:pw@example.com/">Mine</a></li></ul><h3><a href="#end">To the end</a></h3><p>Read <a href="/terms">our terms</a> before you go on.</p><section style="height:1200px"></section><h2 id="end">The end</h2>`,
);
/** A click changes words next to a button and a link, so the whole part is replaced by a copy. */
export const COPIES = page(
  `<section><div id="box">Basic plan<button id="in">Show more</button><a id="go" href="/plans">All plans</a></div><button id="swap">Year</button><p id="more" hidden>More words</p></section>`,
  `swap.onclick=()=>{box.firstChild.data=box.firstChild.data==='Basic plan'?'Yearly plan':'Basic plan'};document.getElementById('in').onclick=()=>{more.hidden=!more.hidden}`,
  `#box{padding:16px;background:#eee}#box a,#box button{margin-left:16px}`,
);
export const PLAIN = page(`<section><h1>Nothing to click</h1><p>Only words.</p></section>`);
