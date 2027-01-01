// Helper dialog Import from URL (epic adopsi open-pencil story 8, desain section 11): preset lebar board,
// validasi URL sisi klien (pemeriksaan anti-SSRF penuh tetap di daemon), dan judul toast hasil impor.
import type { ImportMotion, ImportUrlBody, ImportUrlResult } from './api.js';

/** "Board width" choices: the user's own screen first, then the three sizes New file has. */
export const IMPORT_PRESETS = [
  { id: 'auto', label: 'Auto' },
  { id: 'desktop', label: 'Desktop', width: 1440, screen: 'landing' },
  { id: 'tablet', label: 'Tablet', width: 768, screen: 'app' },
  { id: 'mobile', label: 'Mobile', width: 375, screen: 'mobile' },
] as const;
export type ImportPresetId = (typeof IMPORT_PRESETS)[number]['id'];

/** How much of the site's motion comes along. */
export const MOTION_CHOICES = [
  { id: 'static', label: 'Static', note: 'One still board', hint: 'A still board of the page as it looks once everything has appeared.' },
  { id: 'playable', label: 'Playable', note: 'One moving board', hint: 'Animations, hovers and scroll effects become editable. Press Play on the board to see them.' },
  { id: 'both', label: 'Both', note: 'Side by side', hint: 'A still board and a playable one next to each other.' },
] as const satisfies readonly { id: ImportMotion; label: string; note: string; hint: string }[];

type Screen = { width: number; height: number };
/** Limits the daemon accepts. */
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

/** Width shown for a choice; Auto = this screen. */
export const presetWidth = (id: ImportPresetId, screen: Screen): number => {
  const p = IMPORT_PRESETS.find((x) => x.id === id);
  return p && 'width' in p ? p.width : clamp(screen.width || 1440, 320, 4096);
};

/** The part of the request that says how the site should see us: size and theme. */
export function importView(id: ImportPresetId, screen: Screen, dark: boolean): Pick<ImportUrlBody, 'width' | 'height' | 'screen' | 'colorScheme'> {
  const p = IMPORT_PRESETS.find((x) => x.id === id);
  return {
    width: presetWidth(id, screen),
    ...(p && 'screen' in p ? { screen: p.screen } : { height: clamp(screen.height || 900, 200, 4320) }),
    colorScheme: dark ? 'dark' : 'light',
  };
}

/** Langkah progres yang ditampilkan saat impor berjalan (desain: Fetched page → Rendered → Converting to layers). */
export const IMPORT_STEPS = ['Fetched page', 'Rendered', 'Converting to layers'] as const;

/** URL layak kirim: http(s) dengan host. Alamat lokal/privat ditolak lagi oleh daemon (pesan errornya ditampilkan). */
export function validPageUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

/** Judul toast sukses: "Imported N layers from <host>" (N dari report HTML; fallback host URL tujuan). */
export function importToastTitle(r: ImportUrlResult): string {
  const layers = r.report.kind === 'html' ? r.report.layers : r.created.length;
  let host = r.page.finalUrl;
  try {
    host = new URL(r.page.finalUrl).hostname;
  } catch {
    /* pakai URL apa adanya */
  }
  return `Imported ${layers} ${layers === 1 ? 'layer' : 'layers'} from ${host}`;
}
