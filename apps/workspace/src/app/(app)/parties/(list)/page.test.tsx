// @vitest-environment jsdom
import type { PartyDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PartiesPage from './page';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  listParties: vi.fn(),
  grants: new Map<string, string>(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-parties', () => ({ listParties: mocks.listParties }));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(mocks.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/parties',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const WHEN = '2026-11-08T05:45:00.000Z';

const base: PartyDto = {
  id: ID_A,
  code: 'PTY-2082/83-00001',
  legalName: 'Himal Traders Pvt. Ltd.',
  website: null,
  panVatNo: '301234567',
  industry: 'Retail',
  kind: 'company',
  vatRegistered: true,
  addressLine: null,
  addressCity: null,
  country: 'NP',
  defaultCurrency: 'NPR',
  roles: ['customer'],
  aliases: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      partyId: ID_A,
      code: 'CUS-0001',
      kind: 'customer_number',
    },
  ],
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
};

const vendor: PartyDto = {
  ...base,
  id: ID_B,
  code: 'PTY-2082/83-00002',
  legalName: 'Everest Supplies',
  panVatNo: '309876543',
  kind: 'proprietor',
  addressLine: 'Lakeside Road',
  addressCity: 'Pokhara',
  roles: ['vendor', 'partner'],
  aliases: [],
  vatRegistered: false,
};

async function render(params: Record<string, string | string[]> = {}): Promise<string> {
  return renderToStaticMarkup(await PartiesPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 'tok', roles: ['sales'] });
  mocks.listParties.mockReset().mockResolvedValue({ items: [base, vendor], total: 2 });
  mocks.grants.clear();
  mocks.grants.set('customer.write', 'all');
});

describe('parties list page', () => {
  it('sends the search, single role filter and incomplete filter to the API', async () => {
    await render({ q: 'himal', role: 'vendor', incomplete: 'true', rows: '50', page: '2' });
    expect(mocks.listParties).toHaveBeenCalledWith(expect.anything(), {
      q: 'himal',
      role: 'vendor',
      incomplete: true,
      limit: 50,
      offset: 50,
    });
  });

  it('leaves the filters out when the URL names none', async () => {
    await render();
    expect(mocks.listParties).toHaveBeenCalledWith(expect.anything(), { limit: 25, offset: 0 });
  });

  it('shows roles, legacy aliases, the legal form and the Incomplete badge', async () => {
    const html = await render();
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Himal Traders Pvt. Ltd.');
    expect(text).toContain('PTY-2082/83-00001');
    expect(text).toContain('Legacy: CUS-0001');
    expect(text).toContain('Customer');
    expect(text).toContain('Vendor');
    expect(text).toContain('Partner');
    expect(text).toContain('Proprietor');
    expect(text).toContain('Incomplete');
    // The complete vendor row has no Incomplete badge.
    const rows = html.split('<tr').slice(2);
    expect(rows[0]).toContain('Incomplete');
    expect(rows[1]).not.toContain('Incomplete');
  });

  it('links each row to the canonical party page and offers import and new-party links', async () => {
    const html = await render();
    expect(html).toContain(`href="/parties/${ID_A}"`);
    expect(html).toContain(`href="/parties/${ID_B}"`);
    expect(html).toContain('href="/imports"');
    expect(html).toContain('href="/parties/new"');
  });

  it('hides the new-party link when the caller cannot write any role', async () => {
    mocks.grants.clear();
    mocks.grants.set('partners.read', 'all');
    const html = await render();
    expect(html).toContain('href="/imports"');
    expect(html).not.toContain('href="/parties/new"');
  });

  it('shows an info alert on 403 and an error alert otherwise', async () => {
    const { ApiError } = await import('@/lib/api');
    mocks.listParties.mockRejectedValueOnce(new ApiError(403, 'forbidden'));
    expect(await render()).toContain('Your roles do not include parties');

    mocks.listParties.mockRejectedValueOnce(new ApiError(503, 'down'));
    const html = await render();
    expect(html).toContain('Parties did not load');
    expect(html).toContain('Reload parties');
  });
});
