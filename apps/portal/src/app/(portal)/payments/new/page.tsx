import { randomUUID } from 'node:crypto';

import { portalEnabledCurrencies } from '@bos/contracts';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { todayInKathmandu } from '@/components/portal/quotation-status';
import { Alert } from '@/components/portal/alert';
import { KybPaymentNotice } from '@/components/portal/kyb-payment-notice';
import styles from '@/components/portal/page.module.css';
import { ApiError } from '@/lib/api';
import {
  getPortalInvoice,
  getPortalInvoiceSettlement,
  listPortalInvoicesPage,
} from '@/lib/api.billing';
import { getPortalDisplay } from '@/lib/portal-display';
import { readPortalKybVerified } from '@/lib/portal-kyb';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

import type { IntendedInvoiceOption } from '../_components/intended-invoices-field';
import { PaymentForm } from '../_components/payment-form';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Submit a payment, optionally from an invoice (`?invoice=<id>`). From an invoice, the currency and
 * the amount still open are the server's figures. A bad invoice id, a 404 and a 403 all show the
 * invoice not-found page, so this URL cannot be used to probe for invoices that are not the
 * customer's. The company's enabled currencies, read once per request, mark which currencies are
 * switched off; a payment is accepted in any of them.
 */
export default async function NewPaymentPage({
  searchParams,
}: {
  searchParams: Promise<{ invoice?: string | string[] }>;
}) {
  const { invoice } = await searchParams;
  const invoiceId = typeof invoice === 'string' ? invoice : undefined;
  if (invoiceId !== undefined && !UUID.test(invoiceId)) notFound();
  const returnTo = `/auth/login?returnTo=${encodeURIComponent(
    invoiceId ? `/payments/new?invoice=${invoiceId}` : '/payments/new',
  )}`;

  const session = await getSession();
  if (!session) redirect(returnTo);
  const check = await portalGrantCheck(session);
  if (check !== null && !check('portal.payment.submit')) {
    return (
      <main className={styles.main}>
        <p className={styles.back}>
          <Link href="/payments">← Your payments</Link>
        </p>
        <Alert tone="info" role="status">
          Your account can view payments but cannot submit one. Ask your company&rsquo;s portal
          administrator if you need to.
        </Alert>
      </main>
    );
  }
  let kybVerified: boolean | null = null;
  try {
    kybVerified = await readPortalKybVerified(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(returnTo);
    throw err;
  }
  if (kybVerified === false) {
    return (
      <main className={styles.main}>
        <p className={styles.back}>
          <Link href={invoiceId !== undefined ? `/invoices/${invoiceId}` : '/payments'}>
            {invoiceId !== undefined ? '← Back to the invoice' : '← Your payments'}
          </Link>
        </p>
        <div className={styles.head}>
          <h1 className={styles.title}>Submit a payment</h1>
          <p className={styles.lede}>
            Tell us about a payment you have sent and attach the bank slip or receipt. We check it
            before it counts against your invoices.
          </p>
        </div>
        <KybPaymentNotice isAdmin={session.roles.includes('customer_admin')} />
      </main>
    );
  }
  // Started before the invoice reads so they overlap; it never throws.
  const display = getPortalDisplay(session);

  let context: { id: string; number: string } | undefined;
  let currency: 'NPR' | 'INR' | 'USD' = 'NPR';
  let suggestedAmount = '';
  if (invoiceId !== undefined) {
    try {
      const [view, settlement] = await Promise.all([
        getPortalInvoice(session, invoiceId),
        getPortalInvoiceSettlement(session, invoiceId),
      ]);
      context = { id: view.id, number: view.number };
      currency = view.currency;
      suggestedAmount = settlement.openAmount;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) notFound();
      if (err instanceof ApiError && err.status === 401) redirect(returnTo);
      throw err;
    }
  }

  // The customer's open invoices, for "This payment is for". The field is optional, so only a 401 stops the page.
  let openInvoices: IntendedInvoiceOption[] = [];
  try {
    const page = await listPortalInvoicesPage(session, {
      kind: ['tax_invoice', 'debit_note'],
      limit: 100,
      offset: 0,
    });
    openInvoices = page.items
      .filter((i) => Number(i.openAmount) > 0)
      .map((i) => ({ id: i.id, number: i.number, currency: i.currency, openAmount: i.openAmount }));
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(returnTo);
  }
  // The invoice the customer came from may be past the first 100: offer it anyway, so it can stay ticked.
  if (
    context !== undefined &&
    Number(suggestedAmount) > 0 &&
    !openInvoices.some((o) => o.id === context.id)
  ) {
    openInvoices = [
      { id: context.id, number: context.number, currency, openAmount: suggestedAmount },
      ...openInvoices,
    ];
  }

  const enabledCurrencies = portalEnabledCurrencies(await display);

  return (
    <main className={styles.main}>
      <p className={styles.back}>
        <Link href={context ? `/invoices/${context.id}` : '/payments'}>
          {context ? '← Back to the invoice' : '← Your payments'}
        </Link>
      </p>
      <div className={styles.head}>
        <h1 className={styles.title}>Submit a payment</h1>
        <p className={styles.lede}>
          Tell us about a payment you have sent and attach the bank slip or receipt. We check it
          before it counts against your invoices.
        </p>
      </div>
      <PaymentForm
        idempotencyKey={randomUUID()}
        today={todayInKathmandu()}
        invoice={context}
        defaultCurrency={currency}
        enabledCurrencies={enabledCurrencies}
        suggestedAmount={suggestedAmount}
        openInvoices={openInvoices}
        numberSystems={(await display).numberSystems}
      />
    </main>
  );
}
