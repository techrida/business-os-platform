// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The live badge (X-C17): the real provider with a scripted EventSource, fetch, timers and path. Setup is copied from
// shell-counts.test.tsx.
const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import { POLL_MS, SHELL_STREAM_URL, ShellCountsProvider, useShellCounts } from './shell-counts';

type Listener = (event: Event) => void;

/** Records every stream the provider opens; `emit` plays a server event into it. */
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 0;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  readonly close = vi.fn(() => {
    this.readyState = 2;
  });
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, fn: Listener) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }

  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: '{}' }));
  }
}

const instances = FakeEventSource.instances;

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
const body = (inbox: number | null, notifications: number | null) =>
  new Response(JSON.stringify({ inbox, notifications }), { status: 200 });
const answer = (inbox: number | null, notifications: number | null) => () =>
  Promise.resolve(body(inbox, notifications));

function Probe() {
  const counts = useShellCounts();
  if (!counts) return <p>no provider</p>;
  const show = (n: number | undefined) => (n === undefined ? '-' : String(n));
  return (
    <p>{`inbox=${show(counts.inbox)} unread=${show(counts.notifications)} signedOut=${String(counts.signedOut)}`}</p>
  );
}

let container: HTMLDivElement;
let root: Root | undefined;

async function render() {
  await act(() =>
    Promise.resolve(
      root?.render(
        <ShellCountsProvider initialInbox={1} initialNotifications={1}>
          <Probe />
        </ShellCountsProvider>,
      ),
    ),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
}

const shown = () => container.textContent;
const reads = () => fetchMock.mock.calls.filter(([url]) => url === '/api/shell/counts').length;

async function tick(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** Runs a stream callback the way the browser would, then lets the read it starts settle. */
async function fire(fn: () => void) {
  await act(async () => {
    fn();
    await vi.advanceTimersByTimeAsync(0);
  });
}

function stream(index: number): FakeEventSource {
  const source = instances[index];
  if (source === undefined) throw new Error(`no stream ${index}`);
  return source;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'Date'],
  });
  nav.pathname = '/';
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  fetchMock.mockReset();
  fetchMock.mockImplementation(answer(1, 1));
  vi.stubGlobal('fetch', fetchMock);
  instances.length = 0;
  vi.stubGlobal('EventSource', FakeEventSource);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root?.unmount()));
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ShellCountsProvider live badge', () => {
  it('re-reads the counts when the stream says they changed', async () => {
    await render();
    expect(reads()).toBe(0);
    expect(instances).toHaveLength(1);
    expect(stream(0).url).toBe(SHELL_STREAM_URL);

    await fire(() => stream(0).emit('counts'));
    expect(reads()).toBe(1);

    // The first open is the stream starting: nothing to catch up on.
    await fire(() => stream(0).onopen?.(new Event('open')));
    expect(reads()).toBe(1);
    // A reopen (the stream ends every 240 s) may have missed a change, so it reads once.
    await fire(() => stream(0).onopen?.(new Event('open')));
    expect(reads()).toBe(2);
  });

  it('polls every 90 s, not every 15 s', async () => {
    await render();

    await tick(15_000);
    expect(reads()).toBe(0);
    await tick(POLL_MS - 15_000);
    expect(reads()).toBe(1);
    expect(POLL_MS).toBe(90_000);
  });

  it('with no EventSource the poll alone keeps the count right', async () => {
    vi.stubGlobal('EventSource', undefined);
    await render();

    fetchMock.mockImplementation(answer(6, 1));
    await tick(POLL_MS);
    expect(reads()).toBe(1);
    expect(shown()).toBe('inbox=6 unread=1 signedOut=false');
  });

  it('a stream that fails closed reads once, then reopens after 30 s; a signed-out answer stops it', async () => {
    await render();

    await fire(() => {
      stream(0).readyState = 2;
      stream(0).onerror?.(new Event('error'));
    });
    expect(reads()).toBe(1);
    await tick(29_999);
    expect(instances).toHaveLength(1);
    await tick(1);
    expect(instances).toHaveLength(2);

    fetchMock.mockImplementation(() => Promise.resolve(new Response('{}', { status: 401 })));
    await fire(() => {
      stream(1).readyState = 2;
      stream(1).onerror?.(new Event('error'));
    });
    expect(reads()).toBe(2);
    expect(shown()).toBe('inbox=1 unread=1 signedOut=true');
    await tick(30_000);
    expect(instances).toHaveLength(2);
  });

  it('a push during a read is followed by one more read', async () => {
    await render();

    let settle: (res: Response) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          settle = resolve;
        }),
    );
    await fire(() => stream(0).emit('counts'));
    expect(reads()).toBe(1);
    await fire(() => stream(0).emit('counts'));
    await fire(() => stream(0).emit('counts'));
    expect(reads()).toBe(1);

    await fire(() => settle(body(2, 2)));
    await tick(0);
    expect(reads()).toBe(2);
  });

  it('closes the stream on unmount', async () => {
    await render();

    await act(() => Promise.resolve(root?.unmount()));
    root = undefined;
    expect(stream(0).close).toHaveBeenCalledTimes(1);
  });
});
