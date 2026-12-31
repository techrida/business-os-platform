import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  portalGrantCheck: vi.fn(),
  getPortalQuoteRequest: vi.fn(),
  listCatalog: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn((): never => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => m.redirect(to),
  notFound: () => m.notFound(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/portal-grants', () => ({ portalGrantCheck: m.portalGrantCheck }));
vi.mock('@/lib/api-quote-requests', () => ({
  getPortalQuoteRequest: m.getPortalQuoteRequest,
  listPortalQuoteRequestCatalog: m.listCatalog,
}));

const { default: EditQuoteRequestPage } = await import('./page');

const ID = '10000000-0000-4000-8000-000000000001';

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

const request = (over: Record<string, unknown> = {}) => ({
  id: ID,
  requestNumber: 'RQ-2082/83-00001',
  status: 'requested',
  notes: 'Please deliver soon',
  currencyCode: 'NPR',
  createdAt: '2026-12-29T10:00:00.000Z',
  lines: [
    {
      id: '20000000-0000-4000-8000-000000000001',
      catalogItemId: null,
      itemName: 'Installation',
      quantity: '2',
      unitPrice: null,
      notes: null,
    },
  ],
  ...over,
});

const render = async (id = ID) =>
  renderToStaticMarkup(await EditQuoteRequestPage({ params: Promise.resolve({ id }) }));

beforeEach(() => {
  m.getSession.mockReset();
  m.portalGrantCheck.mockReset().mockResolvedValue(null);
  m.getPortalQuoteRequest.mockReset();
  m.listCatalog.mockReset().mockResolvedValue([]);
  m.redirect.mockClear();
  m.notFound.mockClear();
});

describe('(portal) edit quote request page', () => {
  it('sends a visitor without a session to sign in', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(render()).rejects.toThrow(
      `NEXT_REDIRECT /auth/login?returnTo=${encodeURIComponent(`/quotations/request/${ID}`)}`,
    );
    expect(m.getPortalQuoteRequest).not.toHaveBeenCalled();
  });

  it('sends a vendor session to /vendor', async () => {
    m.getSession.mockResolvedValue(session('vendor'));
    await expect(render()).rejects.toThrow('NEXT_REDIRECT /vendor');
    expect(m.getPortalQuoteRequest).not.toHaveBeenCalled();
  });

  it('tells a read-only customer they cannot edit quote requests', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.portalGrantCheck.mockResolvedValue(
      (permission: string) => permission !== 'portal.quotation.respond',
    );
    const html = await render();
    expect(html).toContain('cannot edit quote requests');
    expect(m.getPortalQuoteRequest).not.toHaveBeenCalled();
  });

  it('shows the edit form with the request items and notes filled in', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.getPortalQuoteRequest.mockResolvedValue(request());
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
    const html = await render();
    expect(m.getPortalQuoteRequest).toHaveBeenCalledWith(expect.anything(), ID);
    expect(html).toContain('Edit quote request');
    expect(html).toContain('RQ-2082/83-00001');
    expect(html).toContain('Installation');
    expect(html).toContain('Please deliver soon');
    expect(html).toContain('Save changes');
    expect(html).toContain('noValidate');
  });

  it.each([
    ['quoted', 'already been turned into a quotation'],
    ['dismissed', 'was closed by our team'],
  ])('shows a read-only notice for a %s request', async (status, message) => {
    m.getSession.mockResolvedValue(session('customer'));
    m.getPortalQuoteRequest.mockResolvedValue(request({ status }));
    const html = await render();
    expect(html).toContain('This quote request can no longer be edited');
    expect(html).toContain(message);
    expect(html).not.toContain('Edit quote request');
    expect(html).not.toContain('Save changes');
    expect(m.listCatalog).not.toHaveBeenCalled();
  });

  it('shows not found for a malformed or missing request', async () => {
    await expect(render('not-a-uuid')).rejects.toThrow('NEXT_NOT_FOUND');
    m.getSession.mockResolvedValue(session('customer'));
    m.getPortalQuoteRequest.mockRejectedValue(new ApiError(404, 'missing'));
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
