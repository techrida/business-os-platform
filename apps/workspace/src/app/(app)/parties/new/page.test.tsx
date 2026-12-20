import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  grants: new Map<string, string>(),
  currencies: ['NPR', 'USD'] as string[],
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 't', roles: ['sales'] } as Session),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(mocks.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('@/lib/enabled-currencies.server', () => ({
  loadEnabledCurrencies: () => Promise.resolve(mocks.currencies),
}));
vi.mock('@/components/p2/parties/actions', () => ({ createPartyAction: vi.fn() }));

const { default: NewPartyPage } = await import('./page');

beforeEach(() => {
  mocks.grants.clear();
  mocks.grants.set('customer.write', 'all');
  mocks.currencies = ['NPR', 'USD'];
});

describe('the new party page', () => {
  it('renders the form with legal name, contact name and the three role choices', async () => {
    const html = renderToStaticMarkup(await NewPartyPage());
    expect(html).toContain('name="legalName"');
    expect(html).toContain('name="contactName"');
    expect(html).toContain('name="roles" value="customer"');
    expect(html).toContain('name="roles" value="vendor"');
    expect(html).toContain('name="roles" value="partner"');
    expect(html).toContain('href="/parties"');
  });

  it('derives the legal form and default currency from the default country and offers enabled currencies', async () => {
    const html = renderToStaticMarkup(await NewPartyPage());
    expect(html).toMatch(/name="kind"[\s\S]*?value="company"/);
    expect(html).toMatch(/name="defaultCurrency"[\s\S]*?value="NPR"/);
    expect(html).not.toContain('value="INR"');
    expect(html).toContain('value="USD"');
    expect(html).toContain('Company');
    expect(html).toContain('Proprietor');
    expect(html).toContain('Foreign');
    expect(html).toContain('name="address.country"');
    expect(html).toContain('name="contactCountry"');
  });

  it('explains the missing permission instead of showing the form', async () => {
    mocks.grants.clear();
    mocks.grants.set('vendor.read', 'all');
    const html = renderToStaticMarkup(await NewPartyPage());
    expect(html).toContain('Your roles do not include adding parties');
    expect(html).not.toContain('name="legalName"');
  });
});
