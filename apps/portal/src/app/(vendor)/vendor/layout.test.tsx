import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleOnboarding } from '@/components/vendor/vendor-fixtures';
import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getVendorOnboarding: vi.fn(),
  getBranding: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => m.redirect(to),
  usePathname: () => '/vendor',
}));
vi.mock('@/lib/session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session')>()),
  getSession: m.getSession,
}));
// The path the proxy says was asked for (REQUESTED_PATH_HEADER); null when no proxy ran.
let requestedPath: string | null = null;
vi.mock('next/headers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/headers')>()),
  headers: () =>
    Promise.resolve(
      new Headers(requestedPath === null ? {} : { 'x-bos-requested-path': requestedPath }),
    ),
}));
vi.mock('@/lib/api-branding', () => ({
  getBranding: m.getBranding,
  logoSrc: () => null,
}));
vi.mock('@/lib/api.vendor', () => ({ getVendorOnboarding: m.getVendorOnboarding }));
// The real watch renders nothing; a marker shows where the layout mounts it.
vi.mock('@/components/portal/session-watch', () => ({
  SessionWatch: () => <i data-testid="session-watch" />,
}));

const { default: VendorLayout } = await import('./layout');

const session = (orgKind: Session['orgKind']): Session => ({
  id: 's'.repeat(43),
  sub: 'user-1',
  orgId: 'org-1',
  orgKind,
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles: [],
  accessToken: 'access',
  accessExp: 1_900_000_000,
  createdAt: 1,
  lastSeenAt: 1,
});

beforeEach(() => {
  m.getSession.mockReset();
  m.getVendorOnboarding.mockReset();
  m.getBranding.mockReset().mockResolvedValue(null);
  m.redirect.mockClear();
});

describe('(vendor) layout', () => {
  it.each([
    ['/vendor/rfqs/r-9', 'NEXT_REDIRECT /auth/login?returnTo=%2Fvendor%2Frfqs%2Fr-9'],
    [
      '/vendor/bills?status=open',
      'NEXT_REDIRECT /auth/login?returnTo=%2Fvendor%2Fbills%3Fstatus%3Dopen',
    ],
    ['//evil.example', 'NEXT_REDIRECT /auth/login?returnTo=%2Fvendor'],
  ])('sends a signed-out visitor to %s through %s', async (path, login) => {
    requestedPath = path;
    m.getSession.mockResolvedValue(null);
    await expect(VendorLayout({ children: <p>vendor page</p> })).rejects.toMatchObject({
      message: login,
    });
    requestedPath = null;
  });

  it('sends a visitor without a session to sign in and back to /vendor', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(VendorLayout({ children: null })).rejects.toThrow(
      'NEXT_REDIRECT /auth/login?returnTo=%2Fvendor',
    );
    expect(m.getVendorOnboarding).not.toHaveBeenCalled();
  });

  // P4: a customer session never sees the vendor screens, and no vendor API call is made for it.
  it('sends a customer session to / before any vendor API call', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    await expect(VendorLayout({ children: <p>vendor page</p> })).rejects.toThrow('NEXT_REDIRECT /');
    expect(m.redirect).toHaveBeenCalledWith('/');
    expect(m.getVendorOnboarding).not.toHaveBeenCalled();
  });

  it('renders the vendor pages with the vendor top bar for a vendor session', async () => {
    const s = session('vendor');
    m.getSession.mockResolvedValue(s);
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding());
    const html = renderToStaticMarkup(
      (await VendorLayout({ children: <p>vendor page</p> })) as ReactElement,
    );
    expect(m.redirect).not.toHaveBeenCalled();
    expect(m.getVendorOnboarding).toHaveBeenCalledWith(s);
    expect(html).toContain('vendor page');
    expect(html).toContain('Vendor portal');
    expect(html).toContain('data-testid="session-watch"');
  });

  // An idle no-access tab must also leave once an admin signs the person out (PROD-U40).
  it('watches the session on the no-access notice too', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    m.getVendorOnboarding.mockRejectedValue(new ApiError(403, 'forbidden'));
    const html = renderToStaticMarkup(
      (await VendorLayout({ children: <p>vendor page</p> })) as ReactElement,
    );
    expect(html).toContain('Your vendor account cannot use this page');
    expect(html).not.toContain('vendor page');
    expect(html).toContain('data-testid="session-watch"');
  });

  it('reads the company branding while the onboarding read is still pending, not after it', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    let finishOnboarding: (value: ReturnType<typeof sampleOnboarding>) => void = () => undefined;
    m.getVendorOnboarding.mockReturnValue(
      new Promise((resolve) => {
        finishOnboarding = resolve;
      }),
    );
    const rendering = VendorLayout({ children: <p>vendor page</p> });
    await vi.waitFor(() => expect(m.getBranding).toHaveBeenCalledTimes(1));
    finishOnboarding(sampleOnboarding());
    await rendering;
  });
});
