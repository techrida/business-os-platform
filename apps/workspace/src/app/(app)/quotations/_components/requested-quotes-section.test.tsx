import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  listQuoteRequests: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/api-quote-requests', () => ({
  listQuoteRequests: m.listQuoteRequests,
  dismissQuoteRequest: vi.fn(),
}));

const { RequestedQuotesSection } = await import('./requested-quotes-section');

const session = { accessToken: 'tok' } as never;

const request = (over: Record<string, unknown> = {}) => ({
  id: '10000000-0000-4000-8000-000000000001',
  requestNumber: 'RQ-2082/83-00001',
  customerId: '0a000000-0000-4000-8000-000000000003',
  customerName: 'Acme Traders',
  status: 'requested',
  notes: null,
  currencyCode: 'NPR',
  convertedQuotationId: null,
  lineCount: 2,
  createdAt: '2026-12-29T10:00:00.000Z',
  ...over,
});

beforeEach(() => {
  m.listQuoteRequests.mockReset();
});

describe('RequestedQuotesSection', () => {
  it('renders nothing when there is no open request', async () => {
    m.listQuoteRequests.mockResolvedValue([
      request({
        status: 'converted',
        convertedQuotationId: '4e000000-0000-4000-8000-000000000001',
      }),
    ]);
    expect(await RequestedQuotesSection({ session })).toBeNull();
  });

  it('renders nothing when the read fails', async () => {
    m.listQuoteRequests.mockRejectedValue(new Error('nope'));
    expect(await RequestedQuotesSection({ session })).toBeNull();
  });

  it('pins the open requests with Create quotation and Dismiss actions', async () => {
    m.listQuoteRequests.mockResolvedValue([request()]);
    const html = renderToStaticMarkup(await RequestedQuotesSection({ session }));
    expect(html).toContain('Requested quotes (1)');
    expect(html).toContain('RQ-2082/83-00001');
    expect(html).toContain('Acme Traders');
    expect(html).toContain(
      'href="/quotations/new?quoteRequestId=10000000-0000-4000-8000-000000000001"',
    );
    expect(html).toContain('Create quotation');
    expect(html).toContain('Dismiss');
    expect(html).toContain('name="id" value="10000000-0000-4000-8000-000000000001"');
  });
});
