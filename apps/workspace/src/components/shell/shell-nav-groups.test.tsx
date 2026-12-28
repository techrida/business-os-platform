// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/inbox' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }));

import type { NavGroup } from '@/lib/nav';
import { click, fill } from '@/test/form-interactions';

import { ShellCountsProvider } from './shell-counts';
import { ShellNav, ShellNavSearch } from './shell-nav';
import { ShellFrame } from './shell-state';

const GROUPS = [
  {
    id: 'overview',
    label: 'Overview',
    items: [{ label: 'Overview', href: '/', icon: 'home', phase: 'P0' }],
  },
  {
    id: 'work',
    label: 'Work',
    items: [{ label: 'Inbox', href: '/inbox', icon: 'inbox', phase: 'P1' }],
  },
  {
    id: 'crm',
    label: 'CRM',
    items: [{ label: 'Customers', href: '/customers', icon: 'building', phase: 'P2' }],
  },
  {
    id: 'finance',
    label: 'Finance',
    items: [{ label: 'Payments', href: '/payments', icon: 'banknote', phase: 'P3' }],
  },
] as unknown as NavGroup[];

const KEY = 'bos.nav.open-groups';

let container: HTMLDivElement;
let root: Root | undefined;

async function render({ search = false }: { search?: boolean } = {}) {
  await act(() =>
    Promise.resolve(
      root?.render(
        <ShellFrame>
          <ShellCountsProvider initialInbox={0} initialNotifications={0}>
            {search ? <ShellNavSearch /> : null}
            <ShellNav groups={GROUPS} />
          </ShellCountsProvider>
        </ShellFrame>,
      ),
    ),
  );
}

async function remount() {
  await act(() => Promise.resolve(root?.unmount()));
  root = createRoot(container);
  await render();
}

function heading(label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent === label,
  );
  if (found === undefined) throw new Error(`No group button ${label}`);
  return found;
}

const expanded = (label: string) => heading(label).getAttribute('aria-expanded');
const listOpen = (label: string) => {
  const id = heading(label).getAttribute('aria-controls');
  return id === null ? null : document.getElementById(id)?.getAttribute('data-open');
};

beforeEach(() => {
  nav.pathname = '/inbox';
  localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify({ inbox: 0, notifications: 0 })))),
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root?.unmount()));
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

describe('ShellNav groups', () => {
  it('opens only the current page group on a first visit (Overview on /)', async () => {
    nav.pathname = '/';
    await render();
    expect(expanded('Overview')).toBe('true');
    expect(listOpen('Overview')).toBe('true');
    for (const label of ['Work', 'CRM', 'Finance']) {
      expect(expanded(label), label).toBe('false');
      expect(listOpen(label), label).toBe('false');
    }
  });

  it('opens a group from its heading and remembers it', async () => {
    await render();
    await click(heading('CRM'));
    expect(expanded('CRM')).toBe('true');
    expect(localStorage.getItem(KEY)).toBe('{"v":2,"open":["crm"]}');
    await remount();
    expect(expanded('CRM')).toBe('true');
  });

  it('opens only the group that holds the current page', async () => {
    nav.pathname = '/customers';
    await render();
    expect(expanded('CRM')).toBe('true');
    for (const label of ['Overview', 'Work', 'Finance']) {
      expect(expanded(label), label).toBe('false');
    }
  });

  it("lets the person close the current page's group until they move to another group", async () => {
    nav.pathname = '/customers';
    await render();
    await click(heading('CRM'));
    expect(expanded('CRM')).toBe('false');
    nav.pathname = '/payments';
    await render();
    nav.pathname = '/customers';
    await render();
    expect(expanded('CRM')).toBe('true');
  });

  it('shows every matching group open while the menu is searched', async () => {
    await render({ search: true });
    await fill(container.querySelector('input[aria-label="Search menu"]'), 'Payments');
    expect(listOpen('Finance')).toBe('true');
    await click(heading('Finance'));
    expect(expanded('Finance')).toBe('true');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each([
    'not json',
    '{"v":1,"open":["work","crm"]}',
    '{"v":3,"open":["crm"]}',
    '{"v":2,"open":"crm"}',
  ])(
    'falls back to only the current page group when the stored value is stale or unreadable (%s)',
    async (stored) => {
      nav.pathname = '/';
      localStorage.setItem(KEY, stored);
      await render();
      expect(expanded('Overview')).toBe('true');
      expect(expanded('Work')).toBe('false');
      expect(expanded('CRM')).toBe('false');
    },
  );
});
