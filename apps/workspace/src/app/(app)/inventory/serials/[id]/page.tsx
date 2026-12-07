import type { StockSerialView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { StockStatusBadge, STOCK_STATUS_LABELS } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { StatusTimeline, type TimelineStep } from '@/components/ui/status-timeline';
import { ApiError } from '@/lib/api';
import { getStockSerial } from '@/lib/api-serials';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { NO_STOCK_ACCESS, SERIALS_PATH } from '../_lib/model';
import styles from '../serials.module.css';

export const metadata: Metadata = { title: 'Serial number · Business OS' };
export const dynamic = 'force-dynamic';

const DOCUMENT_WORDS: Readonly<Record<string, string>> = {
  receipt: 'Receipt',
  delivery_order: 'Delivery order',
  stock_issue: 'Issue',
  stock_transfer: 'Transfer',
  stock_return: 'Return',
  stock_adjustment: 'Adjustment',
};

const statusWord = (status: string) => STOCK_STATUS_LABELS.serial[status] ?? status;

function facts(s: StockSerialView): Fact[] {
  const none = 'None';
  const list: Fact[] = [
    { key: 'item', label: 'Item', value: `${s.itemCode} ${s.itemName}` },
    { key: 'status', label: 'Status', value: <StockStatusBadge kind="serial" status={s.status} /> },
    {
      key: 'location',
      label: 'Location',
      value:
        s.warehouseCode !== null && s.locationCode !== null
          ? `${s.warehouseCode} ${s.locationCode}`
          : 'Not in stock',
    },
    { key: 'batch', label: 'Batch', value: s.batchNo ?? none },
    {
      key: 'receipt',
      label: 'Receipt',
      value:
        s.receiptId !== null ? (
          <Link href={`/procurement/receipts/${s.receiptId}`}>{s.receiptNumber ?? 'Receipt'}</Link>
        ) : (
          none
        ),
    },
    { key: 'vendor', label: 'Vendor', value: s.vendorName ?? none },
    {
      key: 'vendorWarranty',
      label: 'Vendor warranty ends',
      value: s.vendorWarrantyUntil !== null ? when(s.vendorWarrantyUntil, 'date') : none,
    },
    { key: 'customer', label: 'Customer', value: s.customerName ?? none },
    {
      key: 'order',
      label: 'Order',
      value:
        s.salesOrderId !== null ? (
          <Link href={`/sales-orders/${s.salesOrderId}`}>
            {s.salesOrderNumber ?? 'Sales order'}
          </Link>
        ) : (
          none
        ),
    },
    {
      key: 'project',
      label: 'Project',
      value:
        s.projectId !== null ? (
          <Link href={`/projects/${s.projectId}`}>{s.projectName ?? 'Project'}</Link>
        ) : (
          none
        ),
    },
    {
      key: 'delivery',
      label: 'Delivery order',
      value:
        s.deliveryOrderId !== null ? (
          <Link href={`/inventory/deliveries/${s.deliveryOrderId}`}>
            {s.deliveryOrderNumber ?? 'Delivery order'}
          </Link>
        ) : (
          none
        ),
    },
    {
      key: 'customerWarranty',
      label: 'Customer warranty ends',
      value: s.customerWarrantyUntil !== null ? when(s.customerWarrantyUntil, 'date') : none,
    },
  ];
  if (s.costNpr !== undefined) {
    list.push({ key: 'cost', label: 'Cost', value: money(s.costNpr) });
  }
  return list;
}

function steps(s: StockSerialView): TimelineStep[] {
  return s.events.map((e, index) => ({
    key: e.id,
    title: `${DOCUMENT_WORDS[e.documentType] ?? e.documentType} ${e.documentNumber ?? ''}`.trim(),
    status:
      e.fromStatus === null
        ? statusWord(e.toStatus)
        : `${statusWord(e.fromStatus)} to ${statusWord(e.toStatus)}`,
    tone: index === s.events.length - 1 ? 'current' : 'done',
    detail: `${when(e.changedAt)} by ${e.changedByName}`,
  }));
}

export default async function SerialPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`${SERIALS_PATH}/${id}`);
  const grants = await getGrants(session);
  const can = await getPermissionCheck(session);

  if (!hasGrant(grants, 'inventory.stock.read')) {
    return (
      <HubLayout
        entryId="supply.stock"
        title="Serials and batches"
        activeHref={SERIALS_PATH}
        can={can}
      >
        <Alert
          tone="info"
          role="status"
          title={NO_STOCK_ACCESS}
          actions={<Link href="/">Back to the start page</Link>}
        >
          Ask an administrator if you need to see stock.
        </Alert>
      </HubLayout>
    );
  }

  let s: StockSerialView;
  try {
    s = await getStockSerial(session, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }

  return (
    <HubLayout
      entryId="supply.stock"
      title={`Serial ${s.serialNo}`}
      activeHref={SERIALS_PATH}
      can={can}
    >
      <div className={styles.stack}>
        <Panel title="Details">
          <FactList facts={facts(s)} />
        </Panel>
        <Panel title="History">
          {s.events.length === 0 ? (
            <EmptyState title="Nothing recorded yet." />
          ) : (
            <StatusTimeline label={`History of serial ${s.serialNo}`} steps={steps(s)} />
          )}
        </Panel>
      </div>
    </HubLayout>
  );
}
