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
vi.mock('@/lib/api-kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-kernel')>();
  return {
    failureOf: actual.failureOf,
    listMemos: () => Promise.resolve({ items: [], nextCursor: null, total: 0 }),
  };
});

const { MemoList } = await import('./memo-list');

describe('the memo list when empty', () => {
  it.each([
    [['memo.create'], true],
    [['memo.read'], false],
  ])('offers New memo in the empty list only with memo.create (%j)', async (held, offered) => {
    staff.grants = new Map(held.map((p) => [p, 'all']));
    const html = renderToStaticMarkup((await MemoList({ params: {} })) as ReactElement);

    expect(html).toContain('No memos yet');
    expect(html.includes('href="/memos/new"')).toBe(offered);
  });
});
