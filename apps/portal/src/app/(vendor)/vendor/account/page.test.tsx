import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleOnboarding } from '@/components/vendor/vendor-fixtures';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

import { Redirect, vendorSession } from '../_upload/test-kit';

const m = vi.hoisted(() => ({ getSession: vi.fn(), getVendorOnboarding: vi.fn() }));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  usePathname: () => '/vendor/account',
}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api.vendor', () => ({ getVendorOnboarding: m.getVendorOnboarding }));
vi.mock('@/lib/portal-display', () => ({
  getPortalDisplay: () => Promise.resolve(DEFAULT_PORTAL_DISPLAY),
}));

const { default: AccountPage } = await import('./page');

const render = async () => renderToStaticMarkup((await AccountPage()) as ReactElement);

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.getSession.mockResolvedValue(vendorSession());
});

describe('vendor account page', () => {
  it('the account page shows the papers and both tabs to a full vendor', async () => {
    m.getVendorOnboarding.mockResolvedValue(
      sampleOnboarding({ status: 'approved', capability: 'full' }),
    );
    const html = await render();
    expect(html).toContain('>Account</h1>');
    expect(html).toContain('aria-label="Account"');
    expect(html).toContain('>Company papers</a>');
    expect(html).toContain('href="/vendor/onboarding/upload"');
    expect(html).toContain('>Bank account</a>');
    expect(html).toContain('Onboarding checklist');
  });

  it('a read-only vendor sees no bank tab', async () => {
    m.getVendorOnboarding.mockResolvedValue(
      sampleOnboarding({ status: 'suspended', capability: 'read_only' }),
    );
    const html = await render();
    expect(html).not.toContain('href="/vendor/bank-account"');
  });
});
