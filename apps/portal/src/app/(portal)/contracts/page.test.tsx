import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getPortalDisplay: vi.fn(),
  listPortalContracts: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => m.redirect(to) }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: m.getPortalDisplay }));
vi.mock('@/lib/api.contracts', () => ({ listPortalContracts: m.listPortalContracts }));

const { default: ContractsPage } = await import('./page');

const session: Session = {
  id: 's'.repeat(43),
  sub: 'user-1',
  orgId: 'org-1',
  orgKind: 'customer',
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles: [],
  accessToken: 'access',
  accessExp: 1_900_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

beforeEach(() => {
  m.getSession.mockReset();
  m.getPortalDisplay.mockReset();
  m.listPortalContracts.mockReset();
  m.redirect.mockClear();
  m.getSession.mockResolvedValue(session);
  m.getPortalDisplay.mockResolvedValue(undefined);
});

describe('portal contracts page', () => {
  it('says when there are no contracts', async () => {
    m.listPortalContracts.mockResolvedValue({ items: [], total: 0 });
    const html = renderToStaticMarkup(
      await ContractsPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toMatch(/<h1[^>]*>Contracts<\/h1>/);
    expect(html).toContain('No contracts yet.');
  });

  it('sends a caller without the grant to no-access', async () => {
    m.listPortalContracts.mockRejectedValue(new ApiError(403, 'forbidden'));

    await expect(ContractsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow(
      'NEXT_REDIRECT /no-access',
    );
    expect(m.redirect).toHaveBeenCalledWith('/no-access');
  });
});
