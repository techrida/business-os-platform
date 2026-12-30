import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  portalGrantCheck: vi.fn(),
  listCatalog: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => m.redirect(to),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/portal-grants', () => ({ portalGrantCheck: m.portalGrantCheck }));
vi.mock('@/lib/api-quote-requests', () => ({
  listPortalQuoteRequestCatalog: m.listCatalog,
}));

const { default: RequestQuotePage } = await import('./page');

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
  m.portalGrantCheck.mockReset().mockResolvedValue(null);
  m.listCatalog.mockReset().mockResolvedValue([]);
  m.redirect.mockClear();
});

describe('(portal) request a quote page', () => {
  it('sends a visitor without a session to sign in', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(RequestQuotePage()).rejects.toThrow(
      'NEXT_REDIRECT /auth/login?returnTo=%2Fquotations%2Frequest',
    );
    expect(m.listCatalog).not.toHaveBeenCalled();
  });

  it('sends a vendor session to /vendor without calling the API', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    await expect(RequestQuotePage()).rejects.toThrow('NEXT_REDIRECT /vendor');
    expect(m.listCatalog).not.toHaveBeenCalled();
  });

  it('tells a read-only customer they cannot request a quote', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.portalGrantCheck.mockResolvedValue(
      (permission: string) => permission !== 'portal.quotation.respond',
    );
    const html = renderToStaticMarkup(await RequestQuotePage());
    expect(html).toContain('cannot request one');
    expect(m.listCatalog).not.toHaveBeenCalled();
  });

  it('renders the request form with the visible catalogue', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.listCatalog.mockResolvedValue([
      {
        id: '1b000000-0000-4000-8000-000000000001',
        code: 'ITEM-1',
        name: 'Steel pipe',
        unitName: 'nos',
        unitPrice: '120.50',
        currencyCode: 'NPR',
      },
    ]);
    const html = renderToStaticMarkup(await RequestQuotePage());
    expect(html).toContain('Request a quote');
    expect(html).toContain('Estimated total');
    expect(html).toContain('Item 1');
    expect(html).toContain('To be quoted');
    expect(html).toContain('Submit quote request');
    expect(m.listCatalog).toHaveBeenCalledOnce();
    expect(m.redirect).not.toHaveBeenCalled();
  });
});
