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
