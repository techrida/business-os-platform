import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  listPortalQuotations: vi.fn(),
  listPortalQuoteRequests: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => m.redirect(to) }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  listPortalQuotations: m.listPortalQuotations,
}));
vi.mock('@/lib/api-quote-requests', () => ({
  listPortalQuoteRequests: m.listPortalQuoteRequests,
}));

const { default: QuotationsPage } = await import('./page');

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
  m.listPortalQuotations.mockReset();
  m.listPortalQuoteRequests.mockReset().mockResolvedValue([]);
  m.redirect.mockClear();
});

describe('(portal) quotations page', () => {
  it('sends a visitor without a session to sign in', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(QuotationsPage()).rejects.toThrow(
      'NEXT_REDIRECT /auth/login?returnTo=%2Fquotations',
    );
    expect(m.listPortalQuotations).not.toHaveBeenCalled();
  });

  // A vendor opening `/` goes to its own screens; it must never reach /no-access or the API.
  it('sends a vendor session to /vendor without calling the API', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    await expect(QuotationsPage()).rejects.toThrow('NEXT_REDIRECT /vendor');
    expect(m.listPortalQuotations).not.toHaveBeenCalled();
  });

  it('lists the quotations of a customer session', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.listPortalQuotations.mockResolvedValue([]);
    await QuotationsPage();
    expect(m.listPortalQuotations).toHaveBeenCalledOnce();
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it('merges open quote requests into the quotations table with Requested and an Edit link', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.listPortalQuotations.mockResolvedValue([]);
    m.listPortalQuoteRequests.mockResolvedValue([
      {
        id: '10000000-0000-4000-8000-000000000001',
        requestNumber: 'RQ-2082/83-00001',
        status: 'requested',
        notes: null,
        currencyCode: 'NPR',
        createdAt: '2026-12-29T10:00:00.000Z',
        lines: [
          {
            id: '20000000-0000-4000-8000-000000000001',
            catalogItemId: null,
            itemName: 'Steel pipe',
            quantity: '2',
            unitPrice: '120.50',
            notes: null,
          },
        ],
      },
      {
        id: '10000000-0000-4000-8000-000000000002',
        requestNumber: 'RQ-2082/83-00002',
        status: 'quoted',
        notes: null,
        currencyCode: 'NPR',
        createdAt: '2026-12-28T10:00:00.000Z',
        lines: [],
      },
    ]);
    const html = renderToStaticMarkup(await QuotationsPage());
    expect(html).toContain('Request a quote');
    expect(html).toContain('href="/quotations/request"');
    expect(html).not.toContain('Quote requests');
    expect(html).not.toContain('No quotations yet');
    expect(html).toContain('RQ-2082/83-00001');
    expect(html).toContain('Requested');
    expect(html).toContain('href="/quotations/request/10000000-0000-4000-8000-000000000001"');
    expect(html).toContain('Edit');
    expect(html).not.toContain('RQ-2082/83-00002');
  });

  it('shows the empty state only when both quotations and quote requests are empty', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.listPortalQuotations.mockResolvedValue([]);
    m.listPortalQuoteRequests.mockResolvedValue([]);
    const html = renderToStaticMarkup(await QuotationsPage());
    expect(html).toContain('No quotations yet');
  });
});
