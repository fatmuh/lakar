// tool_use → tool_result pairs from a stream-json transcript (pure). Used for reads outside the time
// (Lakar slug, reconnects, agent emoji); the main metrics loop `stream-metrics.ts` has its own reader.
import type { TimedLine } from './stream-metrics.js';

/** One `tool_use` block of the agent (`assistant` message). */
export type ToolUse = { t: number; id: string; name: string; input: any };

export type ToolEvent =
  | { kind: 'use'; use: ToolUse }
  /** A `tool_result` block (`user` message) as is, with its paired `tool_use` if that was already seen. */
  | { kind: 'result'; t: number; block: any; use: ToolUse | undefined };

/**
 * tool_use/tool_result blocks in order. Non-JSON lines and messages without a `message.content` array are skipped;
 * pairs are found through `tool_use_id` → the `id` of an earlier tool_use.
 */
export function* toolEvents(lines: readonly TimedLine[]): Generator<ToolEvent> {
  const uses = new Map<string, ToolUse>();
  for (const { t, line } of lines) {
    let ev: any;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (ev.type === 'assistant' && c?.type === 'tool_use') {
        const use: ToolUse = { t, id: String(c.id), name: String(c.name), input: c.input };
        uses.set(use.id, use);
        yield { kind: 'use', use };
      }
      if (ev.type === 'user' && c?.type === 'tool_result') yield { kind: 'result', t, block: c, use: uses.get(String(c.tool_use_id)) };
    }
  }
}
