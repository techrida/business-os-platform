import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sampleListItem as sampleInvoice } from '@/app/(portal)/invoices/_components/invoice-fixtures';
import { sampleListItem as sampleQuotation } from '@/components/portal/quotation-fixtures';
import { sampleBill } from '@/components/vendor/vendor-fixtures';
import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY, displayFormat } from '@/lib/display';
import type { Session } from '@/lib/session';

const m = vi.hoisted(() => ({
  listPortalQuotations: vi.fn(),
  listPortalInvoicesPage: vi.fn(),
  listPortalProjects: vi.fn(),
  listPortalChangeRequests: vi.fn(),
  listPortalUatSessions: vi.fn(),
  listPortalProjectDocuments: vi.fn(),
  listVendorRfqs: vi.fn(),
  listVendorBills: vi.fn(),
  getPortalDisplay: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  listPortalQuotations: m.listPortalQuotations,
}));
vi.mock('@/lib/api.billing', () => ({ listPortalInvoicesPage: m.listPortalInvoicesPage }));
vi.mock('@/lib/api-projects', () => ({
  listPortalProjects: m.listPortalProjects,
  listPortalChangeRequests: m.listPortalChangeRequests,
  listPortalUatSessions: m.listPortalUatSessions,
  listPortalProjectDocuments: m.listPortalProjectDocuments,
}));
vi.mock('@/lib/api.vendor', () => ({
  listVendorRfqs: m.listVendorRfqs,
  listVendorBills: m.listVendorBills,
}));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: m.getPortalDisplay }));

const { CORE_PORTAL_TODOS, rfqTitle } = await import('./core');

const session: Session = {
  id: 's'.repeat(43),
  sub: 'user-1',
  orgId: 'org-1',
  orgKind: 'customer',
  partyId: '00000000-0000-4000-8000-0000000000aa',
  roles: ['customer_admin'],
  accessToken: 'access',
  accessExp: 1_900_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

const { money, day } = displayFormat();

function source(id: string) {
  const found = CORE_PORTAL_TODOS.find((s) => s.id === id);
  if (!found) throw new Error(`no source ${id}`);
  return found;
}

const project = (id: string, name: string, status: string) => ({
  id,
  code: `P-${id}`,
  name,
  status,
  plannedStart: null,
  plannedEnd: null,
  progressPct: 0,
  projectManagerName: 'Pat',
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-05T06:00:00Z'), toFake: ['Date'] });
  for (const fn of Object.values(m)) fn.mockReset();
  m.getPortalDisplay.mockResolvedValue(DEFAULT_PORTAL_DISPLAY);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('core portal to-do sources', () => {
  it('quotations to answer: sent and still valid only', async () => {
    const open = sampleQuotation({ id: 'q-1', number: 'QT-1', validUntil: '2026-12-20' });
    m.listPortalQuotations.mockResolvedValue([
      open,
      sampleQuotation({ id: 'q-2', number: 'QT-2', validUntil: '2026-12-01' }),
      sampleQuotation({ id: 'q-3', number: 'QT-3', status: 'accepted', validUntil: '2026-12-20' }),
    ]);
    const items = await source('core.quotations-to-answer').load(session);
    expect(items).toEqual([
      {
        id: 'q-1',
        title: 'Quotation QT-1 is waiting for your answer',
        detail: money(open.total, open.currency),
        href: '/quotations/q-1',
        action: 'Review',
        dueOn: '2026-12-20',
      },
    ]);
  });

  it('invoices due: open balance only, with Send payment proof', async () => {
    m.listPortalInvoicesPage.mockResolvedValue({
      items: [
        sampleInvoice({ id: 'i-1', number: 'I-1', dueDate: '2026-12-09', openAmount: '226000.00' }),
        sampleInvoice({ id: 'i-2', number: 'I-2', dueDate: '2026-12-04', openAmount: '10.00' }),
        sampleInvoice({ id: 'i-3', number: 'I-3', openAmount: '0.00' }),
        sampleInvoice({
          id: 'i-4',
          number: 'D-4',
          kind: 'debit_note',
          dueDate: null,
          openAmount: '5.00',
        }),
      ],
      total: 4,
    });
    const items = await source('core.invoices-due').load(session);
    expect(m.listPortalInvoicesPage).toHaveBeenCalledWith(session, {
      kind: ['tax_invoice', 'debit_note'],
      limit: 100,
      offset: 0,
    });
    expect(items.map((i) => i.title)).toEqual([
      'Invoice I-1 due in 4 days',
      'Invoice I-2 overdue by 1 day',
      'Debit note D-4 is open',
    ]);
    const amounts = ['226000.00', '10.00', '5.00'];
    items.forEach((item, k) => {
      expect(item.action).toBe('Send payment proof');
      expect(item.href).toBe(`/payments/new?invoice=${item.id}`);
      expect(item.detail).toBe(money(amounts[k] ?? '', 'NPR'));
    });
  });

  it('change requests to approve: awaiting your approval, across open projects', async () => {
    m.listPortalProjects.mockResolvedValue([
      project('a', 'Alpha', 'in_progress'),
      project('b', 'Beta', 'completed'),
    ]);
    m.listPortalChangeRequests.mockResolvedValue([
      {
        id: 'cr-1',
        number: 'CR-1',
        status: 'awaiting_your_approval',
        amount: '1500.00',
        currency: 'NPR',
      },
      { id: 'cr-2', number: 'CR-2', status: 'approved', amount: null, currency: null },
    ]);
    const items = await source('core.change-requests-to-approve').load(session);
    expect(items).toEqual([
      {
        id: 'cr-1',
        title: 'Change request CR-1 needs your approval',
        detail: `Alpha · ${money('1500.00', 'NPR')}`,
        href: '/projects/a',
        action: 'Review',
        dueOn: null,
      },
    ]);
    expect(m.listPortalChangeRequests).toHaveBeenCalledTimes(1);
    expect(m.listPortalChangeRequests).toHaveBeenCalledWith(session, 'a');
  });

  it('UAT to sign: sent to the customer only', async () => {
    m.listPortalProjects.mockResolvedValue([project('a', 'Alpha', 'in_progress')]);
    m.listPortalUatSessions.mockResolvedValue([
      { id: 'u-1', title: 'Round 1', status: 'sent_to_customer' },
      { id: 'u-2', title: 'Round 0', status: 'accepted' },
    ]);
    const items = await source('core.uat-to-sign').load(session);
    expect(items.map(({ id, title, href }) => ({ id, title, href }))).toEqual([
      { id: 'u-1', title: 'UAT "Round 1" is ready for your sign-off', href: '/projects/a' },
    ]);
  });

  it('open RFQs with days left', async () => {
    m.listVendorRfqs.mockResolvedValue([
      { id: 'r-1', number: 'RFQ-1', deadline: '2026-12-08T09:00:00Z' },
      { id: 'r-2', number: 'RFQ-2', deadline: '2026-12-05T12:00:00Z' },
      { id: 'r-3', number: 'RFQ-3', deadline: '2026-12-04T00:00:00Z' },
    ]);
    const items = await source('core.rfqs-open').load(session);
    expect(items.map(({ title, action, href }) => ({ title, action, href }))).toEqual([
      { title: 'RFQ RFQ-1 closes in 3 days', action: 'Submit quotation', href: '/vendor/rfqs/r-1' },
      { title: 'RFQ RFQ-2 closes today', action: 'Submit quotation', href: '/vendor/rfqs/r-2' },
    ]);
    expect(rfqTitle('R', 1)).toBe('RFQ R closes tomorrow');
  });

  it('bills: status while unpaid, paid date for 30 days, never rejected', async () => {
    m.listVendorBills.mockResolvedValue([
      sampleBill({ id: 'b-1', number: 'B-1', status: 'under_review', payments: [] }),
      sampleBill({
        id: 'b-2',
        number: 'B-2',
        payments: [
          { paidOn: '2026-12-01', amount: '200.00', reference: 'FT-NEW' },
          { paidOn: '2026-11-20', amount: '100.00', reference: 'FT-OLD' },
        ],
      }),
      sampleBill({
        id: 'b-3',
        number: 'B-3',
        payments: [{ paidOn: '2026-10-01', amount: '1.00', reference: 'FT-GONE' }],
      }),
      sampleBill({ id: 'b-4', number: 'B-4', status: 'rejected', payments: [] }),
    ]);
    const items = await source('core.bills-status').load(session);
    expect(items.map((i) => i.title)).toEqual([
      'Bill B-1 · Being checked',
      `Bill B-2 paid on ${day('2026-12-01')}`,
    ]);
    expect(items[1]?.detail).toContain('reference FT-NEW');
  });

  it('a refused read gives an empty list', async () => {
    m.listPortalQuotations.mockRejectedValue(new ApiError(403, 'x'));
    m.listVendorBills.mockRejectedValue(new Error('down'));
    await expect(source('core.quotations-to-answer').load(session)).resolves.toEqual([]);
    await expect(source('core.bills-status').load(session)).resolves.toEqual([]);
  });
});
