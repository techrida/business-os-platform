import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const staff = vi.hoisted(() => ({
  session: { accessToken: 't', orgKind: 'staff', roles: ['management'] } as Session,
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(staff.session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map([['memo.read', 'all']])),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
const kernel = vi.hoisted(() => ({ getMemoDirectory: vi.fn() }));
vi.mock('@/lib/api-kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-kernel')>();
  return { failureOf: actual.failureOf, getMemoDirectory: kernel.getMemoDirectory };
});
vi.mock('@/lib/memo-working-draft', () => ({ memoDraftAccount: vi.fn() }));
vi.mock('../actions', () => ({ createMemoAction: vi.fn() }));
vi.mock('../memo-form', () => ({ MemoForm: () => null }));

const { default: NewMemoPage } = await import('./page');

describe('the new memo page', () => {
  it('shows a notice without memo.create and never reads the directory', async () => {
    const html = renderToStaticMarkup((await NewMemoPage()) as ReactElement);

    expect(html).toContain('Your roles do not include creating memos');
    expect(html).toContain('href="/memos"');
    expect(kernel.getMemoDirectory).not.toHaveBeenCalled();
  });
});
