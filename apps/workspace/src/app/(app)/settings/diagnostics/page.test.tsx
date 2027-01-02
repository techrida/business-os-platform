import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/diagnostics',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe = vi.fn<() => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: () => getMe(),
}));

const { default: DiagnosticsSettingsPage } = await import('./page');

const render = async (params: Record<string, string> = {}) =>
  renderToStaticMarkup(
    (await DiagnosticsSettingsPage({ searchParams: Promise.resolve(params) })) as ReactElement,
  );

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  getMe.mockResolvedValue({
    permissions: [
      { permission: 'diagnostics.read', scope: 'all' },
      { permission: 'diagnostics.export', scope: 'all' },
      { permission: 'diagnostics.values.read', scope: 'all' },
    ],
  });
});

describe('diagnostics settings page', () => {
  it('renders the timeline shell and filters for an operator', async () => {
    const html = await render();
    expect(html).toContain('Testing diagnostics');
    expect(html).toContain('Diagnostics filters');
    expect(html).toContain('From (Nepal time)');
    expect(html).toContain('Exact references are private');
    expect(html).toContain('Loading diagnostics events');
  });

  it('redirects a signed-out visitor to sign in', async () => {
    getSession.mockResolvedValue(null);
    await expect(render()).rejects.toThrow(
      'REDIRECT:/auth/login?returnTo=%2Fsettings%2Fdiagnostics',
    );
  });

  it('sends a user without the live read grant away', async () => {
    getMe.mockResolvedValue({ permissions: [] });
    await expect(render()).rejects.toThrow('REDIRECT:/settings/denied');
  });
});
