// Activity panel in Viewer with a real stream through activityHub (spec-canvas-agent-effects): rows arriving after
// the panel opened enter with `chunk-in`; rows from the `hello` snapshot (open or reconnect) are not animated.
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { dom, FakeEventSource, nextSeq, renderUi, stream } from './test/dom';
import { BOARD, makeDoc, SLUG } from './test/fixtures';
import { Viewer } from './Viewer';
import { openMenuPanel } from './test/panels';

const session = { id: 's1', client: 'lakar-mcp', agent: 'claude-code', createdAt: new Date().toISOString(), executes: 0 };

/** A finished call on this document; `title` = row title (`callTitle`). */
const call = (callId: string, tool: string, target?: string) => ({
  callId,
  session: 's1',
  client: 'lakar-mcp',
  agent: 'claude-code',
  tool,
  slug: SLUG,
  status: 'done',
  startedAt: new Date().toISOString(),
  durationMs: 50,
  ...(target ? { target } : {}),
});
const callEvent = (c: ReturnType<typeof call>) => ({ seq: nextSeq(), type: 'call', call: c });

const row = (title: string) => screen.getByText(title).closest('.tool-call');

async function openViewer() {
  dom().daemon.on('GET', `/viewer/docs/${SLUG}`, () => ({ doc: makeDoc(1) }));
  const view = renderUi(<Viewer slug={SLUG} />);
  await waitFor(() => expect(document.querySelector(`[data-layer="${BOARD}"]`)).not.toBeNull());
  await openMenuPanel(view.user, 'Activity');
  return view;
}

describe('Viewer — Activity rows', () => {
  it('panel opened empty: the first call arriving afterwards is animated', async () => {
    await openViewer();
    stream.hello({ sessions: [session] });
    stream.event('call', { call: call('c1', 'read_skill', 'core') });
    expect(row('Load core skill')).toHaveClass('chunk-in');
  });

  it('calls in the hello snapshot at open are not animated; new calls afterwards are', async () => {
    await openViewer();
    stream.hello({ sessions: [session], recent: [callEvent(call('c1', 'read_skill', 'core'))] });
    expect(row('Load core skill')).not.toHaveClass('chunk-in');
    stream.event('call', { call: call('c2', 'inspect', 'Card') });
    expect(row('Inspect Card')).toHaveClass('chunk-in');
  });

  it('reconnect: calls missed during the disconnect (second hello snapshot) are not animated', async () => {
    await openViewer();
    const c1 = call('c1', 'read_skill', 'core');
    stream.hello({ sessions: [session], recent: [callEvent(c1)] });
    const first = stream.current();
    stream.drop();
    await waitFor(() => expect(FakeEventSource.instances.filter((s) => !s.closed && s !== first)).toHaveLength(1), { timeout: 2_500 });
    stream.hello({ sessions: [session], recent: [callEvent(c1), callEvent(call('c2', 'layout_check'))] });
    expect(row('Check all boards')).not.toHaveClass('chunk-in');
    stream.event('call', { call: call('c3', 'inspect', 'Card') });
    expect(row('Inspect Card')).toHaveClass('chunk-in');
  });
});
