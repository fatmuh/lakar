// Pembaca halaman untuk Import from URL: kode yang sama dengan ekstensi, dijalankan daemon di Chromium terisolasi
// (`packages/daemon/src/paste/page-capture.ts`). Skrip milik halaman tidak pernah berjalan di sana, jadi isi yang
// menunggu skrip untuk tampil dibuka lebih dulu.
import { read } from './capture';

/** Gambar yang ditunda skrip (`data-src`) dipasang; isi alir yang disembunyikan untuk animasi muncul ditampilkan. */
function wake(): void {
  for (const img of document.querySelectorAll('img')) {
    const src = img.dataset.src ?? img.dataset.lazySrc ?? img.dataset.original;
    if (src && (!img.getAttribute('src') || img.getAttribute('src')!.startsWith('data:'))) img.src = src;
  }
  for (const el of document.querySelectorAll<HTMLElement>('[style*="opacity"]')) {
    if (Number.parseFloat(el.style.opacity) !== 0 || /^(absolute|fixed)$/.test(getComputedStyle(el).position)) continue;
    el.style.setProperty('opacity', '1', 'important');
    if (el.style.transform) el.style.setProperty('transform', 'none', 'important');
    if (el.style.filter) el.style.setProperty('filter', 'none', 'important');
  }
}

/**
 * React mengirim bagian halaman yang lambat di `<div hidden id="S:n">` di akhir dokumen, lalu skripnya memindahkannya ke
 * penanda `<template id="B:n">` (pengganti isi sementara sampai komentar `/$`) atau `<template id="P:n">`.
 */
function placeStreamed(): void {
  for (const part of [...document.querySelectorAll('[hidden][id*="S:"]')]) {
    const n = part.id.slice(part.id.indexOf('S:') + 2);
    const prefix = part.id.slice(0, part.id.indexOf('S:'));
    const boundary = document.getElementById(`${prefix}B:${n}`);
    const spot = boundary ?? document.getElementById(`${prefix}P:${n}`);
    if (!spot) continue;
    if (boundary) {
      let depth = 0;
      for (let next = boundary.nextSibling; next; next = boundary.nextSibling) {
        if (next.nodeType === Node.COMMENT_NODE) {
          const mark = (next as Comment).data;
          if (/^\/[$&]$/.test(mark)) {
            if (depth === 0) break;
            depth--;
          } else if (/^[$&]/.test(mark)) depth++;
        }
        next.remove();
      }
    }
    spot.replaceWith(...part.childNodes);
    part.remove();
  }
}

export async function readPage(): Promise<{ payload?: string; error?: string }> {
  try {
    placeStreamed();
    wake();
    const { payload } = await read('page', { skip: () => false, ask: async () => undefined, onStep: () => undefined });
    return { payload };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
