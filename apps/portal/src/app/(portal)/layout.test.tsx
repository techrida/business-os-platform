import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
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
  usePathname: () => '/',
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
vi.mock('@/lib/api-branding', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-branding')>()),
  getBranding: m.getBranding,
}));

const { default: PortalLayout } = await import('./layout');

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
  m.getBranding.mockReset();
  m.getBranding.mockResolvedValue(null);
  m.getMe.mockReset().mockResolvedValue({ ...ME, orgKind: 'customer' });
  m.redirect.mockClear();
});

describe('(portal) layout', () => {
  it.each([
    ['/projects/7?tab=files', 'NEXT_REDIRECT /auth/login?returnTo=%2Fprojects%2F7%3Ftab%3Dfiles'],
    ['/invoices/inv-1', 'NEXT_REDIRECT /auth/login?returnTo=%2Finvoices%2Finv-1'],
    ['/quotations?q=50%25', 'NEXT_REDIRECT /auth/login?returnTo=%2Fquotations%3Fq%3D50%2525'],
    ['//evil.example', 'NEXT_REDIRECT /auth/login?returnTo=%2F'],
    ['/%5cevil.example', 'NEXT_REDIRECT /auth/login?returnTo=%2F'],
  ])('sends a signed-out visitor to %s through %s', async (path, login) => {
    requestedPath = path;
    m.getSession.mockResolvedValue(null);
    await expect(PortalLayout({ children: <p>page</p> })).rejects.toMatchObject({ message: login });
    requestedPath = null;
  });

  it('sends a visitor without a session to sign in', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(PortalLayout({ children: null })).rejects.toThrow(
      'NEXT_REDIRECT /auth/login?returnTo=%2F',
    );
  });

  // P4: a vendor session never sees the customer pages; it goes to the vendor screens.
  it('sends a vendor session to /vendor', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    await expect(PortalLayout({ children: <p>customer page</p> })).rejects.toThrow(
      'NEXT_REDIRECT /vendor',
    );
  });

  it('renders the customer pages for a customer session', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    const html = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(m.redirect).not.toHaveBeenCalled();
    expect(html).toContain('customer page');
    expect(html).toContain('action="/auth/logout"');
  });

  it.each(['customer_admin', 'customer_user'])('renders the shell for %s', async (role) => {
    m.getSession.mockResolvedValue({ ...session('customer'), roles: [role] });
    const html = renderToStaticMarkup(await PortalLayout({ children: <main /> }));
    expect(html).toContain('aria-label="Customer portal"');
    expect(html).toContain('href="/projects"');
    expect(html.includes('href="/users"')).toBe(role === 'customer_admin');
    expect(html.includes('href="/kyb"')).toBe(role === 'customer_admin');
    expect(html).toContain('action="/auth/logout"');
    expect(html).not.toContain('Source code (AGPL-3.0)');
  });

  // X-C01: KYB and Users need the customer_admin role and, when /v1/me sends grants, portal.users.manage.
  it('shows KYB and Users only to a customer admin who holds portal.users.manage', async () => {
    const withGrants = (roles: string[], permissions: string[]) => {
      m.getSession.mockResolvedValue({ ...session('customer'), roles });
      m.getMe.mockResolvedValue({
        ...ME,
        orgKind: 'customer',
        permissions: permissions.map((permission) => ({ permission, scope: 'customer_org' })),
      });
    };
    const link = async (href: string) =>
      renderToStaticMarkup(await PortalLayout({ children: <main /> })).includes(`href="${href}"`);

    withGrants(['customer_admin'], ['portal.users.manage']);
    expect(await link('/kyb')).toBe(true);
    expect(await link('/users')).toBe(true);
    withGrants(['customer_admin'], []);
    expect(await link('/kyb')).toBe(false);
    expect(await link('/users')).toBe(false);
    withGrants(['customer_user'], ['portal.users.manage']);
    expect(await link('/kyb')).toBe(false);
    expect(await link('/users')).toBe(false);
  });

  // R6Q20: the company logo is in the sidebar, through the same-origin proxy, with the company name as its alt text.
  it('shows the company logo in the sidebar, and the product name when there is none', async () => {
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const documentId = '22222222-2222-4222-8222-222222222222';
    m.getSession.mockResolvedValue(session('customer'));
    m.getBranding.mockResolvedValue({ displayName: 'Techrida', logo: { tenantId, documentId } });
    const withLogo = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(withLogo).toContain(`src="/brand/logo/${tenantId}"`);
    expect(withLogo).toContain('alt="Techrida"');

    m.getBranding.mockResolvedValue({ displayName: 'Techrida', logo: null });
    const nameOnly = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(nameOnly).not.toContain('<img');
    expect(nameOnly).toContain('Techrida');

    m.getBranding.mockResolvedValue(null);
    const none = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(none).not.toContain('<img');
    expect(none).toContain('Business OS');
  });

  // The account button: the caller's own picture and name, from /v1/me.
  it("puts the signed-in person's account button in the sidebar", async () => {
    m.getSession.mockResolvedValue(session('customer'));
    const html = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(html).toContain('Penny Pincher');
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"/);
  });

  it('still renders the pages, without the account button, when /v1/me cannot be read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.getSession.mockResolvedValue(session('customer'));
    m.getMe.mockRejectedValue(
      Object.assign(new Error('secret-token in message'), { name: 'ApiError' }),
    );
    const html = renderToStaticMarkup(
      (await PortalLayout({ children: <p>customer page</p> })) as ReactElement,
    );
    expect(html).toContain('customer page');
    expect(html).not.toContain('aria-haspopup="dialog"');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-token');
    warn.mockRestore();
  });
});
