// Quick actions (⌘/) filter — a pure .ts module so it can be tested without JSX (QuickActions.tsx uses it).

export type QuickItem = { id: string; label: string; group: string; hint?: string | undefined; disabled?: boolean | undefined; run: () => void };

/** Items matching `query`: every word (lowercase) is in the label/group; layers only when there is a query. */
export function filterQuick(items: readonly QuickItem[], query: string, max = 60): QuickItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: QuickItem[] = [];
  for (const it of items) {
    if (!words.length && it.group === 'Layers') continue;
    const hay = `${it.label} ${it.group}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) out.push(it);
    if (out.length >= max) break;
  }
  // Labels starting with the first word go to the top (otherwise order is stable).
  const first = words[0];
  return first ? [...out.filter((i) => i.label.toLowerCase().startsWith(first)), ...out.filter((i) => !i.label.toLowerCase().startsWith(first))] : out;
}
