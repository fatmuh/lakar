# API snippet execute

Referensi lengkap fungsi global di snippet `execute` (sandbox QuickJS sinkron). Dihasilkan dari kode sumber Lakar; setiap contoh berjalan sendiri di dokumen kosong. Baca hanya bila deskripsi tool `execute` dan skill `core` belum cukup.

## Fungsi

### add

`add(parentId: string | null, node: {type: 'board'|'frame'|'text'|'rect'|'ellipse'|'path'|'icon'|'instance', name, ...}): string`

Tambah node ke board/frame parentId (null = halaman aktif sesi — default halaman pertama: board, atau node bebas di kanvas di luar board dengan x/y koordinat halaman, tanpa ukuran fill/constraints). Katalog tertutup: board, frame, text, rect, ellipse, path, icon, instance (bagian Komponen). parentId '<instanceId>/<idFrameSlot>' mengisi slot instance. Anak ditambahkan satu per satu (tanpa children bersarang). Mengembalikan ID 8 karakter secara sinkron. Icon: {type:'icon', lib:'lucide'|'simple-icons'|'custom' (ikon dokumen dari add_icons), icon:<nama kanonik>, size, color?, strokeWidth?, filled?}; alias dikonversi ke nama kanonik (lucide 'home' → 'house'), name default 'Icon / <lib> / <icon>', version diisi otomatis (jangan dikirim); nama tidak dikenal → ICON_UNKNOWN + 3 saran (cari dengan iconSearch).

- Mengembalikan: ID node baru (string 8 karakter)
- Error: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Judul', content:'Halo', size:32});
add(b, {type:'icon', lib:'lucide', icon:'home', size:24, color:'#1A1A1A'});
```

### update

`update(id: string, patch: {...}): void`

Merge dangkal properti ke node; null menghapus properti opsional. type/id/children tidak bisa diubah (ganti tipe → replace). id '<instanceId>/<idNodeMaster>' (isi instance) atau properti node pada instance (mis. fills) menjadi override instance itu; master tetap. id '<breakpointBoardId>/<idLayerBase>' menjadi override breakpoint board itu; base dan breakpoint wider tetap. Properti tambahan per tipe: anak position:'absolute' boleh membawa constraints:{h,v} (start|end|center|stretch|scale — perilaku saat parent di-resize lewat update); teks boleh membawa decoration:'underline'|'strikethrough'|'none' dan runs:[{start,length,style}] — gaya per rentang karakter (style subset: family/weight/style/size/lineHeight/letterSpacing/color/decoration, rentang terurut di dalam content). Patch content tanpa runs mereset rentang lama. Master boleh membawa variantOf:{set, props:{axis→nilai}} (axis = prop enum master) dan instance variant:{axis→nilai} untuk memilih varian lain dalam set componentId-nya.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Judul', content:'Halo', size:32});
update(t, {size: 40, color: '#1A1A1A'});
```

### replace

`replace(id: string, node: {type, name, ...}): void`

Ganti semua properti node (boleh ganti tipe, kecuali board ↔ non-board). ID dan posisi tetap; anak dipertahankan bila tipe baru frame/board.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const r = add(b, {type:'rect', name:'Kotak', width:100, height:40});
replace(r, {type:'ellipse', name:'Bulat', width:40, height:40});
```

### move

`move(id: string, parentId: string | null, index?: number): void`

Pindah node ke board/frame parentId pada index (default akhir). parentId null hanya untuk board: mengubah urutan board di halaman. parentId '<instanceId>/<idFrameSlot>' = ke slot instance.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Kartu', layout:'column'});
const t = add(b, {type:'text', name:'Judul', content:'Halo', size:16});
move(t, f, 0);
```

### duplicate

`duplicate(id: string, patch?: {...}): string`

Salin node beserta subtree dengan ID baru, disisipkan tepat setelah asal; patch (aturan update) di-merge ke akar salinan.

- Mengembalikan: ID akar salinan (string 8 karakter)
- Error: SCHEMA_INVALID, NOT_FOUND, ICON_UNKNOWN

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8});
add(f, {type:'text', name:'Judul', content:'Halo', size:16});
duplicate(f, {name:'Kartu 2'});
```

### remove

`remove(id: string): void`

Hapus node beserta subtree-nya; ID itu tidak bisa dipakai lagi. Master komponen yang terhapus men-detach semua instancenya (node biasa ber-ID baru) di commit yang sama.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Sementara', content:'x', size:12});
remove(t);
```

### setComponent

`setComponent(id: string, component?: {props: [{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}], slots: [{name, nodeId}]} | null): void`

Jadikan node anak (frame/text/rect/ellipse/path/icon) master komponen; tanpa component = {props:[], slots:[]} (master yang sudah ada tidak berubah). props: nama [a-z][A-Za-z0-9]*, binds menulis nilai prop ke properti node di dalam master (prop boolean + prop:'visible' menyembunyikan node). slots: frame turunan master yang isinya diganti per instance. null melepas status master: semua instancenya di-detach di commit yang sama. Sisipkan instance dengan add(parentId, {type:'instance', name, componentId: id, props?}). Variant set: update(master, {variantOf:{set, props:{axis→nilai}}}) menandai master sebagai varian (axis = prop enum-nya; satu set wajib axis sama + kombinasi unik); instance memilih lewat field variant saat add atau update(inst, {variant:{axis→nilai}}); override ikut by name-path saat berpindah dalam satu set.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8, padding:16});
const t = add(k, {type:'text', name:'Judul', content:'Judul', size:16});
setComponent(k, {props:[{name:'title', type:'text', default:'Judul', binds:[{nodeId:t, prop:'content'}]}], slots:[]});
add(b, {type:'instance', name:'Kartu promo', componentId:k, props:{title:'Promo'}});
```

### resetOverride

`resetOverride(address: string, props?: string[], scope?: 'self'|'subtree'|'owner'): void`

Hapus override isi instance/breakpoint: address = '<instanceId>/<idNodeMaster>' (atau ID instance untuk override akar) atau '<breakpointBoardId>/<idLayerBase>'; props = hanya properti itu, tanpa props = semua. scope 'self' (default) hanya entri alamat; 'subtree' entri itu + turunannya dalam master (bukan prefix string); 'owner' semua override instance itu termasuk kunci yatim. Properti kembali mengikuti master/base+cascade wider. Override yatim (LC-32) juga bisa dibersihkan dengan scope owner atau alamat persisnya.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Kartu', layout:'column'});
const t = add(k, {type:'text', name:'Judul', content:'Judul', size:16});
setComponent(k);
const i = add(b, {type:'instance', name:'Kartu A', componentId:k});
update(i + '/' + t, {content:'Promo', color:'#B42318'});
resetOverride(i + '/' + t, ['color']);
```

### detach

`detach(id: string): string | null`

Ganti instance dengan node biasa ber-ID baru di posisi yang sama: props, override, dan isi slot diterapkan (tampilan tetap, instance bersarang ikut menjadi node biasa; isi slot mempertahankan ID). Ref token tetap ref. null bila akar instance disembunyikan prop boolean-nya sendiri (instance dihapus).

- Mengembalikan: ID akar node baru (string 8 karakter) atau null
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Kartu', layout:'column'});
add(k, {type:'text', name:'Judul', content:'Judul', size:16});
setComponent(k);
const i = add(b, {type:'instance', name:'Kartu A', componentId:k});
const f = detach(i);
get(f).type;
```

### arrange

`arrange(ids: string[], opts: {mode:'align', align:'left'|'hcenter'|'right'|'top'|'vcenter'|'bottom'} | {mode:'spread', axis:'x'|'y', gap?: number} | {mode:'grid', cols: number, gap?: number}): {moved: number}`

Ratakan posisi node dalam koordinat absolut dokumen (x/y tiap node dihitung dari rantai parent; node di parent berbeda tetap sejajar). mode 'align' + align 'left'|'hcenter'|'right' (atau 'top'|'vcenter'|'bottom') menyamakan tepi/tengah kotak kelompok. mode 'spread' + axis 'x'|'y' memberi jarak antar merata: gap angka = jarak tetap dari tepi kiri/atas kelompok, tanpa gap = sisa ruang dibagi rata (urutan node mengikuti posisi sekarang). mode 'grid' + cols menyusun ulang dalam baris×kolom dari pojok kiri-atas kelompok (urutan membaca y lalu x; gap default 24; lebar kolom = node terlebar di kolom itu, tinggi baris = node tertinggi di baris itu). Syarat: tiap node punya x/y numerik — board atau anak dengan position:'absolute'. Anak layout auto tidak punya x/y → SCHEMA_INVALID (atur dulu lewat update, atau rapikan lewat gap/order parent-nya). Lebar/tinggi non-numerik (hug/fill) dihitung 0. Hasil: {moved} = jumlah node yang berubah posisi.

- Mengembalikan: {moved: number}
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const a = add(null, {type:'board', name:'Kartu', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:600, y:300, width:390, height:844, screen:'mobile'});
const d = add(null, {type:'board', name:'Profil', x:1200, y:900, width:390, height:844, screen:'mobile'});
arrange([a, c, d], {mode:'spread', axis:'x', gap:80});
```

### setTokens

`setTokens(map: {[name: string]: string | number | {type, value, modes?} | null}): void`

Merge token ke dokumen (nama segmen [a-z0-9-] dipisah titik, mis. 'colors.primary'); null menghapus. Rujuk dengan {$token:'colors.primary'}. Nilai datar: token ada → ganti value (type/modes tetap); token baru → type diinferensi dari slot yang merujuknya. Bertipe: {type:'color'|'radius'|'spacing'|'container'|'breakpoint'|'fontFamily'|'fontWeight'|'fontSize'|'lineHeight'|'letterSpacing', value, modes?:{dark:...}}.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, TOKEN_UNKNOWN

```js
setTokens({'colors.primary': '#0F62FE', 'spacing.4': 16});
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Aksen', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});
```

### setTokenModes

`setTokenModes(modes: string[] | null): void`

Ganti daftar mode tema dokumen: minimal satu, tanpa duplikat, elemen pertama = default; nama diawali huruf kecil/angka lalu [a-z0-9-], maks 32 karakter. null menghapus. Kunci token.modes dan board themeMode wajib ada di daftar ini (dicek saat commit).

- Mengembalikan: undefined
- Error: SCHEMA_INVALID

```js
setTokenModes(['light', 'dark']);
setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}});
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark', fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### setFlows

`setFlows(flows: {id, name, startBoardId}[] | null): void`

Ganti seluruh daftar flow prototipe (titik masuk mode Present; daftar utuh, bukan patch per-flow): {id: ID 8 karakter unik, name, startBoardId: ID board yang ada — board yang dibuat op sebelumnya di snippet yang sama sudah bisa dipakai}. null menghapus flows. Interaksi antar-board dipasang lewat properti `interactions` pada node/board (lihat update).

- Mengembalikan: undefined
- Error: SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
const card = add(b, {type:'frame', name:'Kartu', width:342, height:64});
add(card, {type:'rect', name:'Tombol', width:120, height:40, interactions:[{id:'Intr0001', trigger:'tap', action:{kind:'navigate', boardId:c}, transition:{kind:'slide', direction:'left'}}]});
setFlows([{id:'Flow0001', name:'Alur utama', startBoardId:b}]);
```

### setInteractions

`setInteractions(id, interactions: Interaction[] | null): void`

Ganti daftar interactions prototype pada satu node/board. Trigger kanonik click/hover/press/afterDelay/key; tap/drag adalah alias kompatibilitas. smartAnimate mencocokkan layer lintas board berdasarkan name-path, jadi beri nama konsisten untuk layer yang harus morph.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
const card = add(b, {type:'frame', name:'Kartu', width:342, height:64});
add(card, {type:'text', name:'Label', content:'Detail', size:16, lineHeight:24});
setInteractions(card, [{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}, transition:{kind:'smartAnimate', durationMs:300, easing:'easeInOut'}}]);
```

### getInteractions

`getInteractions(id?): {owners} | {id, interactions}`

Baca interactions prototype. Tanpa id: semua pemilik interactions di dokumen. Dengan id: interactions node/board itu (array kosong bila tidak ada).

- Mengembalikan: {owners: [{id,name,type,interactions}]} | {id, interactions}
- Error: NOT_FOUND, EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
update(b, {interactions:[{id:'Intr0001', trigger:'afterDelay', delayMs:800, action:{kind:'navigate', boardId:c}, transition:{kind:'dissolve'}}]});
getInteractions(b);
```

### listFlows

`listFlows(): PrototypeFlowAnalysis`

Analisis graf prototype antar-board: starting points, reachable/unreachable, dead ends, SCC cycles, dan edge navigate yang targetnya hilang (dangling).

- Mengembalikan: {boards, edges, startingPoints, reachable, unreachable, deadEnds, cycles, flows, dangling}
- Error: EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const c = add(null, {type:'board', name:'Detail', x:480, y:0, width:390, height:844, screen:'mobile'});
update(b, {interactions:[{id:'Intr0001', trigger:'click', action:{kind:'navigate', boardId:c}}]});
listFlows();
```

### renameToken

`renameToken(from: string, to: string): void`

Ganti nama token: definisi pindah (urutan tetap) dan setiap ref {$token: from} di dokumen ikut berganti dalam commit yang sama. from tidak ada → TOKEN_UNKNOWN; to sudah dipakai → CONFLICT.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, TOKEN_UNKNOWN, CONFLICT

```js
setTokens({'colors.primary': '#0F62FE'});
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Aksen', width:40, height:40, fills:[{type:'solid', color:{$token:'colors.primary'}}]});
renameToken('colors.primary', 'colors.brand');
```

### getKeyframes

`getKeyframes(): {[name: string]: KeyframesDef}`

Baca tabel keyframes animasi custom v17 apa adanya. Preset bawaan tidak tercantum; pakai presetId pada properti animations node.

- Mengembalikan: {[name: string]: KeyframesDef}
- Error: EXEC_ERROR

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});
getKeyframes();
```

### setKeyframes

`setKeyframes(map: {[name: string]: KeyframesDef | null}): void`

Add, replace, or delete (null) named keyframes: {steps:[{offset:0–1, props, easing?}]}, offsets rising; the whole map is checked first, and a name still in use cannot be deleted (CONFLICT). A step's easing runs from that step to the next; without it the animation's own easing applies. props: opacity, translate [x,y] px, rotate (degrees or {x,y,z,angle}), scale (number or [x,y]), skew [x,y] degrees, matrix (6 or 16 numbers, after the layer's own transform); blur px, brightness, contrast, saturate (1 = unchanged), grayscale (0 = unchanged), hueRotate degrees, all on top of the layer's static filters; fill, color (text and icons), strokeColor as #RRGGBB or #RRGGBBAA; shadows (the full list, [] = none), radius (number or 4 corners), width, height px, clip [top,right,bottom,left]; letterSpacing (fraction of the font size), trim [start,end] 0–1 (a line that draws itself; needs a stroke), fillPosition [x,y] (top fill layer). Lengths in clip and fillPosition are px or {pct: fraction}. fill needs a solid bottom fill (or none). Put keyframes on a layer with update(id, {animations:[{keyframesRef:name, durationMs?, easing?, trigger?, …}]}), at most 16 per layer. Triggers: load, inView, prototype, hover (revert:true returns smoothly and ends on the last step; hoverUp:n starts from the n-th ancestor), scroll (scroll:{source:'view'|'page', range, smoothMs?}; view range is a fraction of the layer's way across the screen, page range is px) and pointer (pointer:{axis:'x'|'y', area?:'self'|'board', smoothMs?}; 0.5 = cursor in the middle or away). Scroll and pointer ignore duration, delay, and iterations. composition:'add' sums with the other animations of the same property (cursor x + y); origin [x,y] is the pivot. Still images show scroll motion at its end and pointer motion at 0.5.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, CONFLICT

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0,translate:[0,24]}},{offset:1,props:{opacity:1,translate:[0,0]}}]}});
setKeyframes({lift:{steps:[{offset:0,props:{translate:[0,0]}},{offset:1,props:{translate:[0,-8],shadows:[{x:0,y:12,blur:24,color:'#00000026'}]}}]}});
```

### renameKeyframe

`renameKeyframe(from: string, to: string): void`

Rename definisi keyframes dan update semua referensi pada node, slot, serta override instance dalam satu transaksi.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID, KEYFRAME_UNKNOWN, CONFLICT

```js
setKeyframes({rise:{steps:[{offset:0,props:{opacity:0}},{offset:1,props:{opacity:1}}]}});
renameKeyframe('rise', 'enter');
```

### getFonts

`getFonts(): {[family: string]: {license: 'open'|'check', source?, faces: [{assetId, format, weight, style, unicodeRange?}]}}`

Fonts that belong to this file, e.g. the ones import_url brought along. Use the name as `family` on a text; it wins over an installed font with the same name. `weight` [min, max] = variable font: any whole number in that range works (e.g. 510). `license:'check'` = the font came from a website, so tell the user to make sure they may use it.

- Mengembalikan: {[family]: {license, source?, faces}} ({} when the file has no fonts of its own)
- Error: EXEC_ERROR

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const [family] = Object.keys(getFonts());
add(b, {type:'text', name:'Title', content:'Hello', size:24, lineHeight:32, ...(family && {family})});
```

### setFonts

`setFonts(map: {[family: string]: {license, source?, faces} | null}): void`

Adds or replaces fonts of this file; null removes one (its texts use an installed font with that name, if there is one). `faces[]`: `{assetId, format:'woff2'|'woff'|'truetype'|'opentype', weight: number|[min,max], style:'normal'|'italic', unicodeRange?}`; assetId = a font file that is already in Lakar (from getFonts). One wrong entry rejects the whole call.

- Mengembalikan: undefined
- Error: SCHEMA_INVALID

```js
setFonts({'Site Sans': {license:'check', source:'example.com', faces:[{assetId:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', format:'woff2', weight:[200, 800], style:'normal'}]}});
setFonts({'Site Sans': null});
```

### importCssVariables

`importCssVariables(css: string): {tokens: {variable, token, type, status}[], modes: string[], skipped: {source, reason, detail}[]}`

Buat token bertipe dari isi file CSS variables. Blok :root/html = nilai default, [data-theme="x"] = mode x (didaftarkan ke tokenModes; dokumen tanpa mode: :root menjadi mode light). Nama: token dokumen yang cssVar-nya sama dipakai ulang (status update, ref tetap; nilai mode yang tidak disebut CSS dipertahankan), selain itu '-' → '.' (--colors-bg → colors.bg). Tipe dari nilai dan nama (warna → color; radius, space/gap, text/font-size, font-weight, leading, tracking, font family); rem = 16px. Variabel tak terpetakan (bayangan, unit lain, selektor lain) dilewati dan dilaporkan di skipped; tidak ada token sama sekali → SCHEMA_INVALID.

- Mengembalikan: {tokens: [{variable, token, type, status}], modes, skipped: [{source, reason, detail}]}
- Error: SCHEMA_INVALID, EXEC_ERROR

```js
importCssVariables(':root { --colors-bg: #ffffff; --radius-md: 12px; } [data-theme="dark"] { --colors-bg: #0f0f0f; }');
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark'});
add(b, {type:'rect', name:'Kartu', width:120, height:80, radius:{$token:'radius.md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### importDtcgTokens

`importDtcgTokens(json: string): {tokens: {path, token, type, status, alias?}[], modes: string[], skipped: {source, reason, detail}[]}`

Buat token bertipe dari isi file JSON W3C DTCG (satu commit: setTokenModes lalu setTokens). Grup bersarang menjadi nama token dipisah "."; $extensions.mode = nilai per mode tema (didaftarkan ke tokenModes). Tipe: $extensions["com.lakar"].type (ditulis ekspor Lakar) > $type (color/fontFamily/fontWeight 1:1; dimension px → nama bila cocok selain itu spacing, em → letterSpacing; number → fontWeight hanya bila nama mengandung "weight") > segmen nama (radius, breakpoint, container, size, leading). Alias "{a.b}" di-resolve ke nilai token target dalam file yang sama (kolom alias di hasil); fontFamily array digabung ", "; keyword weight (thin…black, normal, bold) jadi angka; rem = 16px. Entri tak didukung (typography, shadow, border, gradient, transition, nama mode/nama token tidak valid, alias tak dikenal, nilai tak valid) dilewati dan dilaporkan di skipped; tidak ada token sama sekali → SCHEMA_INVALID.

- Mengembalikan: {tokens: [{path, token, type, status, alias?}], modes, skipped: [{source, reason, detail}]}
- Error: SCHEMA_INVALID, EXEC_ERROR

```js
importDtcgTokens(JSON.stringify({colors:{bg:{$type:"color",$value:"#FFFFFF",$extensions:{mode:{dark:"#0B0C0F"}}}},"radius-md":{$type:"dimension",$value:{value:12,unit:"px"},$extensions:{"com.lakar":{type:"radius"}}}}));
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
update(b, {themeMode:'dark'});
add(b, {type:'rect', name:'Kartu', width:120, height:80, radius:{$token:'radius-md'}, fills:[{type:'solid', color:{$token:'colors.bg'}}]});
```

### get

`get(id: string): NodeView`

Baca satu node sebagai salinan datar: properti tersimpan (token apa adanya) + parentId, path (nama board→node), childIds (board/frame), measuredHeight (board height:"hug", render terakhir sebelum snippet). Melihat perubahan snippet ini. Instance dibaca tersimpan (componentId, props, overrides, slots; tanpa childIds, isi slot lewat children(instanceId)); isinya lewat alamat '<instanceId>/<idNodeMaster>' = node efektif. Layer breakpoint dibaca lewat '<breakpointBoardId>/<idLayerBase>' (override cascade diterapkan; id/parentId/childIds beralamat komposit).

- Mengembalikan: NodeView
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const t = add(b, {type:'text', name:'Judul', content:'Halo', size:32});
get(t).path;
```

### find

`find(query?: {type?, name?: string | RegExp, within?: string}): NodeView[]`

Cari node tersimpan dalam urutan dokumen (termasuk isi slot instance, parentId = instance; isi master di dalam instance tidak). name string = sama persis, RegExp = cocok; within = hanya keturunan board/frame/instance itu.

- Mengembalikan: NodeView[] (urutan dokumen)
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Judul', content:'Halo', size:32});
find({type:'text', name:/^Jud/, within: b}).map((n) => n.id);
```

### children

`children(id: string | null): NodeView[]`

Anak langsung node dalam urutan dokumen; null = board di halaman aktif sesi. Instance → isi slot tersimpannya (bukan isi master; itu lewat get alamat komposit). Node daun → [].

- Mengembalikan: NodeView[]
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Judul', content:'Halo', size:32});
children(b).map((n) => n.name);
```

### getTokens

`getTokens(): {tokens: {[name: string]: {type, value, modes?}}, modes: string[]}`

Baca token dokumen dalam bentuk tersimpan (type, value, modes per mode tema) dan daftar mode tema (tokenModes; elemen pertama = default, [] bila tanpa mode). Melihat perubahan snippet ini. Nilai mode efektif board = modes[board.themeMode ?? modes[0]] ?? value.

- Mengembalikan: {tokens: {[name]: {type, value, modes?}}, modes: string[]}
- Error: SCHEMA_INVALID

```js
setTokenModes(['light', 'dark']);
setTokens({'colors.bg': {type:'color', value:'#FFFFFF', modes:{dark:'#0B0C0F'}}, 'spacing.4': 16});
const { tokens, modes } = getTokens();
[modes, tokens['colors.bg'].modes.dark];
```

### analyze

`analyze(opts?: {scope?: string, limit?: number, minCluster?: number}): {nodes, colors: {value,count}[], literalColors, tokenColors, typography: {family,weight,size,count}[], spacing: {gaps:{value,count}[], paddings:{value,count}[]}, clusters: {shape,count,ids}[]}`

Audit konsistensi desain sebelum melapor selesai — output rapi memakai sedikit nilai berbeda dan warna bertoken. scope = ID node: hanya subtree-nya (termasuk dirinya); tanpa argumen = seluruh dokumen. limit = maks entri per kategori (default 10). minCluster = minimum pengulangan struktur yang dilaporkan (default 3). Warna dikumpulkan dari fills (solid + stop gradien), strokes, shadows, dan color teks/icon; hex literal dilaporkan apa adanya, ref {$token} sebagai "$token <nama>" (bandingkan literalColors vs tokenColors). Tipografi dari node text (family/weight/size; default = "(default)"/400). Spacing dari gap/columnGap/rowGap dan komponen padding wadah (ref token dilaporkan "$token <nama>"). clusters = subtree bertipe sama (tipe node + tipe anak rekursif, properti diabaikan) yang muncul ≥ minCluster kali — kandidat setComponent.

- Mengembalikan: {nodes, colors, literalColors, tokenColors, typography, spacing:{gaps,paddings}, clusters}
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Judul', content:'Halo', size:32, color:'#1A1A1A'});
add(b, {type:'text', name:'Isi', content:'Teks', size:16, lineHeight:24, color:'#1A1A1A'});
analyze({scope: b}).colors;
```

### diff

`diff(opts?: {scope?: string, limit?: number}): {added: {id,type,name,path}[], removed: {id,type,name,path}[], changed: {id,type,name,path,props:{[key]:{from?,to?}}}[], moved: {id,type,name,path,from:{parentId,index},to:{parentId,index}}[], docChanged: string[], summary: {added,removed,changed,moved}}`

Perubahan struktural dokumen sejak snippet ini mulai — baseline = dokumen awal execute ini (bukan commit terakhir), jadi diff() di akhir snippet menjawab "apa yang berubah karena kode ini". added/removed = node masuk/keluar (id + path); changed = id sama dengan properti berbeda (per kunci: {from,to}; tidak ada di sisi = kunci baru/dihapus); moved = id sama dengan parent atau urutan saudara berbeda (from/to {parentId,index}); docChanged = kunci root yang berubah (tokens, tokenModes, flows, …). Properti struktur (children, slots) tidak di-diff sebagai properti — keanggotaannya muncul di added/removed/moved. scope = ID node: hanya subtree-nya di kedua versi; limit (default 50) memotong tiap daftar, summary memuat total sebenarnya.

- Mengembalikan: {added, removed, changed, moved, docChanged, summary}
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Kartu', width:100, height:80, fills:[{type:'solid', color:'#1A1A1A'}]});
update(b, {name:'Beranda 2'});
diff();
```

### place

`place(w: number, h: number | 'hug', opts?: {near?: string, gap?: number}): {x, y}`

Posisi {x, y} untuk board baru w×h yang tidak tumpang tindih board di halaman aktif sesi (termasuk yang dibuat di snippet ini), berjarak gap (default 80). h 'hug' = board height:'hug' (hanya tepi atasnya dihitung); board hug yang ada memakai tinggi terukur render terakhir. Halaman kosong → {x:0, y:0}; tanpa near → baris atas, kiri ke kanan; near → kanan board itu, lalu di bawahnya.

- Mengembalikan: {x: number, y: number}
- Error: SCHEMA_INVALID, NOT_FOUND

```js
const p = place(1440, 'hug');
add(null, {type:'board', name:'Beranda', x:p.x, y:p.y, width:1440, height:'hug', screen:'landing'});
```

### iconSearch

`iconSearch(query: string, opts?: {lib?: 'lucide'|'simple-icons'|'custom', limit?: number}): {lib, icon, tags?, title?, aliasOf?}[]`

Cari ikon milik dokumen ini (custom, selalu lebih dulu) dan katalog terpasang: lucide (ikon UI) dan simple-icons (khusus logo brand). Urut relevansi: nama persis > awalan nama/alias > token nama > tag persis > tag sebagian; default 10 hasil, maks 50. Pakai lib + icon hasilnya di node icon (alias juga diterima, disimpan sebagai nama kanonik).

- Mengembalikan: {lib, icon, tags?, title?, aliasOf?}[] (bisa kosong)
- Error: SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const [m] = iconSearch('dumbbell', {lib:'lucide', limit:3});
add(b, {type:'icon', lib:m.lib, icon:m.icon, size:24});
```

### photo

`photo(ref: string): {assetId, width, height, credit, license, creator, sourcePageUrl}`

Foto stok untuk ref dari tool photo_search (mis. 'unsplash:Kq3wLm8xT0a', 'wikimedia:<id>' atau 'openverse:<uuid>'). Tulis ref sebagai literal string di kode (photo('unsplash:Kq3wLm8xT0a')), bukan variabel: daemon mengimpornya sekali sebelum snippet berjalan (Unsplash: aset jarak jauh yang disajikan daemon; lainnya: file lokal). Pakai assetId di fill {type:'image', assetId, fit:'cover'} pada frame/rect bernama 'Image / …'; width/height = ukuran piksel asli; credit = baris kredit siap pakai. Atribusi sudah tercatat di metadata aset: kredit tidak ditampilkan di UI kecuali pengguna memintanya; sebut di ringkasan akhir.

- Mengembalikan: {assetId, width, height, credit, license, creator, sourcePageUrl}
- Error: NOT_FOUND, SCHEMA_INVALID

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const p = photo('unsplash:Kq3wLm8xT0a');
const k = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8, padding:16, width:'fill'});
add(k, {type:'rect', name:'Image / Kamar', width:'fill', height:200, radius:12, fills:[{type:'image', assetId:p.assetId, fit:'cover'}]});
add(k, {type:'text', name:'Judul', content:'Kamar deluks, 2 tamu', size:16, lineHeight:24, weight:600, color:'#101828'});
```

## Global lain

- `keep: Record<string, any>`: Objek JSON per sesi yang bertahan antar-execute (mis. keep.hero = add(...); lalu get(keep.hero) di panggilan berikutnya). Disimpan hanya bila execute sukses; maks 64 KB.
- `console.log(...args): void`: Tulis ke data.logs (string apa adanya, nilai lain sebagai JSON); maks 100 baris / 16 KB.

## Katalog node v1

- Tertutup: board, frame, text, rect, ellipse, path, icon, instance (bagian Komponen). Kunci di luar skema → SCHEMA_INVALID. Semua node anak wajib `name`.
- board (parent null): `{type:'board', name, x, y, width, height, screen:'landing'|'app'|'mobile', expectedSize?:{width,height}, fills?, themeMode?:string}` (themeMode harus ada di tokenModes). Selalu clip; anak disusun kolom dari kiri atas (seperti frame `layout:'column'`, align start).
- frame: `layout?:'none'|'row'|'column'|'grid'` (default `'none'` = semua anak absolut di x/y, default 0,0; grid: bagian Grid), `gap?` (boleh negatif), `padding?`, `align?:'start'|'center'|'end'|'stretch'` (sumbu silang), `justify?:'start'|'center'|'end'|'space-between'` (sumbu utama), `wrap?:boolean` (v9, hanya row/column: `true` = anak membungkus ke baris/kolom berikut; jarak antarbaris = `rowGap` di row, `columnGap` di column), `clip?`, `scrollY?` (geser isi ke atas), `tag?` (elemen HTML untuk ekspor kode: header|nav|main|section|article|aside|footer|figure|figcaption|blockquote|ul|ol|li|h1–h6|p|button|a), sizing, cat, radius, efek.
- text: `content, size, family?` (default Inter), `weight?` (100–900, default 400), `style?:'normal'|'italic'`, `lineHeight?` (px), `letterSpacing?` (em), `align?:'left'|'center'|'right'|'justify'`, `wrap?`, `numeric?:'proportional'|'tabular'`, `color?` (default #000000), `tag?` (seperti frame), sizing, efek.
- rect: sizing, cat, radius, efek. ellipse: sizing, cat, efek + `startDeg?` (0 = jam 12, searah jarum jam), `sweepDeg?` (-360..360), `inner?` (rasio lubang [0,1)) untuk busur/ring.
- path: `d` (SVG path), `viewBox:[x,y,w,h]`, sizing, cat, efek; vektor opsional `fillRule?:'nonzero'|'evenodd'`, `strokeLinecap?:'butt'|'round'|'square'`, `strokeLinejoin?:'miter'|'round'|'bevel'`, `strokeDasharray?` (px kotak render seperti stroke.width, bukan unit viewBox: kalikan skala saat menyalin dari SVG), `strokeMiterlimit?` (1..100), `svg?` (nilai string, mis. {'stroke-opacity':'0.5'}; allowlist: fill-opacity, paint-order, shape-rendering, stroke-dashoffset (px), stroke-opacity). icon: `lib, icon, size, color?, strokeWidth?, filled?`, efek (lihat add).

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const f = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8, padding:16, width:'fill', radius:12, fills:[{type:'solid', color:'#F6F7F9'}]});
add(f, {type:'text', name:'Judul', content:'Ringkasan', size:20, lineHeight:28, weight:600, color:'#101828'});
add(f, {type:'ellipse', name:'Ring', width:64, height:64, inner:0.8, startDeg:0, sweepDeg:216, fills:[{type:'solid', color:'#4F46E5'}]});
add(f, {type:'path', name:'Shape / Gelombang', d:'M0 8 Q 12 0 24 8 T 48 8', viewBox:[0,0,48,16], stroke:{color:'#0F766E', width:2, align:'center'}});
```

## Sizing

- `width`/`height`: angka (fixed) | `'hug'` (ikut isi) | `'fill'` (isi sisa ruang di sumbu utama parent, regang di sumbu silang) + `minWidth`/`maxWidth`/`minHeight`/`maxHeight`.
- Tanpa width/height: ikut isi di sumbu utama; di sumbu silang ikut `align` parent (board: start = ikut isi). `'fill'` butuh parent yang ukurannya diketahui.
- Teks: `wrap` default `'auto'` (satu baris, tidak dibungkus) bila width kosong/'hug', `'wrap'` bila width angka/'fill' (tinggi ikut isi). `'fixed'` = kotak width×height apa adanya. Paragraf: beri width angka atau 'fill'.
- icon: kotak `size`×`size`. path tanpa width/height (atau hug) memakai ukuran viewBox.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const row = add(b, {type:'frame', name:'Baris', layout:'row', gap:12, width:'fill', padding:[0,20], align:'center'});
add(row, {type:'text', name:'Paragraf', content:'Teks panjang yang dibungkus mengikuti lebar sisa baris ini.', size:16, lineHeight:24, width:'fill'});
add(row, {type:'rect', name:'Penanda', width:24, height:24, radius:6, fills:[{type:'solid', color:'#2563EB'}]});
```

## Padding dan posisi

- `padding`: angka | `[vertikal, horizontal]` | `[atas, kanan, bawah, kiri]` (urutan CSS).
- `position:'absolute'` + `x`/`y`: relatif kotak parent, keluar dari flow (x/y tanpa position di parent flow → SCHEMA_INVALID). Anak frame `layout:'none'` selalu absolut: x/y diterima, `position:'absolute'` ditambahkan otomatis (tetap absolut bila layout frame diubah). Pakai untuk node `Overlay /`; selebihnya flex.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const bar = add(b, {type:'frame', name:'Overlay / Tab bar', position:'absolute', x:20, y:746, width:350, height:64, layout:'row', padding:[0,8], align:'center', radius:24, fills:[{type:'solid', color:'#FFFFFF'}], stroke:{color:'#E4E7EC', width:1, align:'inside'}});
add(bar, {type:'icon', lib:'lucide', icon:'house', size:24, color:'#2563EB'});
```

## Grid

- Frame `layout:'grid'` + `gridTemplateColumns?`/`gridTemplateRows?`: array 1-24 track; track = angka (px) | `{fr:1}` | `'auto'` | `{minmax:[min, max]}` (min px|'auto', max px|fr|'auto'). Tanpa string CSS dan tanpa repeat(): tulis tiap track. Tanpa template = satu kolom.
- `columnGap?`/`rowGap?` (≥ 0, boleh token) menimpa `gap` per sumbu; `gap` negatif diabaikan di grid. `align` = posisi item di sel (sumbu vertikal), `justify` = distribusi track.
- Anak: `gridColumn?`/`gridRow?` `{start?, end?, span?}` (garis mulai 1, negatif dari ujung; end dan span tidak bersamaan), mis. `{span:2}`. Anak tanpa width meregang selebar sel; tanpa height meregang setinggi sel hanya bila `align` kosong/'stretch' (selain itu ikut isi: beri height). `'fill'` = regang, `'hug'` = ikut isi.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const g = add(b, {type:'frame', name:'Grid kartu', layout:'grid', gridTemplateColumns:[{fr:1}, {fr:1}], columnGap:12, rowGap:12, padding:16, width:'fill'});
for (const n of ['Satu', 'Dua']) add(g, {type:'rect', name:'Kartu ' + n, height:80, radius:12, fills:[{type:'solid', color:'#F2F4F7'}]});
add(g, {type:'rect', name:'Kartu lebar', height:80, radius:12, gridColumn:{span:2}, fills:[{type:'solid', color:'#E0E7FF'}]});
```

## Cat, stroke, radius

- `fills[]` (frame/rect/ellipse/path/board): `fills[0]` lapisan paling bawah. `{type:'solid', color}` | `{type:'linear', angle, stops:[{offset, color}]}` (sudut ala CSS: 0 = ke atas, 90 = ke kanan, searah jarum jam) | `{type:'radial', center?:[cx,cy] (0..1, default tengah), radius? (relatif kotak, default 0.5), stops}` | `{type:'image', assetId, fit:'cover'|'contain'|'fill'|'tile'}` | fill efek `conic`/`noise`/`mesh` (bagian Fill efek).
- Warna: `'#RRGGBB'` atau `'#RRGGBBAA'` (alpha di 2 digit akhir, mis. tint `#2563EB14`). rgba()/nama warna ditolak.
- `stroke: {color, width, align:'inside'|'center'|'outside', sides?:['top'|'right'|'bottom'|'left']}`; pemisah satu sisi = `sides:['bottom']`.
- `radius` (frame/rect): angka atau `[kiriAtas, kananAtas, kananBawah, kiriBawah]`.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'rect', name:'Latar', width:390, height:200, fills:[{type:'solid', color:'#0B0C0F'}, {type:'radial', center:[0.8,0.2], radius:0.6, stops:[{offset:0, color:'#2563EB66'}, {offset:1, color:'#2563EB00'}]}]});
add(b, {type:'frame', name:'Garis bawah', width:'fill', height:48, stroke:{color:'#E4E7EC', width:1, align:'inside', sides:['bottom']}});
```

## Fill efek

- `{type:'conic', angle?, center?, stops}`: gradien sudut; `angle` derajat titik awal (0 = atas, searah jarum jam, default 0), `center?:[cx,cy]` 0..1 (default tengah), stops minimal 2. Untuk ring/donut progres bergradasi (ellipse `inner`) dan sorotan berputar.
- `{type:'noise', opacity, size?, seed?, blend?, mono?}`: grain ber-seed (seed sama → piksel sama). `opacity` 0..1 (grain halus 0.04–0.10), `size` ukuran butir px 0.5–8 (default 1.5), `seed` bulat 0..9999 (default 1), `blend` 'overlay' (default) | 'soft-light' | 'multiply' | 'screen' | 'normal', `mono` default true. Dicampur hanya dengan fill di bawahnya pada node yang sama: letakkan setelah gradien/mesh.
- `{type:'mesh', columns, rows, colors, points?}`: medan warna dari titik kendali (rata dan mulus, tanpa tepi). `columns`/`rows` bulat 2..5; `colors` tepat columns×rows warna, baris demi baris dari kiri atas; `points?` tepat columns×rows `[x,y]` 0..1 (default grid rata). Jumlah tidak cocok → SCHEMA_INVALID. Dirender sebagai bitmap (sisi ≤ 512 px) yang diskalakan ke kotak; pada ellipse/path ikut bentuknya.
- Warna fill efek boleh token `{$token}` seperti stops. Teks di atas efek: taruh di bagian medan yang tenang atau di atas permukaan solid/scrim.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const hero = add(b, {type:'frame', name:'Hero / Medan', width:390, height:320, layout:'column', justify:'end', padding:24, fills:[{type:'solid', color:'#0B1020'}, {type:'mesh', columns:3, rows:2, colors:['#0B1020', '#1D4ED8', '#0B1020', '#0E7490', '#0B1020', '#0B1020'], points:[[0,0], [0.7,0.1], [1,0], [0.2,0.8], [0.6,1], [1,1]]}, {type:'noise', opacity:0.06, seed:7}]});
add(hero, {type:'text', name:'Judul', content:'Malam yang tenang', size:28, lineHeight:36, weight:600, color:'#F8FAFC'});
add(b, {type:'ellipse', name:'Ring progres', width:80, height:80, inner:0.8, startDeg:0, sweepDeg:300, fills:[{type:'conic', angle:0, stops:[{offset:0, color:'#22D3EE'}, {offset:0.83, color:'#2563EB'}, {offset:1, color:'#2563EB'}]}]});
```

## Efek

- Semua node anak: `shadows[]` `{x, y, blur, spread?, color, type?:'drop'|'inner'}` (makna sama dengan CSS box-shadow), `opacity` 0..1, `blend`, `blur`, `backdropBlur`, `rotation` (derajat, searah jarum jam, poros tengah, tidak memengaruhi layout).
- Keterbatasan: pada ellipse busur/ring, path, dan icon bayangan mengikuti bentuk tetapi `spread` dan `inner` tidak didukung; `stroke.sides` diabaikan pada ellipse busur dan path. Text: hanya bayangan drop.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'frame', name:'Kartu terangkat', width:200, height:120, radius:12, fills:[{type:'solid', color:'#FFFFFF'}], shadows:[{x:0, y:4, blur:16, color:'#10182814'}]});
```

## Web page styles

- These look exactly like the CSS property of the same name, in screenshots and in exported code. Lengths marked `L` are a number (px) or `{pct:0.5}` (50% of the box).
- `filters[]` / `backdropFilters[]` (all child nodes, max 8, after `blur`/`backdropBlur`): `{type:'brightness'|'contrast'|'saturate'|'grayscale'|'sepia'|'invert'|'opacity', value}` (1 = 100%) | `{type:'hueRotate', value: degrees}` | `{type:'blur', value: px}` (the CSS value) | `{type:'dropShadow', x, y, blur, color}`.
- `mask {layers:[linear|radial|conic|image fill], composite?:'add'|'intersect'|'subtract'|'exclude'}`: see-through parts of the layers hide the node; only alpha counts. The first layer is on top, as in CSS.
- `clipPath`: `{type:'inset', top, right, bottom, left: L, radius?}` | `{type:'ellipse', radius:[L,L], center?:[L,L]}` | `{type:'polygon', points:[[L,L],…]}` | `{type:'path', d}` (px from the top left).
- `transform {matrix, origin?:[L,L]}`: 6 numbers (CSS `matrix()`) or 16 (`matrix3d()`), applied after `rotation` and flip. It only changes how the node looks: layout, bounds and neighbours stay the same. For a plain turn use `rotation`.
- Gradient and image fills: `placement {size?:[L|'auto', L|'auto'], position?:[L,L], repeat?:'both'|'x'|'y'|'none'}`, e.g. a dot grid = a radial fill with `size:[24,24], repeat:'both'`. Gradients also take `repeating:true` and `space:'oklab'|'oklch'|'srgb-linear'`; stop offsets may be outside 0..1.
- `stroke.style`: 'dashed' | 'dotted' (a path uses `strokeDasharray`).
- Text: `fills[]` paints the letters instead of `color` (gradient text); `textStroke {color, width}`; `maxLines` (cuts with …); `wrapStyle:'balance'|'pretty'`; `indent` px of the first line (negative hangs it out); `fallback:'system'` lets letters the font lacks (other scripts, emoji) be drawn with a font of the viewing computer; `features {ss01:1}` and `variations {opsz:32}`; `weight` is any whole number 1..1000 (variable fonts). In `runs[].style`: `fills`, `background` with `backgroundPadding:[vertical, horizontal]` and `backgroundRadius` (follows every line), `baselineShift` px.
- Fonts that belong to the file: `getFonts()` lists them, `setFonts()` changes them.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
add(b, {type:'text', name:'Headline', content:'Ship faster', size:40, lineHeight:48, weight:700, maxLines:2, wrapStyle:'balance', fills:[{type:'linear', angle:90, stops:[{offset:0, color:'#2563EB'}, {offset:1, color:'#22D3EE'}]}]});
add(b, {type:'rect', name:'Dot grid', width:360, height:160, fills:[{type:'radial', radius:0.1, stops:[{offset:0, color:'#94A3B8'}, {offset:1, color:'#94A3B800'}], placement:{size:[24,24], repeat:'both'}}], mask:{layers:[{type:'linear', angle:180, stops:[{offset:0, color:'#000000'}, {offset:1, color:'#00000000'}]}]}});
add(b, {type:'rect', name:'Photo tile', width:120, height:120, fills:[{type:'solid', color:'#2563EB'}], stroke:{color:'#0B1020', width:1, align:'inside', style:'dashed'}, filters:[{type:'saturate', value:1.4}], clipPath:{type:'ellipse', radius:[{pct:0.5},{pct:0.5}]}, transform:{matrix:[1, 0.1, 0, 1, 0, 0]}});
```

## Token

- `setTokens({'colors.primary':'#0F62FE', 'spacing.4':16})`; nilai properti boleh `{$token:'colors.primary'}` (token harus ada → selain itu TOKEN_UNKNOWN). get/find mengembalikan referensi apa adanya.
- Token bertipe `{type, value, modes?}`: warna → color; radius/gap/columnGap/rowGap/padding/ukuran/stroke.width/size icon → radius|spacing|container|breakpoint; text size → fontSize; family/weight/lineHeight/letterSpacing → tipe senama. Salah slot → SCHEMA_INVALID.
- Nilai per tipe (value dan modes): color hex #RRGGBB/#RRGGBBAA; fontFamily string tak kosong; fontWeight 100–900 kelipatan 100; lineHeight > 0; letterSpacing angka apa pun; tipe lain angka ≥ 0.
- Mode tema: `setTokenModes(['light','dark'])`, token `modes:{dark:'#000000'}`, board `themeMode:'dark'` (default mode pertama).
- Baca: `getTokens()` → `{tokens, modes}`. Ganti nama: `renameToken(from, to)` (semua ref ikut). Dari codebase: `importCssVariables(css)` (`:root` + `[data-theme]`; variabel CSS = `--` + nama dengan `.` → `-`).

## Komponen

- Master = node anak biasa ber-`component` (`setComponent(id, def?)`). Instance = `{type:'instance', name, componentId, props?, position?, x?, y?}`: isinya tidak disimpan, selalu mengikuti master (ubah master → semua instance berubah, override tetap).
- Isi instance dialamati `'<instanceId>/<idNodeMaster>'` (bersarang: `I/J/x`). `get(alamat)` = node efektif; `update(alamat, patch)` = override di instance terluar; `resetOverride(alamat, props?, scope?)` mengembalikan ke master (`'self'` default, `'subtree'` termasuk turunan layer, `'owner'` semua override instance). move/remove/replace pada isi instance → SCHEMA_INVALID.
- Props `{name, type:'text'|'boolean'|'enum', default, options?, binds:[{nodeId, prop}]}`; nilai per instance di `props`. Slot `{name, nodeId:<frame>}`: `add('<instanceId>/<idFrameSlot>', node)` mengisi slot (isi slot = node tersimpan biasa, ID sendiri). Saat `variant`/`componentId` berpindah dalam satu variant set, override dipindah by name-path; layer tanpa padanan (mis. direname) dibuang dari peta aktif, sedang props dan isi slot tidak berubah. Kirim `overrides` eksplisit di patch yang sama untuk menimpa carry.
- `detach(instanceId)` → node biasa ber-ID baru. Menghapus master men-detach semua instancenya di commit yang sama. Override/prop yang tidak lagi cocok dengan master diabaikan dan dilaporkan check LC-32.

```js
const b = add(null, {type:'board', name:'Beranda', x:0, y:0, width:390, height:844, screen:'mobile'});
const k = add(b, {type:'frame', name:'Kartu', layout:'column', gap:8, padding:16, fills:[{type:'solid', color:'#F2F4F7'}]});
const t = add(k, {type:'text', name:'Judul', content:'Judul', size:16, lineHeight:24, weight:600});
const isi = add(k, {type:'frame', name:'Isi', layout:'column'});
add(isi, {type:'text', name:'Teks', content:'Isi kartu', size:14, lineHeight:20});
setComponent(k, {props:[{name:'title', type:'text', default:'Judul', binds:[{nodeId:t, prop:'content'}]}], slots:[{name:'body', nodeId:isi}]});
const a = add(b, {type:'instance', name:'Kartu A', componentId:k, props:{title:'Promo'}});
update(a + '/' + t, {color:'#B42318'});
add(a + '/' + isi, {type:'text', name:'Catatan', content:'Diskon 20%', size:14, lineHeight:20});
update(k, {fills:[{type:'solid', color:'#FFFFFF'}]});
get(a + '/' + t).content;
```

## Breakpoint

- Breakpoint board = board biasa ber-metadata `breakpoint:{baseId,overrides?}`; children tersimpan tetap kosong dan isi base digambar live pada width breakpoint. Buat lewat tool MCP create_breakpoint atau add(null,{type:'board',...,breakpoint:{baseId}}) (width unik per base, satu halaman, base bukan breakpoint).
- Layer efektifnya dialamati `'<breakpointBoardId>/<idLayerBase>'` (lanjutan instance: `'<bp>/<instanceId>/<masterLayer>'`). `get` membaca nilai cascade; `update` menulis override ke breakpoint itu saja; `resetOverride` mengembalikan warisan base+wider. Struktur (add/move/remove/replace/duplicate di alamat virtual atau board breakpoint) ditolak — ubah struktur di base.
- Cascade desktop-first mengikuti max-width: breakpoint lebih sempit mewarisi properti override breakpoint lebih lebar satu base, lalu menimpanya per properti. `null` pada override menghapus properti base.

## Respons execute

- Sukses: `{docId, rev, created:[{id, name, path}], value?, valueTruncated?, logs?, check?, bounds?, boundsTruncated?}`. `value` = nilai ekspresi terakhir (JSON). Snippet tanpa op mutasi tidak menaikkan rev (tanpa check/bounds).
- `check {boards, summary:{error, warning, gate}, findings:[{level, rule, nodeId, nodeName, detail, expected}]}`: board yang disentuh dirender dan dicek sebelum commit. Temuan tidak membatalkan commit; perbaiki lalu execute lagi.
- `bounds {id:[x,y,w,h]}`: dibulatkan, relatif board, untuk board tersentuh, node baru, dan node berubah (maks 60). Pakai untuk tinggi akhir board landing.
- Pratinjau `dryRun:true`: ops dijalankan pada salinan lalu dibuang — rev/riwayat/undo/keep tidak berubah. Respons berisi `changes {added, updated:[{…node, props}], deleted, moved, other, counts}` per node (ref `{id, type, name?, pageId, boardId}`); `other` menandai perubahan non-node (`tokens`, `comments`, `pages`). Temuan `check` sama seperti commit sungguhan. ID pada `added`/`created` hanya berlaku untuk pratinjau itu — commit sungguhan mencetak ID baru.
- Gagal: rollback penuh; error menyebut baris:kolom dan membawa `editId`. Perbaiki tanpa mengirim ulang kode: `execute({editId, edits:[{find, replace}]})` (find muncul tepat sekali; description diwarisi; edits kosong = jalankan ulang; editId hilang saat daemon restart).

## Kode error

- SCHEMA_INVALID: properti/kunci/nilai salah (pesan menyebut path). NOT_FOUND: ID/dokumen/aset/skill/foto tidak ada. CONFLICT: perubahan bersamaan (dicadangkan).
- NO_ACTIVE_DOC: panggil open_doc dulu. EXEC_TIMEOUT: snippet > 2 detik. EXEC_ERROR: error JavaScript atau > 5000 op.
- ICON_UNKNOWN: nama ikon tidak ada (+3 saran). TOKEN_UNKNOWN: token belum di-setTokens. FONT_MISSING: keluarga/weight tidak terdaftar atau karakter di luar latin/latin-ext (ganti dengan node icon).
- RENDER_FAILED (retryable): render gagal, coba lagi. EXPORT_FAILED: PNG gagal ditulis. VERSION_MISMATCH: versi mcp ≠ lakard (restart service).
