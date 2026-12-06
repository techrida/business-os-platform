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

describe('staff-only page', () => {
  beforeEach(() => m.getSession.mockReset());

  it('offers a sign-in with a different account above sign out', async () => {
    m.getSession.mockResolvedValue(session({ orgKind: 'customer', roles: ['customer_user'] }));

    const html = renderToStaticMarkup(await Page());

    expect(html).toContain('href="/auth/login?prompt=login"');
    expect(html).toContain('Sign in with a different account');
    expect(html).toContain('action="/auth/logout"');
    expect(html).toContain('Sign out');
    expect(html.indexOf('href="/auth/login?prompt=login"')).toBeLessThan(
      html.indexOf('action="/auth/logout"'),
    );
  });

  it('still sends staff to the workspace and a visitor without a session to sign-in', async () => {
    m.getSession.mockResolvedValueOnce(session({ orgKind: 'staff', roles: ['sales'] }));
    await expect(Page()).rejects.toThrow(/^redirect \/$/);

    m.getSession.mockResolvedValueOnce(null);
    await expect(Page()).rejects.toThrow('redirect /auth/login?returnTo=%2Fstaff-only');
  });
});
