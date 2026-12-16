import { randomUUID } from 'node:crypto';

import type { StockAdjustmentView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { getStockAdjustment } from '@/lib/api-stock-adjustments';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { AdjustmentActions } from '../_components/adjustment-actions';
import { AdjustmentFiles } from '../_components/adjustment-files';
import { adjustmentFailure } from '../_lib/failure';
import {
  ADJUSTMENTS_PATH,
  NO_STOCK_ACCESS,
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_SOURCE_LABEL,
  STOCK_ADJUSTMENT_STATUS_LABEL,
  adjustmentHeading,
  quantityText,
  statusTone,
} from '../_lib/model';
import styles from '../adjustments.module.css';

export const metadata: Metadata = { title: 'Adjustment · Business OS' };
export const dynamic = 'force-dynamic';

function AdjustmentLines({ view }: { view: StockAdjustmentView }) {
  const showValue = view.lines.some((line) => line.valueNpr !== undefined);
  return (
    <Panel title="Lines">
      <Table caption="Adjustment lines" minWidth={720}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th>Location</Th>
            <Th align="end">Quantity change</Th>
            {showValue ? <Th align="end">Value change</Th> : null}
          </tr>
        </thead>
        <tbody>
          {view.lines.map((line) => (
            <tr key={line.id}>
              <Td>
                <strong>{line.itemCode}</strong>
                <br />
                {line.itemName}
                {line.serialNos.length > 0 ? (
                  <ul className={styles.serials}>
                    {line.serialNos.map((serialNo) => (
                      <li key={serialNo}>{serialNo}</li>
                    ))}
                  </ul>
                ) : null}
              </Td>
              <Td>
                {line.locationCode ?? '—'}
                {line.batchNo !== null ? (
                  <>
                    <br />
                    Batch {line.batchNo}
                  </>
                ) : null}
              </Td>
              <Td align="end" nowrap>
                {quantityText(line.quantityDelta) === '0'
                  ? '—'
                  : `${quantityText(line.quantityDelta)} ${line.unitCode}`}
              </Td>
              {showValue ? (
                <Td align="end" nowrap>
                  {line.valueNpr !== undefined ? money(line.valueNpr) : '—'}
                </Td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

export default async function AdjustmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const path = `${ADJUSTMENTS_PATH}/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can('inventory.stock.read')) {
    return (
      <Page width="narrow">
        <Breadcrumb
          items={[{ label: 'Adjustments', href: ADJUSTMENTS_PATH }, { label: 'Adjustment' }]}
        />
        <Alert tone="info" role="status" title={NO_STOCK_ACCESS}>
          Ask an administrator if you need to see stock.
        </Alert>
      </Page>
    );
  }

  let view: StockAdjustmentView;
  try {
    view = await getStockAdjustment(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb
          items={[{ label: 'Adjustments', href: ADJUSTMENTS_PATH }, { label: 'Adjustment' }]}
        />
        <Alert
          tone="error"
          role="alert"
          title="The adjustment did not load"
          actions={<Link href={path}>Try again</Link>}
        >
          {adjustmentFailure(error)}
        </Alert>
      </Page>
    );
  }

  const approval = await loadRecordApproval(session, view.approvalRequestId);
  const heading = adjustmentHeading(view);
  const facts: Fact[] = [
    { key: 'reason', label: 'Reason', value: STOCK_ADJUSTMENT_REASON_LABEL[view.reasonCode] },
    { key: 'source', label: 'Source', value: STOCK_ADJUSTMENT_SOURCE_LABEL[view.source] },
    { key: 'warehouse', label: 'Warehouse', value: view.warehouseCode },
    { key: 'date', label: 'Date', value: view.occurredOn ? when(view.occurredOn, 'date') : '—' },
    { key: 'requested-by', label: 'Requested by', value: view.requestedByName },
    { key: 'note', label: 'Note', value: view.note ?? '—', wide: true },
  ];
  if (view.totalValueNpr !== undefined) {
    facts.push({
      key: 'value',
      label: 'Value',
      value: money(view.totalValueNpr),
    });
  }

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Adjustments', href: ADJUSTMENTS_PATH }, { label: heading }]} />
      <PageHeader
        title={heading}
        status={
          <Badge tone={statusTone(view.status)}>{STOCK_ADJUSTMENT_STATUS_LABEL[view.status]}</Badge>
        }
        actions={
          <div className={styles.actions}>
            <AdjustmentActions
              id={view.id}
              version={view.version}
              can={view.can}
              hasFiles={view.files.length > 0}
              idempotencyKey={randomUUID()}
            />
          </div>
        }
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      <AdjustmentLines view={view} />
      <AdjustmentFiles adjustmentId={view.id} files={view.files} readOnly={!view.can.edit} />
      <RecordApprovalPanel
        approval={approval.approval}
        canDecide={approval.canDecide}
        idempotencyKey={randomUUID()}
        reloadHref={path}
        title="Approval"
      />
    </Page>
  );
}
