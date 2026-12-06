import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({ getSession: vi.fn() }));

vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error('redirect ' + to);
  }),
}));
vi.mock('@/lib/env', () => ({ getFooterLinks: () => ({}) }));

const { default: Page } = await import('./page');

const session = (fields: Pick<Session, 'orgKind' | 'roles'>) => fields as Session;

describe('no-access page', () => {
  beforeEach(() => m.getSession.mockReset());

  it('offers a sign-in with a different account without a session', async () => {
    m.getSession.mockResolvedValue(null);

    const html = renderToStaticMarkup(await Page());

    expect(html).toContain('href="/auth/login?prompt=login"');
    expect(html).toContain('Sign in with a different account');
    expect(html).toContain('Sign out');
  });

  it('still sends staff with a role home and non-staff to staff-only', async () => {
    m.getSession.mockResolvedValueOnce(session({ orgKind: 'staff', roles: ['sales'] }));
    await expect(Page()).rejects.toThrow(/^redirect \/$/);

    m.getSession.mockResolvedValueOnce(session({ orgKind: 'customer', roles: [] }));
    await expect(Page()).rejects.toThrow(/^redirect \/staff-only$/);
  });
});
