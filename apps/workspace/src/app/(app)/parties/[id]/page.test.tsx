// @vitest-environment jsdom
import type { PartyContactDto, PartyDto, PartyReadinessDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PartyPage from './page';

vi.mock('server-only', () => ({}));
vi.mock('@/components/p2/parties/actions', () => ({
  attachRoleAction: vi.fn(),
  createContactAction: vi.fn(),
  updateContactAction: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getParty: vi.fn(),
  getPartyReadiness: vi.fn(),
  grants: new Map<string, string>(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api-parties', () => ({
  getParty: mocks.getParty,
  getPartyReadiness: mocks.getPartyReadiness,
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(mocks.grants),
  hasGrant: (g: Map<string, string>, p: string) => g.has(p),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const ID = '11111111-1111-4111-8111-111111111111';
const CONTACT_1 = '22222222-2222-4222-8222-222222222222';
const CONTACT_2 = '33333333-3333-4333-8333-333333333333';
const WHEN = '2026-11-08T05:45:00.000Z';

const contact = (over: Partial<PartyContactDto>): PartyContactDto => ({
  id: CONTACT_1,
  partyId: ID,
  fullName: 'Sita Sharma',
  title: 'Finance Manager',
  email: 'sita@example.com',
  emails: [{ email: 'sita@example.com', label: 'work', isPrimary: true }],
  country: 'NP',
  phones: [{ country: 'NP', e164: '+9779812345678', label: 'mobile', isPrimary: true }],
  isPrimary: true,
  receivesBilling: false,
  receivesProcurement: false,
  portalContact: false,
  removedAt: null,
  version: 1,
  ...over,
});

const party: PartyDto = {
  id: ID,
  code: 'PTY-2082/83-00001',
  legalName: 'Himal Traders Pvt. Ltd.',
  website: 'https://himal.example.com',
  panVatNo: '301234567',
  industry: 'Retail',
  kind: 'company',
  vatRegistered: true,
  addressLine: 'Balaju',
  addressCity: 'Kathmandu',
  country: 'NP',
  defaultCurrency: 'NPR',
  roles: ['customer', 'vendor'],
  aliases: [
    {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      partyId: ID,
      code: 'CUS-0001',
      kind: 'customer_number',
    },
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      partyId: ID,
      code: 'VEN-ABC',
      kind: 'vendor_code',
    },
  ],
  contacts: [
    contact({
      receivesBilling: true,
      receivesProcurement: true,
      portalContact: true,
      emails: [
        { email: 'sita@example.com', label: 'work', isPrimary: true },
        { email: 'billing@example.com', label: 'billing', isPrimary: false },
      ],
    }),
    contact({
      id: CONTACT_2,
      fullName: 'Ram Thapa',
      title: null,
      email: null,
      emails: [],
      phones: [],
      isPrimary: false,
      version: 2,
    }),
  ],
  version: 3,
  createdAt: WHEN,
  updatedAt: WHEN,
};

const readiness: PartyReadinessDto[] = [
  {
    partyId: ID,
    action: 'issue_tax_invoice',
    ready: false,
    issues: [
      {
        field: 'address',
        message: 'Add the party address (street and city) before issuing a tax invoice',
      },
    ],
  },
];

async function render(
  params: { id: string } = { id: ID },
  searchParams: { created?: string } = {},
): Promise<string> {
  return renderToStaticMarkup(
    await PartyPage({
      params: Promise.resolve(params),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 'tok', roles: ['sales'] });
  mocks.getParty.mockReset().mockResolvedValue(party);
  mocks.getPartyReadiness.mockReset().mockResolvedValue(readiness);
  mocks.grants.clear();
  mocks.grants.set('customer.write', 'all');
  mocks.grants.set('vendor.write', 'all');
  mocks.grants.set('partners.write', 'all');
});

describe('party detail page', () => {
  it('shows the organization identity, legacy aliases and role links', async () => {
    const html = await render();
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('PTY-2082/83-00001');
    expect(text).toContain('CUS-0001, VEN-ABC');
    expect(text).toContain('Himal Traders Pvt. Ltd.');
    expect(text).toContain('https://himal.example.com');
    expect(text).toContain('301234567');
    expect(text).toContain('Retail');
    expect(text).toContain('Company');
    expect(text).toContain('VAT registered');
    expect(text).toContain('Balaju, Kathmandu, Nepal');
    expect(text).toContain('NPR');
    expect(html).toContain(`href="/customers/${ID}"`);
    expect(html).toContain(`href="/vendors/${ID}"`);
  });

  it('shows the Q-5 readiness warning and offers the missing role to attach', async () => {
    const html = await render();
    expect(html).toContain('Some actions are blocked until this profile is complete');
    expect(html).toContain('Add the party address (street and city) before issuing a tax invoice');
    expect(html).toContain('Attach role');
    expect(html).toContain('value="partner"');
    expect(html).not.toContain('value="customer"');
  });

  it('lists shared contacts with flags, readiness badges and the multi-email/phone editor', async () => {
    const html = await render();
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Sita Sharma');
    expect(text).toContain('Finance Manager');
    expect(text).toContain('Billing');
    expect(text).toContain('Procurement');
    expect(text).toContain('Portal');
    expect(text).toContain('Main contact');
    expect(text).toContain('sita@example.com');
    expect(text).toContain('billing@example.com');
    expect(text).toContain('+977 9812345678');
    expect(text).toContain('No email or phone');
    expect(html).toContain('name="emails.0.email"');
    expect(html).toContain('name="phones.0.number"');
    expect(html).toContain('name="receivesBilling"');
    expect(html).toContain('name="receivesProcurement"');
    expect(html).toContain('name="portalContact"');
    expect(html).toContain('Add contact');
  });

  it('shows a created notice only after a create redirect', async () => {
    expect(await render({ id: ID }, { created: '1' })).toContain('Party created.');
    expect(await render()).not.toContain('Party created.');
  });

  it('returns notFound for an invalid id or a missing party', async () => {
    await expect(render({ id: 'not-a-guid' })).rejects.toThrow('NEXT_NOT_FOUND');
    const { ApiError } = await import('@/lib/api');
    mocks.getParty.mockRejectedValueOnce(new ApiError(404, 'not found'));
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('hides the attach-role and contact editors when the caller holds no role write', async () => {
    mocks.grants.clear();
    mocks.grants.set('partners.read', 'all');
    const html = await render();
    expect(html).not.toContain('Attach role');
    expect(html).not.toContain('name="emails.0.email"');
    expect(html).toContain(`href="/customers/${ID}"`);
  });
});
