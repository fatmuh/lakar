// Prototype kode (spec-code-prototype): pembungkus dokumen HTML tulisan agen untuk iframe canvas dan untuk screenshot
// daemon, dengan kebijakan isolasi yang sama. Murni string, tanpa IO. Bentuk tersimpannya (`CodePrototype`) ada di
// nodes.ts. Ini satu-satunya tempat HTML/CSS/JS mentah diizinkan (pengecualian AD-1).
//
// Isolasi: `sandbox` memberi origin opaque (tanpa cookie, storage, DOM induk, atau respons route lakard), dan CSP di
// bawah hanya membuka jaringan ke daftar host tetap. HTML tidak bisa melonggarkannya: meta CSP tambahan hanya bisa
// memperketat, dan `base` serta tujuan form ditolak.

import { PROTOTYPE_LABEL_MAX, PROTOTYPE_PATH, PROTOTYPE_PATH_MAX, PROTOTYPE_SELECTOR_MAX } from './nodes.js';

/** Nilai atribut `sandbox` iframe. `allow-forms` supaya event `submit` tetap jalan; tujuannya ditolak `form-action`. */
export const CODE_PROTOTYPE_SANDBOX = 'allow-scripts allow-forms';

/** Host jaringan yang boleh dipakai prototype (library, font, foto). */
export const CODE_PROTOTYPE_HOSTS: readonly string[] = Object.freeze([
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://esm.sh',
  'https://cdnjs.cloudflare.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://images.unsplash.com',
]);

/** CSP dokumen prototype. `assetOrigin` = origin yang menyajikan `/assets/<sha>` milik dokumen Lakar. */
export function codePrototypeCsp(assetOrigin?: string): string {
  const hosts = CODE_PROTOTYPE_HOSTS.join(' ');
  const media = `data: blob: ${hosts}${assetOrigin ? ` ${assetOrigin}/assets/` : ''}`;
  return [
    "default-src 'none'",
    // unsafe-eval: Alpine dan sejenisnya; di origin opaque tidak memberi kemampuan melebihi skrip inline.
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${hosts}`,
    `style-src 'unsafe-inline' ${hosts}`,
    `font-src data: ${hosts}`,
    `img-src ${media}`,
    `media-src ${media}`,
    `connect-src data: blob: ${hosts}`,
    'worker-src blob:',
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/**
 * Alat elemen untuk kedua skrip di bawah: selektor dan nama elemen di satu titik (`pick`), dan kotak elemen yang dipin
 * (`watch`). Id buatan library (`AUTO`, mis. React `useId`) berubah menurut urutan render, jadi tidak dipakai. Memakai `W`, `D`, `up`, `raf`, `si`, `ci`, dan `where` (halaman kini; kosong untuk prototype HTML).
 */
const INSPECT = String.raw`const AUTO=/^(:|«|_r_|radix-|headlessui-|mui-|react-aria)/;
const css=(el)=>{const out=[];for(let n=el;n&&n!==D.documentElement;n=n.parentElement){const id=n.id&&!AUTO.test(n.id)&&'#'+CSS.escape(n.id);if(id&&D.querySelectorAll(id).length===1){out.unshift(id);break}
if(n===D.body){out.unshift('body');break}let i=1;for(let s=n.previousElementSibling;s;s=s.previousElementSibling)if(s.localName===n.localName)i++;out.unshift(CSS.escape(n.localName)+':nth-of-type('+i+')')}return out.join('>')};
const KIND={a:'Link',button:'Button',img:'Image',svg:'Icon',input:'Input',textarea:'Input',select:'Select',summary:'Accordion',p:'Text',span:'Text',li:'List item',nav:'Navigation',video:'Video'};
const label=(el)=>{const k=KIND[el.localName]||(/^h[1-6]$/.test(el.localName)?'Heading':'Element'),t=(el.getAttribute('aria-label')||el.getAttribute('alt')||el.getAttribute('placeholder')||el.textContent||'').replace(/\s+/g,' ').trim();return t?k+' “'+(t.length>40?t.slice(0,39)+'…':t)+'”':k};
const pick=(d)=>{let el=D.elementFromPoint(d.x,d.y);if(el&&el.closest('svg'))el=el.closest('svg');if(!el||el===D.body||el===D.documentElement)return up('picked',{n:d.n,...where()});
const r=el.getBoundingClientRect(),q=(v,a,s)=>s>0?Math.min(1,Math.max(0,(v-a)/s)):0;up('picked',{n:d.n,selector:css(el),label:label(el),at:[q(d.x,r.left,r.width),q(d.y,r.top,r.height)],...where()})};
const get=(s)=>{try{return D.querySelector(s)}catch{return null}};
let watched=[],last='',poll,queued=false;
const measure=()=>{queued=false;const rects=watched.map((s)=>{const el=get(s);if(!el||!el.getClientRects().length)return null;const r=el.getBoundingClientRect();return[r.left,r.top,r.width,r.height]}),d={selectors:watched,rects,...where()},k=JSON.stringify(d);if(k!==last){last=k;up('rects',d)}};
W.addEventListener('scroll',()=>{if(watched.length&&!queued){queued=true;raf(measure)}},{capture:true,passive:true});
const watch=(s)=>{ci(poll);watched=s;last='';if(s.length||where().path){measure();poll=si(measure,250)}};`;

/**
 * Skrip pembungkus di dalam iframe:
 * - `play`/`pause` dari induk membekukan rAF, timer, animasi, dan media di posisi terakhir tanpa memuat ulang;
 *   waktu `performance.now()`/rAF ikut berhenti supaya animasi JS tidak melompat saat dilanjutkan;
 * - `Esc` → `stop` ke induk; halaman yang memakainya sendiri (`preventDefault`, mis. menutup modal) mendapat yang
 *   pertama, Esc kedua dalam 1 detik selalu berhenti;
 * - tautan `#id` men-scroll (URL dasar srcdoc adalah aplikasi, jadi navigasi bawaan akan memuat aplikasi), tautan lain
 *   dan submit form tidak bernavigasi;
 * - storage di origin opaque melempar, jadi diganti penyimpanan memori;
 * - error halaman dikirim ke induk (`error`); `pick` menjawab elemen di satu titik (`picked`), `watch` melaporkan kotak
 *   elemen yang dipin setiap kali berubah (`rects`), `reveal` men-scroll ke elemen (spec-prototype-polish).
 * Isi pesannya berasal dari halaman yang tidak tepercaya: penerima wajib lewat `parsePrototypeMessage`.
 */
const RUNTIME = String.raw`(()=>{
const W=window,D=document,up=(t,d)=>{if(W.parent!==W)W.parent.postMessage({lakar:t,...d},'*')},where=()=>({});
let paused=false,off=0,at=0,seq=1,held=[],media=[];
const now=performance.now.bind(performance);
try{performance.now=()=>(paused?at:now())-off}catch{}
const raf=W.requestAnimationFrame.bind(W),caf=W.cancelAnimationFrame.bind(W);
const st=W.setTimeout.bind(W),ct=W.clearTimeout.bind(W),si=W.setInterval.bind(W),ci=W.clearInterval.bind(W);
const live=new Map(),wait=new Map();
const frame=(id,cb)=>live.set(id,raf((t)=>{live.delete(id);if(paused)wait.set(id,()=>frame(id,cb));else cb(t-off)}));
W.requestAnimationFrame=(cb)=>{const id=seq++;if(paused)wait.set(id,()=>frame(id,cb));else frame(id,cb);return id};
W.cancelAnimationFrame=(id)=>{wait.delete(id);if(live.has(id)){caf(live.get(id));live.delete(id)}};
const timers=new Map();
W.setTimeout=(cb,ms,...a)=>{if(typeof cb!=='function')return st(cb,ms);const id=seq++;timers.set(id,[ct,st(()=>{timers.delete(id);if(paused)wait.set(id,()=>cb(...a));else cb(...a)},ms)]);return id};
W.setInterval=(cb,ms,...a)=>{if(typeof cb!=='function')return si(cb,ms);const id=seq++;timers.set(id,[ci,si(()=>{if(!paused)cb(...a)},ms)]);return id};
W.clearTimeout=W.clearInterval=(id)=>{wait.delete(id);const t=timers.get(id);if(t){t[0](t[1]);timers.delete(id)}};
const pause=()=>{if(paused)return;at=now();paused=true;
held=D.getAnimations().filter((x)=>x.playState==='running');held.forEach((x)=>x.pause());
media=[...D.querySelectorAll('video,audio')].filter((m)=>!m.paused);media.forEach((m)=>m.pause())};
const play=()=>{if(!paused)return;off+=now()-at;paused=false;
held.forEach((x)=>{try{x.play()}catch{}});held=[];media.forEach((m)=>{m.play().catch(()=>{})});media=[];
const run=[...wait.values()];wait.clear();run.forEach((f)=>{try{f()}catch(e){reportError(e)}})};
const err=(m)=>up('error',{message:String(m).slice(0,500)}),blocked=new Set();
W.addEventListener('error',(e)=>{const t=e.target;if(t instanceof Element){if(t.localName==='script')st(()=>{if(!blocked.has(t.src))err('Failed to load '+t.src)},50);return}
if(/^ResizeObserver loop/.test(e.message))return;const f=e.filename||'';const n=e.lineno-RUNTIME_LINES;err(e.message.replace(/^Uncaught /,'')+(n>0&&(!/^https?:/.test(f)||f.endsWith('/r/_prototype'))?' (line '+n+')':''))},true);
W.addEventListener('unhandledrejection',(e)=>{const r=e.reason;err(r instanceof Error?r.name+': '+r.message:'Unhandled rejection: '+String(r))});
D.addEventListener('securitypolicyviolation',(e)=>{if(!/^(script|style|connect)-src/.test(e.effectiveDirective))return;blocked.add(e.blockedURI);err('Blocked '+e.blockedURI+': this host is not allowed in prototypes')});
${INSPECT}
W.addEventListener('message',(e)=>{const d=e.data;if(e.source!==W.parent||!d)return;
if(d.lakar==='pause')pause();else if(d.lakar==='play')play();else if(d.lakar==='pick')pick(d);else if(d.lakar==='watch')watch(d.selectors);
else if(d.lakar==='reveal'){const el=get(d.selector);if(el){el.scrollIntoView({block:'center',behavior:'instant'});measure()}}});
let esc=0;W.addEventListener('keydown',(e)=>{if(e.key!=='Escape')return;const again=now()-esc<1000;esc=now();st(()=>{if(again||!e.defaultPrevented)up('stop')},0)},true);
W.addEventListener('wheel',(e)=>{if(e.ctrlKey||e.metaKey)e.preventDefault()},{passive:false});
W.addEventListener('submit',(e)=>e.preventDefault());
W.addEventListener('click',(e)=>{const a=e.composedPath().find((n)=>n instanceof Element&&n.matches('a[href],area[href]'));if(!a||e.defaultPrevented)return;
e.preventDefault();const h=a.getAttribute('href')||'';if(h[0]!=='#')return;let id=h.slice(1);try{id=decodeURIComponent(id)}catch{}
const t=id&&id!=='top'?D.getElementById(id):null;if(t)t.scrollIntoView();else if(!id||id==='top')W.scrollTo({top:0})});
for(const k of ['localStorage','sessionStorage']){try{W[k].length}catch{const m=new Map();
Object.defineProperty(W,k,{configurable:true,value:{get length(){return m.size},key:(i)=>[...m.keys()][i]??null,getItem:(x)=>m.has(String(x))?m.get(String(x)):null,setItem:(x,v)=>{m.set(String(x),String(v))},removeItem:(x)=>{m.delete(String(x))},clear:()=>m.clear()}})}}
for(const k of ['pushState','replaceState']){const f=history[k].bind(history);history[k]=(...a)=>{try{f(...a)}catch{}}}
})();`;

/**
 * Skrip yang dipasang pengguna di aplikasinya sendiri (spec-app-bridge), disajikan lakard di `/viewer/app-bridge.js`.
 * Hanya bekerja di dalam bingkai. Sebelum induknya terbukti lakard di `port` (origin pesan pertama), yang dikirim hanya
 * tanda `ready` tanpa data; error ditahan. Error yang sama dikirim lagi hanya sesudah 3 detik tanpa error itu, supaya
 * yang muncul lagi setelah hot reload tetap terlihat. `reveal` ke halaman lain
 * berpindah dulu: router hash tetap di dokumen yang sama, selain itu viewer mengulanginya sesudah `ready` berikutnya.
 */
const BRIDGE = String.raw`(()=>{
const W=window,D=document;if(W.parent===W||W.__lakarBridge)return;W.__lakarBridge=true;
const HOSTS=['http://127.0.0.1:PORT','http://localhost:PORT'];let home,held=[];
const up=(t,d)=>{const m={lakar:t,...d};if(home)W.parent.postMessage(m,home);else if(t==='error'&&held.length<20)held.push(m)};
const raf=W.requestAnimationFrame.bind(W),st=W.setTimeout.bind(W),si=W.setInterval.bind(W),ci=W.clearInterval.bind(W);
const where=()=>({path:(location.pathname+(/^#!?\//.test(location.hash)?location.hash.split('?')[0]:'')).slice(0,PATH_MAX)});
const seen=new Map(),err=(m,at)=>{m=String(m).slice(0,400);const t=Date.now(),old=seen.get(m);seen.set(m,t);if(t-old<3000)return;up('error',{message:at?m+' ('+at+')':m,...where()})};
const text=(x)=>x.name+': '+x.message,file=(u)=>{try{const v=new URL(u,location.href);return v.origin===location.origin?v.pathname:v.origin+v.pathname}catch{return''}};
W.addEventListener('error',(e)=>{const t=e.target;if(t instanceof Element){if(t.localName==='script'&&t.src&&new URL(t.src).origin===location.origin)err('Failed to load '+file(t.src));return}
if(/^(ResizeObserver loop|Script error)/.test(e.message))return;const f=e.filename?file(e.filename):'';err(e.error instanceof Error?text(e.error):e.message.replace(/^Uncaught /,''),f&&f+':'+e.lineno)},true);
W.addEventListener('unhandledrejection',(e)=>{const r=e.reason;err(r instanceof Error?text(r):'Unhandled rejection: '+String(r))});
const log=console.error;console.error=(...a)=>{log.apply(console,a);const x=a.find((v)=>v instanceof Error);if(x)err(text(x))};
${INSPECT}
const reveal=(d,tries)=>{const el=get(d.selector);if(el){el.scrollIntoView({block:'center',behavior:'instant'});measure()}else if(tries)st(()=>reveal(d,tries-1),250)};
const go=(path)=>{const u=new URL(path,location.origin);if(u.origin!==location.origin)return;location.assign(u.href)};
W.addEventListener('message',(e)=>{const d=e.data;if(e.source!==W.parent||!HOSTS.includes(e.origin)||!d||typeof d.lakar!=='string')return;
if(!home){home=e.origin;held.forEach((m)=>W.parent.postMessage(m,home));held=[]}
if(d.lakar==='ping')up('pong');else if(d.lakar==='pick')pick(d);else if(d.lakar==='watch')watch(d.selectors);
else if(d.lakar==='reveal'){if(d.path&&d.path!==where().path){go(d.path);if(d.selector)st(()=>reveal(d,20),250)}else if(d.selector)reveal(d,20)}});
W.parent.postMessage({lakar:'ready'},'*');
})();`;

/** Isi `/viewer/app-bridge.js` untuk daemon di `port`. */
export const buildAppBridge = (port: number): string => BRIDGE.replaceAll('PORT', String(port)).replace('PATH_MAX', String(PROTOTYPE_PATH_MAX));

/**
 * Pesan iframe prototype → viewer. Khusus aplikasi berjalan: `ready` = skripnya termuat, `unlinked` = halaman termuat
 * tanpa skrip (dari wadah lakard), `path` = halaman aplikasinya.
 */
export type PrototypeMessage =
  | { lakar: 'stop' | 'ready' | 'unlinked' }
  | { lakar: 'error'; message: string; path?: string }
  | { lakar: 'picked'; n: number; selector?: string; label?: string; at?: [number, number]; path?: string }
  | { lakar: 'rects'; rects: Record<string, [number, number, number, number] | null>; path?: string };

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Baca pesan dari iframe. Halaman bisa mengirim apa saja: bentuk asing → undefined, teks dipotong. */
export function parsePrototypeMessage(raw: unknown): PrototypeMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const d = raw as Record<string, unknown>;
  if (d.lakar === 'stop' || d.lakar === 'ready' || d.lakar === 'unlinked') return { lakar: d.lakar };
  const page = typeof d.path === 'string' && d.path.length <= PROTOTYPE_PATH_MAX && PROTOTYPE_PATH.test(d.path) ? { path: d.path } : {};
  if (d.lakar === 'error') {
    const message = typeof d.message === 'string' ? d.message.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    return message ? { lakar: 'error', message, ...page } : undefined;
  }
  if (d.lakar === 'picked' && finite(d.n)) {
    // Selektor yang dipotong menunjuk elemen lain, jadi yang terlalu panjang dibuang.
    if (typeof d.selector !== 'string' || !d.selector || d.selector.length > PROTOTYPE_SELECTOR_MAX) return { lakar: 'picked', n: d.n, ...page };
    const label = typeof d.label === 'string' ? d.label.replace(/\s+/g, ' ').trim().slice(0, PROTOTYPE_LABEL_MAX) : '';
    const at = Array.isArray(d.at) && d.at.length === 2 && d.at.every((v) => finite(v) && v >= 0 && v <= 1) ? (d.at as [number, number]) : undefined;
    return { lakar: 'picked', n: d.n, selector: d.selector, ...(label ? { label } : {}), ...(at ? { at } : {}), ...page };
  }
  if (d.lakar === 'rects' && Array.isArray(d.selectors) && Array.isArray(d.rects) && d.selectors.length === d.rects.length) {
    const rects = d.rects as unknown[];
    const entries = d.selectors.flatMap((s, i) => {
      const r = rects[i];
      if (typeof s !== 'string') return [];
      return [[s, Array.isArray(r) && r.length === 4 && r.every(finite) ? (r as [number, number, number, number]) : null] as const];
    });
    return { lakar: 'rects', rects: Object.fromEntries(entries), ...page };
  }
  return undefined;
}

/** Nomor baris error dihitung dari awal `html`, bukan dari awal dokumen yang dibungkus. */
const WRAPPER = RUNTIME.replace('RUNTIME_LINES', String(RUNTIME.split('\n').length - 1));

const ASSET_REF = /(["'(=\s,])\/assets\/([a-f0-9]{64})/g;

/** Aset dokumen (`/assets/<sha>`) yang dipakai `html`, unik. */
export const prototypeAssets = (html: string): string[] => [...new Set([...html.matchAll(ASSET_REF)].map((m) => m[2]!))];

/**
 * Dokumen siap muat (srcdoc / respons) untuk `html` agen: CSP dan skrip pembungkus mendahului isi. Parser HTML
 * menggabungkan `<html>`/`<head>` milik agen ke head yang sudah terbuka, jadi dokumen utuh maupun potongan diterima.
 * `/assets/<sha>` diganti data URI dari `assets` (iframe viewer: origin opaque tidak membawa cookie workspace), atau
 * diarahkan ke `assetOrigin` (daemon).
 */
export function buildPrototypeDocument(html: string, opts: { assetOrigin?: string; assets?: ReadonlyMap<string, string> } = {}): string {
  const body = html.replace(ASSET_REF, (ref, lead: string, sha: string) => {
    const data = opts.assets?.get(sha);
    return data ? lead + data : opts.assetOrigin ? `${lead}${opts.assetOrigin}/assets/${sha}` : ref;
  });
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${codePrototypeCsp(opts.assetOrigin)}"><meta name="viewport" content="width=device-width,initial-scale=1"><script>${WRAPPER}</script>${body}`;
}
