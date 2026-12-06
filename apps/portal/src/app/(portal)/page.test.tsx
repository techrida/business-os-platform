import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  loadPortalTodos: vi.fn(),
  homeProjects: vi.fn(),
  recentDocuments: vi.fn(),
  redirect: vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => m.redirect(to) }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/portal-display', () => ({
  getPortalDisplay: () => Promise.resolve(DEFAULT_PORTAL_DISPLAY),
}));
vi.mock('@/lib/home/sources', () => ({ loadPortalTodos: m.loadPortalTodos }));
vi.mock('@/lib/home/projects', () => ({
  homeProjects: m.homeProjects,
  recentDocuments: m.recentDocuments,
}));

const { default: HomePage } = await import('./page');

const session = (orgKind: Session['orgKind'], roles: string[] = []): Session => ({
  id: 's'.repeat(43),
  sub: 'user-1',
  orgId: 'org-1',
  orgKind,
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles,
  accessToken: 'access',
  accessExp: 1_900_000_000,
  createdAt: 1,
  lastSeenAt: 1,
});

const project = {
  id: '00000000-0000-4000-8000-0000000000p1',
  code: 'PRJ-7',
  name: 'Head office fit-out',
  status: 'in_progress',
  plannedStart: null,
  plannedEnd: null,
  progressPct: 40,
  projectManagerName: 'Pat',
};

beforeEach(() => {
  for (const fn of [m.getSession, m.loadPortalTodos, m.homeProjects, m.recentDocuments]) {
    fn.mockReset();
  }
  m.redirect.mockClear();
  m.loadPortalTodos.mockResolvedValue([
    {
      id: 'core.invoices-due:i-1',
      title: 'Invoice I-1 due today',
      href: '/payments/new?invoice=i-1',
    },
  ]);
  m.homeProjects.mockResolvedValue([project]);
  m.recentDocuments.mockResolvedValue([
    {
      document: {
        id: 'd-1',
        documentId: 'doc-1',
        kind: 'purchase_order',
        fileName: 'floor-plan.pdf',
        sharedBy: 'Pat',
        createdAt: '2026-12-01T05:00:00Z',
      },
      project,
    },
  ]);
});

describe('(portal) customer home page', () => {
  it('the customer home shows the to-do list, projects and recent documents in order', async () => {
    const s = session('customer');
    m.getSession.mockResolvedValue(s);
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = renderToStaticMarkup(await HomePage());
    const order = [
      '>Home</h1>',
      'To do (1)',
      'Your projects',
      '40% of milestones signed off',
      'Recent documents',
      'floor-plan.pdf',
    ].map((text) => html.indexOf(text));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(m.loadPortalTodos).toHaveBeenCalledWith(s, 'customer', false);
  });

  it('the admin flag reaches the to-do loader', async () => {
    const s = session('customer', ['customer_admin']);
    m.getSession.mockResolvedValue(s);
    await HomePage();
    expect(m.loadPortalTodos).toHaveBeenCalledWith(s, 'customer', true);
  });

  it('no session signs in, a vendor goes to /vendor', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(HomePage()).rejects.toThrow('NEXT_REDIRECT /auth/login?returnTo=%2F');
    m.getSession.mockResolvedValue(session('vendor'));
    await expect(HomePage()).rejects.toThrow('NEXT_REDIRECT /vendor');
    expect(m.loadPortalTodos).not.toHaveBeenCalled();
  });

  it('a refused project read hides the project sections only', async () => {
    m.getSession.mockResolvedValue(session('customer'));
    m.homeProjects.mockRejectedValue(new ApiError(403, 'x'));
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = renderToStaticMarkup(await HomePage());
    expect(html).toContain('To do (');
    expect(html).not.toContain('Your projects');
    expect(html).not.toContain('Recent documents');
    expect(m.recentDocuments).not.toHaveBeenCalled();
  });
});
