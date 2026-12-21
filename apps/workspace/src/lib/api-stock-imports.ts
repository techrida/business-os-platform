import 'server-only';

import {
  ErrorBodySchema,
  StockImportBatchSchema,
  StockImportDetailSchema,
  type StockImportBatch,
  type StockImportDetail,
  type StockImportKind,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError } from './api';
import { call, seg } from './api-call';
import type { Session } from './session';

/** Sends the CSV bytes to the stock-import API for an in-memory preview. */
export function previewStockImport(
  session: Session,
  kind: StockImportKind,
  fileName: string,
  bytes: ArrayBuffer,
  warehouseId: string | null,
): Promise<StockImportDetail> {
  const query = new URLSearchParams({ fileName: fileName.slice(0, 255) });
  const path =
    kind === 'items'
      ? `/v1/inventory/imports/items?${query}`
      : `/v1/inventory/imports/opening-stock?${new URLSearchParams({
          fileName: fileName.slice(0, 255),
          ...(warehouseId ? { warehouseId } : {}),
        })}`;
  return call(session, path, StockImportDetailSchema, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: bytes,
  });
}

export function commitStockImport(session: Session, id: string): Promise<StockImportDetail> {
  return call(session, `/v1/inventory/imports/${seg(id)}/commit`, StockImportDetailSchema, {
    method: 'POST',
  });
}

export function discardStockImport(session: Session, id: string): Promise<StockImportDetail> {
  return call(session, `/v1/inventory/imports/${seg(id)}/discard`, StockImportDetailSchema, {
    method: 'POST',
  });
}

export function getStockImport(session: Session, id: string): Promise<StockImportDetail> {
  return call(session, `/v1/inventory/imports/${seg(id)}`, StockImportDetailSchema);
}

export function listStockImports(
  session: Session,
  kind: StockImportKind,
): Promise<StockImportBatch[]> {
  return call(
    session,
    `/v1/inventory/imports?${new URLSearchParams({ kind })}`,
    z.array(StockImportBatchSchema),
  );
}

export function stockImportFailureMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && parsed.data.error.message !== '') return parsed.data.error.message;
  }
  return 'The file could not be checked. Try again.';
}
