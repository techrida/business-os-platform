import { randomUUID } from 'node:crypto';

import type { AdvanceOrderOptionDto, CompanyBankAccount } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { listAdvanceOrders } from '@/lib/api-payouts';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { paymentRequestFailure } from '../failure';
import { AdvanceRequestForm } from '../advance-form';

export const metadata: Metadata = { title: 'New advance request · Business OS' };
export const dynamic = 'force-dynamic';

export default async function NewAdvanceRequestPage() {
  const session = await requireStaffSession('/payables/payment-requests/new-advance');
  const allowed = hasGrant(await getGrants(session), 'payables.payment.request');
  let orders: AdvanceOrderOptionDto[] = [];
  let bankAccounts: CompanyBankAccount[] = [];
  let problem: string | undefined;

  if (allowed) {
    const [ordersRead, bankAccountsRead] = await Promise.all([
      listAdvanceOrders(session).then(
        (rows) => ({ rows }),
        (err: unknown) => ({ err }),
      ),
      listCompanyBankAccounts(session).then(
        (rows) => ({ rows }),
        (err: unknown) => ({ err }),
      ),
    ]);
    if ('rows' in ordersRead) orders = ordersRead.rows;
    else problem = paymentRequestFailure(ordersRead.err).message;
    if ('rows' in bankAccountsRead) bankAccounts = bankAccountsRead.rows;
    else problem ??= paymentRequestFailure(bankAccountsRead.err).message;
  }

  const eligibleOrders = orders.filter((order) => order.advanceLeft !== '0.00');
  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Payment requests', href: '/payables/payment-requests' },
          { label: 'New advance' },
        ]}
      />
      {allowed && problem === undefined && eligibleOrders.length > 0 ? null : (
        <PageHeader
          title="New advance request"
          description="Pay a vendor before the bill, against an issued purchase order. The order sets how much may be paid in advance."
        />
      )}
      {!allowed ? (
        <Alert tone="info" role="alert">
          Your roles do not include payment requests.
        </Alert>
      ) : problem !== undefined ? (
        <Alert
          tone="error"
          role="alert"
          actions={<Link href="/payables/payment-requests/new-advance">Reload this page</Link>}
        >
          {problem}
        </Alert>
      ) : eligibleOrders.length === 0 ? (
        <Alert tone="info" role="status">
          No issued purchase order allows an advance right now. An order allows one when its advance
          share is above zero and not yet used up.
        </Alert>
      ) : (
        <AdvanceRequestForm
          orders={eligibleOrders}
          bankAccounts={bankAccounts}
          idempotencyKey={randomUUID()}
        />
      )}
    </Page>
  );
}
