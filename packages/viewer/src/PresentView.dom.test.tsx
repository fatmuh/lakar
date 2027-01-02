// Present mode (spec-prototype-mode): delegation of `tap`/`press`/`hover`/`drag` triggers on the stage, tested through the DOM
// with boards really mounted by @lakar/render into a shadow root (fixture without text/icons → empty deps).
// tap=click, press=pointerdown, hover=pointerover once per entry (reset on pointerout), drag=pointerdown +
// move > 8px (the click after a drag does not also trigger tap).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SCHEMA_VERSION, type Interaction, type LakarDocument } from '@lakar/schema';
import { PresentView } from './PresentView';
import { dom, renderUi } from './test/dom';
import { SLUG } from './test/fixtures';

const A = 'BoardA01';
const B = 'BoardB01';

const inter = (id: string, trigger: Interaction['trigger'], action: Interaction['action']): Interaction => ({ id, trigger, action });
const NAV_B = { kind: 'navigate', boardId: B } as const;
const LINK = { kind: 'openLink', url: 'https://lakar.example/x' } as const;

const node = (id: string, interactions: Interaction[], x = 10): Record<string, unknown> => ({
  type: 'frame',
  id,
  name: id,
  x,
  y: 10,
  width: 50,
  height: 50,
  position: 'absolute',
  fills: [{ type: 'solid', color: '#0E7490' }],
  interactions,
  children: [],
});

function makeDoc(boardInteractions: Interaction[] = []): LakarDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'Doc00001',
    rev: 1,
    tokens: {},
    pages: [
      {
        id: 'Page0001',
        name: 'Page',
        children: [
          {
            type: 'board',
            id: A,
            name: 'Screen A',
            x: 0,
            y: 0,
            width: 400,
            height: 300,
            screen: 'landing',
            ...(boardInteractions.length ? { interactions: boardInteractions } : {}),
            children: [
              node('TapNode1', [inter('IntTap01', 'tap', NAV_B)], 10),
              node('PressNd1', [inter('IntPress', 'press', NAV_B)], 70),
              node('HoverNd1', [inter('IntHover', 'hover', LINK)], 130),
              node('DragNd01', [inter('IntDrag1', 'drag', NAV_B)], 190),
              node('LnkDrag1', [inter('IntDrLk1', 'drag', LINK), inter('IntDrLk2', 'tap', LINK)], 250),
              node('SmartNd1', [{ id: 'IntSmart', trigger: 'click', action: NAV_B, transition: { kind: 'smartAnimate', durationMs: 800, easing: 'easeInOut' } }], 310),
              node('ShrA0001', [], 370),
            ],
          },
          { type: 'board', id: B, name: 'Screen B', x: 600, y: 0, width: 400, height: 300, screen: 'landing', children: [node('ShrB0001', [], 80)] },
        ],
      },
    ],
  } as unknown as LakarDocument;
}

const host = () => document.querySelector<HTMLElement>('.present-host')!;
/** Element of node `id` inside the shadow root of the mounted board. */
const el = async (id: string) => waitFor(() => expect(host().shadowRoot?.querySelector(`[data-lakar-id="${id}"]`) ?? null).not.toBeNull()).then(() => host().shadowRoot!.querySelector<HTMLElement>(`[data-lakar-id="${id}"]`)!);
const onBoard = (name: string) => waitFor(() => expect(screen.getByText(name)).toBeInTheDocument());

async function present(doc = makeDoc()) {
  dom().daemon.on('GET', '/viewer/docs/demo', () => ({ doc }));
  const open = vi.fn();
  vi.stubGlobal('open', open);
  renderUi(<PresentView slug={SLUG} onExit={() => {}} />);
  await onBoard('Screen A');
  return { open };
}

describe('PresentView — where it starts', () => {
  it('starts and restarts at the given board, also when the file has a flow', async () => {
    const doc = { ...makeDoc(), flows: [{ id: 'Flow0001', name: 'Main', startBoardId: A }] } as LakarDocument;
    dom().daemon.on('GET', '/viewer/docs/demo', () => ({ doc }));
    renderUi(<PresentView slug={SLUG} startId={B} onExit={() => {}} />);
    await onBoard('Screen B');
    // The keys listen once the board is there.
    await el('ShrB0001');
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await onBoard('Screen A');
    fireEvent.click(screen.getByTitle('Restart (R)'));
    await onBoard('Screen B');
  });

  it('ignores a board the file no longer has', async () => {
    dom().daemon.on('GET', '/viewer/docs/demo', () => ({ doc: makeDoc() }));
    renderUi(<PresentView slug={SLUG} startId="Gone0001" onExit={() => {}} />);
    await onBoard('Screen A');
  });
});

describe('PresentView — interaction triggers', () => {
  it('tap: clicking a node navigates to the target board', async () => {
    await present();
    fireEvent.click(await el('TapNode1'));
    await onBoard('Screen B');
  });

  it('press: pointerdown navigates right away without waiting for click', async () => {
    await present();
    fireEvent.pointerDown(await el('PressNd1'));
    await onBoard('Screen B');
  });

  it('hover: pointerover triggers the action once per entry; pointerout then entering again triggers again', async () => {
    const { open } = await present();
    const h = await el('HoverNd1');
    fireEvent.pointerOver(h);
    fireEvent.pointerOver(h);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    fireEvent.pointerOut(h);
    fireEvent.pointerOver(h);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open).toHaveBeenCalledWith('https://lakar.example/x', '_blank', 'noopener');
  });

  it('drag: movement below the threshold does not trigger; crossing it navigates', async () => {
    await present();
    const d = await el('DragNd01');
    fireEvent.pointerDown(d, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(d, { clientX: 104, clientY: 102 });
    expect(screen.getByText('Screen A')).toBeInTheDocument();
    fireEvent.pointerMove(d, { clientX: 112, clientY: 104 });
    await onBoard('Screen B');
  });

  it('drag followed by pointerup+click does not also trigger the tap interaction on the same node', async () => {
    const { open } = await present();
    // The node stays mounted (drag → openLink): this gesture's click must be swallowed, not trigger tap.
    const d = await el('LnkDrag1');
    fireEvent.pointerDown(d, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(d, { clientX: 120, clientY: 104 });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    fireEvent.pointerUp(d);
    fireEvent.click(d);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('key: document keyboard interactions win before Present\'s built-in shortcuts', async () => {
    const key = { id: 'IntKey01', trigger: 'key', key: 'x', action: NAV_B } as Interaction;
    await present(makeDoc([key]));
    fireEvent.keyDown(document.body, { key: 'x' });
    await onBoard('Screen B');
  });

  it('afterDelay: the active board\'s timer navigates once without user input', async () => {
    const delay = { id: 'IntDelay', trigger: 'afterDelay', delayMs: 1, action: NAV_B } as Interaction;
    await present(makeDoc([delay]));
    await onBoard('Screen B');
  });

  it('smartAnimate: outgoing and incoming boards live together during the transition then the outgoing board is cleaned up', async () => {
    const animate = vi.fn(function (this: Element) {
      return { finished: Promise.resolve(), cancel: () => undefined } as unknown as Animation;
    });
    vi.stubGlobal('Element', Object.getPrototypeOf(document.body).constructor);
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
    try {
      await present();
      fireEvent.click(await el('SmartNd1'));
      await waitFor(() => expect(document.querySelectorAll('.present-board').length).toBe(2));
      await waitFor(() => expect(animate).toHaveBeenCalled(), { timeout: 1500 });
      await waitFor(() => expect(document.querySelectorAll('.present-board').length).toBe(1), { timeout: 1800 });
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });
});

describe('PresentView — boards that follow the scroll position', () => {
  it('show as a page: full width, and the rest scrolls', async () => {
    const doc = makeDoc() as unknown as { pages: { children: { id: string; height: number; children: { animations?: unknown }[] }[] }[] };
    const board = doc.pages[0]!.children[0]!;
    board.height = 4000;
    board.children[0]!.animations = [{ presetId: 'fade', trigger: 'scroll' }];
    await present(doc as unknown as LakarDocument);
    await el('TapNode1');
    await waitFor(() => expect(host()).toHaveAttribute('data-lakar-scrolls'));
    expect(host().style.height).toBe(`${innerHeight}px`);
  });

  it('other boards still fit the screen whole', async () => {
    await present();
    await el('TapNode1');
    expect(host()).not.toHaveAttribute('data-lakar-scrolls');
    expect(host().style.height).toBe('300px');
  });
});

describe('PresentView — switches', () => {
  const act = (id: string, action: Interaction['action'], trigger: Interaction['trigger'] = 'click') => node(id, [inter(`I${id.slice(1)}`, trigger, action)]);
  const withSwitches = (children: Record<string, unknown>[]) => {
    const doc = makeDoc() as unknown as { pages: { children: Record<string, unknown>[] }[] };
    Object.assign(doc.pages[0]!.children[0]!, { switches: [{ id: 'tabs', name: 'Tabs', states: ['A', 'B', 'C'] }], children });
    return doc as unknown as LakarDocument;
  };
  const words = () => host().shadowRoot!.querySelector(`[data-lakar-id="${A}"]`)!.getAttribute('data-lakar-sw');

  it('moves the switch on the mounted board; Back still works as before', async () => {
    await present(withSwitches([act('Next0001', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }), act('Hover001', { kind: 'setSwitch', switchId: 'tabs', to: 'C' }, 'hover'), act('GoToB001', NAV_B), act('Back0001', { kind: 'back' })]));
    const next = await el('Next0001');
    const mounted = host();
    fireEvent.click(next);
    expect(words()).toBe('tabs:1 <tabs:0');
    fireEvent.pointerOver(await el('Hover001'));
    expect(words()).toBe('tabs:2 <tabs:1');
    // Leaving does not turn it back: only screens opened by a hover close again.
    fireEvent.pointerOut(await el('Hover001'));
    fireEvent.click(await el('Back0001'));
    expect(words()).toBe('tabs:2 <tabs:1');
    expect(host()).toBe(mounted);
    expect(await el('Next0001')).toBe(next);
    fireEvent.click(await el('GoToB001'));
    await onBoard('Screen B');
  });

  it('a short timed step waits for the board, and runs once even when a transition ends after it', async () => {
    const doc = makeDoc() as unknown as { pages: { children: Record<string, unknown>[] }[] };
    const [a, b] = doc.pages[0]!.children as [Record<string, unknown>, Record<string, unknown>];
    a.children = [node('GoToB001', [{ ...inter('IntGoToB', 'click', NAV_B), transition: { kind: 'dissolve', durationMs: 60 } } as Interaction])];
    // The icon keeps the board waiting for its files.
    Object.assign(b, { switches: [{ id: 'tabs', name: 'Tabs', states: ['A', 'B', 'C', 'D'] }], interactions: [{ ...inter('IntStep1', 'afterDelay', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }), delayMs: 1 }], children: [{ type: 'icon', id: 'Icon0001', name: 'Icon', lib: 'lucide', icon: 'star', size: 20, color: '#101828' }] });
    let arrive = () => {};
    const files = new Promise<void>((r) => (arrive = r));
    dom().daemon.on('GET', '/viewer/render-deps', () => files.then(() => ({ fonts: [], icons: [], missing: { fonts: [], icons: ['lucide/star'] } })));
    await present(doc as unknown as LakarDocument);
    fireEvent.click(await el('GoToB001'));
    await onBoard('Screen B');
    await new Promise((r) => setTimeout(r, 30));
    arrive();
    const state = () => document.querySelector(`.present-board[data-board-id="${B}"] .present-host`)?.shadowRoot?.querySelector(`[data-lakar-id="${B}"]`)?.getAttribute('data-lakar-sw');
    await waitFor(() => expect(state()).toBe('tabs:1 <tabs:0'));
    await waitFor(() => expect(document.querySelectorAll('.present-board')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(state()).toBe('tabs:1 <tabs:0');
  });

  it('a board that scrolls to a layer is shown as a page, and scrolls', async () => {
    await present(withSwitches([act('Down0001', { kind: 'scrollTo', nodeId: 'Far00001' }), node('Far00001', [])]));
    const button = await el('Down0001');
    await waitFor(() => expect(host()).toHaveAttribute('data-lakar-scrolls'));
    const page = host().shadowRoot!.querySelector<HTMLElement>('.root')!;
    const scrollTo = vi.fn();
    Object.assign(page, { scrollTo });
    page.getBoundingClientRect = () => ({ top: 0, height: 0 }) as DOMRect;
    const far = await el('Far00001');
    far.getBoundingClientRect = () => ({ top: 640 }) as DOMRect;
    far.getClientRects = () => [{}] as unknown as DOMRectList;
    fireEvent.click(button);
    expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'smooth' });
  });

  it('a board whose switch makes it taller than the stage scrolls from then on, and is not mounted again', async () => {
    let tall = 300;
    let grown = () => {};
    vi.stubGlobal('ResizeObserver', class { constructor(private f: () => void) {} observe() { grown = this.f; } unobserve() {} disconnect() {} });
    const box = (k: 'clientWidth' | 'clientHeight', v: number) => vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('present-stage') ? v : 0; });
    const spies = [box('clientWidth', 800), box('clientHeight', 600), vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => tall)];
    try {
      const doc = withSwitches([act('Next0001', { kind: 'setSwitch', switchId: 'tabs', step: 'next' })]);
      (doc.pages[0]!.children[0] as { height: unknown }).height = 'hug';
      await present(doc);
      const next = await el('Next0001');
      const style = () => document.querySelector<HTMLElement>('.present-board')!.style;
      await waitFor(() => expect(style().height).toBe('300px'));
      expect(host()).not.toHaveAttribute('data-lakar-scrolls');
      fireEvent.click(next);
      tall = 1400;
      grown();
      await waitFor(() => expect(host()).toHaveAttribute('data-lakar-scrolls'));
      // Full width, one stage high; the rest is below the fold.
      await waitFor(() => expect(style().height).toBe('600px'));
      expect(style().transform).toContain('scale(1)');
      expect(await el('Next0001')).toBe(next);
      expect(words()).toBe('tabs:1 <tabs:0');
      // It stays that way when the part closes again.
      tall = 300;
      grown();
      await waitFor(() => expect(style().height).toBe('300px'));
      expect(host()).toHaveAttribute('data-lakar-scrolls');
      expect(words()).toBe('tabs:1 <tabs:0');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('hotspots follow the switch and leave out layers that are not shown', async () => {
    await present(withSwitches([act('Next0001', { kind: 'setSwitch', switchId: 'tabs', step: 'next' }), act('Other001', NAV_B)]));
    const size = (id: string, width: number) => el(id).then((n) => void (n.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: width }) as DOMRect));
    await size('Next0001', 20);
    await size('Other001', 0);
    fireEvent.click(screen.getByTitle('Show hotspots'));
    await waitFor(() => expect(document.querySelectorAll('.present-hotspot')).toHaveLength(1));
    await size('Other001', 20);
    fireEvent.click(await el('Next0001'));
    await waitFor(() => expect(document.querySelectorAll('.present-hotspot')).toHaveLength(2));
  });
});

it('fits the screen above the bar, not behind it', async () => {
  const box = (k: 'clientWidth' | 'clientHeight', v: number) => vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('present-stage') ? v : 0; });
  const spies = [box('clientWidth', 900), box('clientHeight', 450)];
  try {
    await present();
    // 400 x 300 in 900 x 450.
    await waitFor(() => expect(document.querySelector<HTMLElement>('.present-board')!.style.transform).toContain('scale(1.5)'));
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
});
