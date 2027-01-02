// File display name (case-sensitive, e.g. "My Landing") for places that only know the slug: title bar tabs, editor
// header, window title. The source is `name` in GET /viewer/docs; reloaded every time the file list changes.
// Files without a stored name (created by an agent by slug, or old files) keep showing the slug.
import { useSyncExternalStore } from 'react';
import { api, type DocSummary } from './api';

/** Display name of a document summary: `name` if present, otherwise slug. */
export const displayName = (d: Pick<DocSummary, 'slug' | 'name'>): string => d.name ?? d.slug;

let names: ReadonlyMap<string, string> = new Map();
/** Owning team per slug (team files, spec-teams); the object is stable while the list is not reloaded. */
let teams: ReadonlyMap<string, { id: string; name: string }> = new Map();
const listeners = new Set<() => void>();
let started = false;
let seq = 0;

function refresh(): void {
  const mine = ++seq;
  api.listDocs().then(
    (docs) => {
      if (mine !== seq) return;
      // Names and teams of files that just left the list are remembered while the window lives: tabs and the "no longer exists"
      // message still have to name the file, not the slug.
      const listed = new Set(docs.map((d) => d.slug));
      const kept = <T>(m: ReadonlyMap<string, T>) => [...m].filter(([slug]) => !listed.has(slug));
      names = new Map([...kept(names), ...docs.filter((d) => d.name).map((d): [string, string] => [d.slug, d.name!])]);
      teams = new Map([...kept(teams), ...docs.filter((d) => d.team).map((d): [string, { id: string; name: string }] => [d.slug, d.team!])]);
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

/** Display name for `slug` (the slug itself while there is no name); updates when the file is renamed. */
export function useDocName(slug: string): string {
  return useSyncExternalStore(subscribe, () => names.get(slug) ?? slug);
}

/** Team owning `slug`; undefined for local files and ordinary rooms. */
export function useDocTeam(slug: string): { id: string; name: string } | undefined {
  return useSyncExternalStore(subscribe, () => teams.get(slug));
}
