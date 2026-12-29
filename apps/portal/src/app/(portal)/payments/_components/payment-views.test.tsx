import { MAX_UPLOAD_BYTES } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PortalPaymentListItem } from '@/lib/api.billing';
import { session } from '@/lib/billing-test-support';

import { PaymentList } from './payment-list';
import { proofProblem } from './proof-rules';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/session', () => ({ getSession: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/payments',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
const listPortalPaymentsPage = vi.fn<(...args: unknown[]) => unknown>();
const listPortalPayments = vi.fn<(...args: unknown[]) => unknown>();
const getPortalKybStatus = vi.fn<(...args: unknown[]) => unknown>();
vi.mock('@/lib/api.billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api.billing')>()),
  getPortalStatementStatus: () => Promise.resolve({ enabled: false }),
  getPortalKybStatus: (...args: unknown[]) => getPortalKybStatus(...args),
  listPortalPaymentsPage: (...args: unknown[]) => listPortalPaymentsPage(...args),
  listPortalPayments: (...args: unknown[]) => listPortalPayments(...args),
}));
vi.mock('@/lib/portal-grants', () => ({ portalGrantCheck: () => Promise.resolve(null) }));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: () => Promise.resolve(undefined) }));

const { PaymentForm } = await import('./payment-form');
const { getSession } = await import('@/lib/session');
const { default: PaymentsPage } = await import('../page');

const KEY = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const INVOICE = { id: '1f8fad5b-d9cb-469f-a165-70867728950e', number: 'INV-2083/84-00001' };

const row = (over: Partial<PortalPaymentListItem> = {}): PortalPaymentListItem => ({
  id: '4f8fad5b-d9cb-469f-a165-70867728950e',
  status: 'submitted',
  number: null,
  method: 'bank_transfer',
  currency: 'NPR',
  amount: '2018180.00',
  receivedOn: '2026-11-09',
  bankReference: 'TXN-1',
  rejectionReason: null,
  ...over,
});

describe('PaymentList', () => {
  it('shows each payment with its server status, method, reference and formatted amount', () => {
    const html = renderToStaticMarkup(
      <PaymentList
        items={[
          row(),
          row({
            id: '5f8fad5b-d9cb-469f-a165-70867728950e',
            status: 'verified',
            number: 'RCPT-2083/84-00001',
            method: 'qr',
            bankReference: null,
            currency: 'USD',
            amount: '1500.50',
          }),
          row({ id: '6f8fad5b-d9cb-469f-a165-70867728950e', status: 'rejected' }),
        ]}
      />,
    );
    for (const text of [
      'Awaiting verification',
      'Verified',
      'Not accepted',
      'RCPT-2083/84-00001',
      'QR payment',
      'Bank transfer',
      'NPR 20,18,180.00',
      'USD 1,500.50',
      '9 Nov 2026',
      'TXN-1',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('—');
    for (const word of ['verifiedBy', 'submittedBy', 'customerId', 'version']) {
      expect(html).not.toContain(word);
    }
  });
});

describe('PaymentList rejection reason', () => {
  it('shows the rejection reason only when the API sends one', () => {
    const shared = renderToStaticMarkup(
      <PaymentList items={[row({ status: 'rejected', rejectionReason: 'Slip unreadable' })]} />,
    );
    expect(shared).toContain('Rejection reason: Slip unreadable');
    const hidden = renderToStaticMarkup(
      <PaymentList items={[row({ status: 'rejected', rejectionReason: null })]} />,
    );
    expect(hidden).not.toContain('Rejection reason');
  });
});

describe('PaymentForm', () => {
  const render = (over: Partial<Parameters<typeof PaymentForm>[0]> = {}) =>
    renderToStaticMarkup(
      <PaymentForm
        idempotencyKey={KEY}
        today="2026-11-10"
        defaultCurrency="NPR"
        enabledCurrencies={['NPR', 'USD']}
        suggestedAmount=""
        {...over}
      />,
    );

  it('asks for amount, date, method, reference and proof, with the key and no date after today', () => {
    const html = render();
    for (const name of ['amount', 'method', 'receivedOn', 'bankReference', 'currency']) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="application/pdf,image/png,image/jpeg,image/webp"');
    expect(html).toContain(`name="idempotencyKey" value="${KEY}"`);
    expect(html).toContain('max="2026-11-10"');
    expect(html).toContain('Submit payment');
    expect(html).not.toContain('name="invoice"');
    expect(html).not.toContain('customer');
  });

  it("from an invoice, names it and prefills the server's currency and open amount", () => {
    const html = render({
      invoice: INVOICE,
      defaultCurrency: 'USD',
      suggestedAmount: '1000000.00',
    });
    expect(html).toContain('Paying invoice');
    expect(html).toContain('INV-2083/84-00001');
    expect(html).toContain(`name="invoice" value="${INVOICE.id}"`);
    expect(html).toContain('name="amount" value="1,000,000.00"');
    expect(html).toContain('<input type="hidden" name="currency" value="USD"/>');
    expect(html).not.toContain('Payments in it are still accepted');
  });

  it('from an invoice in a switched-off currency, starts blank with a note and the open amount', () => {
    const html = render({
      invoice: INVOICE,
      defaultCurrency: 'INR',
      enabledCurrencies: ['NPR', 'USD'],
      suggestedAmount: '1000000.00',
    });
    // Old code started on NPR and dropped the open amount.
    expect(html).toContain('<input type="hidden" name="currency" value=""/>');
    expect(html).toContain(
      'This invoice is in INR, which is switched off for the company. Payments in it are still accepted. The amount filled in is in INR.',
    );
    expect(html).toContain('name="amount" value="1000000.00"');
  });
});

describe('proofProblem', () => {
  const ok = { name: 'slip.pdf', type: 'application/pdf', size: 1024 };

  it('accepts a PDF and the picture types a bank slip comes as', () => {
    expect(proofProblem(ok)).toBeNull();
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) {
      expect(proofProblem({ ...ok, name: 'slip', type })).toBeNull();
    }
  });

  it('refuses other types, empty and oversized files, and names with a path', () => {
    expect(proofProblem({ ...ok, type: 'application/x-msdownload' })).toMatch(/not a PDF/);
    expect(
      proofProblem({
        ...ok,
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }),
    ).toMatch(/not a PDF/);
    expect(proofProblem({ ...ok, size: 0 })).toMatch(/empty/);
    expect(proofProblem({ ...ok, size: MAX_UPLOAD_BYTES })).toBeNull();
    expect(proofProblem({ ...ok, size: MAX_UPLOAD_BYTES + 1 })).toMatch(/larger than 25 MB/);
    expect(proofProblem({ ...ok, name: '../slip.pdf' })).toMatch(/no usable name/);
    expect(proofProblem({ ...ok, name: ' ' })).toMatch(/no usable name/);
  });
});

describe('PaymentsPage', () => {
  beforeEach(() => {
    vi.mocked(getSession).mockResolvedValue(session);
    listPortalPaymentsPage.mockReset();
    listPortalPayments.mockReset();
    getPortalKybStatus.mockReset();
    getPortalKybStatus.mockResolvedValue({ verified: true });
  });

  it('pages the unfiltered list', async () => {
    listPortalPaymentsPage.mockResolvedValue({ items: [row()], total: 60 });
    const html = renderToStaticMarkup(await PaymentsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Payment pages');
    expect(html).toContain('href="/payments?page=2"');
    expect(listPortalPayments).not.toHaveBeenCalled();
  });

  it('reads the whole list when a filter is set', async () => {
    listPortalPayments.mockResolvedValue([row({ status: 'rejected' })]);
    const html = renderToStaticMarkup(
      await PaymentsPage({ searchParams: Promise.resolve({ status: 'rejected' }) }),
    );
    expect(listPortalPayments).toHaveBeenCalled();
    expect(listPortalPaymentsPage).not.toHaveBeenCalled();
    expect(html).not.toContain('Payment pages');
  });

  it('hides the pay CTA and shows the KYB notice for an unverified customer admin', async () => {
    vi.mocked(getSession).mockResolvedValue({ ...session, roles: ['customer_admin'] });
    getPortalKybStatus.mockResolvedValue({ verified: false });
    listPortalPaymentsPage.mockResolvedValue({ items: [row()], total: 1 });
    const html = renderToStaticMarkup(await PaymentsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Complete KYB verification before submitting invoice payments.');
    expect(html).toContain('href="/kyb"');
    expect(html).not.toContain('href="/payments/new"');
    expect(html).toContain('1 payment');
  });

  it('tells an unverified customer user to contact their company admin', async () => {
    vi.mocked(getSession).mockResolvedValue({ ...session, roles: ['customer_user'] });
    getPortalKybStatus.mockResolvedValue({ verified: false });
    listPortalPaymentsPage.mockResolvedValue({ items: [], total: 0 });
    const html = renderToStaticMarkup(await PaymentsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Complete KYB verification before submitting invoice payments.');
    expect(html).toContain('Contact your company admin');
    expect(html).not.toContain('href="/kyb"');
    expect(html).not.toContain('href="/payments/new"');
  });
});
