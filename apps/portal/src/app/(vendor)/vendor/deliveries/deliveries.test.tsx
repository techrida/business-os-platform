import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DOC, IDEM, PO, Redirect, vendorSession } from '../_upload/test-kit';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getVendorOnboarding: vi.fn(),
  listVendorPurchaseOrders: vi.fn(),
  listVendorDeliveryNotices: vi.fn(),
  getVendorDeliveryOrderLines: vi.fn(),
  submitVendorDeliveryNotice: vi.fn(),
  withdrawVendorDeliveryNotice: vi.fn(),
  formProps: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/vendor/deliveries',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api.vendor', () => ({
  getVendorOnboarding: m.getVendorOnboarding,
  listVendorPurchaseOrders: m.listVendorPurchaseOrders,
}));
vi.mock('@/lib/api.vendor-delivery-notices', () => ({
  listVendorDeliveryNotices: m.listVendorDeliveryNotices,
  getVendorDeliveryOrderLines: m.getVendorDeliveryOrderLines,
  submitVendorDeliveryNotice: m.submitVendorDeliveryNotice,
  withdrawVendorDeliveryNotice: m.withdrawVendorDeliveryNotice,
}));

// The form is a Client Component; the page test only needs what the page hands it.
vi.mock('./new/delivery-notice-form', () => ({
  DeliveryNoticeForm: (props: unknown) => {
    m.formProps(props);
    return null;
  },
}));

const { default: DeliveriesPage } = await import('./page');
const { default: NewDeliveryNoticePage } = await import('./new/page');
const { loadOrderLinesAction, submitDeliveryNoticeAction } = await import('./new/actions');
const { ApiError } = await import('@/lib/api');
const { VendorNav } = await import('@/components/vendor/vendor-nav');

const notice = (id: string, status: 'submitted' | 'received', vendorReference: string) => ({
  id,
  purchaseOrderId: PO,
  purchaseOrderNumber: 'PO-QA-1',
  vendorReference,
  dispatchedOn: '2026-12-01',
  expectedOn: null,
  status,
  documents: [{ documentId: DOC, filename: 'challan.pdf', scanStatus: 'clean' }],
  lines: [],
  createdAt: '2026-12-01T05:00:00.000Z',
});

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rows = (html: string) => html.split('<tr>').slice(2);
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((x) => x[1]);

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.getSession.mockResolvedValue(vendorSession());
  m.getVendorOnboarding.mockResolvedValue({ capability: 'full' });
});

describe('vendor deliveries pages', () => {
  it('lists notices with Withdraw on sent ones, and the form needs a file', async () => {
    m.listVendorDeliveryNotices.mockResolvedValue([
      notice('11111111-1111-4111-8111-111111111111', 'submitted', 'CH-SENT'),
      notice('22222222-2222-4222-8222-222222222222', 'received', 'CH-RECEIVED'),
    ]);
    const html = renderToStaticMarkup(
      await DeliveriesPage({ searchParams: Promise.resolve({ sent: '1' }) }),
    );
    const words = text(html);
    expect(words).toContain('Deliveries');
    expect(words).toContain('Tell us about a delivery');
    expect(words).toContain('Delivery notice sent.');
    for (const column of ['Purchase order', 'Challan', 'Dispatched', 'Status']) {
      expect(html).toContain(`<th scope="col">${column}</th>`);
    }
    const [sent, received] = rows(html);
    expect(text(sent ?? '')).toContain('CH-SENT');
    expect(text(sent ?? '')).toContain('Sent');
    expect(text(sent ?? '')).toContain('Withdraw this delivery notice?');
    expect(text(received ?? '')).toContain('Received');
    expect(text(received ?? '')).not.toContain('Withdraw');

    const result = await submitDeliveryNoticeAction(
      { key: IDEM },
      (() => {
        const f = new FormData();
        f.set('idempotencyKey', IDEM);
        f.set('purchaseOrderId', PO);
        f.set('vendorReference', 'CH-1');
        f.set('dispatchedOn', '2026-12-01');
        f.set('documentIds', '');
        return f;
      })(),
    );
    expect(result.fieldErrors?.file).toBe('Add the challan as a PDF or a picture.');
    expect(m.submitVendorDeliveryNotice).not.toHaveBeenCalled();

    // A goods photo alone does not stand in for the challan.
    const photoOnly = await submitDeliveryNoticeAction(
      { key: IDEM },
      (() => {
        const f = new FormData();
        f.set('idempotencyKey', IDEM);
        f.set('purchaseOrderId', PO);
        f.set('vendorReference', 'CH-1');
        f.set('dispatchedOn', '2026-12-01');
        f.set('challanId', '');
        f.set('documentIds', DOC);
        return f;
      })(),
    );
    expect(photoOnly.fieldErrors?.file).toBe('Add the challan as a PDF or a picture.');
    expect(m.submitVendorDeliveryNotice).not.toHaveBeenCalled();

    const nav = renderToStaticMarkup(<VendorNav capability="full" />);
    const links = hrefs(nav);
    expect(links.indexOf('/vendor/deliveries')).toBe(links.indexOf('/vendor/bills') + 1);
    expect(hrefs(renderToStaticMarkup(<VendorNav capability="read_only" />))).not.toContain(
      '/vendor/deliveries',
    );
  });

  it('a failed line lookup says so, and never looks like an order with no lines', async () => {
    m.getVendorDeliveryOrderLines.mockRejectedValueOnce(new ApiError(503, 'down', undefined));
    const failed = await loadOrderLinesAction(PO);
    expect(failed.lines).toEqual([]);
    expect('error' in failed && failed.error).toBe(
      'We could not load the lines of this order. Choose it again to try once more.',
    );

    m.getVendorDeliveryOrderLines.mockResolvedValueOnce({ purchaseOrderId: PO, lines: [] });
    expect(await loadOrderLinesAction(PO)).toEqual({ lines: [] });
  });

  it('an order in ?po= whose lines cannot be found is not chosen up front', async () => {
    m.listVendorPurchaseOrders.mockResolvedValue([{ id: PO, number: 'PO-QA-1', status: 'issued' }]);
    m.getVendorDeliveryOrderLines.mockRejectedValue(new ApiError(404, 'gone', undefined));
    renderToStaticMarkup(
      await NewDeliveryNoticePage({ searchParams: Promise.resolve({ po: PO }) }),
    );
    expect(m.formProps).toHaveBeenCalledWith(expect.objectContaining({ orderId: '', lines: [] }));
  });
});
