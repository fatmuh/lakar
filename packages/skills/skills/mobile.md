# Lakar: mobile app

Board lebar 390 (`screen:'mobile'`), tinggi 844 atau lebih; anak board tersusun kolom (tanpa `layout`).

Mode gelap (Malam): `Palette({bg,sub:surface,line,line2,t1,t2,t3` dari netral gelap`, acc` varian gelap`, tint, field:raised, deep, on:'#0B0C0F', ok:'#4ADE80', warn:'#FBBF24', bad:'#F87171', acc2, data})`; kartu = surface.

## Tinggi dan zona bawah (hitung sekali, saat merencanakan)

`const H` = 54 status bar + isi (header, seksi, gap) + 24 + zona bawah (tab bar mengambang 98; bilah aksi = tingginya + 34; tanpa bilah 34), minimal 844. Isi muat 844 → `390 × 844`; lebih → SATU board `390 × H` (tanpa `duplicate`, `scrollY`, `Scroll /`). Zona dari H: `Overlay / Tab bar` y `H-98`, bilah aksi y `H-34-tinggi`, home indicator y `H-34`; isi terakhir berakhir ≥ 24 di atas zona itu.

## Struktur

- **Status bar** 54 (nama persis `Status bar`): jam kiri, `signal`/`wifi`/`battery-full` 16 kanan, padding horizontal 24. **Home indicator** 34 (nama persis), garis 134 × 5 di tengah.
- **Satu wrapper** `Konten` (kolom, `width:'fill'`, padding horizontal 20; anak tanpa padding horizontal sendiri).
- **Header** ≤ 64: avatar foto 40 (bila ada pengguna) + sapaan `title` (atau judul layar `title-lg`) + maks dua `IconButton /` 44; gaya judul sama di satu alur. Header seksi: h4 + `Link /` aksen kanan.
- **Kartu/list:** kartu padding 16–20; sorotan di bidang merek + `Badge` metrik. Baris list 56–72: thumbnail 48–56 (wadah ikon 40 hanya aksi/pengaturan), judul label + meta body-sm, keadaan di kanan (selesai = `circle-check` success, mendatang = chevron).
- **Foto:** sampul/thumbnail isi nyata = foto; teks di atasnya diberi lapisan gelap. Visual puncak ≤ ±280 tinggi.
- **Tanpa duplikasi:** satu butir tampil sekali per layar; bilah menempel memuat yang berjalan → sorotan memuat hal lain (berikutnya, ringkasan).
- **Ring/grafik** dari `ellipse` busur: jalur (`inner`, tint) + progres (`startDeg`, `sweepDeg` = persen × 360) di frame `layout:'none'`; satu busur per seri + legenda nilai / sasaran.
- **Tab bar** 3–5 item: ikon 24 + label `tab`; aktif = aksen + pil tint. Mengambang = `Overlay / Tab bar` absolut (lebar 350, x 20). Bilah menempel di atasnya = `Overlay /` raised + progres tipis aksen. **Bilah bawah tetap** = `Overlay / Bilah bawah` padding 16 20, total + tombol 56 fill.
- **Layar pertama** (844) memuat inti permintaan: aksi utama, isi kunci, awal tiap bagian. Daftar ≥ 3 butir utuh; tanpa kartu setengah terlihat.
- **Bidang efek** (`color`): di onboarding, sampul, atau kartu sorotan; gelombang `path`, cincin `ellipse`, atau partikel.

## Alur execute

`create_board` (board `height:'hug'`, wadah `Konten` = `keep.w`), lalu satu blok per execute: palet + status bar + header; sorotan; satu daftar/seksi; … Tinggi tidak ditebak: execute terakhir mengunci `height` dari `measuredHeight` dan memasang bilah bawah di `H-98` (tanpa bilah: hanya Home indicator di `H-34`). `LC-12` "tinggi pas = N" sesudahnya → `update(b,{height:N})` + geser zona ke N.

## Contoh teruji

Beranda aplikasi kursus bahasa, arketipe Ramah (langkah khas: ring target mingguan bersegmen per keterampilan yang langsung tersambung ke tombol lanjutkan unit; daftar memperlihatkan keadaan):

```text
create_board({"kind":"mobile","name":"Tutur / Beranda","sections":["Status bar","Header","Kartu / Target","Pelajaran hari ini","Ulang kata sulit","Tab bar"]})
```

```js
Palette({acc:'#4F46E5',tint:'#4F46E514',field:'#EEF0FE',deep:'#312E81',acc2:'#A16207',data:['#4F46E5','#8B93F8','#A16207']},{h:'DM Sans',b:'DM Sans',m:'DM Mono'});
update(keep.board,{fills:fill(C.bg)});
const sb=Build(keep.s.statusBar,{layout:'row',height:54,padding:[0,24],align:'center',justify:'space-between'});
T(sb,'Jam','09:41','label');
const sig=Row(sb,'Sinyal',{gap:6}); for(const i of ['signal','wifi','battery-full']) I(sig,i,16,C.t1);
const hd=Build(keep.s.header,{layout:'row',align:'center',justify:'space-between'});
const hi=F(hd,'Sapaan',{gap:4});
T(hi,'Hari','Kamis, 14 Mei','body-sm',{color:C.t3});
T(hi,'Judul','Halo, Sinta','title');
const ib=Row(hd,'IconButton / Notifikasi',{width:44,height:44,radius:9999,justify:'center',stroke:line()});
I(ib,'bell',20,C.t1);
```

Kartu sorotan: ring bersegmen + pembanding. Efek hanya bila diminta suasana ekspresif; tanpa itu `fill(C.field)` polos:

```js
const card=Build(keep.s.target,{padding:16,gap:16,radius:24,clip:true,shadows:[{x:0,y:4,blur:16,color:'#10182814'}],
 fills:[...fill(C.field),{type:'mesh',columns:2,rows:2,colors:['#DDE1FD',C.field,C.field,'#F5ECD7']},{type:'noise',opacity:0.05,seed:3}]});
const fx=F(card,'Crop / Kontur',{position:'absolute',x:0,y:0,width:350,height:224,layout:'none',clip:true});
for(let i=0;i<9;i++){const r=64+i*20;
 add(fx,{type:'ellipse',name:'Kontur / '+(i+1),position:'absolute',x:64-r,y:64-r,width:2*r,height:2*r,stroke:{color:C.acc+(48-i*4).toString(16).padStart(2,'0'),width:1,align:'center'}});}
// Elips peredam (anak terakhir Crop) di bawah semua teks kartu
add(fx,{type:'ellipse',name:'Peredam',position:'absolute',x:-56,y:-24,width:464,height:220,blur:32,fills:fill(C.field+'B3')});
const top=Row(card,'Atas',{width:'fill',gap:20});
const ring=F(top,'Ring / Target',{layout:'none',width:96,height:96});
add(ring,{type:'ellipse',name:'Jalur',width:96,height:96,inner:0.8,fills:fill('#4F46E524')});
let deg=0; // 90 dari 150 menit = 60%: simak 45 (30%), bicara 30 (20%), kosakata 15 (10%)
for(const [n,pct,c] of [['Simak',30,C.data[0]],['Bicara',20,C.data[1]],['Kosakata',10,C.data[2]]]){
 add(ring,{type:'ellipse',name:'Seri / '+n,width:96,height:96,inner:0.8,startDeg:deg,sweepDeg:pct*3.6,fills:fill(c)}); deg+=pct*3.6;
}
const mid=F(ring,'Tengah',{position:'absolute',x:0,y:0,width:96,height:96,justify:'center',align:'center'});
T(mid,'KPI / Nilai','60%','title',{numeric:'tabular'});
const lg=F(top,'Legenda',{width:'fill',gap:4});
T(lg,'Label','Menit belajar minggu ini','body-sm',{color:C.t2});
T(lg,'Nilai','90 dari 150','h4',{numeric:'tabular'});
Badge(lg,'+20 vs minggu lalu','success','trending-up');
const sr=Row(card,'Seri',{width:'fill',gap:12});
for(const [n,v,c] of [['Simak','45',C.data[0]],['Bicara','30',C.data[1]],['Kosakata','15',C.data[2]]]){
 const it=Row(sr,'Legenda / '+n,{gap:6}); add(it,{type:'ellipse',name:'Titik',width:8,height:8,fills:fill(c)});
 T(it,'Teks',n+' '+v,'caption',{color:C.t2});
}
Btn(card,'Lanjutkan Unit 4','primary',{width:'fill'});
```

Seksi = header + daftar yang memperlihatkan keadaan; daftar berpola sama boleh satu execute:

```js
const Sec=(id,t,rows)=>{const sec=Build(id,{gap:12});
 const sh=Row(sec,'Header seksi',{width:'fill',justify:'space-between'});
 T(sh,'Judul',t,'h4'); T(Row(sh,'Link / Semua',{height:44,justify:'center'}),'Label','Lihat semua','label',{color:C.acc}); // target 44
 const list=F(sec,'Daftar',{width:'fill',gap:8});
 for(const [ic,j,m,st] of rows){const on=st==='next', off=st==='done'||st==='lock';
  const r=Row(list,'Item / '+j,{width:'fill',gap:12,padding:12,radius:20,fills:fill(on?C.tint:C.bg),stroke:line(on?C.acc:C.line)});
  const box=Row(r,'Ikon',{width:40,height:40,radius:8,justify:'center',fills:fill(on?C.acc:off?C.sub:C.tint)}); I(box,ic,20,on?C.on:off?C.t3:C.acc);
  const tx=F(r,'Teks',{width:'fill',gap:2});
  T(tx,'Judul',j,'label',{color:off?C.t2:C.t1}); T(tx,'Meta',m,'body-sm',{color:on?C.t2:C.t3});
  if(on) Badge(r,'Berikutnya','accent'); else I(r,{done:'circle-check',todo:'chevron-right',lock:'lock'}[st],20,st==='done'?C.ok:C.t3);}};
Sec(keep.s.pelajaranHariIni,'Pelajaran hari ini',[['headphones','Menyimak: di stasiun','Unit 4 · 12 menit · 92%','done'],['message-circle','Percakapan memesan tiket','Unit 4 · 15 menit','next'],['book-open','Kosakata perjalanan','Unit 4 · 8 menit','todo'],['list-checks','Kuis akhir unit','Unit 4 · 10 soal','lock']]);
Sec(keep.s.ulangKataSulit,'Ulang kata sulit',[['repeat','Arah dan peron','14 kata · 3 hari lalu','todo'],['ticket','Harga dan karcis','9 kata · 5 hari lalu','todo'],['clock','Jadwal keberangkatan','11 kata · minggu lalu','todo']]);
```

Kunci tinggi + tab bar mengambang (tab aktif = aksen + pil tint) + home indicator:

```js
const b=keep.board,H=Math.max(844,get(b).measuredHeight); // isi + 24 + kerangka tab bar 98
update(b,{height:H}); remove(keep.s.tabBar);
const tb=Row(b,'Overlay / Tab bar',{position:'absolute',x:20,y:H-98,width:350,height:64,padding:[0,8],radius:24,fills:fill(C.bg),stroke:line(),shadows:[{x:0,y:4,blur:16,color:'#10182814'}]});
for(const [ic,l,on] of [['house','Beranda',1],['book-open','Kursus',0],['mic','Latihan',0],['user','Profil',0]]){
 const t=F(tb,'Tab / '+l,{width:'fill',height:48,gap:2,justify:'center',align:'center',radius:9999,fills:fill(on?C.tint:C.bg)});
 I(t,ic,24,on?C.acc:C.t3); T(t,'Label',l,'tab',{color:on?C.acc:C.t3});
}
const hm=Row(b,'Home indicator',{position:'absolute',x:0,y:H-34,width:390,height:34,justify:'center'});
add(hm,{type:'rect',name:'Garis',width:134,height:5,radius:9999,fills:fill(C.t1)});
b
```
