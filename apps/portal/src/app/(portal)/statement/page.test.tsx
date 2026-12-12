import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({ getSession: vi.fn(), getPortalStatementStatus: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSession: mocks.getSession }));
vi.mock('@/lib/api.billing', () => ({ getPortalStatementStatus: mocks.getPortalStatementStatus }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/statement',
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
import Page from './page';
beforeEach(() => {
  mocks.getSession.mockResolvedValue({ accessToken: 'test' });
});
it('is not found while the company does not offer the statement', async () => {
  mocks.getPortalStatementStatus.mockResolvedValue({ enabled: false });
  await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
});
it('shows the Statement page with From, To and the button', async () => {
  mocks.getPortalStatementStatus.mockResolvedValue({ enabled: true });
  const html = renderToStaticMarkup(await Page());
  for (const text of ['<h1', 'Statement', 'From', 'To', 'Download statement'])
    expect(html).toContain(text);
});
