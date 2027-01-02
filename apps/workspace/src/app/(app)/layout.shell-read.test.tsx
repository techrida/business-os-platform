import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import { meAs, stubApi } from '@/test/api-fetch-stub';

// The real readers (`getMeOrNull`, `getBranding`, `getDisplaySettings`) run against a stubbed fetch inside one render
// pass, so the test counts the API calls the signed-in frame really makes.
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/',
}));
vi.mock('@/components/web-vitals', () => ({ WebVitals: () => <i data-testid="web-vitals" /> }));
type SidebarProps = {
  user: Record<string, unknown>;
  brand?: { name: string | null; logoSrc: string | null };
  permissions: readonly string[];
  counts?: Record<string, number>;
};
const sidebarProps = vi.fn<(props: SidebarProps) => void>();
vi.mock('@/components/shell/sidebar', () => ({
  Sidebar: (props: SidebarProps) => {
    sidebarProps(props);
    return null;
  },
}));
vi.mock('@/components/shell/header', () => ({ Header: () => null }));
type CountsProps = { initialInbox?: number; initialNotifications?: number; children: ReactNode };
vi.mock('@/components/shell/shell-counts', () => ({
  ShellCountsProvider: ({ children }: CountsProps) => <>{children}</>,
}));
vi.mock('@/components/shell/shell-state', () => ({
  ShellFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ShellMain: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  getSession: () => getSession(),
}));
vi.mock('next/headers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/headers')>()),
  headers: () => Promise.resolve(new Headers()),
}));
// React `cache` memoizes only inside a server render. This stand-in memoizes on the arguments for the whole file,
// so the layout call below is one render pass.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
    const seen = new Map<string, R>();
    return (...args: A): R => {
      const key = JSON.stringify(args);
      if (!seen.has(key)) seen.set(key, fn(...args));
      return seen.get(key) as R;
    };
  },
}));

const { default: AppLayout } = await import('./layout');

const staff: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'eyJ.layout-shell-read.sig',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

const display = {
  numberSystems: { NPR: 'international', INR: 'south_asian', USD: 'south_asian' },
  dateFormat: 'dd MMM yyyy',
  enabledCurrencies: ['NPR'],
  sellerContact: { phones: [], email: null, signatoryName: null, signatoryTitle: null },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the signed-in layout', () => {
  it('renders the signed-in frame from exactly one API call', async () => {
    const finance = meAs('finance');
    const fetchMock = stubApi(() => ({
      '/v1/shell': {
        me: { ...finance, displayName: 'Amanda Rai' },
        branding: { displayName: 'Acme', logo: null },
        display,
      },
    }));
    getSession.mockResolvedValue(staff);

    renderToStaticMarkup((await AppLayout({ children: <p>page</p> })) as ReactElement);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).pathname).toBe('/v1/shell');
    const props = sidebarProps.mock.calls.at(-1)?.[0];
    expect(props?.user.name).toBe('Amanda Rai');
    expect(props?.brand?.name).toBe('Acme');
    expect([...(props?.permissions ?? [])].sort()).toEqual(
      (finance.permissions ?? []).map((g) => g.permission).sort(),
    );
  });
});
