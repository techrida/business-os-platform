import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleOnboarding } from '@/components/vendor/vendor-fixtures';
import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

import { Redirect, vendorSession } from './_upload/test-kit';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getVendorOnboarding: vi.fn(),
  loadPortalTodos: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  usePathname: () => '/vendor',
}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api.vendor', () => ({ getVendorOnboarding: m.getVendorOnboarding }));
vi.mock('@/lib/portal-display', () => ({
  getPortalDisplay: () => Promise.resolve(DEFAULT_PORTAL_DISPLAY),
}));
vi.mock('@/lib/home/sources', () => ({ loadPortalTodos: m.loadPortalTodos }));

const { default: VendorHomePage } = await import('./page');

const render = async () => renderToStaticMarkup((await VendorHomePage()) as ReactElement);

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.getSession.mockResolvedValue(vendorSession());
  m.loadPortalTodos.mockResolvedValue([]);
});

describe('vendor home page', () => {
  it('an onboarding vendor keeps the onboarding page', async () => {
    m.getVendorOnboarding.mockResolvedValue(sampleOnboarding());
    const html = await render();
    expect(html).toContain('Your account');
    expect(html).toContain('Onboarding checklist');
    expect(m.loadPortalTodos).not.toHaveBeenCalled();
  });

  it('an approved vendor gets the to-do home', async () => {
    const session = vendorSession();
    m.getSession.mockResolvedValue(session);
    m.getVendorOnboarding.mockResolvedValue(
      sampleOnboarding({ status: 'approved', capability: 'full' }),
    );
    const html = await render();
    expect(html).toContain('>Home</h1>');
    expect(html).toContain('To do (0)');
    expect(html).toContain('Nothing needs you right now.');
    expect(m.loadPortalTodos).toHaveBeenCalledWith(session, 'vendor', false);
  });

  it('a refused onboarding read shows the no-access notice', async () => {
    m.getVendorOnboarding.mockRejectedValue(new ApiError(403, 'x'));
    const html = await render();
    expect(html).toContain('Your vendor account cannot use this page');
  });
});
