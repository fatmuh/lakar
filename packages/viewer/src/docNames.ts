// Nama tampilan file (case-sensitive, mis. "My Landing") untuk tempat yang hanya tahu slug: tab title bar, header
// editor, judul jendela. Sumbernya `name` di GET /viewer/docs; dimuat ulang setiap kali daftar file berubah.
// File tanpa nama tersimpan (dibuat agen lewat slug, atau file lama) tetap tampil sebagai slug.
import { useSyncExternalStore } from 'react';
import { api, type DocSummary } from './api';

/** Nama tampilan sebuah ringkasan dokumen: `name` bila ada, selain itu slug. */
export const displayName = (d: Pick<DocSummary, 'slug' | 'name'>): string => d.name ?? d.slug;

let names: ReadonlyMap<string, string> = new Map();
/** Tim pemilik per slug (file tim, spec-teams); objeknya stabil selama daftar tidak dimuat ulang. */
let teams: ReadonlyMap<string, { id: string; name: string }> = new Map();
const listeners = new Set<() => void>();
let started = false;
let seq = 0;

function refresh(): void {
  const mine = ++seq;
  api.listDocs().then(
    (docs) => {
      if (mine !== seq) return;
      names = new Map(docs.filter((d) => d.name).map((d) => [d.slug, d.name!]));
      teams = new Map(docs.filter((d) => d.team).map((d) => [d.slug, d.team!]));
      for (const l of listeners) l();
    },
    () => {},
  );
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  if (!started) {
    started = true;
    refresh();
    api.onDocsChanged(refresh);
  }
  return () => listeners.delete(l);
}

/** Nama tampilan untuk `slug` (slug sendiri bila belum ada nama); ikut berubah saat file di-rename. */
export function useDocName(slug: string): string {
  return useSyncExternalStore(subscribe, () => names.get(slug) ?? slug);
}

/** Tim pemilik `slug`; undefined untuk file lokal dan room biasa. */
export function useDocTeam(slug: string): { id: string; name: string } | undefined {
  return useSyncExternalStore(subscribe, () => teams.get(slug));
}
