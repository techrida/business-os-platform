import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

import {
  agingReport,
  agingRow,
  CUSTOMER_ID,
  INVOICE_ID,
  OTHER_CUSTOMER_ID,
} from '../_lib/fixtures';

const OTHER_INVOICE_ID = '66666666-6666-4666-8666-666666666667';
import ReceivablesAgingPage from './page';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getAgingPage: vi.fn(),
  getMe: vi.fn(),
  listCustomers: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
// The live grants come from GET /v1/me; when it fails the page falls back to the role defaults.
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMe: mocks.getMe,
}));
vi.mock('@/lib/api-receivables', () => ({ getAgingPage: mocks.getAgingPage }));
vi.mock('@/components/p2/customers/api', () => ({ listCustomers: mocks.listCustomers }));
// The filters are a client component (next/navigation hooks); aging-filters.test.tsx covers them.
vi.mock('./aging-filters', () => ({ AgingFilters: () => null }));

async function render(params: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup(
    await ReceivablesAgingPage({ searchParams: Promise.resolve(params) }),
  );
}

/** One page of the aging as the API call returns it. */
const page = (report: unknown, total = 1) => ({ report, total });

const ZERO = {
  current: '0.00',
  d1_15: '0.00',
  d16_30: '0.00',
  d31_60: '0.00',
  d61_90: '0.00',
  d91_plus: '0.00',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.getMe.mockRejectedValue(new Error('down'));
  mocks.listCustomers.mockResolvedValue({ items: [] });
});

/** The live grants `/v1/me` reports, each at `all`. */
const liveGrants = (...permissions: string[]) => ({
  permissions: permissions.map((permission) => ({ permission, scope: 'all' })),
});

afterEach(() => {
  vi.useRealTimers();
});

describe('receivables aging', () => {
  it('shows each bucket as the server returned it, in lakh grouping, with a link to the statement', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    expect(html).toContain('Himalayan Traders Pvt. Ltd.');
    expect(html).toContain('NPR 1,00,000.00');
    expect(html).toContain('NPR 2,50,000.00');
    expect(html).toContain('NPR 7.00');
    expect(html).toContain(`href="/receivables/customers/${CUSTOMER_ID}"`);
    for (const label of [
      'Current',
      '1-15 days',
      '16-30 days',
      '31-60 days',
      '61-90 days',
      'Over 90 days',
    ]) {
      expect(html).toContain(label);
    }
    expect(mocks.getAgingPage).toHaveBeenCalledTimes(1);
  });

  it('adds nothing up: the row total and the currency total are the server strings, not sums', async () => {
    // The row's buckets sum to 3,50,007.00 but the server says 9,99,999.00; the currency total says
    // 8,88,888.88. Anything computed client-side would show other numbers.
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    expect(html).toContain('NPR 9,99,999.00');
    expect(html).not.toContain('3,50,007.00');
    expect(html).toContain('NPR 8,88,888.88');
    expect(html).toContain('NPR 1,23,456.00');
    expect(html).toContain('NPR 6,54,321.00');
  });

  it('shows a total card and a card per bucket, as server strings, per currency', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          totals: [
            {
              currency: 'NPR',
              buckets: { ...ZERO, current: '123456.00', d16_30: '654321.00', d91_plus: '1.00' },
              totalOpen: '888888.88',
            },
            {
              currency: 'USD',
              buckets: { ...ZERO, d31_60: '40.00', d61_90: '2.50' },
              totalOpen: '99.99',
            },
          ],
        }),
      ),
    );
    const html = await render();
    const card = (label: string, value: string) =>
      new RegExp(`${label}</dt><dd[^>]*><span[^>]*>${value.replace(/[.]/g, '\\.')}<`);
    const npr = /aria-label="Open balances in NPR".*?<\/section>/s.exec(html)?.[0] ?? '';
    const usd = /aria-label="Open balances in USD".*?<\/section>/s.exec(html)?.[0] ?? '';
    expect(npr).toMatch(card('Total open', 'NPR 8,88,888.88'));
    expect(npr).toMatch(card('Current', 'NPR 1,23,456.00'));
    expect(npr).toMatch(card('16-30 days', 'NPR 6,54,321.00'));
    expect(npr).toMatch(card('31-60 days', 'NPR 0.00'));
    expect(npr).toMatch(card('61-90 days', 'NPR 0.00'));
    expect(npr).toMatch(card('Over 90 days', 'NPR 1.00'));
    // The other currency keeps its own cards; nothing is merged or added across currencies.
    expect(usd).toMatch(card('Total open', 'USD 99.99'));
    expect(usd).toMatch(card('31-60 days', 'USD 40.00'));
    expect(usd).toMatch(card('61-90 days', 'USD 2.50'));
    expect(html.match(/<dt[^>]*>Total open<\/dt>/g)).toHaveLength(2);
    // NPR 8,88,888.88 + USD 99.99 must never appear as one figure.
    expect(html).not.toContain('8,88,988.87');
  });

  it('shows no cards when no currency has a total', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport({ totals: [] })));
    expect(await render()).not.toContain('Open balances in');
  });

  it('does not add the rows of two customers into a total of its own', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({ totalOpen: '100.00' }),
            agingRow({
              customerId: OTHER_CUSTOMER_ID,
              customerName: 'Second Co',
              totalOpen: '200.00',
            }),
          ],
          totals: [{ currency: 'NPR', buckets: ZERO, totalOpen: '777.00' }],
        }),
      ),
    );
    const html = await render();
    expect(html).toContain('NPR 777.00');
    expect(html).not.toContain('NPR 300.00');
  });

  it('keeps rows in server order, one per customer and currency', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({ customerName: 'Zeta Traders', totalOpen: '5.00' }),
            agingRow({ customerName: 'Zeta Traders', currency: 'USD', totalOpen: '6.00' }),
            agingRow({ customerId: OTHER_CUSTOMER_ID, customerName: 'Alpha Traders' }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();
    expect(html.indexOf('Zeta Traders')).toBeLessThan(html.indexOf('Alpha Traders'));
    expect(html).toContain('NPR 5.00');
    expect(html).toContain('USD 6.00');
    expect(html.match(/Zeta Traders/g)).toHaveLength(2);
  });

  it('flags only the customer and currency with a missed promise to pay, with its date', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({ promiseMissed: true, promiseMissedOn: '2026-11-18' }),
            agingRow({ customerId: OTHER_CUSTOMER_ID, customerName: 'Alpha Traders' }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();
    expect(html.match(/Missed promise to pay/g)).toHaveLength(1);
    expect(html).toMatch(/Himalayan Traders Pvt\. Ltd\.[\s\S]*Missed promise to pay: 18 Nov 2026/);
    expect(html.indexOf('Missed promise to pay')).toBeLessThan(html.indexOf('Alpha Traders'));
  });

  it('links a missed promise to the invoice it was made on', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({
              promiseMissed: true,
              promiseMissedOn: '2026-11-18',
              promiseMissedInvoice: { id: INVOICE_ID, number: 'INV-2083/84-00007' },
            }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();
    expect(html).toMatch(
      new RegExp(
        `Missed promise to pay: 18 Nov 2026 on <a href="/invoices/${INVOICE_ID}">INV-2083/84-00007</a>`,
      ),
    );
    expect(html).not.toContain('Promised to pay by');
  });

  it('shows the open promise date with a link to its invoice, and no missed flag', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({
              openPromiseDate: '2026-11-25',
              openPromiseInvoice: { id: OTHER_INVOICE_ID, number: 'INV-2083/84-00009' },
            }),
            agingRow({ customerId: OTHER_CUSTOMER_ID, customerName: 'Alpha Traders' }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();
    expect(html).toMatch(
      new RegExp(
        `Promised to pay by 25 Nov 2026 on <a href="/invoices/${OTHER_INVOICE_ID}">INV-2083/84-00009</a>`,
      ),
    );
    expect(html.match(/Promised to pay by/g)).toHaveLength(1);
    expect(html.indexOf('Promised to pay by')).toBeLessThan(html.indexOf('Alpha Traders'));
    expect(html).not.toContain('Missed promise to pay');
  });

  it('shows a missed and an open promise on one row, each linked to its own invoice', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({
              promiseMissed: true,
              promiseMissedOn: '2026-11-15',
              promiseMissedInvoice: { id: INVOICE_ID, number: 'INV-2083/84-00007' },
              openPromiseDate: '2026-11-20',
              openPromiseInvoice: { id: OTHER_INVOICE_ID, number: 'INV-2083/84-00009' },
            }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();
    expect(html).toContain(
      `Missed promise to pay: 15 Nov 2026 on <a href="/invoices/${INVOICE_ID}">INV-2083/84-00007</a>`,
    );
    expect(html).toContain(
      `Promised to pay by 20 Nov 2026 on <a href="/invoices/${OTHER_INVOICE_ID}">INV-2083/84-00009</a>`,
    );
  });

  it('adds no promise line and no invoice link to a row without a promise', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    expect(html).not.toContain('promise to pay');
    expect(html).not.toContain('Promised to pay');
    expect(html).not.toContain('href="/invoices/');
  });

  it('shows the asOf date from the response and never today', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2031-03-03T06:00:00Z'));
    mocks.getAgingPage.mockResolvedValue(page(agingReport({ asOf: '2026-11-09' })));
    const html = await render();
    expect(html).toContain('09 Nov 2026');
    expect(html).toContain('dateTime="2026-11-09"');
    expect(html).not.toContain('2031');
    expect(html).not.toContain('3 Mar');
  });

  it('keeps the asOf date and says nothing is open when there are no rows', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport({ rows: [], totals: [] })));
    const html = await render();
    expect(html).toContain('No open receivables.');
    expect(html).toContain('09 Nov 2026');
    expect(html).not.toContain('<table');
  });

  it('still shows a currency total that has no rows, and rows that have no total', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport({ rows: [] })));
    expect(await render()).toContain('NPR 8,88,888.88');
    mocks.getAgingPage.mockResolvedValue(page(agingReport({ totals: [] })));
    const html = await render();
    expect(html).toContain('NPR 9,99,999.00');
    expect(html).not.toContain('Total NPR');
  });

  it('says in words that the roles lack receivables on a 403 from the API', async () => {
    mocks.getAgingPage.mockRejectedValue(new ApiError(403, 'no'));
    const html = await render();
    expect(html).toContain('Your roles do not include receivables');
    expect(html).not.toContain('Reload the aging report');
  });

  it('does not call the API at all for a role without ar.read', async () => {
    mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['sales'] });
    const html = await render();
    expect(html).toContain('Your roles do not include receivables');
    expect(mocks.getAgingPage).not.toHaveBeenCalled();
  });

  it('opens the report for a role whose saved grants add ar.read, though its defaults lack it', async () => {
    mocks.requireStaffSession.mockResolvedValue({ accessToken: 'live-1', roles: ['sales'] });
    mocks.getMe.mockResolvedValue(liveGrants('customer.read', 'ar.read'));
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    expect(mocks.getAgingPage).toHaveBeenCalledTimes(1);
    expect(html).not.toContain('Your roles do not include receivables');
  });

  it('closes the report for a role whose saved grants removed ar.read, though its defaults hold it', async () => {
    mocks.requireStaffSession.mockResolvedValue({ accessToken: 'live-2', roles: ['finance'] });
    mocks.getMe.mockResolvedValue(liveGrants('customer.read'));
    const html = await render();
    expect(html).toContain('Your roles do not include receivables');
    expect(mocks.getAgingPage).not.toHaveBeenCalled();
  });

  it('offers a reload on an error, and on an invalid response', async () => {
    mocks.getAgingPage.mockRejectedValue(
      new ApiError(502, 'GET /v1/receivables/aging returned an invalid body'),
    );
    const html = await render();
    expect(html).toContain('The aging report did not load');
    expect(html).toContain('Reload the aging report');
  });

  it('keeps a very long customer name inside a wrapping cell', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(agingReport({ rows: [agingRow({ customerName: 'N'.repeat(400) })] })),
    );
    const html = await render();
    expect(html).toContain('N'.repeat(400));
    expect(html).toMatch(/class="[^"]*customer/);
  });
});

describe('cross-links on the aging', () => {
  it('shows promise invoice numbers as text without invoice.read', async () => {
    mocks.getMe.mockResolvedValue(liveGrants('ar.read'));
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({
              openPromiseDate: '2026-11-25',
              openPromiseInvoice: { id: OTHER_INVOICE_ID, number: 'INV-2083/84-00009' },
            }),
          ],
          totals: [],
        }),
      ),
    );
    const html = await render();

    expect(html).toContain('INV-2083/84-00009');
    expect(html).not.toContain('href="/invoices/');
  });
  it('shows six band columns and Total', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    for (const label of [
      'Current',
      '1-15 days',
      '16-30 days',
      '31-60 days',
      '61-90 days',
      'Over 90 days',
      '>Total<',
      'Disputed / on hold',
    ]) {
      expect(html).toContain(label);
    }
  });
  it('passes the URL filters to the API', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport(), 100));
    await render({
      groupBy: 'project',
      asOf: '2026-11-01',
      customer: CUSTOMER_ID,
      currency: 'USD',
      q: 'acme',
      page: '2',
      rows: '50',
    });
    expect(mocks.getAgingPage).toHaveBeenCalledWith(expect.anything(), {
      groupBy: 'project',
      asOf: '2026-11-01',
      q: 'acme',
      customer: CUSTOMER_ID,
      currency: 'USD',
      limit: 50,
      page: 2,
    });
    mocks.getAgingPage.mockClear();
    await render({ groupBy: 'month', currency: 'EUR' });
    const [, filter] = mocks.getAgingPage.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(filter.groupBy).toBe('customer');
    expect(filter.currency).toBeUndefined();
  });
  it('shows a Project column with No project for a row without one', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          groupBy: 'project',
          rows: [
            agingRow({ projectId: INVOICE_ID, projectName: 'Rollout' }),
            agingRow({ projectId: null, projectName: null }),
          ],
        }),
      ),
    );
    const html = await render({ groupBy: 'project' });
    expect(html).toContain('>Project<');
    expect(html).toContain('Rollout');
    expect(html).toContain('No project');
  });
  it('marks a row on hold', async () => {
    mocks.getAgingPage.mockResolvedValue(
      page(
        agingReport({
          rows: [
            agingRow({ hasOpenHold: true }),
            agingRow({ customerId: OTHER_CUSTOMER_ID, customerName: 'Other Co' }),
          ],
        }),
      ),
    );
    const html = await render();
    const body = /<tbody>.*?<\/tbody>/s.exec(html)?.[0] ?? '';
    expect(body.match(/Disputed \/ on hold/g)).toHaveLength(1);
    const other = /<tr>(?:(?!<\/tr>).)*Other Co.*?<\/tr>/s.exec(body)?.[0] ?? '';
    expect(other).not.toBe('');
    expect(other).not.toContain('Disputed / on hold');
  });
  it('draws the Receivables hub tab Aging as the current tab', async () => {
    mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['founder'] });
    mocks.getAgingPage.mockResolvedValue(page(agingReport()));
    const html = await render();
    const tab = /<a[^>]*>Aging<\/a>/.exec(html)?.[0] ?? '';
    expect(tab).toContain('aria-current="page"');
    expect(tab).toContain('href="/receivables/aging"');
    expect(html).toMatch(/<h1[^>]*>Receivables aging<\/h1>/);
  });
  it('pages the rows', async () => {
    mocks.getAgingPage.mockResolvedValue(page(agingReport(), 60));
    const html = await render();
    expect(html).toContain('Page 1 of 3');
    expect(html).toContain('href="/receivables/aging?page=2"');
    mocks.getAgingPage.mockResolvedValue(page(agingReport(), 10));
    expect(await render()).not.toContain('Page 1 of');
  });
});
