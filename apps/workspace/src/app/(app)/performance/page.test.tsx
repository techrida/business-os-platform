import type { PerformanceReviewListItemDto } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  usePathname: () => '/performance',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const people = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => people);
vi.mock('@/lib/grants', () => ({
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));
const api = vi.hoisted(() => ({ listPerformanceReviews: vi.fn() }));
vi.mock('@/lib/api-performance', () => api);

const { default: PerformancePage, metadata } = await import('./page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const REVIEW_MINE = '00000000-0000-4000-8000-0000000000d1';
const REVIEW_FEEDBACK = '00000000-0000-4000-8000-0000000000d2';
const CYCLE = '00000000-0000-4000-8000-0000000000c1';
const EMP = '00000000-0000-4000-8000-0000000000e1';

const mineItem: PerformanceReviewListItemDto = {
  id: REVIEW_MINE,
  cycleId: CYCLE,
  cycleName: 'Annual review 2026',
  employee: { id: EMP, employeeNo: 'E-001', displayName: 'Anita Break', userId: null },
  manager: null,
  status: 'not_started',
  dueOn: null,
  myTurn: true,
};
const feedbackItem: PerformanceReviewListItemDto = {
  ...mineItem,
  id: REVIEW_FEEDBACK,
  cycleName: 'Project feedback 2026',
  status: 'self_submitted',
  myTurn: true,
};

const viewer = {
  grants: new Map<string, string>([['performance.read', 'own']]),
  employeeId: EMP,
  directReportCount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  people.loadPeopleViewer.mockResolvedValue(viewer);
  api.listPerformanceReviews.mockImplementation((_session: Session, query: { view?: string }) =>
    Promise.resolve(
      query.view === 'feedback'
        ? { items: [feedbackItem], total: 1 }
        : { items: [mineItem], total: 1 },
    ),
  );
});

describe('Performance page', () => {
  it('PG1 Performance lists my reviews and the feedback asked of me', async () => {
    expect(metadata.title).toBe('Performance · Business OS');
    const html = renderToStaticMarkup((await PerformancePage()) as ReactElement);
    const text = visible(html);
    expect(text).toContain('Performance');
    expect(text).toContain('My reviews');
    expect(text).toContain('Feedback requested from you');
    expect(api.listPerformanceReviews).toHaveBeenCalledWith(session, { view: 'mine', limit: 50 });
    expect(api.listPerformanceReviews).toHaveBeenCalledWith(session, {
      view: 'feedback',
      limit: 50,
    });

    api.listPerformanceReviews.mockImplementation((_session: Session, query: { view?: string }) =>
      Promise.resolve(
        query.view === 'feedback'
          ? { items: [], total: 0 }
          : { items: [mineItem], total: 1 },
      ),
    );
    const without = renderToStaticMarkup((await PerformancePage()) as ReactElement);
    expect(visible(without)).toContain('My reviews');
    expect(visible(without)).not.toContain('Feedback requested from you');
  });
});
