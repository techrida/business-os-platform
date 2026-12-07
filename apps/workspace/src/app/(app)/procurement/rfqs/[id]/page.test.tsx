// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ roles: ['procurement'] as string[] }));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  getMe: () => Promise.reject(new Error('offline')),
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ roles: session.roles, accessToken: 'tok' }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/procurement/rfqs',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../actions', () => ({
  scoreQuotationAction: vi.fn(),
  recommendQuotationAction: vi.fn(),
  commitRfqAction: vi.fn(),
  extendDeadlineAction: vi.fn(),
  removeRfqFileAction: vi.fn(),
}));
const rfqApi = vi.hoisted(() => ({
  getRfq: vi.fn(),
  getComparison: vi.fn(),
  listSubmissions: vi.fn(),
}));
vi.mock('@/lib/api-rfqs', () => rfqApi);
vi.mock('@/lib/api-procurement', () => ({
  getPurchaseRequest: () =>
    Promise.resolve({ id: PR, number: 'PR-2082/83-00007', status: 'sourcing', lines: [] }),
}));
const kernelApi = vi.hoisted(() => ({ getApprovalRequest: vi.fn() }));
vi.mock('@/lib/api-kernel', () => kernelApi);
vi.mock('@/lib/api-rfq-attachments', () => ({ listRfqAttachments: () => Promise.resolve([]) }));

const { default: DetailPage } = await import('./page');

const RFQ = '11111111-1111-4111-8111-111111111111';
const PR = '22222222-2222-4222-8222-222222222222';
const V1 = '33333333-3333-4333-8333-333333333333';
const Q1 = '55555555-5555-4555-8555-555555555555';

const rfq = {
  id: RFQ,
  number: 'RFQ-2082/83-00001',
  purchaseRequestId: PR,
  deadline: '2026-12-01T10:00:00.000Z',
  status: 'open',
  vendorIds: [V1],
  vendors: [{ id: V1, name: 'Everest Supplies Pvt Ltd', emailNotice: null }],
  recommendedQuotationId: null,
  fewerThanThreeReason: null,
  recommendationRationale: null,
  commitmentApprovalRequestId: null,
  version: 1,
};
const quotation = {
  id: Q1,
  rfqId: RFQ,
  vendorId: V1,
  currency: 'NPR',
  subtotal: '3001.00',
  taxAmount: '390.13',
  total: '3391.13',
  fxRate: '1.000000',
  totalNpr: '3391.13',
  deliveryDays: 14,
  documentId: PR,
  revisionNo: 1,
  vendorName: 'Everest Supplies Pvt Ltd',
  averageScore: null,
  scores: [],
  revisions: [],
  lines: [
    {
      id: '99999999-9999-4999-8999-999999999991',
      prLineId: '99999999-9999-4999-8999-999999999992',
      lineNo: 1,
      description: 'Laptop 14-inch',
      quantity: '2.0000',
      unitPrice: '1500.50',
      taxCode: 'VAT13',
      taxRateBp: 1300,
      gross: '3001.00',
      taxAmount: '390.13',
      lineTotal: '3391.13',
    },
  ],
};

async function render(): Promise<Document> {
  const out = renderToStaticMarkup(
    await DetailPage({ params: Promise.resolve({ id: RFQ }), searchParams: Promise.resolve({}) }),
  );
  return new DOMParser().parseFromString(out, 'text/html');
}

function heading(doc: Document, text: string): Element {
  const found = [...doc.querySelectorAll('h2')].find((h) => h.textContent?.trim() === text);
  if (!found) throw new Error(`No heading ${text}`);
  return found;
}

function table(doc: Document, caption: string): Element {
  const found = [...doc.querySelectorAll('caption')].find((c) =>
    c.textContent?.trim().startsWith(caption),
  );
  if (!found) throw new Error(`No table ${caption}`);
  return found;
}

const before = (a: Node, b: Node) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-15T00:00:00Z'));
  session.roles = ['procurement'];
  rfqApi.getRfq.mockResolvedValue(rfq);
  rfqApi.getComparison.mockResolvedValue([quotation]);
  rfqApi.listSubmissions.mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('RFQ detail: Score & Recommend sit above the quotation tables', () => {
  it('puts scoring and the recommendation before the comparison and the line tables', async () => {
    const doc = await render();
    const score = heading(doc, 'Score the quotations');
    const recommend = heading(doc, 'Recommend a quotation');
    for (const quoteTable of [
      table(doc, 'Quotations received'),
      table(doc, 'Lines quoted by Everest Supplies Pvt Ltd'),
    ]) {
      expect(before(score, quoteTable)).toBe(true);
      expect(before(recommend, quoteTable)).toBe(true);
    }
  });

  it('shows neither form to a reader without the sourcing grant', async () => {
    session.roles = ['viewer'];
    const doc = await render();
    const headings = [...doc.querySelectorAll('h2')].map((h) => h.textContent?.trim());
    expect(headings).not.toContain('Score the quotations');
    expect(headings).not.toContain('Recommend a quotation');
    expect(doc.body.textContent).toContain('Lines quoted by');
  });
});

describe('RFQ detail: a returned commitment past the deadline (unit S03)', () => {
  it('shows the reopen prompt with the extend form for a returned RFQ past its deadline', async () => {
    rfqApi.getRfq.mockResolvedValue({
      ...rfq,
      deadline: '2026-11-08T00:00:00.000Z',
      commitmentApprovalRequestId: '77777777-7777-4777-8777-777777777777',
    });
    kernelApi.getApprovalRequest.mockRejectedValue(new Error('offline'));
    const doc = await render();
    const prompt = [...doc.querySelectorAll('[role="status"]')].find((el) =>
      el.textContent?.includes('The commitment was returned and the deadline has passed'),
    );
    if (!prompt) throw new Error('No reopen prompt');
    expect(prompt.textContent).toContain('Extend the deadline to take new or revised quotations.');
    expect(
      [...prompt.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'Extend deadline',
      ),
    ).toBe(true);
    expect(doc.body.textContent).not.toContain('The quotation deadline has passed');
  });
});

describe('RFQ detail: the way to the line comparison (S05)', () => {
  const compareLink = (doc: Document) =>
    [...doc.querySelectorAll('a')].find((a) => a.textContent?.trim() === 'Compare lines');

  it('links Compare lines once a quotation is recorded', async () => {
    const doc = await render();
    expect(compareLink(doc)?.getAttribute('href')).toBe(`/procurement/rfqs/${RFQ}/compare`);
  });

  it('has no link while no quotation is recorded', async () => {
    rfqApi.getComparison.mockResolvedValue([]);
    expect(compareLink(await render())).toBeUndefined();
  });

  it('has no link for a reader without the sourcing grant, whom the comparison refuses', async () => {
    session.roles = ['viewer'];
    expect(compareLink(await render())).toBeUndefined();
  });
});
