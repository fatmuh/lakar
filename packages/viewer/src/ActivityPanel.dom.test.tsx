// Activity panel (spec-canvas-agent-effects): rows arriving after the panel opens enter with `chunk-in`; rows
// already there when opened, or arriving through the snapshot on (re)connect, are not animated.
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ActivityCall, SessionView } from './activity';
import { ActivityPanel } from './ActivityPanel';
import { renderUi } from './test/dom';

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const call = (callId: string, tool: string, extra: Partial<ActivityCall> = {}): ActivityCall => ({
  callId,
  session: 's1',
  client: 'lakar-mcp',
  agent: 'claude-code',
  tool,
  slug: 'demo',
  status: 'done',
  startedAt: iso(2_000),
  durationMs: 100,
  ...extra,
});

/** Live session with the newest call first (`sessionsForSlug` shape). */
const view = (calls: ActivityCall[]): SessionView => ({
  session: { id: 's1', client: 'lakar-mcp', agent: 'claude-code', createdAt: iso(60_000), executes: 0 },
  calls,
  live: true,
  running: false,
  lastCallAt: NOW - 1_000,
});

const panel = (views: SessionView[], connected = true) => <ActivityPanel views={views} connected={connected} follow={false} onFollow={vi.fn()} nameOf={() => undefined} />;

/** Tool Call row by title (`callTitle`). */
const row = (title: string) => screen.getByText(title).closest('.tool-call') as HTMLElement;

describe('ActivityPanel — row entry (terminal-chunk-in)', () => {
  it('rows already there when the panel opens are not animated; rows arriving afterwards are', () => {
    const first = call('c1', 'read_skill', { target: 'core' });
    const { rerender } = renderUi(panel([view([first])]));
    expect(row('Load core skill')).not.toHaveClass('chunk-in');

    const next = call('c2', 'screenshot', { target: 'Hero' });
    rerender(panel([view([next, first])]));
    expect(row('Screenshot Hero')).toHaveClass('chunk-in');
    expect(row('Load core skill')).not.toHaveClass('chunk-in');
  });

  it('calls arriving through the reconnect snapshot are not animated', () => {
    const first = call('c1', 'read_skill', { target: 'core' });
    const { rerender } = renderUi(panel([view([first])], false));
    // The `hello` snapshot carries the calls made while disconnected, rendered while still not connected.
    const missed = call('c2', 'layout_check');
    rerender(panel([view([missed, first])], false));
    rerender(panel([view([missed, first])], true));
    expect(row('Check all boards')).not.toHaveClass('chunk-in');

    const live = call('c3', 'inspect', { target: 'Card' });
    rerender(panel([view([live, missed, first])], true));
    expect(row('Inspect Card')).toHaveClass('chunk-in');
  });

  it('a Live session shows the harness name and Live badge; Follow agent calls onFollow', async () => {
    const onFollow = vi.fn();
    const { user } = renderUi(<ActivityPanel views={[view([call('c1', 'read_skill')])]} connected follow={false} onFollow={onFollow} nameOf={() => undefined} />);
    const card = screen.getByText('Claude Code').closest('section')!;
    expect(within(card).getByText('Live')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Follow agent' }));
    expect(onFollow).toHaveBeenCalledWith(true);
  });
});
