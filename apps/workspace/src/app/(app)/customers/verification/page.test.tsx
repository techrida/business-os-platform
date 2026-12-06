import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  listVerificationCasePage: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/components/p2/customers/api', () => ({
  listVerificationCasePage: mocks.listVerificationCasePage,
}));
// The filter bar is a client component that needs the app router; it has its own test.
vi.mock('../../verification/verification-filters', () => ({ VerificationFilters: () => null }));

import CustomerVerificationPage from './page';

const kase = {
  id: '33333333-3333-4333-8333-333333333331',
  partyId: '11111111-1111-4111-8111-111111111111',
  partyKind: 'customer',
  partyName: 'Himal Traders',
  status: 'submitted',
  checklist: [],
  reviewedBy: null,
  decidedAt: null,
  decisionNote: null,
  version: 1,
};

/** The opening tag of the first link whose text is `text`. */
const linkTag = (html: string, text: string) =>
  html.match(new RegExp(`<a[^>]*>${text}</a>`))?.[0] ?? '';

const render = async () =>
  renderToStaticMarkup(await CustomerVerificationPage({ searchParams: Promise.resolve({}) }));

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 't', roles: ['founder'] });
  mocks.getPermissionCheck.mockReset().mockResolvedValue(() => true);
  mocks.listVerificationCasePage.mockReset().mockResolvedValue({ items: [kase], total: 1 });
});

it('lists customer cases inside the Customers hub', async () => {
  const html = await render();
  expect(mocks.requireStaffSession).toHaveBeenCalledWith('/customers/verification');
  expect(mocks.listVerificationCasePage).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ partyKind: ['customer'] }),
  );
  expect(html).toMatch(/<h1[^>]*>Verification<\/h1>/);
  expect(linkTag(html, 'Verification')).toContain('href="/customers/verification"');
  expect(linkTag(html, 'Verification')).toContain('aria-current="page"');
  expect(linkTag(html, 'Customers')).toContain('href="/customers"');
  expect(html).toContain('Himal Traders');
  expect(html).toContain('Review customer documents and track verification decisions.');
});

it('tells a person without the permission so', async () => {
  mocks.listVerificationCasePage.mockRejectedValue(new ApiError(403, 'forbidden', {}));
  mocks.getPermissionCheck.mockResolvedValue(() => false);
  const html = await render();
  expect(html).toContain('Your roles do not include verification');
  expect(html).not.toContain('<nav');
});
