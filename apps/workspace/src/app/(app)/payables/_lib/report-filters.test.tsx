// @vitest-environment jsdom
import { act, useEffect, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { choose, mountForm, settle } from '@/test/form-interactions';

const nav = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
  // The query string the last server response stands for; each simulated response moves it.
  search: 'page=3&rows=50&projectId=project',
}));
const router = nav.router;
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => '/payables/due',
  useSearchParams: () => new URLSearchParams(nav.search),
}));
import { ReportFilters } from './report-filters';

interface DateRow {
  name: string;
  label: string;
  value: string;
}

const START: readonly DateRow[] = [
  { name: 'dueFrom', label: 'Due from (AD)', value: '2026-11-21' },
];

/** The date props the server sends back for a filter URL, as `due/page.tsx` builds them. */
function returnedDates(params: URLSearchParams): readonly DateRow[] {
  return [{ name: 'dueFrom', label: 'Due from (AD)', value: params.get('dueFrom') ?? '' }];
}

/** The hook a simulated server response calls; the mounted Harness replaces the noop. */
const server: { respond: (params: URLSearchParams) => void } = { respond: () => undefined };

/** Holds the returned props in state so a test can answer a navigation the way the server does. */
function Harness() {
  const [dates, setDates] = useState<readonly DateRow[]>(START);
  useEffect(() => {
    server.respond = (params) => setDates(returnedDates(params));
  }, []);
  return (
    <ReportFilters
      dates={dates}
      currency=""
      vendors={[{ id: 'v', name: 'Vendor One' }]}
      preserve={{ rows: '50' }}
    />
  );
}

/** The bounds the vendor statement rendered from, matching the URL the page was asked for. */
const STATEMENT_START: readonly DateRow[] = [
  { name: 'from', label: 'From (AD)', value: '2026-11-01' },
  { name: 'to', label: 'To (AD)', value: '2026-12-01' },
];

/**
 * What the statement resolver answers an inverted range with: its default period, for a fixed Kathmandu
 * today of 5 December 2026. The raw URL keeps the dates the person asked for.
 */
const STATEMENT_RESOLVED: readonly DateRow[] = [
  { name: 'from', label: 'From (AD)', value: '2026-09-06' },
  { name: 'to', label: 'To (AD)', value: '2026-12-05' },
];

/** Statement bounds as `vendors/[id]/page.tsx` renders them, with the resolver's answer held in state. */
function StatementHarness() {
  const [dates, setDates] = useState<readonly DateRow[]>(STATEMENT_START);
  useEffect(() => {
    server.respond = () => setDates(STATEMENT_RESOLVED);
  }, []);
  return <ReportFilters dates={dates} />;
}

let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  nav.search = 'page=3&rows=50&projectId=project';
  server.respond = () => undefined;
  vi.clearAllMocks();
});
afterEach(async () => {
  await mounted?.unmount();
});

const segment = (type: string) =>
  mounted.container.querySelector<HTMLElement>(`[data-type="${type}"]`)!;
const posted = (name: string) => new FormData(mounted.container.querySelector('form')!).get(name);

/** One picker's segment, found from the hidden input that posts its date. */
function segmentOf(name: string, type: string): HTMLElement {
  const input = mounted.container.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  const found = input?.parentElement?.querySelector<HTMLElement>(`[data-type="${type}"]`);
  if (!found) throw new Error(`No ${type} segment for ${name}`);
  return found;
}

/** The URL of the newest navigation the filter bar asked for. */
function pushedUrl(): URL {
  const href: unknown = router.push.mock.calls.at(-1)?.[0];
  if (typeof href !== 'string') throw new Error('No URL was pushed');
  return new URL(href, 'https://workspace.test');
}

/** Answers the navigation: the URL and the returned date props become that query. */
async function respondTo(query: string) {
  nav.search = query;
  const params = new URLSearchParams(query);
  await act(() => Promise.resolve(server.respond(params)));
}

async function press(element: HTMLElement, key: string) {
  await act(() =>
    Promise.resolve(
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    ),
  );
  await settle();
}

/** Clears the day segment with Backspace, as a person does, and leaves it unfinished. */
async function clearDay(): Promise<HTMLElement> {
  const day = segment('day');
  await act(() => Promise.resolve(day.focus()));
  for (let i = 0; i < 4 && !day.hasAttribute('data-placeholder'); i += 1) {
    await press(day, 'Backspace');
  }
  return day;
}

it('vendor and currency changes apply to the URL immediately and preserve the other filters', async () => {
  mounted = await mountForm(
    <ReportFilters
      dates={[{ name: 'dueFrom', label: 'Due from (AD)', value: '2026-11-01' }]}
      currency=""
      vendors={[{ id: 'v', name: 'Vendor One' }]}
      preserve={{ rows: '50' }}
    />,
  );
  await choose(mounted.container, 'vendorId', 'Vendor One');
  await choose(mounted.container, 'currency', 'NPR');
  const target = new URL(router.push.mock.calls.at(-1)![0] as string, 'https://workspace.test');
  expect(Object.fromEntries(target.searchParams)).toMatchObject({
    vendorId: 'v',
    currency: 'NPR',
    projectId: 'project',
    rows: '50',
  });
  expect(target.searchParams.has('page')).toBe(false);
  expect(mounted.container.querySelector('form')!.method).toBe('get');
  expect(mounted.container.textContent).not.toContain('Show bills');
});

it('keeps the focused day segment when the server returns the day the user stepped to', async () => {
  // The URL the first render came from, so the props and the mocked location agree.
  nav.search = 'page=3&rows=50&projectId=project&dueFrom=2026-11-21';
  mounted = await mountForm(<Harness />);
  const day = segment('day');
  await act(() => Promise.resolve(day.focus()));
  expect(document.activeElement).toBe(day);

  await press(day, 'ArrowUp');
  const url = pushedUrl();
  expect(url.searchParams.get('dueFrom')).toBe('2026-11-22');
  expect(posted('dueFrom')).toBe('2026-11-22');
  expect(day.textContent).toBe('22');

  // The server answers the URL it was sent: the same props come back as a re-render.
  await respondTo(url.search.slice(1));
  expect(segment('day')).toBe(day);
  expect(document.activeElement).toBe(day);
  expect(day.textContent).toBe('22');
  expect(posted('dueFrom')).toBe('2026-11-22');

  // Back/forward: the date changes under the control, which keeps the same field node.
  await respondTo('page=3&rows=50&projectId=project&dueFrom=2026-11-21');
  expect(segment('day')).toBe(day);
  expect(day.textContent).toBe('21');
  expect(posted('dueFrom')).toBe('2026-11-21');
});

it('keeps the finished segments and focus when the cleared day comes back as an empty default', async () => {
  // The URL the first render came from, so the props and the mocked location agree.
  nav.search = 'page=3&rows=50&projectId=project&dueFrom=2026-11-21';
  mounted = await mountForm(<Harness />);
  const day = await clearDay();
  expect(day.hasAttribute('data-placeholder')).toBe(true);
  expect(posted('dueFrom')).toBe('');
  const url = pushedUrl();
  expect(url.searchParams.has('dueFrom')).toBe(false);

  // The URL no longer carries the date, so the server returns the empty default.
  await respondTo(url.search.slice(1));
  expect(segment('day')).toBe(day);
  expect(document.activeElement).toBe(day);
  expect(day.hasAttribute('data-placeholder')).toBe(true);
  expect(segment('month').textContent).toBe('11');
  expect(segment('year').textContent).toBe('2026');
  expect(posted('dueFrom')).toBe('');
});

it('takes Back to a superseded rapid step as history, not as its own response', async () => {
  // The URL the first render came from, so the props and the mocked location agree.
  nav.search = 'page=3&rows=50&projectId=project&dueFrom=2026-11-21';
  mounted = await mountForm(<Harness />);
  const day = segment('day');
  await act(() => Promise.resolve(day.focus()));

  await press(day, 'ArrowUp');
  const stepped = pushedUrl();
  expect(stepped.searchParams.get('dueFrom')).toBe('2026-11-22');

  // Reverse before the step to 22 returns, so the control holds two requests at once.
  await press(day, 'ArrowDown');
  expect(router.push.mock.calls).toHaveLength(2);
  const settled = pushedUrl();
  expect(settled.searchParams.get('dueFrom')).toBe('2026-11-21');
  expect(day.textContent).toBe('21');

  // The step back to 21 settles; 22 never rendered, so the raw URL equals the start.
  await respondTo(settled.search.slice(1));
  expect(segment('day')).toBe(day);
  expect(document.activeElement).toBe(day);
  expect(day.textContent).toBe('21');
  expect(posted('dueFrom')).toBe('2026-11-21');

  // Back reaches the entry 22 made. That step was superseded, so this is history the control shows.
  await respondTo(stepped.search.slice(1));
  expect(segment('day')).toBe(day);
  expect(document.activeElement).toBe(day);
  expect(day.textContent).toBe('22');
  expect(posted('dueFrom')).toBe('2026-11-22');
});

it('shows the resolved period on both statement bounds after an inverted range', async () => {
  // The URL the first render came from, so the props and the mocked location agree.
  nav.search = 'from=2026-11-01&to=2026-12-01';
  mounted = await mountForm(<StatementHarness />);

  // Choose 5 December as From, past To, as a person does: step the month, then the day.
  await act(() => Promise.resolve(segmentOf('from', 'month').focus()));
  await press(segmentOf('from', 'month'), 'ArrowUp');
  const fromDay = segmentOf('from', 'day');
  await act(() => Promise.resolve(fromDay.focus()));
  for (let i = 0; i < 4; i += 1) await press(fromDay, 'ArrowUp');
  const toDay = segmentOf('to', 'day');

  const asked = pushedUrl();
  expect(asked.searchParams.get('from')).toBe('2026-12-05');
  expect(asked.searchParams.get('to')).toBe('2026-12-01');

  // The resolver answers the inverted range with its default period; the raw URL keeps both dates.
  await respondTo(asked.search.slice(1));
  expect(segmentOf('from', 'day')).toBe(fromDay);
  expect(segmentOf('to', 'day')).toBe(toDay);
  expect(document.activeElement).toBe(fromDay);
  expect(posted('from')).toBe('2026-09-06');
  expect(posted('to')).toBe('2026-12-05');
});
