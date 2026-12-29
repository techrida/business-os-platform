import type { QuotationListItem } from '@bos/contracts';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import NewQuotationPage from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
// The page asks what the user may do (to offer Create contact); every grant is on here.
vi.mock('@/lib/live-permissions', () => ({
  getPermissionCheck: () => Promise.resolve(() => true),
}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getOpportunity: vi.fn(),
  getCustomer: vi.fn(),
  lineFromItem: vi.fn(),
  getQuoteRequest: vi.fn(),
  listEditableQuotations: vi.fn(),
  builderProps: vi.fn(),
  // The display-settings read behind the real `loadEnabledCurrencies`.
  call: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/components/p2/quote-builder/api', () => ({
  getOpportunity: mocks.getOpportunity,
  getCustomer: mocks.getCustomer,
  lineFromItem: mocks.lineFromItem,
}));
vi.mock('@/lib/api-quote-requests', () => ({ getQuoteRequest: mocks.getQuoteRequest }));
vi.mock('@/components/p2/quotations/api', () => ({
  listEditableQuotations: mocks.listEditableQuotations,
}));
vi.mock('@/lib/api-procurement', () => ({ call: mocks.call }));
const lookups = vi.hoisted(() => ({
  loadLookups: vi.fn(),
}));
vi.mock('@/components/p2/quote-builder/lookups', () => ({ loadLookups: lookups.loadLookups }));
vi.mock('@/components/p2/quote-builder/quote-builder', () => ({
  QuoteBuilder: (props: { notice?: ReactNode }) => {
    mocks.builderProps(props);
    return <div data-testid="builder">{props.notice}</div>;
  },
}));
vi.mock('next/navigation', () => ({ notFound: vi.fn(), redirect: mocks.redirect }));

const OPP = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const Q1 = '55555555-5555-4555-8555-555555555551';
const Q2 = '55555555-5555-4555-8555-555555555552';

const quote = (id: string, over: Partial<QuotationListItem> = {}) =>
  ({
    id,
    number: `QT-${id.slice(-1)}`,
    status: 'draft',
    canEdit: true,
    ...over,
  }) as QuotationListItem;

async function render(query: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await NewQuotationPage({ searchParams: Promise.resolve({ opportunityId: OPP, ...query }) }),
  );
}

beforeEach(() => {
  mocks.requireStaffSession.mockReset().mockResolvedValue({ accessToken: 'tok' });
  mocks.getOpportunity.mockReset().mockResolvedValue({
    id: OPP,
    customerId: CUSTOMER,
    contactId: null,
    currency: 'NPR',
  });
  mocks.getCustomer.mockReset().mockResolvedValue(null);
  mocks.lineFromItem.mockReset();
  mocks.getQuoteRequest.mockReset();
  mocks.listEditableQuotations.mockReset().mockResolvedValue({ items: [], total: 0 });
  mocks.builderProps.mockReset();
  lookups.loadLookups
    .mockReset()
    .mockResolvedValue({ contacts: [], taxCodes: [], paymentTerms: [] });
  mocks.call.mockReset().mockResolvedValue({ enabledCurrencies: ['NPR', 'INR', 'USD'] });
  mocks.redirect.mockClear();
});

describe('new quotation for an opportunity (demo feedback: the New URL made a second record)', () => {
  it('shows the builder when the opportunity has no draft to resume', async () => {
    const html = await render();
    expect(mocks.listEditableQuotations).toHaveBeenCalledWith(expect.anything(), OPP);
    expect(mocks.builderProps).toHaveBeenCalledTimes(1);
    expect(html).not.toContain('already has a draft');
  });

  it('opens the one editable draft in its editor instead of a second quotation', async () => {
    mocks.listEditableQuotations.mockResolvedValue({
      items: [quote(Q1, { status: 'returned' })],
      total: 1,
    });
    await expect(render()).rejects.toThrow(`NEXT_REDIRECT /quotations/${Q1}/edit`);
    expect(mocks.builderProps).not.toHaveBeenCalled();
  });

  it("goes to the opportunity's list when several drafts could be meant", async () => {
    mocks.listEditableQuotations.mockResolvedValue({ items: [quote(Q1), quote(Q2)], total: 2 });
    await expect(render()).rejects.toThrow(
      `NEXT_REDIRECT /quotations?opportunityId=${OPP}&status=draft&status=returned`,
    );
    expect(mocks.builderProps).not.toHaveBeenCalled();
  });

  it('starts another quotation on purpose with another=1, and says a draft exists', async () => {
    mocks.listEditableQuotations.mockResolvedValue({ items: [quote(Q1)], total: 1 });
    const html = await render({ another: '1' });
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.builderProps).toHaveBeenCalledTimes(1);
    expect(html).toContain('This opportunity already has a draft');
    expect(html).toContain(`href="/quotations/${Q1}/edit"`);
  });

  it('does not block a new quotation when the list cannot be read', async () => {
    mocks.listEditableQuotations.mockRejectedValue(new ApiError(403, 'no'));
    await render();
    expect(mocks.builderProps).toHaveBeenCalledTimes(1);
  });
});

describe('new quotation currencies (D44: only what the company switched on)', () => {
  const builder = () =>
    mocks.builderProps.mock.calls[0]?.[0] as {
      enabledCurrencies: string[];
      initial: { currency: string };
    };

  it('reads the enabled list once and hands it to the builder', async () => {
    mocks.call.mockResolvedValue({ enabledCurrencies: ['USD', 'NPR'] });
    await render();
    expect(mocks.call).toHaveBeenCalledTimes(1);
    expect(mocks.call).toHaveBeenCalledWith(
      expect.anything(),
      '/v1/settings/display',
      expect.anything(),
    );
    expect(builder().enabledCurrencies).toEqual(['NPR', 'USD']);
  });

  it("keeps the customer's currency when it is enabled", async () => {
    mocks.call.mockResolvedValue({ enabledCurrencies: ['NPR', 'USD'] });
    mocks.getCustomer.mockResolvedValue({ id: CUSTOMER, defaultCurrency: 'USD' });
    await render();
    expect(builder().initial.currency).toBe('USD');
  });

  it("keeps the customer's currency even when it has been switched off, never silently NPR (U16-Q7)", async () => {
    mocks.call.mockResolvedValue({ enabledCurrencies: ['NPR', 'USD'] });
    mocks.getCustomer.mockResolvedValue({ id: CUSTOMER, defaultCurrency: 'INR' });
    await render();
    expect(builder().enabledCurrencies).toEqual(['NPR', 'USD']);
    expect(builder().initial.currency).toBe('INR');
  });
});

describe('new quotation from a portal quote request', () => {
  const RQ = '10000000-0000-4000-8000-000000000001';
  const ITEM = '1b000000-0000-4000-8000-000000000001';

  const requested = {
    id: RQ,
    requestNumber: 'RQ-2082/83-00001',
    customerId: CUSTOMER,
    customerName: 'Acme Traders',
    status: 'requested',
    notes: null,
    currencyCode: 'NPR',
    convertedQuotationId: null,
    lineCount: 2,
    createdAt: '2026-12-29T10:00:00.000Z',
    lines: [
      {
        id: '20000000-0000-4000-8000-000000000001',
        lineOrder: 1,
        catalogItemId: ITEM,
        itemName: 'Steel pipe',
        quantity: '2',
        unitPrice: '120.50',
        notes: null,
      },
      {
        id: '20000000-0000-4000-8000-000000000002',
        lineOrder: 2,
        catalogItemId: null,
        itemName: 'Installation',
        quantity: '1',
        unitPrice: null,
        notes: null,
      },
    ],
  };

  it('pre-fills the matched catalogue line and the editable custom line, and marks the request on save', async () => {
    mocks.getQuoteRequest.mockResolvedValue(requested);
    mocks.getCustomer.mockResolvedValue({
      id: CUSTOMER,
      defaultCurrency: 'NPR',
      country: 'NP',
    });
    mocks.lineFromItem.mockResolvedValue({
      catalogItemId: ITEM,
      description: 'Steel pipe',
      uom: 'm',
      unitPrice: '120.50',
      taxCodeId: '2c000000-0000-4000-8000-000000000001',
      hsCode: '7306',
      supplyKind: 'goods',
      unitCost: null,
    });
    lookups.loadLookups.mockResolvedValue({
      contacts: [],
      taxCodes: [],
      paymentTerms: [],
      termPresets: [],
    });
    const html = renderToStaticMarkup(
      await NewQuotationPage({ searchParams: Promise.resolve({ quoteRequestId: RQ }) }),
    );
    expect(html).toContain('builder');
    const props = mocks.builderProps.mock.calls[0]?.[0] as {
      target: { mode: string; quoteRequestId: string };
      initial: { lines: Record<string, unknown>[] };
    };
    expect(props.target).toEqual({ mode: 'create', quoteRequestId: RQ });
    expect(props.initial.lines).toEqual([
      expect.objectContaining({
        description: 'Steel pipe',
        catalogItemId: ITEM,
        uom: 'm',
        quantity: '2',
        unitPrice: '120.50',
        taxCodeId: '2c000000-0000-4000-8000-000000000001',
        hsCode: '7306',
        kind: 'goods',
      }),
      expect.objectContaining({
        description: 'Installation',
        catalogItemId: null,
        uom: '',
        quantity: '1',
        unitPrice: '',
        taxCodeId: '',
        hsCode: null,
        kind: null,
      }),
    ]);
    expect(mocks.getOpportunity).not.toHaveBeenCalled();
  });

  it('does not open the builder for a request that is no longer open', async () => {
    mocks.getQuoteRequest.mockResolvedValue({
      ...requested,
      status: 'converted',
      convertedQuotationId: '4e000000-0000-4000-8000-000000000001',
    });
    const html = renderToStaticMarkup(
      await NewQuotationPage({ searchParams: Promise.resolve({ quoteRequestId: RQ }) }),
    );
    expect(html).toContain('This quote request is no longer open');
    expect(mocks.builderProps).not.toHaveBeenCalled();
  });
});

describe('new quotation default terms (UIP-FORM-012)', () => {
  const terms = {
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'terms_conditions',
    name: 'Standard terms',
    body: '<p>Net 30.</p>',
    isDefault: true,
  };
  const initial = () =>
    (mocks.builderProps.mock.calls[0]?.[0] as { initial: Record<string, string> }).initial;

  it('starts each terms field with the default saved option of its kind, and leaves the rest empty', async () => {
    lookups.loadLookups.mockResolvedValue({
      contacts: [],
      taxCodes: [],
      paymentTerms: [],
      termPresets: [
        terms,
        { ...terms, id: terms.id.replace(/1$/, '2'), name: 'Other', isDefault: undefined },
      ],
    });
    await render();
    expect(initial().termsAndConditions).toBe('<p>Net 30.</p>');
    expect(initial().scope).toBe('');
  });

  it('leaves the fields empty when no default is set', async () => {
    lookups.loadLookups.mockResolvedValue({
      contacts: [],
      taxCodes: [],
      paymentTerms: [],
      termPresets: [{ ...terms, isDefault: undefined }],
    });
    await render();
    expect(initial().termsAndConditions).toBe('');
  });
});
