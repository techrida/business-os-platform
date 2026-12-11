import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  listCustomers: vi.fn(),
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
}));
vi.mock('@/components/p2/customers/api', () => ({ listCustomers: mocks.listCustomers }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('./_components/statement-form', () => ({ StatementForm: () => null }));
import Page from './page';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ roles: ['founder'] });
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.listCustomers.mockResolvedValue({ items: [] });
});
it('draws the Statements tab of the Receivables hub', async () => {
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  expect(html).toMatch(
    /href="\/receivables\/statements"[^>]*aria-current="page"|aria-current="page"[^>]*href="\/receivables\/statements"/,
  );
  expect(html).toContain('Statements');
});
it('tells a person without ar.read and calls nothing', async () => {
  mocks.getPermissionCheck.mockResolvedValue(() => false);
  const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
  expect(html).toContain('Your roles do not include receivables');
  expect(mocks.listCustomers).not.toHaveBeenCalled();
});
