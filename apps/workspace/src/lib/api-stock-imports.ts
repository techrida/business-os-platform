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

import { ApiError, apiFetch } from './api';
import type { Session } from './session';

async function parse<T>(res: Response, what: string, schema: z.ZodType<T>): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = text === '' ? undefined : (JSON.parse(text) as unknown);
  } catch {
    body = text;
  }
  if (!res.ok) throw new ApiError(res.status, `${what} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(502, `${what} returned an invalid body`, parsed.error.issues);
  return parsed.data;
}

/** Sends the CSV bytes to the stock-import API for an in-memory preview. */
export async function previewStockImport(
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
  const res = await apiFetch(session, path, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: bytes,
  });
  return parse(res, 'POST /v1/inventory/imports', StockImportDetailSchema);
}

export async function commitStockImport(session: Session, id: string): Promise<StockImportDetail> {
  const res = await apiFetch(session, `/v1/inventory/imports/${encodeURIComponent(id)}/commit`, {
    method: 'POST',
  });
  return parse(res, 'POST /v1/inventory/imports/:id/commit', StockImportDetailSchema);
}

export async function discardStockImport(session: Session, id: string): Promise<StockImportDetail> {
  const res = await apiFetch(session, `/v1/inventory/imports/${encodeURIComponent(id)}/discard`, {
    method: 'POST',
  });
  return parse(res, 'POST /v1/inventory/imports/:id/discard', StockImportDetailSchema);
}

export async function getStockImport(session: Session, id: string): Promise<StockImportDetail> {
  const res = await apiFetch(session, `/v1/inventory/imports/${encodeURIComponent(id)}`, {
    method: 'GET',
  });
  return parse(res, 'GET /v1/inventory/imports/:id', StockImportDetailSchema);
}

export async function listStockImports(
  session: Session,
  kind: StockImportKind,
): Promise<StockImportBatch[]> {
  const res = await apiFetch(session, `/v1/inventory/imports?${new URLSearchParams({ kind })}`, {
    method: 'GET',
  });
  return parse(res, 'GET /v1/inventory/imports', z.array(StockImportBatchSchema));
}

export function stockImportFailureMessage(err: unknown): string {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && parsed.data.error.message !== '') return parsed.data.error.message;
  }
  return 'The file could not be checked. Try again.';
}
