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
  getMe: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: m.getMe,
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => m.redirect(to),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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

const ME = {
  userId: 'zitadel-user-1',
  tenantId: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles: [],
  correlationId: 'c-1',
  id: '00000000-0000-4000-8000-000000000011',
  avatarDocumentId: null,
  displayName: 'Penny Pincher',
};

beforeEach(() => {
  m.getSession.mockReset();
  m.getVendorOnboarding.mockReset();
  m.getBranding.mockReset().mockResolvedValue(null);
  m.getMe.mockReset().mockResolvedValue({ ...ME, orgKind: 'vendor' });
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

  it('renders the vendor pages with the vendor sidebar for a vendor session', async () => {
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
    expect(html).toContain('aria-label="Vendor portal"');
    expect(html).toContain('action="/auth/logout"');
    expect(html).not.toContain('Source code (AGPL-3.0)');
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

  // The account button: the caller's own picture and name, from /v1/me.
  it("puts the signed-in person's account button in the sidebar", async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding());
    const html = renderToStaticMarkup(
      (await VendorLayout({ children: <p>vendor page</p> })) as ReactElement,
    );
    expect(html).toContain('Penny Pincher');
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"/);
  });

  it('still renders the pages, without the account button, when /v1/me cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.getSession.mockResolvedValue(session('vendor'));
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding());
    m.getMe.mockRejectedValue(
      Object.assign(new Error('secret-token in message'), { name: 'ApiError' }),
    );
    const html = renderToStaticMarkup(
      (await VendorLayout({ children: <p>vendor page</p> })) as ReactElement,
    );
    expect(html).toContain('vendor page');
    expect(html).not.toContain('aria-haspopup="dialog"');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
    warn.mockRestore();
  });
});
