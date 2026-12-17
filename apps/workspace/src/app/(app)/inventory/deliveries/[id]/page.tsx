import { randomUUID } from 'node:crypto';

import {
  formatAddressLines,
  type DeliveryGateStatus,
  type DeliveryOrderView,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';

import { isGuid } from '@/components/p2/customers/format';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { StatusTimeline, type TimelineStep } from '@/components/ui/status-timeline';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { getDeliveryOrder } from '@/lib/api-deliveries';
import { getDeliveryHold } from '@/lib/api-deliveries';
import { getSalesOrder } from '@/lib/api-billing';
import { listStockBatches } from '@/lib/api-serials';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { money, when } from '@/lib/kernel-format';

import { DeliveryActions } from '../_components/delivery-actions';
import { ReserveForm } from '../_components/reserve-form';
import { deliveryFailure } from '../_lib/failure';
import { DELIVERIES_PATH, NO_STOCK_ACCESS, deliveryHeading, quantityText } from '../_lib/model';
import { DeliveryNoteSection } from './_components/delivery-note-section';
import { HoldPanel } from './_components/hold-panel';

export const metadata: Metadata = { title: 'Delivery order · Business OS' };
export const dynamic = 'force-dynamic';

function historySteps(view: DeliveryOrderView): TimelineStep[] {
  const steps: TimelineStep[] = [
    { key: 'created', title: 'Created', status: 'Recorded', tone: 'done' },
  ];
  if (view.dispatchedAt) {
    steps.push({
      key: 'dispatched',
      title: 'Dispatched',
      status: 'Recorded',
      tone: 'done',
      detail: when(view.dispatchedAt),
    });
  }
  if (view.acknowledgedAt) {
    steps.push({
      key: 'delivered',
      title: 'Delivered',
      status: 'Recorded',
      tone: 'done',
      detail: when(view.acknowledgedAt),
    });
  }
  if (view.cancelledAt) {
    steps.push({
      key: 'cancelled',
      title: 'Cancelled',
      status: 'Recorded',
      tone: 'done',
      detail: `${when(view.cancelledAt)} · ${view.cancelReason ?? ''}`.trim(),
    });
  }
  const last = steps.at(-1);
  if (last) {
    last.tone = 'current';
    last.status = 'Current';
  }
  return steps;
}

function contactText(view: DeliveryOrderView): string {
  const parts = [view.contactName, view.contactPhone].filter(
    (part) => part !== null && part !== '',
  );
  return parts.length > 0 ? parts.join(' · ') : 'None';
}

function todayInKathmandu(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' }).format(new Date());
}

export default async function DeliveryOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`${DELIVERIES_PATH}/${id}`);
  const can = await getPermissionCheck(session);
  const shell = (children: ReactNode, crumb: string) => (
    <Page width="narrow">
      <Breadcrumb items={[{ label: 'Delivery orders', href: DELIVERIES_PATH }, { label: crumb }]} />
      {children}
    </Page>
  );
  if (!can('inventory.stock.read')) {
    return shell(<Alert tone="info" role="status" title={NO_STOCK_ACCESS} />, 'Delivery order');
  }

  let view: DeliveryOrderView;
  try {
    view = await getDeliveryOrder(session, id);
  } catch (error) {
    const failure = deliveryFailure(error, 'load');
    if (failure.status === 404) notFound();
    return shell(
      <Alert
        tone="error"
        role="alert"
        title="The delivery order did not load"
        actions={<Link href={`${DELIVERIES_PATH}/${id}`}>Try again</Link>}
      >
        {failure.message}
      </Alert>,
      'Delivery order',
    );
  }

  const showCost = view.lines.some((line) => 'costNpr' in line);
  const heading = deliveryHeading(view);
  let liveHold: DeliveryGateStatus | null = null;
  let releasedByName: string | null = null;
  if (view.status === 'draft' || view.status === 'reserved') {
    liveHold = await getDeliveryHold(session, id).catch(() => null);
    if (liveHold?.kind === 'manual') {
      releasedByName =
        (await getSalesOrder(session, view.salesOrderId).catch(() => null))?.deliveryRelease
          ?.releasedByName ?? null;
    }
  }
  const batches: Record<string, { id: string; batchNo: string }[]> = {};
  let batchProblem: string | null = null;
  if (view.can.reserve) {
    const itemIds = [
      ...new Set(view.lines.filter((line) => line.tracking === 'batch').map((line) => line.itemId)),
    ];
    try {
      for (const itemId of itemIds) {
        const page = await listStockBatches(session, { itemId, limit: 100, offset: 0 });
        batches[itemId] = page.items.map((batch) => ({ id: batch.id, batchNo: batch.batchNo }));
      }
    } catch (error) {
      batchProblem = deliveryFailure(error, 'load').message;
    }
  }

  const facts: Fact[] = [
    {
      key: 'sales-order',
      label: 'Sales order',
      value: <Link href={`/sales-orders/${view.salesOrderId}`}>{view.salesOrderNumber}</Link>,
    },
    { key: 'customer', label: 'Customer', value: view.customerName },
    { key: 'warehouse', label: 'Warehouse', value: view.warehouseCode },
    {
      key: 'planned',
      label: 'Planned date',
      value: view.plannedOn ? when(view.plannedOn, 'date') : 'Not set',
    },
    {
      key: 'ship-to',
      label: 'Deliver to',
      wide: true,
      value: formatAddressLines(view.shipTo, view.shipTo.country).map((line, index) => (
        <span key={`${index}-${line}`}>
          {index > 0 ? <br /> : null}
          {line}
        </span>
      )),
    },
    { key: 'contact', label: 'Contact', value: contactText(view) },
    {
      key: 'project',
      label: 'Project',
      value: view.projectId ? (
        <Link href={`/projects/${view.projectId}`}>Open the project</Link>
      ) : (
        'None'
      ),
    },
  ];
  if (view.status === 'dispatched' || view.status === 'delivered') {
    facts.push(
      {
        key: 'dispatched-on',
        label: 'Dispatched on',
        value: view.dispatchedOn ? when(view.dispatchedOn, 'date') : 'None',
      },
      { key: 'carrier-note', label: 'Carrier note', value: view.carrierNote ?? 'None' },
    );
  }
  if (view.status === 'delivered') {
    facts.push(
      { key: 'received-by', label: 'Received by', value: view.receivedByName ?? 'None' },
      {
        key: 'delivered-at',
        label: 'Delivered',
        value: view.acknowledgedAt ? when(view.acknowledgedAt) : 'None',
      },
    );
  }

  return (
    <Page>
      <Breadcrumb
        items={[{ label: 'Delivery orders', href: DELIVERIES_PATH }, { label: heading }]}
      />
      <PageHeader
        title={heading}
        status={<StockStatusBadge kind="delivery" status={view.status} />}
        description={`For ${view.salesOrderNumber} · ${view.customerName}`}
        actions={
          <DeliveryActions
            view={view}
            today={todayInKathmandu()}
            dispatchKey={randomUUID()}
            ackKey={randomUUID()}
          />
        }
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      {view.status !== 'cancelled' ? (
        <HoldPanel
          salesOrderId={view.salesOrderId}
          live={liveHold}
          releasedByName={releasedByName}
          stored={
            view.status === 'dispatched' || view.status === 'delivered' ? view.holdState : null
          }
        />
      ) : null}
      {view.note.status !== 'none' ? (
        <Panel title="Delivery note">
          <DeliveryNoteSection deliveryOrderId={view.id} status={view.note.status} />
        </Panel>
      ) : null}
      <Panel title="Lines">
        <Table caption="Delivery order lines" minWidth={showCost ? 980 : 880}>
          <thead>
            <tr>
              <Th>Item</Th>
              <Th align="end">Quantity</Th>
              <Th>Location</Th>
              <Th>Batch</Th>
              <Th>Serials</Th>
              {showCost ? <Th align="end">Cost</Th> : null}
            </tr>
          </thead>
          <tbody>
            {view.lines.map((line) => (
              <tr key={line.id}>
                <Th scope="row">
                  <CellTitle title={line.itemCode} meta={line.itemName} note={line.description} />
                </Th>
                <Td align="end">
                  {quantityText(line.quantity)} {line.unitCode}
                </Td>
                <Td>{line.locationCode ?? 'Not chosen'}</Td>
                <Td>{line.batchNo ?? ''}</Td>
                <Td>{line.serials.map((serial) => serial.serialNo).join(', ')}</Td>
                {showCost ? (
                  <Td align="end">
                    {line.costNpr != null ? money(line.costNpr) : 'Set at dispatch'}
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      {view.can.reserve ? (
        <Panel title="Reserve stock">
          {batchProblem ? (
            <Alert tone="error" role="alert">
              {batchProblem}
            </Alert>
          ) : null}
          <ReserveForm view={view} batches={batches} idempotencyKey={randomUUID()} />
        </Panel>
      ) : null}
      <Panel title="History">
        <StatusTimeline label="History of this delivery order" steps={historySteps(view)} />
      </Panel>
    </Page>
  );
}
