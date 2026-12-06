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
  usePathname: () => '/performance/cycles',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const people = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => people);
vi.mock('@/lib/grants', () => ({
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));
const api = vi.hoisted(() => ({ listPerformanceCycles: vi.fn() }));
vi.mock('@/lib/api-performance', () => api);

const { notFound } = await import('next/navigation');
const { default: PerformanceCyclesPage } = await import('./page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const USER = '00000000-0000-4000-8000-0000000000a1';
const CYCLE = '00000000-0000-4000-8000-0000000000c1';
const NOW = '2026-12-06T00:00:00.000Z';
const cycle = {
  id: CYCLE,
  name: 'Annual 2026',
  periodStart: '2026-01-01',
  periodEnd: '2026-12-31',
  templateVersionId: '00000000-0000-4000-8000-0000000000b2',
  status: 'self_review',
  selfDue: '2026-12-20',
  managerDue: '2027-01-10',
  releaseOn: null,
  openedAt: NOW,
  closedAt: null,
  createdBy: USER,
  version: 2,
  createdAt: NOW,
  updatedAt: NOW,
  templateName: 'Annual review',
  participants: 3,
  progress: {
    not_started: 3,
    self_submitted: 0,
    manager_submitted: 0,
    moderated: 0,
    released: 0,
    acknowledged: 0,
    finalised: 0,
  },
};
const viewer = (grants: [string, string][]) => ({
  grants: new Map(grants),
  employeeId: null,
  directReportCount: 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  api.listPerformanceCycles.mockResolvedValue([cycle]);
});

describe('Performance > Cycles', () => {
  it('PG2 the cycles page lists cycles for HR and is hidden from others', async () => {
    people.loadPeopleViewer.mockResolvedValue(viewer([['performance.manage', 'all']]));
    const html = renderToStaticMarkup((await PerformanceCyclesPage()) as ReactElement);
    const text = visible(html);
    const headers = [...html.matchAll(/<th[^>]*scope="col"[^>]*>(.*?)<\/th>/g)].map((m) =>
      visible(m[1] ?? '').trim(),
    );
    expect(headers).toEqual(['Cycle', 'Period', 'Phase', 'Reviews', 'Due']);
    expect(text).toContain('Annual 2026');
    expect(html).toContain(`href="/performance/cycles/${CYCLE}"`);
    expect(text).toContain('Self-review');
    expect(text).toContain('2026-12-20');
    expect(text).not.toContain('2027-01-10');
    expect(text).toContain('New cycle');
    expect(bff.requireStaffSession).toHaveBeenCalledWith('/performance/cycles');

    people.loadPeopleViewer.mockResolvedValue(viewer([['performance.read', 'own']]));
    await expect(PerformanceCyclesPage()).rejects.toThrow('NOT_FOUND');
    expect(notFound).toHaveBeenCalled();
  });
});
