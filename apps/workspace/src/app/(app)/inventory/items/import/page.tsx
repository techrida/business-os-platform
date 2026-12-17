import { type StockImportBatch, type StockImportKind } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { TabNav } from '@/components/ui/tab-nav';
import { listWarehouses } from '@/lib/api-warehouses';
import {
  getStockImport,
  listStockImports,
  stockImportFailureMessage,
} from '@/lib/api-stock-imports';
import { ApiError } from '@/lib/api';
import { requireStaffSession } from '@/lib/bff';
import { when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ImportPreview } from './_components/import-preview';
import { ImportUpload } from './_components/import-upload';
import { IMPORT_PATH, STOCK_IMPORT_STATUS_LABEL, importHref } from './_lib/import-view';
import styles from './import.module.css';

export const metadata: Metadata = { title: 'Import items and opening stock · Business OS' };
export const dynamic = 'force-dynamic';

type SearchParams = {
  kind?: string | string[];
  batch?: string | string[];
  error?: string | string[];
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function RecentImports({ kind, batches }: { kind: StockImportKind; batches: StockImportBatch[] }) {
  return (
    <section className={styles.recent} aria-labelledby="recent-imports-title">
      <h2 id="recent-imports-title">Recent imports</h2>
      <ul>
        {batches.slice(0, 5).map((batch) => (
          <li key={batch.id}>
            <div className={styles.recentInfo}>
              <Link href={importHref(kind, batch.id)}>{batch.fileName}</Link>
              <time dateTime={batch.createdAt}>{when(batch.createdAt, 'date')}</time>
            </div>
            <Badge
              tone={
                batch.status === 'committed'
                  ? 'success'
                  : batch.status === 'discarded'
                    ? 'neutral'
                    : 'info'
              }
            >
              {STOCK_IMPORT_STATUS_LABEL[batch.status]}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function ItemsImportPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const session = await requireStaffSession(IMPORT_PATH);
  const can = await getPermissionCheck(session);
  const mayItems = can('catalogue.write');
  const mayStock = can('inventory.adjustment.request');

  if (!mayItems && !mayStock) {
    return (
      <Page>
        <Breadcrumb items={[{ label: 'Items', href: '/inventory/items' }, { label: 'Import' }]} />
        <PageHeader title="Import items and opening stock" />
        <Alert tone="info" role="status">
          Your roles do not include importing items or stock.
        </Alert>
      </Page>
    );
  }

  const params = await searchParams;
  const requestedKind = first(params.kind);
  const selectedKind =
    requestedKind === 'items' && mayItems
      ? 'items'
      : requestedKind === 'opening_stock' && mayStock
        ? 'opening_stock'
        : mayItems
          ? 'items'
          : 'opening_stock';
  const batchId = first(params.batch);
  const queryError = first(params.error);
  const items = [
    ...(mayItems ? [{ href: importHref('items'), label: 'Items' }] : []),
    ...(mayStock ? [{ href: importHref('opening_stock'), label: 'Opening stock' }] : []),
  ];

  let detail: Awaited<ReturnType<typeof getStockImport>> | null = null;
  let detailError: string | null = null;
  if (batchId) {
    try {
      detail = await getStockImport(session, batchId);
    } catch (error) {
      detailError =
        error instanceof ApiError && error.status === 404
          ? 'This import was not found.'
          : stockImportFailureMessage(error);
    }
  }

  const previewOnly = detail?.status === 'previewed';
  let warehouses: { id: string; label: string }[] | null = null;
  let warehouseError: string | null = null;
  if (selectedKind === 'opening_stock' && !previewOnly) {
    try {
      const rows = await listWarehouses(session, { status: ['active'] });
      warehouses = rows.map((warehouse) => ({
        id: warehouse.id,
        label: `${warehouse.code} ${warehouse.name}${warehouse.isDefault ? ' (default)' : ''}`,
      }));
    } catch {
      warehouseError = 'Active warehouses could not be loaded. Try again.';
    }
  }

  let recent: StockImportBatch[] = [];
  let recentError: string | null = null;
  if (!batchId) {
    try {
      recent = await listStockImports(session, selectedKind);
    } catch (error) {
      recentError = stockImportFailureMessage(error);
    }
  }

  return (
    <Page>
      <Breadcrumb items={[{ label: 'Items', href: '/inventory/items' }, { label: 'Import' }]} />
      <PageHeader title="Import items and opening stock" />
      {items.length > 1 ? (
        <TabNav label="Import kind" items={items} activeHref={importHref(selectedKind)} />
      ) : null}
      {queryError ? (
        <Alert tone="error" role="alert">
          {queryError}
        </Alert>
      ) : null}
      {detailError ? (
        <Alert tone="error" role="alert">
          {detailError}
        </Alert>
      ) : null}
      {detail ? <ImportPreview detail={detail} /> : null}
      {!previewOnly ? (
        <>
          {warehouseError ? (
            <Alert tone="error" role="alert">
              {warehouseError}
            </Alert>
          ) : null}
          {selectedKind === 'opening_stock' && warehouses?.length === 0 ? (
            <Alert tone="info" role="status">
              No active warehouses are available. Add a warehouse before importing opening stock.
            </Alert>
          ) : null}
          <ImportUpload kind={selectedKind} warehouses={warehouses} />
          {recentError ? (
            <Alert tone="error" role="alert">
              {recentError}
            </Alert>
          ) : null}
          {!batchId && !recentError && recent.length === 0 ? (
            <EmptyState title="No import yet">Check a file to see what it would create.</EmptyState>
          ) : null}
          {!batchId && recent.length > 0 ? (
            <RecentImports kind={selectedKind} batches={recent} />
          ) : null}
        </>
      ) : null}
    </Page>
  );
}
