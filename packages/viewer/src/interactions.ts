// Looks up the prototype interactions of a rendered node. Shared by Present and by boards played in the canvas.
import type { Interaction, InteractionTrigger } from '@lakar/schema';

/** An interaction to run and the rendered layer it runs for (`from` is an address: inside an instance it names the copy). */
export type Fired = { i: Interaction; from: string };

export type NodeEntry = { type?: string | undefined; name?: string | undefined; interactions?: Interaction[] | undefined };

/**
 * The timed interactions of everything in `ids`, each once per layer or instance: every layer inside an instance answers
 * for the instance, but its timer must not start once per layer.
 */
export function timedInteractions(ids: readonly string[], lookup: (id: string) => readonly Interaction[]): Fired[] {
  const seen = new Set<string>();
  return ids.flatMap((id) => lookup(id).filter((i) => !seen.has(`${id.split('/')[0]} ${i.id}`) && seen.add(`${id.split('/')[0]} ${i.id}`)).map((i) => ({ i, from: id })));
}

/**
 * Interactions of the rendered node `id` (optionally for one trigger; `tap` counts as `click`). Nodes inside an
 * instance also answer for the stored instance itself, which has no node of its own once expanded.
 */
export function interactionsAt(resolved: ReadonlyMap<string, NodeEntry>, stored: ReadonlyMap<string, NodeEntry>, id: string, trigger?: InteractionTrigger): Interaction[] {
  const out: Interaction[] = [...(resolved.get(id)?.interactions ?? [])];
  const s = stored.get(id.split('/')[0]!);
  if (s?.type === 'instance' && s.interactions) out.push(...s.interactions);
  const seen = new Set<string>();
  return out.filter((i) => {
    const trig = trigger === 'click' ? i.trigger === 'click' || i.trigger === 'tap' : !trigger || i.trigger === trigger;
    return trig && !seen.has(i.id) && seen.add(i.id);
  });
}
