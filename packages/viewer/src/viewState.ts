// Per document view state (session memory, not localStorage): switching tabs remounts Viewer, so the active page,
// selected nodes, right panel tab, and per page camera are kept here and restored when the tab is opened again.

export type Camera = { x: number; y: number; z: number };
export type PanelTab = 'activity' | 'design' | 'prototype' | 'history' | 'comments';

export type ViewState = {
  pageIndex: number;
  selectedId: string | undefined;
  panel: PanelTab;
  /** Canvas camera per page id. */
  cameras: Map<string, Camera>;
};

const states = new Map<string, ViewState>();

const fresh = (): ViewState => ({ pageIndex: 0, selectedId: undefined, panel: 'design', cameras: new Map() });

export const getViewState = (slug: string): ViewState | undefined => states.get(slug);

function entry(slug: string): ViewState {
  let s = states.get(slug);
  if (!s) {
    s = fresh();
    states.set(slug, s);
  }
  return s;
}

/** Save page, selection, and right panel tab. */
export function saveViewState(slug: string, v: { pageIndex: number; selectedId: string | undefined; panel: PanelTab }) {
  const s = entry(slug);
  s.pageIndex = v.pageIndex;
  s.selectedId = v.selectedId;
  s.panel = v.panel;
}

export const getCamera = (slug: string, pageId: string): Camera | undefined => states.get(slug)?.cameras.get(pageId);

export function saveCamera(slug: string, pageId: string, cam: Camera) {
  entry(slug).cameras.set(pageId, cam);
}

/** File rename: state moves to the new slug (old state under the new slug, if any, is overwritten). */
export function moveViewState(from: string, to: string) {
  const s = states.get(from);
  states.delete(from);
  if (s) states.set(to, s);
  else states.delete(to);
}

/** Tab closed / file archived or deleted. */
export function dropViewState(slug: string) {
  states.delete(slug);
}
