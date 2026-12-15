import { randomUUID } from 'node:crypto';

import type { StockTransferView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getStockTransfer } from '@/lib/api-stock-transfers';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { when } from '@/lib/kernel-format';

import { ReceiveForm } from '../_components/receive-form';
import { TransferActions } from '../_components/transfer-actions';
import { transferFailure } from '../_lib/failure';
import { NO_STOCK_ACCESS, TRANSFERS_PATH, quantityText, transferHeading } from '../_lib/model';

export const metadata: Metadata = { title: 'Transfer · Business OS' };
export const dynamic = 'force-dynamic';

function todayInKathmandu(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

function TransferLines({ view }: { view: StockTransferView }) {
  return (
    <Panel title="Lines">
      <Table caption="Transfer lines" minWidth={820}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th align="end">Quantity</Th>
            <Th>From location</Th>
            <Th>To location</Th>
            <Th>Batch</Th>
            <Th>Serials</Th>
          </tr>
        </thead>
        <tbody>
          {view.lines.map((line) => (
            <tr key={line.id}>
              <Td>
                <strong>{line.itemCode}</strong>
                <br />
                {line.itemName}
              </Td>
              <Td align="end" nowrap>
                {quantityText(line.quantity)} {line.unitCode}
              </Td>
              <Td>{line.fromLocationCode}</Td>
              <Td>{line.toLocationCode ?? 'Chosen on arrival'}</Td>
              <Td>{line.batchNo ?? '—'}</Td>
              <Td>
                {line.serials.length === 0 ? (
                  '—'
                ) : (
                  <details>
                    <summary>
                      {line.serials.length} serial{' '}
                      {line.serials.length === 1 ? 'number' : 'numbers'}
                    </summary>
                    <ul>
                      {line.serials.map((serial) => (
                        <li key={serial.id}>{serial.serialNo}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

export default async function StockTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`${TRANSFERS_PATH}/${id}`);
  const can = await getPermissionCheck(session);
  if (!can('inventory.stock.read')) {
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Transfers', href: TRANSFERS_PATH }]} />
        <Alert tone="info" role="status" title={NO_STOCK_ACCESS}>
          <Link href="/">Back to the start page</Link>
        </Alert>
      </Page>
    );
  }

  let view: StockTransferView;
  try {
    view = await getStockTransfer(session, id);
  } catch (error) {
    const failure = transferFailure(error, 'load');
    if (failure.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Transfers', href: TRANSFERS_PATH }]} />
        <Alert
          tone={failure.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            failure.status === 403 ? 'You cannot open this transfer' : 'This transfer did not load'
          }
          actions={
            failure.status !== 403 ? <a href={`${TRANSFERS_PATH}/${id}`}>Try again</a> : null
          }
        >
          {failure.message}
        </Alert>
      </Page>
    );
  }

  const facts: Fact[] = [
    { key: 'from', label: 'From warehouse', value: view.fromWarehouseCode },
    { key: 'to', label: 'To warehouse', value: view.toWarehouseCode },
    {
      key: 'dispatched',
      label: 'Dispatched',
      value: view.dispatchedOn ? when(view.dispatchedOn, 'date') : 'Not yet',
    },
    {
      key: 'received',
      label: 'Received',
      value: view.receivedOn ? when(view.receivedOn, 'date') : 'Not yet',
    },
    { key: 'note', label: 'Note', value: view.note ?? 'None', wide: true },
  ];
  const heading = transferHeading(view);
  const today = todayInKathmandu();

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Transfers', href: TRANSFERS_PATH }, { label: heading }]} />
      <PageHeader
        title={heading}
        status={<StockStatusBadge kind="transfer" status={view.status} />}
        description={`${view.fromWarehouseCode} to ${view.toWarehouseCode}`}
        actions={<TransferActions view={view} today={today} />}
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      <TransferLines view={view} />
      {view.can.receive ? (
        <Panel title="Receive">
          <ReceiveForm view={view} today={today} idempotencyKey={randomUUID()} />
        </Panel>
      ) : null}
    </Page>
  );
}
