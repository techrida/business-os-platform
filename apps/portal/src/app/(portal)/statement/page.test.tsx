import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getPortalStatementStatus: vi.fn(),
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
  usePathname: () => '/statement',
}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api.billing', () => ({
  getPortalStatementStatus: m.getPortalStatementStatus,
}));

const { default: StatementPage } = await import('./page');

beforeEach(() => {
  vi.clearAllMocks();
  m.getSession.mockResolvedValue({ accessToken: 'test-token' });
});

describe('portal statement', () => {
  it('is not found while the company does not offer the statement', async () => {
    m.getPortalStatementStatus.mockResolvedValue({ enabled: false });
    await expect(StatementPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('shows the Statement page with From, To and the button', async () => {
    m.getPortalStatementStatus.mockResolvedValue({ enabled: true });
    const html = renderToStaticMarkup(await StatementPage());
    expect(html).toContain('<h1');
    expect(html).toContain('Statement');
    expect(html).toContain('From');
    expect(html).toContain('To');
    expect(html).toContain('Download statement');
  });
});
