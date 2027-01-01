# Lakar: design-process

Proses kerja desain Lakar. Baca sekali per sesi sebelum desain pertama. Bila percakapan panjang atau konteks penuh hasil tool, baca ulang `design-process`; jangan bekerja dari ingatan kabur.

Skill ini mengatur urutan dan sikap. Helper/sintaks: `core`; aturan rinci: delapan skill domain.

## Alur wajib

1. Orientasi murah.
2. Brief desain pendek ke pengguna.
3. Bangun dalam langkah kecil yang terlihat.
4. Review enam lensa tiap bagian.
5. Perbaiki di tempat.
6. Tutup dengan check, visual_diff, export, ringkasan.

## 1. Orientasi murah

Gambaran besar dulu; detail hanya di area yang disentuh.

- Baca skill wajib; tambah `selection` bila kerja berpusat pada seleksi pengguna.
- `open_doc {}` + `get_selection`: board/node terpilih = konteks utama.
- `get_page_tree` depth 2 = peta murah halaman/board/kelompok; `list_boards` untuk ukuran, posisi, mode tinggi, `[WIP]`.
- `inspect` depth sekecil mungkin pada target; screenshot setelah jelas apa yang dinilai, bukan sebagai orientasi pertama.
- Desain lama: catat token, master/instance, pola nama, mode tema, skala jarak, tone copy.
- Token: execute baca-saja `getTokens()`; pakai `{$token:…}` yang ada, jangan buat palet paralel.
- Font: `list_fonts` sebelum memilih; family dan weight harus terpasang.
- Sistem file: execute baca-saja `analyze({scope…})` untuk distribusi warna, tipografi, spacing, struktur berulang.
- Bertanya hanya untuk keputusan brand/produk yang tidak ada di file dan mengubah arah.

## 2. Brief sebelum mutasi

Sebelum mutasi desain pertama (`execute` tulis, `paste`, impor, tool tulis lain; bukan `create_board`), posting brief pendek ke pengguna. Satu brief per arah; bila arah berubah, posting brief baru sebelum mutasi berikutnya.

```text
Konsep: <arah visual + alasan cocok untuk produk>
Palet: #RRGGBB latar · #RRGGBB surface · #RRGGBB teks utama · #RRGGBB teks sekunder · #RRGGBB aksen · #RRGGBB pendamping/status
Huruf: <display/body> · display <size/lh/weight> · judul <size/lh/weight> · body <size/lh/weight>
Ritme: unit spacing <n> · padding kartu <rentang> · radius <rentang>
Rencana: <3–6 area/seksi yang dibangun atau diubah>
```

- Palet 5–6 hex, masing-masing punya pekerjaan; token lama ditulis `<nama token> = hex efektif`.
- Token sudah ada → pakai; peran belum ada → tambah token, bukan hex lepas berulang.
- Skala huruf mengikuti `core` atau sistem file. Unit jarak biasanya 4/8; jarak besar kelipatannya.
- Revisi kecil: brief satu-dua baris, tetap berisi nilai sebelum → sesudah + alasan.
- Brief adalah transparansi, bukan permintaan persetujuan; arah sudah cukup → lanjutkan.

## 3. Langkah kecil yang terlihat

Pengguna menilai proses dari canvas yang tumbuh.

- Desain baru: ikuti skill jenis layar. `create_board` dulu, lalu satu kelompok visual per execute, juga untuk mobile.
- Kelompok visual = unit utuh: navbar, teks hero, visual hero, header seksi, satu baris kartu, satu panel, satu form.
- Bukan satu node; bukan seluruh layar.
- Desain lama: satu area target per execute; area di luar brief tidak berubah.
- Item berulang: sempurnakan item pertama, perbaiki temuannya, baru `duplicate`/instance dari master.
- `update` untuk nilai, `move` untuk induk/urutan, `duplicate` untuk variasi struktur; ID bertahan menjaga komentar, seleksi, riwayat.
- Satu execute = satu maksud koheren + label riwayat jelas.
- Setiap beberapa detik ada hasil terlihat: skeleton terisi, komponen muncul, jarak membaik, copy menjadi nyata.
- `[WIP]` tetap sampai review penutup.

## 4. Nilai eksak

Screenshot menilai rupa; tool inspeksi mengetahui ukuran.

- Posisi, ukuran, gap, padding, radius, font, warna, bounds: `inspect`, check di respons execute, `list_fonts`, execute baca-saja (`getTokens()`, `analyze`).
- Tidak ada “sepertinya 24 px” dari gambar; baca nilai tersimpan atau bounds render.
- Hitung ruang sebelum kolom/deret tetap: lebar isi − padding − gap. Tidak muat → ubah sistem, bukan paksa angka.
- Tidak sejajar → bandingkan x/width/padding; rapat → bandingkan gap dengan skala.
- Kontras: hasil `check` atau hitung hex sesudah komposit, bukan kesan mata.
- Screenshot untuk keseimbangan, fokus, kepadatan, tekstur, rasa produk.

## 5. Review berjalan enam lensa

Sesudah tiap seksi/kelompok besar: `screenshot` board atau node terpadat. Nilai seperti desainer senior: cepat, spesifik, tanpa membela diri.

Tulis tepat enam baris: `ok` atau `node: sebelum → sesudah · alasan`.

| Lensa | Pertanyaan |
|---|---|
| Space | Skala jarak konsisten, proximity membentuk kelompok, tidak ada ruang mati? |
| Type | Hierarki jelas, ukuran/line-height sesuai peran, wrapping baik, tanpa kata yatim? |
| Contrast | Teks, kontrol, ikon bermakna cukup kontras di latarnya? |
| Alignment | Tepi, pusat, kolom, baseline berulang sejajar? |
| Fit | Tidak terpotong, meluber, bertumpuk, dan tahan teks/angka panjang? |
| Variety | Satu fokus, ritme hidup, pola berulang tidak monoton/template? |

Contoh bentuk:

```text
Space: Kartu / Harga — gap 10 → 12 · skala spacing
Type: ok
Contrast: Caption status — #8A92A0 → #B4BAC5 · rasio kurang
Alignment: ok
Fit: Tabel / Baris terpanjang — nomor terpotong · kolom perlu fill
Variety: Tiga kartu fitur — perlakuan sama · bedakan penekanan utama
```

- Temuan visual dari screenshot; nilai perbaikan dari inspeksi.
- Temuan pada pola berulang diperbaiki sebelum bagian baru ditambah.
- Review akhir tetap milik skill `review`.

## 6. Lantai craft

Aturan domain yang lebih spesifik menang. Ini batas minimum.

- Kontras teks normal ≥ 4,5:1; teks besar (≥ 24 px, atau ≥ 19 px tebal) ≥ 3:1; ikon/batas kontrol bermakna ≥ 3:1.
- Skala spacing `core`: 0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128; 2/6 hanya komponen kecil.
- Proximity: elemen berelasi rapat, antar-kelompok lebih longgar. Jarak adalah struktur.
- Satu tepi kiri bersama per permukaan; padding simetris kecuali alasan platform; item berulang berbagi tepi/ukuran.
- Kolom baris berulang sejajar; angka pembanding tabular bila tersedia; label tidak bergeser antarbaris.
- Palet terkendali: netral kuat, satu aksen utama, maksimal satu pendamping non-status, status konsisten. Aksen ±10% luas.
- Tipografi terkendali: ±5 ukuran, 2–3 bobot, satu peran per ukuran.
- Copy nyata dalam bahasa pengguna: nama, angka, tanggal, status masuk akal untuk produk. Lorem ipsum/placeholder generik bukan desain.
- Ikon selalu node `icon` katalog; emoji/glyph Unicode bukan ikon, bullet, atau ilustrasi.
- Satu aksi utama per layar/seksi; semua tombol terlihat penting = hierarki belum selesai.
- Realistis bukan berarti ramai: data lengkap, ornamen tanpa fungsi dibuang.

## 7. Perbaiki di tempat

Desain yang sudah ada adalah material kerja. Jangan membangun ulang dari nol karena spacing, warna, struktur kecil, atau satu komponen tidak pas.

1. Namai masalah: node, properti, nilai sekarang, nilai target.
2. Cari penyebab terkecil lewat `inspect`/`check`: induk, fill, token, sizing, konten.
3. `update` untuk nilai keliru.
4. `move` untuk urutan/induk keliru.
5. `duplicate` untuk variasi dari struktur yang sudah benar.
6. `replace` hanya bila identitas node salah tetapi posisi/ID harus bertahan.
7. `remove` hanya untuk elemen yang memang tidak dibutuhkan.
8. Sesudah perbaikan: baca `check` baru; `visual_diff` membuktikan hanya area yang dimaksud berubah.

`undo` hanya untuk langkahmu sendiri yang jelas keliru dan belum disusul edit lain. Undo ditolak/ada edit pengguna → perbaiki maju lewat execute baru.

## 8. Desain yang sudah ada

- Bedakan “ubah ini” dari “rapikan semuanya”; di luar lingkup, nilai tidak ideal tetap milik pengguna.
- Ikuti sistem file: token, font, radius, skala jarak, pola nama, komponen, tone copy.
- Perluas sistem hanya bila peran baru belum ada; jangan membuat palet/spacing/gaya kartu kedua.
- Master komponen = sumber struktur; isi instance lewat `props`, override hanya properti tanpa prop.
- Seleksi pengguna = batas kerja; di luar seleksi hanya dibaca untuk konteks.
- Perubahan kecil menjaga dif kecil; `visual_diff` adalah bukti.

## 9. Penutup

Selesai = siap dinilai pengguna.

1. Skeleton kosong tidak tersisa; `[WIP]` baru dilepas pada execute penutup sesudah review.
2. Jalankan langkah skill `review` (screenshot, pertanyaan visual, `fix_check`, satu execute perbaikan, `visual_diff`).
3. Desain lama: semua region `visual_diff` dapat dijelaskan.
4. `export` PNG sesuai alur `core`.
5. Ringkasan: apa yang berubah, nilai penting, hasil check, sisa masalah jujur.

Error check bertahan sesudah tiga percobaan berbeda → berhenti: board tetap `[WIP]`, laporkan error, node, hipotesis berikutnya.

## 10. Tanda proses keliru

Kembali ke alur bila: execute besar sebelum brief · font/warna baru tanpa membaca font/token · ukuran ditebak dari gambar · item kasar digandakan · area dibangun ulang padahal cukup `update`/`move` · seluruh layar dalam satu execute · enam lensa diisi pujian umum.

Bila ragu aturan ini masih segar di konteks, baca ulang `design-process` sekarang.
