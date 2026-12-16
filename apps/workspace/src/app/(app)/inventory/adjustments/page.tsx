import {
  DEFAULT_ROWS,
  ROWS_OPTIONS,
  STOCK_ADJUSTMENT_REASON_CODES,
  STOCK_ADJUSTMENT_STATUSES,
  pageWindow,
  type StockAdjustmentListItem,
  type StockAdjustmentReasonCode,
  type StockAdjustmentStatus,
} from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { ResultCount } from '@/components/ui/filter-bar';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { Table, Td, Th } from '@/components/ui/table';
import { listStockAdjustments } from '@/lib/api-stock-adjustments';
import { requireStaffSession } from '@/lib/bff';
import { money, when } from '@/lib/kernel-format';
import { clearFiltersHref, readList, type RawParams } from '@/lib/list-params';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ListPager } from '../../invoices/_components/list-pager';
import { adjustmentFailure } from './_lib/failure';
import {
  ADJUSTMENTS_PATH,
  NO_STOCK_ACCESS,
  STOCK_ADJUSTMENT_REASON_LABEL,
  STOCK_ADJUSTMENT_STATUS_LABEL,
  statusTone,
} from './_lib/model';
import { AdjustmentsFilters } from './adjustments-filters';
import styles from './adjustments.module.css';

export const metadata: Metadata = { title: 'Stock adjustments · Business OS' };
export const dynamic = 'force-dynamic';

const LIST = {
  multi: { status: STOCK_ADJUSTMENT_STATUSES, reasonCode: STOCK_ADJUSTMENT_REASON_CODES },
  single: {},
  rows: { allowed: ROWS_OPTIONS, default: DEFAULT_ROWS },
} as const;

export default async function AdjustmentsPage({
  searchParams,
}: {
  searchParams: Promise<RawParams>;
}) {
  const session = await requireStaffSession(ADJUSTMENTS_PATH);
  const can = await getPermissionCheck(session);
  const hub = (children: ReactNode) => (
    <HubLayout
      entryId="supply.stock-tasks"
      title="Stock tasks"
      activeHref={ADJUSTMENTS_PATH}
      can={can}
      actions={
        can('inventory.adjustment.request') ? (
          <LinkButton href={ADJUSTMENTS_PATH + '/new'}>New adjustment</LinkButton>
        ) : undefined
      }
    >
      {children}
    </HubLayout>
  );

  if (!can('inventory.stock.read')) {
    return hub(
      <Alert
        tone="info"
        role="status"
        title={NO_STOCK_ACCESS}
        actions={
          <LinkButton href="/" variant="secondary">
            Back to the start page
          </LinkButton>
        }
      >
        Ask an administrator if you need to see stock.
      </Alert>,
    );
  }

  const params = await searchParams;
  const list = readList(params, LIST);
  let window = pageWindow(list.page, list.rows);
  let rows: StockAdjustmentListItem[] = [];
  let total = 0;
  let problem: string | null = null;
  try {
    const fetchPage = () =>
      listStockAdjustments(session, {
        ...(list.q !== undefined ? { q: list.q } : {}),
        status: list.multi.status as StockAdjustmentStatus[],
        reasonCode: list.multi.reasonCode as StockAdjustmentReasonCode[],
        limit: window.limit,
        offset: window.offset,
      });
    let result = await fetchPage();
    window = pageWindow(list.page, list.rows, result.total);
    if (result.items.length === 0 && result.total > 0) {
      result = await fetchPage();
      window = pageWindow(list.page, list.rows, result.total);
    }
    rows = result.items;
    total = result.total;
  } catch (error) {
    problem = adjustmentFailure(error);
  }
  const filtersOn =
    list.q !== undefined || list.multi.status.length > 0 || list.multi.reasonCode.length > 0;
  const showValue = rows.some((row) => row.totalValueNpr !== undefined);

  return hub(
    <>
      <h2 className={styles.heading}>Adjustments</h2>
      <HubDescription>
        Stock written off, found, corrected or brought in as an opening balance. Every adjustment
        needs approval before stock moves.
      </HubDescription>
      <AdjustmentsFilters
        status={list.multi.status}
        reason={list.multi.reasonCode}
        rows={list.rows}
      />
      {problem ? (
        <Alert tone="error" role="alert">
          {problem}
        </Alert>
      ) : null}
      {problem === null ? (
        <ResultCount shown={rows.length} total={total} noun="adjustment" />
      ) : null}
      {problem === null && rows.length === 0 ? (
        filtersOn ? (
          <EmptyState
            title="No adjustments match"
            action={
              <Link href={clearFiltersHref(ADJUSTMENTS_PATH, params, LIST)}>Clear filters</Link>
            }
          />
        ) : (
          <EmptyState title="No adjustments yet">
            Start one when stock is damaged, missing or has to be counted again.
          </EmptyState>
        )
      ) : null}
      {problem === null && rows.length > 0 ? (
        <Table caption="Stock adjustments" minWidth={880}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Reason</Th>
              <Th>Warehouse</Th>
              {showValue ? <Th align="end">Value</Th> : null}
              <Th>Status</Th>
              <Th>Requested by</Th>
              <Th>Date</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <Th scope="row">
                  <Link href={ADJUSTMENTS_PATH + '/' + row.id}>{row.number ?? 'Draft'}</Link>
                </Th>
                <Td>{STOCK_ADJUSTMENT_REASON_LABEL[row.reasonCode]}</Td>
                <Td>{row.warehouseCode}</Td>
                {showValue ? (
                  <Td align="end" nowrap>
                    {row.totalValueNpr !== undefined ? money(row.totalValueNpr) : '—'}
                  </Td>
                ) : null}
                <Td>
                  <Badge tone={statusTone(row.status)}>
                    {STOCK_ADJUSTMENT_STATUS_LABEL[row.status]}
                  </Badge>
                </Td>
                <Td>{row.requestedByName}</Td>
                <Td>{row.occurredOn ? when(row.occurredOn, 'date') : '-'}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}
      {problem === null && total > list.rows ? (
        <ListPager
          pathname={ADJUSTMENTS_PATH}
          current={params}
          window={window}
          total={total}
          label="Adjustment pages"
        />
      ) : null}
    </>,
  );
}
