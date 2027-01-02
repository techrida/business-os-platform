import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const staff = vi.hoisted(() => ({
  session: { accessToken: 't', orgKind: 'staff', roles: ['management'] } as Session,
  grants: new Map<string, string>(),
  requireStaffSession: vi.fn<(path: string) => void>(),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: (path: string) => {
    staff.requireStaffSession(path);
    return Promise.resolve(staff.session);
  },
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(staff.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
const reads = vi.hoisted(() => ({
  listLeadCreateOwners: vi.fn(),
  getMe: vi.fn(),
  loadEnabledCurrencies: vi.fn(),
  getCustomer: vi.fn(),
}));
vi.mock('@/components/p2/crm/crm-api', () => ({
  listLeadCreateOwners: reads.listLeadCreateOwners,
}));
vi.mock('@/components/p2/customers/api', () => ({ getCustomer: reads.getCustomer }));
vi.mock('@/lib/api', () => ({ getMe: reads.getMe }));
vi.mock('@/lib/enabled-currencies.server', () => ({
  loadEnabledCurrencies: reads.loadEnabledCurrencies,
}));
vi.mock('../actions', () => ({ createLeadAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const { default: NewLeadPage } = await import('./page');

const NOTICE = 'Your roles do not include adding leads';
const CUSTOMER = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';

beforeEach(() => {
  vi.clearAllMocks();
  reads.getCustomer.mockReset();
  reads.loadEnabledCurrencies.mockResolvedValue(['NPR']);
});

describe('the create lead page', () => {
  it('shows a notice and loads nothing without crm.lead.write', async () => {
    staff.grants = new Map([['crm.lead.read', 'own']]);
    const html = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({ customerId: CUSTOMER }),
      })) as ReactElement,
    );

    expect(html).toContain(NOTICE);
    expect(html).toContain('href="/leads"');
    expect(html).not.toContain('<form');
    expect(reads.listLeadCreateOwners).not.toHaveBeenCalled();
    expect(reads.getMe).not.toHaveBeenCalled();
    expect(reads.loadEnabledCurrencies).not.toHaveBeenCalled();
    expect(reads.getCustomer).not.toHaveBeenCalled();
  });

  it('renders the form with crm.lead.write', async () => {
    staff.grants = new Map([['crm.lead.write', 'own']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    const html = renderToStaticMarkup((await NewLeadPage()) as ReactElement);

    expect(html).not.toContain(NOTICE);
  });

  it('prefills a readable linked customer and ignores any previous project or contact in the link', async () => {
    staff.grants = new Map([['crm.lead.write', 'all']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    reads.getCustomer.mockResolvedValue({
      id: CUSTOMER,
      legalName: 'Himalayan Traders Pvt. Ltd.',
      country: 'IN',
      mergedIntoId: null,
    });
    const html = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({
          customerId: CUSTOMER,
          title: 'Project One',
          leadId: OTHER,
          contactId: OTHER,
        }),
      })) as ReactElement,
    );

    expect(reads.getCustomer).toHaveBeenCalledWith(staff.session, CUSTOMER);
    expect(html).toContain('value="Himalayan Traders Pvt. Ltd."');
    expect(html).toContain(`name="customerId" value="${CUSTOMER}"`);
    expect(html).not.toContain('Project One');
    expect(html).not.toContain(OTHER);
  });

  it('ignores an unreadable, merged or malformed customer link without revealing why', async () => {
    staff.grants = new Map([['crm.lead.write', 'all']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    reads.getCustomer.mockRejectedValueOnce(new Error('404'));
    const unreadable = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({ customerId: CUSTOMER }),
      })) as ReactElement,
    );
    expect(unreadable).not.toContain('name="customerId"');
    expect(unreadable).not.toContain('Himalayan Traders');
    expect(unreadable).not.toContain('404');

    reads.getCustomer.mockResolvedValueOnce({
      id: CUSTOMER,
      legalName: 'Merged Traders',
      country: 'NP',
      mergedIntoId: OTHER,
    });
    const merged = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({ customerId: CUSTOMER }),
      })) as ReactElement,
    );
    expect(merged).not.toContain('name="customerId"');
    expect(merged).not.toContain('Merged Traders');

    reads.getCustomer.mockClear();
    const malformed = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({ customerId: 'not-a-uuid' }),
      })) as ReactElement,
    );
    expect(malformed).not.toContain('name="customerId"');
    expect(reads.getCustomer).not.toHaveBeenCalled();
  });

  it('prefills a free-text company name without inventing a customer link', async () => {
    staff.grants = new Map([['crm.lead.write', 'all']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    const html = renderToStaticMarkup(
      (await NewLeadPage({
        searchParams: Promise.resolve({ companyName: 'Free Text Traders' }),
      })) as ReactElement,
    );
    expect(html).toContain('value="Free Text Traders"');
    expect(html).not.toContain('name="customerId"');
    expect(reads.getCustomer).not.toHaveBeenCalled();
    expect(staff.requireStaffSession).toHaveBeenCalledWith(
      '/leads/new?companyName=Free+Text+Traders',
    );
  });

  it('preserves allowed customerId in the sign-in return path and drops malformed ones', async () => {
    staff.grants = new Map([['crm.lead.write', 'all']]);
    reads.listLeadCreateOwners.mockResolvedValue({ options: [] });
    reads.getMe.mockResolvedValue({ userId: 'u1' });
    reads.getCustomer.mockResolvedValueOnce({
      id: CUSTOMER,
      legalName: 'Himalayan Traders',
      country: 'NP',
      mergedIntoId: null,
    });
    await NewLeadPage({ searchParams: Promise.resolve({ customerId: CUSTOMER }) });
    expect(staff.requireStaffSession).toHaveBeenLastCalledWith(`/leads/new?customerId=${CUSTOMER}`);

    await NewLeadPage({ searchParams: Promise.resolve({ customerId: 'not-a-uuid' }) });
    expect(staff.requireStaffSession).toHaveBeenLastCalledWith('/leads/new');
  });
});
