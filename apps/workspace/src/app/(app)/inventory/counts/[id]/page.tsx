import { randomUUID } from 'node:crypto';

import type { StockCountView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CountActions } from '@/app/(app)/inventory/counts/_components/count-actions';
import { CountFiles } from '@/app/(app)/inventory/counts/_components/count-files';
import { CountReview } from '@/app/(app)/inventory/counts/_components/count-review';
import { CountSheet } from '@/app/(app)/inventory/counts/_components/count-sheet';
import { Alert } from '@/components/ui/alert';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { getStockCount } from '@/lib/api-stock-counts';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { countFailure, NO_COUNT_ACCESS } from '../_lib/failure';
import { STOCK_COUNT_SCOPE_LABEL, STOCK_COUNTS_PATH } from '../_lib/model';
import styles from '../counts.module.css';

export const metadata: Metadata = { title: 'Count · Business OS' };
export const dynamic = 'force-dynamic';

function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

function scopeText(view: StockCountView): string {
  const label = STOCK_COUNT_SCOPE_LABEL[view.scope.kind];
  if (view.scope.kind === 'locations') return `${label} (${view.scope.locationIds.length})`;
  if (view.scope.kind === 'categories') return `${label} (${view.scope.categoryIds.length})`;
  return label;
}

function ReadOnlyLines({ view }: { view: StockCountView }) {
  const showSystem = view.lines.some((line) => line.systemQuantity !== undefined);
  const showValue = view.lines.some((line) => line.varianceValueNpr !== undefined);
  return (
    <Panel title="Count lines">
      <Table caption="Count lines" minWidth={showSystem ? 900 : 650}>
        <thead>
          <tr>
            <Th>Item</Th>
            <Th>Location</Th>
            <Th>Batch</Th>
            <Th align="end">Counted</Th>
            {showSystem ? <Th align="end">System</Th> : null}
            {showSystem ? <Th align="end">Variance</Th> : null}
            {showValue ? <Th align="end">Variance value</Th> : null}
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
                    {line.serialNos.map((serial) => (
                      <li key={serial}>{serial}</li>
                    ))}
                  </ul>
                ) : null}
                {line.missingSerialNos && line.missingSerialNos.length > 0 ? (
                  <p>Missing: {line.missingSerialNos.join(', ')}</p>
                ) : null}
                {line.unexpectedSerialNos && line.unexpectedSerialNos.length > 0 ? (
                  <p>Not expected: {line.unexpectedSerialNos.join(', ')}</p>
                ) : null}
              </Td>
              <Td>{line.locationCode}</Td>
              <Td>{line.batchNo ?? '—'}</Td>
              <Td align="end" nowrap>
                {line.countedQuantity === null
                  ? '—'
                  : `${quantityText(line.countedQuantity)} ${line.unitCode}`}
              </Td>
              {showSystem ? (
                <Td align="end" nowrap>
                  {line.systemQuantity === undefined || line.systemQuantity === null
                    ? '—'
                    : `${quantityText(line.systemQuantity)} ${line.unitCode}`}
                </Td>
              ) : null}
              {showSystem ? (
                <Td align="end" nowrap>
                  {line.varianceQuantity == null ? '—' : quantityText(line.varianceQuantity)}
                </Td>
              ) : null}
              {showValue ? (
                <Td align="end" nowrap>
                  {line.varianceValueNpr == null ? '—' : money(line.varianceValueNpr)}
                </Td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </Table>
      {view.variance ? (
        <p>
          Variance {view.variance.percent}%
          {view.variance.valueNpr !== undefined ? ` · ${money(view.variance.valueNpr)} NPR` : ''}
        </p>
      ) : null}
    </Panel>
  );
}

export default async function CountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const path = `${STOCK_COUNTS_PATH}/${id}`;
  const session = await requireStaffSession(path);
  const can = await getPermissionCheck(session);
  if (!can('inventory.stock.read')) {
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Counts', href: STOCK_COUNTS_PATH }, { label: 'Count' }]} />
        <Alert tone="info" role="status" title={NO_COUNT_ACCESS} />
      </Page>
    );
  }

  let view: StockCountView;
  try {
    view = await getStockCount(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Counts', href: STOCK_COUNTS_PATH }, { label: 'Count' }]} />
        <Alert tone="error" role="alert" title="The count did not load">
          {countFailure(error)}
        </Alert>
      </Page>
    );
  }

  const title = view.number === null ? 'Draft count' : `Count ${view.number}`;
  const facts: Fact[] = [
    { key: 'warehouse', label: 'Warehouse', value: view.warehouseCode },
    { key: 'scope', label: 'Scope', value: scopeText(view) },
    { key: 'blind', label: 'Hidden quantities', value: view.blind ? 'Yes' : 'No' },
    { key: 'started', label: 'Started', value: view.startedAt ? when(view.startedAt) : '—' },
    {
      key: 'submitted',
      label: 'Submitted',
      value: view.submittedAt ? when(view.submittedAt) : '—',
    },
  ];
  if (view.adjustmentId !== null) {
    facts.push({
      key: 'adjustment',
      label: 'Adjustment',
      value: (
        <Link href={`/inventory/adjustments/${encodeURIComponent(view.adjustmentId)}`}>
          Adjustment {view.adjustmentNumber}
        </Link>
      ),
    });
  }

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Counts', href: STOCK_COUNTS_PATH }, { label: title }]} />
      <PageHeader
        title={title}
        status={<StockStatusBadge kind="count" status={view.status} />}
        actions={
          <CountActions
            id={view.id}
            version={view.version}
            can={view.can}
            idempotencyKey={randomUUID()}
          />
        }
      />
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      {view.status === 'submitted' ? (
        <CountReview variance={view.variance} lines={view.lines} />
      ) : null}
      {view.status === 'counting' && view.can.enter ? (
        <CountSheet countId={view.id} lines={view.lines} idempotencyKey={randomUUID()} />
      ) : (
        <ReadOnlyLines view={view} />
      )}
      <CountFiles countId={view.id} files={view.files} readOnly={!view.can.attach} />
    </Page>
  );
}
