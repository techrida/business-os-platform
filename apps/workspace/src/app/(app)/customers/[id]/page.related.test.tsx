// The customer page's related CRM lists and New Lead link: both lists are filtered by the exact customer id under
// the caller's own read scope, paginate independently in the URL, and never show titles or counts on a refused read.
import type { LeadDto, OpportunityDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';

const api = vi.hoisted(() => ({
  getCustomerDetail: vi.fn(),
  listContacts: vi.fn(),
  listVerificationCases: vi.fn(),
  listCustomerPaymentTerms: vi.fn().mockResolvedValue([]),
  listCustomerOwners: vi.fn(),
}));
const parties = vi.hoisted(() => ({ getParty: vi.fn(), getPartyReadiness: vi.fn() }));
const lists = vi.hoisted(() => ({
  listLeadsPage: vi.fn(),
  listOpportunitiesPage: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-parties', () => parties);
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ roles: ['sales'], accessToken: 't' }),
}));
vi.mock('@/lib/display-settings', () => ({ getNumberSystems: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/business-labels', () => ({ userNames: vi.fn().mockResolvedValue(new Map()) }));
vi.mock('@/components/p2/customers/actions', () => ({ addContactAction: vi.fn() }));
vi.mock('@/components/p2/customers/contact-form', () => ({
  ContactForm: () => <span>Add contact</span>,
}));
vi.mock('../../verification/open-case-form', () => ({
  OpenCaseForm: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock('@/components/p2/customers/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/p2/customers/api')>()),
  ...api,
}));
vi.mock('@/components/p2/crm/leads-api', () => ({ listLeadsPage: lists.listLeadsPage }));
vi.mock('@/components/p2/crm/opportunities-api', () => ({
  listOpportunitiesPage: lists.listOpportunitiesPage,
}));

const { ApiError } = await import('@/lib/api');
const { default: CustomerPage } = await import('./page');

const WHEN = '2026-11-01T00:00:00.000Z';
const customer = (over: Record<string, unknown> = {}) => ({
  id: ID,
  number: 'CUS-00042',
  legalName: 'Himalayan Traders Pvt. Ltd.',
  website: null,
  panVatNo: null,
  industry: null,
  relationship: 'active',
  ownerUserId: OWNER,
  defaultCurrency: 'NPR',
  country: 'NP',
  address: { line: 'Ring Road', city: 'Kathmandu' },
  mergedIntoId: null,
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
  accounts: [],
  people: [{ userId: OWNER, name: 'Sita Rai' }],
  can: {
    write: true,
    readVerification: false,
    openVerification: false,
    creditLimit: false,
    owner: false,
    paymentTerms: true,
    createLead: true,
  },
  ...over,
});
const party = (over: Record<string, unknown> = {}) => ({
  id: ID,
  code: 'PTY-2082/83-00042',
  legalName: 'Himalayan Traders Pvt. Ltd.',
  website: null,
  panVatNo: null,
  industry: null,
  kind: 'company',
  vatRegistered: false,
  addressLine: 'Ring Road',
  addressCity: 'Kathmandu',
  country: 'NP',
  defaultCurrency: 'NPR',
  roles: ['customer'],
  aliases: [],
  contacts: [],
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
  ...over,
});

const lead = (over: Partial<LeadDto> = {}): LeadDto => ({
  id: '33333333-3333-4333-8333-333333333333',
  number: 'LD-2026-0001',
  title: 'Warehouse automation',
  source: 'referral',
  campaign: null,
  ownerUserId: OWNER,
  ownerName: 'Sita Rai',
  companyName: 'Himalayan Traders Pvt. Ltd.',
  contactName: 'Ana Bista',
  country: 'NP',
  address: null,
  email: 'ana@himalayan.test',
  phones: [],
  customerId: ID,
  contactId: null,
  requirement: null,
  expectedValue: null,
  currency: 'NPR',
  probability: null,
  expectedClose: null,
  nextFollowUpAt: null,
  stage: 'contacted',
  stageReason: null,
  lostReason: null,
  stageNote: null,
  convertedOpportunityId: null,
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
  ...over,
});

const opportunity = (over: Partial<OpportunityDto> = {}): OpportunityDto => ({
  id: '44444444-4444-4444-8444-444444444444',
  number: 'DEAL-2026-0001',
  name: 'Warehouse fit-out',
  customerId: ID,
  contactId: null,
  leadId: null,
  ownerUserId: OWNER,
  ownerName: 'Sita Rai',
  stage: 'negotiation',
  stageReason: null,
  lostReason: null,
  stageNote: null,
  value: null,
  currency: 'NPR',
  probability: null,
  expectedClose: null,
  wonQuotationVersionId: null,
  version: 1,
  createdAt: WHEN,
  updatedAt: WHEN,
  ...over,
});

async function renderHtml(searchParams: Record<string, string | string[]> = {}): Promise<string> {
  return renderToStaticMarkup(
    await CustomerPage({
      params: Promise.resolve({ id: ID }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

const renderText = async (searchParams: Record<string, string | string[]> = {}) =>
  (await renderHtml(searchParams)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

beforeEach(() => {
  vi.clearAllMocks();
  api.getCustomerDetail.mockResolvedValue(customer());
  api.listContacts.mockResolvedValue({ items: [], total: 0 });
  api.listVerificationCases.mockResolvedValue({ items: [], total: 0 });
  api.listCustomerOwners.mockResolvedValue([{ userId: OWNER, displayName: 'Sita Rai' }]);
  parties.getParty.mockResolvedValue(party());
  parties.getPartyReadiness.mockResolvedValue([]);
  lists.listLeadsPage.mockResolvedValue({ items: [lead()], total: 1 });
  lists.listOpportunitiesPage.mockResolvedValue({ items: [opportunity()], total: 1 });
});

describe('customer detail New Lead link', () => {
  it('links to the new-lead page with the customer id only when the API allows creating a lead', async () => {
    const html = await renderHtml();
    expect(html).toContain(`href="/leads/new?customerId=${ID}"`);
    expect(html).toContain('New Lead');
  });

  it('hides the link when the record flag is false or absent, and on a merged customer', async () => {
    api.getCustomerDetail.mockResolvedValue(
      customer({ can: { ...customer().can, createLead: false } }),
    );
    expect(await renderHtml()).not.toContain('/leads/new?customerId=');
    expect(await renderText()).not.toContain('New Lead');

    api.getCustomerDetail.mockResolvedValue(customer({ can: undefined }));
    expect(await renderHtml()).not.toContain('/leads/new?customerId=');

    api.getCustomerDetail.mockResolvedValue(
      customer({ mergedIntoId: OWNER, can: { ...customer().can, createLead: true } }),
    );
    expect(await renderHtml()).not.toContain('/leads/new?customerId=');
  });
});

describe('customer detail related leads and opportunities', () => {
  it('lists only the requested customer with titles, stages and links', async () => {
    lists.listLeadsPage.mockResolvedValue({
      items: [
        lead(),
        lead({ id: '55555555-5555-4555-8555-555555555555', title: 'Dispatch app', stage: 'new' }),
      ],
      total: 2,
    });
    const html = await renderHtml();
    expect(lists.listLeadsPage).toHaveBeenCalledWith(expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 0,
    });
    expect(lists.listOpportunitiesPage).toHaveBeenCalledWith(expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 0,
    });
    expect(html).toContain('Warehouse automation');
    expect(html).toContain('Dispatch app');
    expect(html).toContain('Warehouse fit-out');
    expect(html).toContain('href="/leads/33333333-3333-4333-8333-333333333333"');
    expect(html).toContain('href="/leads/55555555-5555-4555-8555-555555555555"');
    expect(html).toContain('href="/opportunities/44444444-4444-4444-8444-444444444444"');
    expect(html).toContain('Contacted');
    expect(html).toContain('New');
    expect(html).toContain('Negotiation');
    const text = await renderText();
    expect(text).toContain('Showing 1–2 of 2 leads');
    expect(text).toContain('Showing 1–1 of 1 opportunity');
  });

  it('never shows titles or counts when both reads are refused', async () => {
    lists.listLeadsPage.mockRejectedValue(new ApiError(403, 'GET /v1/leads failed with 403'));
    lists.listOpportunitiesPage.mockRejectedValue(
      new ApiError(403, 'GET /v1/opportunities failed with 403'),
    );
    const html = await renderHtml();
    const text = await renderText();
    expect(text).toContain('Your roles do not include leads');
    expect(text).toContain('Your roles do not include opportunities');
    expect(text).not.toContain('Warehouse automation');
    expect(text).not.toContain('Warehouse fit-out');
    expect(text).not.toContain('Showing');
    expect(html).not.toContain('href="/leads/33333333');
    expect(html).not.toContain('href="/opportunities/44444444');
  });

  it('pages each list independently in the URL and preserves the other page param', async () => {
    lists.listLeadsPage.mockResolvedValue({ items: [lead()], total: 11 });
    lists.listOpportunitiesPage.mockResolvedValue({ items: [opportunity()], total: 11 });
    const html = await renderHtml({ leadsPage: '2', opportunitiesPage: '2' });
    expect(lists.listLeadsPage).toHaveBeenCalledWith(expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 5,
    });
    expect(lists.listOpportunitiesPage).toHaveBeenCalledWith(expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 5,
    });
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Showing 6–10 of 11 leads');
    expect(html).toContain(`href="/customers/${ID}?opportunitiesPage=2"`);
    expect(html).toContain(`href="/customers/${ID}?leadsPage=3&amp;opportunitiesPage=2"`);
    expect(html).toContain(`href="/customers/${ID}?leadsPage=2"`);
    expect(html).toContain(`href="/customers/${ID}?leadsPage=2&amp;opportunitiesPage=3"`);
  });

  it('preserves both pages when retrying a failed leads panel', async () => {
    lists.listLeadsPage.mockRejectedValue(new ApiError(500, 'internal error'));
    lists.listOpportunitiesPage.mockResolvedValue({ items: [opportunity()], total: 11 });
    const html = await renderHtml({ leadsPage: '2', opportunitiesPage: '3' });
    expect(html).toContain('Warehouse fit-out');
    expect(html).toMatch(
      new RegExp(`href="/customers/${ID}\\?leadsPage=2&amp;opportunitiesPage=3"[^>]*>Try again`),
    );
  });

  it('uses the latest total for the range after a last-page refetch', async () => {
    lists.listLeadsPage.mockResolvedValueOnce({ items: [], total: 6 }).mockResolvedValueOnce({
      items: [lead(), lead({ id: '55555555-5555-4555-8555-555555555555' })],
      total: 7,
    });
    expect(await renderText({ leadsPage: '9' })).toContain('Showing 6–7 of 7 leads');
  });

  it('loads the new last page when a deletion moves it during refetch', async () => {
    lists.listLeadsPage
      .mockResolvedValueOnce({ items: [], total: 6 })
      .mockResolvedValueOnce({ items: [], total: 5 })
      .mockResolvedValueOnce({
        items: Array.from({ length: 5 }, (_, i) =>
          lead({ id: String(i), title: 'Remaining ' + i }),
        ),
        total: 5,
      });
    const text = await renderText({ leadsPage: '9' });
    expect(lists.listLeadsPage).toHaveBeenLastCalledWith(expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 0,
    });
    expect(text).toContain('Remaining 4');
    expect(text).toContain('Showing 1–5 of 5 leads');
  });

  it('offers retry after bounded attempts when the list keeps shrinking', async () => {
    lists.listLeadsPage
      .mockResolvedValueOnce({ items: [], total: 16 })
      .mockResolvedValueOnce({ items: [], total: 11 })
      .mockResolvedValueOnce({ items: [], total: 6 });
    expect(await renderText({ leadsPage: '9' })).toContain('Try again');
    expect(lists.listLeadsPage).toHaveBeenCalledTimes(3);
  });

  it('clamps a page past the end and refetches the last page, and shows empty states at zero', async () => {
    lists.listLeadsPage.mockImplementation((_session: unknown, query: { offset?: number }) =>
      Promise.resolve(
        query.offset === 5
          ? { items: [lead({ title: 'Last page lead' })], total: 6 }
          : { items: [], total: 6 },
      ),
    );
    lists.listOpportunitiesPage.mockResolvedValue({ items: [], total: 0 });
    const html = await renderHtml({ leadsPage: '9' });
    expect(lists.listLeadsPage).toHaveBeenNthCalledWith(1, expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 40,
    });
    expect(lists.listLeadsPage).toHaveBeenNthCalledWith(2, expect.anything(), {
      customerId: ID,
      limit: 5,
      offset: 5,
    });
    expect(html).toContain('Last page lead');
    expect(html).toContain('No opportunities for this customer');
  });

  it('strips created and saved feedback flags from related pagination and retry links', async () => {
    lists.listLeadsPage.mockResolvedValue({
      items: [lead()],
      total: 8,
    });
    lists.listOpportunitiesPage.mockRejectedValue(new ApiError(500, 'boom'));
    const html = await renderHtml({ created: '1', saved: '1', leadsPage: '1', oppsPage: '2' });
    expect(html).toContain(`href="/customers/${ID}?leadsPage=2&amp;oppsPage=2"`);
    expect(html).toContain(`href="/customers/${ID}?leadsPage=1&amp;oppsPage=2"`);
    expect(html).not.toContain('created=1');
    expect(html).not.toContain('saved=1');
  });
});
