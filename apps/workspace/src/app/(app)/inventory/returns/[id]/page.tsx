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
import { getStockReturn } from '@/lib/api-stock-returns';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { quantityText } from '../../adjustments/_lib/model';
import { DecideButton } from '../_components/disposition-dialog';
import { CreditDialog } from '../_components/credit-dialog';
import { ReturnActions } from '../_components/return-actions';
import { returnFailure } from '../_lib/failure';
import {
  NO_STOCK_ACCESS,
  RETURNS_PATH,
  decisionText,
  lineMayBeDecided,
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

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Returns', href: RETURNS_PATH }, { label: heading }]} />
      <PageHeader
        title={heading}
        status={<StockStatusBadge kind="return" status={view.status} />}
        description={view.kind === 'customer' ? `From ${view.partyName}` : `To ${view.partyName}`}
        actions={<ReturnActions view={view} />}
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      <Panel title="Lines">
        <Table caption="Return lines" minWidth={showValue ? 820 : 720}>
          <thead>
            <tr>
              <Th>Item</Th>
              <Th align="end">Quantity</Th>
              <Th>Serials</Th>
              <Th>Decision</Th>
              {showValue ? <Th align="end">Value</Th> : null}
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
