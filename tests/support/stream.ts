// `claude -p` stream-json transcript fixtures for bench tests (not part of the bench dist).
import type { TimedLine } from '../../bench/src/stream-metrics.ts';

/** Events → lines stamped with time `i * stepMs`. */
export const timedLines = (evs: unknown[], stepMs: number): TimedLine[] => evs.map((e, i) => ({ t: i * stepMs, line: JSON.stringify(e) }));

/** An `assistant` message with one `tool_use` block. */
export const toolUseEvent = (id: string, name: string, input: unknown) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });

/** A `user` message with one `tool_result` block; `is_error` is only written when given. */
export const toolResultEvent = (id: string, content: unknown, isError?: boolean) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, ...(isError !== undefined ? { is_error: isError } : {}), content }] },
});
