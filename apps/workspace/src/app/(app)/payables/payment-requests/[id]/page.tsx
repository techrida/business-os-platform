import { randomUUID } from 'node:crypto';

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import {
  getPaymentRequest,
  listPaymentRequestItems,
  type PaymentRequestDetail,
} from '@/lib/api-payables';
import { listCompanyBankAccounts } from '@/lib/api-company-accounts';
import { requireStaffSession } from '@/lib/bff';
import { accountLabel } from '@/lib/company-account-options';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants, hasGrant } from '@/lib/grants';

import { poMoney } from '../../../procurement/orders/_lib/model';
import { ApprovalHistory, loadApproval } from '../../_components/approval-history';
import styles from '../../payables.module.css';
import { paymentRequestFailure } from '../failure';
import { PaymentRequestCommand } from '../forms';
import { PAYMENT_STATUS, requestTitle } from '../model';

export const metadata: Metadata = { title: 'Payment request · Business OS' };
export const dynamic = 'force-dynamic';

export default async function PaymentRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`/payables/payment-requests/${id}`);
  const numberSystemsRead = getNumberSystems();
  // Live grants (GET /v1/me), as the links to a payment request are decided, not the role defaults: an
  // approver an admin granted payables.payment.request can open the request their inbox links to.
  const grants = await getGrants(session);
  if (!hasGrant(grants, 'payables.payment.request'))
    return (
      <Page>
        <Alert tone="info" role="alert">
          Your roles do not include payment requests.
        </Alert>
      </Page>
    );
  let request: PaymentRequestDetail;
  try {
    request = await getPaymentRequest(session, id);
  } catch (err) {
    const f = paymentRequestFailure(err);
    if (f.status === 404) notFound();
    return (
      <Page>
        <Alert
          tone={f.status === 403 ? 'info' : 'error'}
          role="alert"
          title="The payment request did not load"
        >
          {f.message}
        </Alert>
      </Page>
    );
  }
  // The same scoped lookup used by request entry. Fully claimed or paid items may be absent.
  // Retired rows too, so an account retired since the request still shows its name. Null when the read fails.
  const [items, approval, bankAccounts] = await Promise.all([
    listPaymentRequestItems(session).catch(() => []),
    loadApproval(session, request.approvalRequestId),
    listCompanyBankAccounts(session, { includeRetired: true }).catch(() => null),
  ]);
  const byOpenItem = new Map(items.map((item) => [item.openItemId, item]));
  // The bill link shows only when the bill page would open for this person (their live grants).
  const canReadBill = hasGrant(grants, 'payables.bill.read');
  const status = PAYMENT_STATUS[request.status];
  const numberSystems = await numberSystemsRead;
  return (
    <Page>
      <Breadcrumb
        items={[
          { label: 'Payment requests', href: '/payables/payment-requests' },
          { label: requestTitle(request) },
        ]}
      />
      <PageHeader
        title={requestTitle(request)}
        status={<Badge tone={status.tone}>{status.text}</Badge>}
        description="An instruction to pay approved vendor bills. Approval does not send money."
        actions={
          request.status === 'draft' ? (
            <div className={styles.headActions}>
              <PaymentRequestCommand id={id} idempotencyKey={randomUUID()} operation="submit" />
              <PaymentRequestCommand id={id} idempotencyKey={randomUUID()} operation="cancel" />
            </div>
          ) : null
        }
      />
      <div className={styles.columns}>
        <Panel title="Payable items">
          <Table caption="Requested bill items" minWidth={560}>
            <thead>
              <tr>
                <Th>Line</Th>
                <Th>Payable open item</Th>
                <Th align="end">Amount</Th>
              </tr>
            </thead>
            <tbody>
              {request.lines.map((line, index) => {
                const item = byOpenItem.get(line.openItemId);
                const reference = item
                  ? [item.billNumber, item.vendorInvoiceNo].filter(Boolean).join(' · ')
                  : '';
                const label = reference || `Bill ${index + 1} of ${request.lines.length}`;
                return (
                  <tr key={line.id}>
                    <Td>{line.lineNo}</Td>
                    <Td>
                      <span className={styles.long}>
                        {item && reference && canReadBill ? (
                          <Link href={`/payables/bills/${item.vendorBillId}`}>{label}</Link>
                        ) : (
                          label
                        )}
                      </span>
                    </Td>
                    <Td align="end">{poMoney(line.amount, request.currency, numberSystems)}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Panel>
        <Panel title="Request" as="aside">
          <FactList
            facts={[
              {
                key: 'vendor',
                label: 'Vendor',
                // The link shows only when the vendor page would open for this person (their live grants).
                value: request.can.readVendor ? (
                  <Link href={`/vendors/${request.vendorPartyId}`}>
                    {request.vendorName ?? 'View vendor'}
                  </Link>
                ) : (
                  (request.vendorName ?? 'Vendor name unavailable')
                ),
              },
              {
                key: 'bank',
                label: 'Verified vendor account snapshot',
                value: `Ending ${request.bankLast4}`,
              },
              {
                key: 'source',
                label: 'Paid from',
                value:
                  bankAccounts === null
                    ? 'Account details unavailable'
                    : accountLabel('bank', request.fromBankAccountId, bankAccounts),
              },
              {
                key: 'total',
                label: 'Total requested',
                value: poMoney(request.totalAmount, request.currency, numberSystems),
              },
              {
                key: 'approval',
                label: 'Approval',
                value: request.approvalRequestId ? (
                  <Link href={`/inbox/${request.approvalRequestId}`}>
                    Open the approval request
                  </Link>
                ) : (
                  'Not submitted'
                ),
              },
              ...(request.cancelReason
                ? [{ key: 'reason', label: 'Cancellation reason', value: request.cancelReason }]
                : []),
            ]}
          />
        </Panel>
      </div>
      {approval !== null ? <ApprovalHistory approval={approval} /> : null}
    </Page>
  );
}
