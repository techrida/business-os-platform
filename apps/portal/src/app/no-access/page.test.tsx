import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => m.redirect(to) }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));

const { default: NoAccessPage } = await import('./page');

const session = (orgKind: Session['orgKind']): Session => ({
  id: 's'.repeat(43),
  sub: 'user-1',
  orgId: 'org-1',
  orgKind,
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles: [orgKind === 'customer' ? 'customer_user' : 'vendor_user'],
  accessToken: 'access',
  accessExp: 1_900_000_000,
  createdAt: 1,
  lastSeenAt: 1,
});

beforeEach(() => {
  m.getSession.mockReset();
  m.redirect.mockClear();
});

// It used to redirect anyone with a session to `/`. For a vendor that looped (`/` sends vendors
// on to /vendor), and for a customer whose landing page the API refused it bounced back here.
describe('/no-access', () => {
  it.each([null, { ...session('customer'), partyId: null }])(
    'shows the setup notice when the account has no company link',
    async (account) => {
      m.getSession.mockResolvedValue(account);
      const html = renderToStaticMarkup(await NoAccessPage());
      expect(html).toContain('Your account is not set up yet');
      expect(html).toContain('not linked to a company record');
      expect(html).toContain('action="/auth/logout"');
      expect(m.redirect).not.toHaveBeenCalled();
    },
  );

  it('keeps the sign-out recovery notice when the session store is unavailable', async () => {
    m.getSession.mockRejectedValue(new Error('Valkey unavailable'));
    const html = renderToStaticMarkup(await NoAccessPage());
    expect(html).toContain('Your account is not set up yet');
    expect(html).toContain('action="/auth/logout"');
    expect(html).toContain('method="post"');
    expect(m.redirect).not.toHaveBeenCalled();
  });

  it.each(['customer', 'vendor'] as const)(
    'shows a page-access notice for a linked %s',
    async (kind) => {
      m.getSession.mockResolvedValue(session(kind));
      const html = renderToStaticMarkup(await NoAccessPage());
      expect(html).toContain('You do not have access to this page');
      expect(html).not.toContain('not linked to a company record');
      expect(html).toContain('action="/auth/logout"');
      expect(html).toContain('method="post"');
      expect(m.redirect).not.toHaveBeenCalled();
    },
  );
});
