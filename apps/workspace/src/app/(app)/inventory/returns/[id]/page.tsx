import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { listInvoices } from '@/lib/api-billing';
import { listBillsPage } from '@/lib/api-payables';
import { listReceipts } from '@/lib/api-purchase-orders';
import { getStockReturn } from '@/lib/api-stock-returns';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { quantityText } from '../../adjustments/_lib/model';
import { DecideButton } from '../_components/disposition-dialog';
import { CreditDialog } from '../_components/credit-dialog';
import { ReturnActions } from '../_components/return-actions';
import type { SettleOptions } from '../_components/vendor-return-actions';
import { returnFailure } from '../_lib/failure';
import {
  NO_STOCK_ACCESS,
  RETURNS_PATH,
  decisionText,
  lineMayBeDecided,
  newVendorReturnHref,
  returnHeading,
} from '../_lib/model';
import styles from '../returns.module.css';

export const metadata: Metadata = { title: 'Return · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const path = `${RETURNS_PATH}/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  const frame = (children: ReactNode, crumb = 'Return') => (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Returns', href: RETURNS_PATH }, { label: crumb }]} />
      {children}
    </Page>
  );
  if (!can('inventory.stock.read')) {
    return frame(<Alert tone="info" role="status" title={NO_STOCK_ACCESS} />);
  }

  let view: Awaited<ReturnType<typeof getStockReturn>>;
  try {
    view = await getStockReturn(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return frame(
      <Alert
        tone="error"
        role="alert"
        title="The return did not load"
        actions={<Link href={path}>Try again</Link>}
      >
        {returnFailure(error, 'load').message}
      </Alert>,
    );
  }

  const heading = returnHeading(view);
  const vendorFacts: Fact[] = [];
  if (view.kind === 'vendor') {
    vendorFacts.push({
      key: 'purchase-order',
      label: 'Purchase order',
      value:
        view.purchaseOrderId !== null ? (
          <Link href={`/procurement/orders/${view.purchaseOrderId}`}>{view.sourceNumber}</Link>
        ) : (
          view.sourceNumber
        ),
    });
    vendorFacts.push({
      key: 'dispatched-on',
      label: 'Dispatched on',
      value: view.dispatchedOn ? when(view.dispatchedOn, 'date') : 'Not yet',
    });
    if (view.creditDocumentId !== null) {
      vendorFacts.push({
        key: 'settled-by',
        label: 'Settled by',
        value: (
          <Link href={`/payables/bills/${view.creditDocumentId}`}>Open the credit note</Link>
        ),
      });
    } else if (view.replacementReceiptId !== null) {
      vendorFacts.push({
        key: 'settled-by',
        label: 'Settled by',
        value: (
          <Link href={`/procurement/receipts/${view.replacementReceiptId}`}>
            Open the receipt
          </Link>
        ),
      });
    }
    if (view.creditPending) {
      vendorFacts.push({ key: 'credit-note', label: 'Credit note', value: 'Credit note pending' });
    }
  }
  const facts: Fact[] = [
    {
      key: 'party',
      label: view.kind === 'customer' ? 'Customer' : 'Vendor',
      value: view.partyName,
    },
    ...(view.kind === 'customer' && view.deliveryOrderId !== null
      ? [
          {
            key: 'delivery-order',
            label: 'Delivery order',
            value: (
              <Link href={`/inventory/deliveries/${view.deliveryOrderId}`}>
                {view.sourceNumber}
              </Link>
            ),
          },
        ]
      : []),
    ...vendorFacts,
    { key: 'reason', label: 'Reason', value: view.reason },
    {
      key: 'received-on',
      label: 'Received on',
      value: view.receivedOn ? when(view.receivedOn, 'date') : 'Not yet',
    },
    ...(view.status === 'cancelled'
      ? [{ key: 'cancel-reason', label: 'Cancel reason', value: view.cancelReason ?? '-' }]
      : []),
  ];

  const showValue =
    view.lines.length > 0 && Object.prototype.hasOwnProperty.call(view.lines[0], 'valueNpr');
  const firstLine = view.lines[0];
  const showBilled =
    view.kind === 'vendor' &&
    firstLine !== undefined &&
    Object.prototype.hasOwnProperty.call(firstLine, 'billedValueNpr') &&
    firstLine.billedValueNpr !== null &&
    firstLine.billedValueNpr !== undefined;
  const showCredit = view.kind === 'customer' && !['draft', 'cancelled'].includes(view.status);
  let creditOptions: { id: string; label: string }[] | null = null;
  if (showCredit && view.creditDocumentId === null && view.can.linkCredit && can('invoice.read')) {
    try {
      const invoices = await listInvoices(session, {
        kind: 'credit_note',
        customerId: view.partyId,
      });
      creditOptions = invoices
        .filter((invoice) => invoice.status !== 'discarded')
        .map((invoice) => ({
          id: invoice.id,
          label: `${invoice.number ?? 'Draft credit note'} · ${money(invoice.total, invoice.currency)}`,
        }));
    } catch {
      creditOptions = null;
    }
  }
  let settleOptions: SettleOptions | null = null;
  if (view.kind === 'vendor' && view.can.settle) {
    let credits: readonly { id: string; label: string }[] | null = null;
    if (can('payables.bill.read')) {
      try {
        const bills = await listBillsPage(session, {
          q: view.partyName,
          limit: 100,
          offset: 0,
        });
        credits = bills.items
          .filter(
            (bill) =>
              bill.kind === 'vendor_credit_note' &&
              bill.vendorPartyId === view.partyId &&
              !['voided', 'rejected', 'discarded'].includes(bill.status),
          )
          .map((bill) => ({
            id: bill.id,
            label: `${bill.number ?? bill.vendorInvoiceNo} · ${money(bill.payableTotal, bill.currency as 'NPR' | 'INR' | 'USD')}`,
          }));
      } catch {
        credits = [];
      }
    }
    let receipts: { id: string; label: string }[] = [];
    try {
      const list = await listReceipts(session, view.purchaseOrderId ?? '');
      receipts = list
        .filter(
          (receipt) =>
            receipt.kind === 'goods' &&
            receipt.status === 'confirmed' &&
            receipt.reversesReceiptId === null &&
            view.dispatchedOn !== null &&
            receipt.receivedAt >= view.dispatchedOn,
        )
        .map((receipt) => ({
          id: receipt.id,
          label: `${receipt.number} · ${when(receipt.receivedAt, 'date')}`,
        }));
    } catch {
      receipts = [];
    }
    settleOptions = { credits, receipts };
  }

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Returns', href: RETURNS_PATH }, { label: heading }]} />
      <PageHeader
        title={heading}
        status={<StockStatusBadge kind="return" status={view.status} />}
        description={view.kind === 'customer' ? `From ${view.partyName}` : `To ${view.partyName}`}
        actions={<ReturnActions view={view} settleOptions={settleOptions} />}
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      <Panel title="Lines">
        <Table caption="Return lines" minWidth={showBilled ? 1040 : showValue ? 820 : 720}>
          <thead>
            <tr>
              <Th>Item</Th>
              <Th align="end">Quantity</Th>
              <Th>Serials</Th>
              <Th>Decision</Th>
              {showValue ? <Th align="end">Value</Th> : null}
              {showBilled ? <Th align="end">Billed</Th> : null}
              {showBilled ? <Th align="end">Not billed</Th> : null}
              {view.can.dispose ? (
                <Th>
                  <span className="sr-only">Actions</span>
                </Th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {view.lines.map((line) => (
              <tr key={line.id}>
                <Td>
                  <CellTitle title={line.itemCode} meta={line.itemName} />
                </Td>
                <Td align="end" nowrap>
                  {quantityText(line.quantity)} {line.unitCode}
                </Td>
                <Td>
                  {line.serials.length > 0
                    ? line.serials.map((serial) => serial.serialNo).join(', ')
                    : '—'}
                </Td>
                <Td>
                  {decisionText(line)}
                  {view.kind === 'customer' &&
                  line.disposition === 'return_to_vendor' &&
                  line.dispositionDocumentId === null &&
                  can('inventory.return.manage') ? (
                    <>
                      {' · '}
                      <Link href={newVendorReturnHref({ returnLineId: line.id })}>
                        Return to vendor
                      </Link>
                    </>
                  ) : null}
                  {line.disposition === 'scrap' && line.dispositionDocumentId !== null ? (
                    <>
                      {' · '}
                      <Link href={`/inventory/adjustments/${line.dispositionDocumentId}`}>
                        Open the scrap adjustment
                      </Link>
                    </>
                  ) : null}
                </Td>
                {showValue ? (
                  <Td align="end" nowrap>
                    {line.valueNpr !== undefined && line.valueNpr !== null
                      ? money(line.valueNpr)
                      : '-'}
                  </Td>
                ) : null}
                {showBilled ? (
                  <>
                    <Td align="end" nowrap>
                      {line.billedValueNpr !== undefined && line.billedValueNpr !== null
                        ? money(line.billedValueNpr)
                        : '-'}
                    </Td>
                    <Td align="end" nowrap>
                      {line.unbilledValueNpr !== undefined && line.unbilledValueNpr !== null
                        ? money(line.unbilledValueNpr)
                        : '-'}
                    </Td>
                  </>
                ) : null}
                {view.can.dispose ? (
                  <Td align="end">
                    {lineMayBeDecided(line) ? (
                      <DecideButton
                        returnId={view.id}
                        version={view.version}
                        warehouseId={view.warehouseId}
                        line={line}
                      />
                    ) : null}
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      {showCredit ? (
        <Panel title="Credit note">
          {view.creditDocumentId !== null ? (
            <p>
              <Link href={`/invoices/${view.creditDocumentId}`}>Open the credit note</Link>
            </p>
          ) : (
            <div className={styles.actions}>
              <span>Credit note pending</span>
              {view.can.linkCredit ? (
                <CreditDialog returnId={view.id} version={view.version} options={creditOptions} />
              ) : null}
            </div>
          )}
        </Panel>
      ) : null}
    </Page>
  );
}
