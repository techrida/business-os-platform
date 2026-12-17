// @vitest-environment jsdom
// The header search box (unit C06) inside the real shell state: keyboard focus, grouping, the two-character
// minimum, the empty state, Enter, and the sidebar filter it still drives. Only the router and fetch are scripted.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

import { fill } from '@/test/form-interactions';

import { ShellFrame, useShellControls, useShellView } from '../shell-state';
import { GlobalSearch } from './global-search';

const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
const answer = (body: unknown) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

const ID = '00000000-0000-4000-8000-000000000001';
const TWO_GROUPS = {
  q: 'acme',
  groups: [
    {
      type: 'customer',
      label: 'Customers',
      listHref: '/customers?q=acme',
      hits: [
        {
          type: 'customer',
          id: ID,
          title: 'Acme Traders',
          subtitle: 'CUS-1',
          status: 'active',
          href: '/customers/1',
        },
      ],
    },
    {
      type: 'lead',
      label: 'Leads',
      listHref: '/leads?q=acme',
      hits: [
        {
          type: 'lead',
          id: ID,
          title: 'Acme roof',
          subtitle: null,
          status: 'new',
          href: '/leads/1',
        },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root | undefined;

function NavQueryProbe() {
  const navQuery = useShellView('navQuery');
  const { setNavQuery } = useShellControls();
  return (
    <>
      <output data-testid="nav-query">{navQuery}</output>
      {/* What a sidebar link does on click (nav-link.tsx). */}
      <button type="button" onClick={() => setNavQuery('')}>
        Sidebar link
      </button>
    </>
  );
}

async function render() {
  await act(() =>
    Promise.resolve(
      root?.render(
        <ShellFrame>
          <input aria-label="Other field" />
          <GlobalSearch />
          <NavQueryProbe />
        </ShellFrame>,
      ),
    ),
  );
}

const box = () => container.querySelector<HTMLInputElement>('input[aria-label="Search"]');

/** Types into the box and lets the 150 ms wait and the reply run. */
async function type(text: string) {
  await fill(box(), text);
  await act(() => vi.advanceTimersByTimeAsync(200));
}

async function key(target: EventTarget, init: KeyboardEventInit) {
  await act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    );
    return Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
  fetchMock.mockReset();
  router.push.mockReset();
  vi.stubGlobal('fetch', fetchMock);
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

describe('GlobalSearch', () => {
  it('slash and Ctrl+K focus the box, but not while typing elsewhere', async () => {
    await render();
    await key(document.body, { key: '/' });
    expect(document.activeElement).toBe(box());

    const other = container.querySelector<HTMLInputElement>('input[aria-label="Other field"]')!;
    other.focus();
    await key(other, { key: '/' });
    expect(document.activeElement).toBe(other);

    await key(other, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(box());
  });

  it('groups results with See all links', async () => {
    fetchMock.mockImplementation(answer(TWO_GROUPS));
    await render();
    await type('acme');
    const headings = [...container.querySelectorAll('h3')].map((h) => h.textContent);
    expect(headings).toEqual(['Customers', 'Leads']);
    const seeAll = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === 'See all in Customers',
    );
    expect(seeAll?.getAttribute('href')).toBe('/customers?q=acme');
  });

  it('asks for two characters and does not fetch for one', async () => {
    await render();
    await type('a');
    expect(container.textContent).toContain('Type at least 2 characters.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the empty state', async () => {
    fetchMock.mockImplementation(answer({ q: 'zzz', groups: [] }));
    await render();
    await type('zzz');
    expect(container.textContent).toContain('No results for "zzz".');
  });

  it('Enter opens the first hit', async () => {
    fetchMock.mockImplementation(answer(TWO_GROUPS));
    await render();
    await type('acme');
    await key(box()!, { key: 'Enter' });
    expect(router.push).toHaveBeenCalledWith('/customers/1');
  });

  it('typing also filters the sidebar', async () => {
    fetchMock.mockImplementation(answer({ q: 'Pay', groups: [] }));
    await render();
    await type('Pay');
    expect(container.querySelector('[data-testid="nav-query"]')?.textContent).toBe('Pay');
  });

  it('a sidebar link that clears the menu filter also clears the box', async () => {
    fetchMock.mockImplementation(answer(TWO_GROUPS));
    await render();
    await type('acme');
    expect(container.querySelector('[role="region"]')).not.toBeNull();
    const sidebarLink = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Sidebar link',
    );
    await act(() => Promise.resolve(sidebarLink?.click()));
    expect(box()?.value).toBe('');
    expect(container.querySelector('[role="region"]')).toBeNull();
  });

  it('Escape on a result closes the panel and returns to the box', async () => {
    fetchMock.mockImplementation(answer(TWO_GROUPS));
    await render();
    await type('acme');
    await key(box()!, { key: 'ArrowDown' });
    const link = document.activeElement;
    expect(link?.tagName).toBe('A');
    await key(link!, { key: 'Escape' });
    expect(container.querySelector('[role="region"]')).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  // Chromium empties an <input type="search"> on Escape unless the keydown is cancelled; jsdom does not, so the
  // cancelled event is the proof that the text stays for the next click.
  it('Escape in the box closes the panel and cancels the browser clearing the text', async () => {
    fetchMock.mockImplementation(answer(TWO_GROUPS));
    await render();
    await type('acme');
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(() => {
      box()!.dispatchEvent(escape);
      return Promise.resolve();
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(container.querySelector('[role="region"]')).toBeNull();
    expect(box()?.value).toBe('acme');
  });
});
