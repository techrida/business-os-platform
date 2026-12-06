import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const staff = vi.hoisted(() => ({
  session: { accessToken: 't', orgKind: 'staff', roles: ['management'] } as Session,
  grants: new Map<string, string>(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: () => Promise.resolve(staff.session) }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(staff.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
const reads = vi.hoisted(() => ({
  listLeadCreateOwners: vi.fn(),
  getMe: vi.fn(),
  loadEnabledCurrencies: vi.fn(),
}));
vi.mock('@/components/p2/crm/crm-api', () => ({
  listLeadCreateOwners: reads.listLeadCreateOwners,
}));
vi.mock('@/lib/api', () => ({ getMe: reads.getMe }));
vi.mock('@/lib/enabled-currencies.server', () => ({
  loadEnabledCurrencies: reads.loadEnabledCurrencies,
}));
vi.mock('../actions', () => ({ createLeadAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { default: NewLeadPage } = await import('./page');

const NOTICE = 'Your roles do not include adding leads';

beforeEach(() => {
  vi.clearAllMocks();
  reads.loadEnabledCurrencies.mockResolvedValue(['NPR']);
});

describe('the create lead page', () => {
  it('shows a notice and loads nothing without crm.lead.write', async () => {
    staff.grants = new Map([['crm.lead.read', 'own']]);
    const html = renderToStaticMarkup((await NewLeadPage()) as ReactElement);

    expect(html).toContain(NOTICE);
    expect(html).toContain('href="/leads"');
    expect(html).not.toContain('<form');
    expect(reads.listLeadCreateOwners).not.toHaveBeenCalled();
    expect(reads.getMe).not.toHaveBeenCalled();
    expect(reads.loadEnabledCurrencies).not.toHaveBeenCalled();
  });

  it('renders the form with crm.lead.write', async () => {
    staff.grants = new Map([['crm.lead.write', 'own']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    const html = renderToStaticMarkup((await NewLeadPage()) as ReactElement);

    expect(html).not.toContain(NOTICE);
  });
});
