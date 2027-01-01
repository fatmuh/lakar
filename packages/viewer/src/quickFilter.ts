// Penyaring Quick actions (⌘/) — modul .ts murni supaya bisa dites tanpa JSX (QuickActions.tsx memakai ini).

export type QuickItem = { id: string; label: string; group: string; hint?: string | undefined; disabled?: boolean | undefined; run: () => void };

/** Item yang cocok dengan `query`: setiap kata (huruf kecil) termuat di label/grup; layer hanya saat ada kueri. */
export function filterQuick(items: readonly QuickItem[], query: string, max = 60): QuickItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: QuickItem[] = [];
  for (const it of items) {
    if (!words.length && it.group === 'Layers') continue;
    const hay = `${it.label} ${it.group}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push(it);
    if (out.length >= max) break;
  }
  // Awalan label yang cocok dengan kata pertama naik ke atas (urutan stabil selain itu).
  const first = words[0];
  return first ? [...out.filter((i) => i.label.toLowerCase().startsWith(first)), ...out.filter((i) => !i.label.toLowerCase().startsWith(first))] : out;
}
