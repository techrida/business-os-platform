import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const staff = vi.hoisted(() => ({
  session: { accessToken: 't', orgKind: 'staff', roles: ['sales'] } as Session,
  grants: new Map<string, string>(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(staff.session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(staff.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('./memo-summary', () => ({ MemoSummary: () => null }));
vi.mock('./memo-list', () => ({ MemoList: () => null, MemoListSkeleton: () => null }));
vi.mock('./memo-filters', () => ({ MemoFilters: () => null }));

const { default: MemosPage } = await import('./page');

describe('the memos page header', () => {
  it.each([
    [['memo.create'], true],
    [['memo.read'], false],
  ])('shows New memo only with memo.create (%j)', async (held, offered) => {
    staff.grants = new Map(held.map((p) => [p, 'all']));
    const html = renderToStaticMarkup(
      (await MemosPage({ searchParams: Promise.resolve({}) })) as ReactElement,
    );

    expect(html.includes('href="/memos/new"')).toBe(offered);
  });
});
