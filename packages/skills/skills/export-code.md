# Lakar: export-code

Implementasikan desain sebagai kode (design → code). Baca bila pengguna meminta membangun web/aplikasi/proyek dari desain Lakar ("buatkan Next.js dari board ini", "implementasikan ke aplikasi Flutter", "convert design to code") atau mengekspor token saja. Jangan transkripsi manual dari `inspect` — `export_code` adalah generator deterministik yang berkasnya 1:1 dengan desain (layout, token, komponen), identik dengan dialog Export code di viewer.

## Pipeline

1. **Survei** — `open_doc {slug?}` (kosong = dokumen terbuka di aplikasi), lalu `get_page_tree` + `list_boards` untuk peta halaman dan board. `inspect {id}` hanya untuk memilih target export. Perlu laporan tokenisasi dulu (warna tak terikat, tipografi di luar skala, struktur berulang) → `analyze_colors` / `analyze_typography` / `analyze_clusters`.
2. **Petakan target** — pilih `id` per board (atau subtree komponen untuk satu komponen saja). Generator mendecompose otomatis: master → `components/<Nama>.tsx` dengan props bertipe, instance → pemakaiannya, `tag` node → elemen semantik (`button`, `nav`, `h1`…).
3. **Token** — ikut otomatis dalam setiap export React: `tokens.css` (variabel + mode `[data-theme="dark"]`) dan `theme.css` (`@theme inline` Tailwind v4). Token saja tanpa UI → `export_code {target:'dtcg'}` → `tokens.json` W3C.
4. **Generate** — `export_code {id, target:'react-tailwind'}` per target. Opsi: `components:false` (semua inline), `tokens:false`, `typescript:false` (`.jsx`), `target:'react-css'` (CSS Modules, tanpa Tailwind). Selalu baca `warnings` di respons.
5. **Verifikasi & iterasi** — `screenshot {boardId}` lalu bandingkan dengan render halaman hasil. Desain berubah (rev naik, cek `list_documents`) → `visual_diff` untuk memastikan area yang berubah, lalu re-export `id` yang sama dan timpa berkasnya. File hasil export regeneratif: jangan diedit tangan.

## Scaffold: Next.js + Tailwind v4

```text
npx create-next-app@latest my-app --ts --tailwind --app --eslint
# taruh berkas export: <Board>.tsx + components/*.tsx → src/components/
#                        tokens.css + theme.css            → src/app/
```

```text
/* src/app/globals.css */
@import "tailwindcss";
@import "./theme.css"; /* mengimpor tokens.css + mendeklarasikan @theme */
```

```text
// src/app/page.tsx
import { PricingCard } from '@/components/PricingCard';
export default function Page() { return <PricingCard />; }
```

## Alternatif target

- **Vite + Tailwind v4**: `npm create vite@latest my-app -- --template react-ts`, `npm i -D tailwindcss @tailwindcss/vite`, tambahkan plugin `tailwindcss()` di `vite.config.ts`; `src/index.css` berisi dua `@import` yang sama.
- **Tanpa Tailwind**: `target:'react-css'` → komponen + `*.module.css` + `tokens.css` (impor `tokens.css` di root). Mode gelap dialihkan dengan atribut `data-theme="dark"` pada `<html>`.

## Scaffold: Flutter

`export_code {id, target:'flutter'}` → `<nama>.dart` (StatelessWidget 1:1 dengan board), `lakar_tokens.dart` (`LakarTokens` per mode + `LakarTheme`; hanya `flutter/widgets.dart`, jadi cocok untuk proyek `material_ui` maupun `flutter/material`), dan `lakar_support.dart` bila dipakai (gradien CSS, constraints `LakarPinned`, frame gulir `LakarScroll`, layout grid `LakarGrid`). Target Flutter stable 3.50+.

```text
flutter pub add flutter_svg            # path & ikon (SvgPicture.string)
# taruh semua berkas export bersama → lib/lakar/
# salin <bundle.dir>/fonts dan <bundle.dir>/assets → akar proyek (sejajar pubspec.yaml)
# gabungkan bundle.pubspec (flutter: fonts/assets) ke pubspec.yaml
```

Respons `export_code` flutter memuat `bundle`: font registry yang dipakai teks (TTF, semua mode token) dan gambar yang dirujuk, ditulis daemon ke folder di disk. Tanpa font itu Flutter memakai font sistem dan metrik teks tidak lagi 1:1. Baca warning `font-not-bundled` (keluarga di luar registry), `font-subset-glyphs` (karakter di luar subset latin), dan `asset-missing`.

```text
// lib/main.dart
MaterialApp(
  builder: (context, child) => LakarTheme(
    tokens: MediaQuery.platformBrightnessOf(context) == Brightness.dark ? LakarTokens.dark : LakarTokens.light,
    child: child!,
  ),
  home: const Scaffold(body: Beranda()),
);
```

- Board bermode non-default memasang mode itu sendiri (`LakarTheme`); widget lain membaca `LakarTokens.of(context)` (tanpa `LakarTheme` → mode default).
- Teks hasil export memutus gaya teks leluhur (`DefaultTextStyle` netral di akar), jadi tema Material aplikasi tidak mengubah metrik teks.
- Teks ber-lineHeight dengan font registry dibungkus `Transform.translate` kecil (paint saja) agar baseline-nya sama dengan render Chromium yang membulatkan metrik font; jangan dihapus.
- Master → `components/<nama>.dart` (parameter `String`/`bool`/enum, slot `List<Widget>?`); instance dengan override yang tidak bisa dinyatakan parameter di-inline (`instance-inlined`). Baca `flutter-approximated` sebelum mengklaim 1:1.
- Ukuran board tetap: untuk layar penuh, bungkus dengan `FittedBox` atau ubah board menjadi lebar `fill` di desain.

## Aturan

- Pasang `tag` pada frame/teks di desain untuk markup semantik; konten instance yang perlu bervariasi diikat lewat `props` master, bukan override manual.
- Output statis dan 1:1 pada ukuran board; state interaktif (hover, disabled) dan responsivitas di luar lebar board adalah pekerjaan di sekitar kode hasil export.
