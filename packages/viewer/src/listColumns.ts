// Contents of the Last agent and Checks columns in the Dashboard List view (app 11). Pure functions, tested in listColumns.test.ts.
import { harnessColor, harnessLabel, VIEWER_CLIENT, whoOf } from './activity.js';

export type LastAgentView = { label: string; initial: string; kind: 'user' | 'agent' | 'codex' };
export type CheckView = { text: string; tone: 'success' | 'warning' | 'danger' };

/**
 * Last author: edits from the app = "You" (user avatar); agents = harness label + initial (Codex = X).
 * `agent` (harness from `x-lakar-agent`) takes priority over `client` (`lakar-mcp` → "MCP agent"). The color stays
 * the harness color, not a session color: the last author may be a finished session (spec-agent-identity-history).
 */
export function lastAgentView(client: string | undefined, agent?: string): LastAgentView | undefined {
  if (!client && !agent) return undefined;
  if (client === VIEWER_CLIENT) return { label: 'You', initial: 'Y', kind: 'user' };
  const who = whoOf({ client, agent });
  const label = harnessLabel(who);
  const kind = harnessColor(who);
  return { label, initial: kind === 'codex' ? 'X' : (label.trim()[0] ?? 'A').toUpperCase(), kind };
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Check status: errors matter more than warnings; no findings = "Passed". */
export function checkView(check: { error: number; warning: number } | undefined): CheckView | undefined {
  if (!check) return undefined;
  if (check.error > 0) return { text: count(check.error, 'error'), tone: 'danger' };
  if (check.warning > 0) return { text: count(check.warning, 'warning'), tone: 'warning' };
  return { text: 'Passed', tone: 'success' };
}
