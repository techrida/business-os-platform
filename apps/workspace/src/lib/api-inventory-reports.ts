import 'server-only';

import {
  InventoryReportNameSchema,
  StoreDeskViewSchema,
  SupplyReportTableSchema,
  type InventoryReportExportQuery,
  type InventoryReportName,
  type InventoryReportQuery,
  type StoreDeskView,
  type SupplyReportTable,
} from '@bos/contracts';

import { ApiError, apiFetch, readBody } from '@/lib/api';

import { call, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const REPORTS = '/v1/inventory/reports';

function reportPath(name: InventoryReportName): string {
  return `${REPORTS}/${seg(InventoryReportNameSchema.parse(name))}`;
}

/** One page of an inventory report. The API scopes this read and supplies the total count. */
export async function getInventoryReport(
  session: Session,
  name: InventoryReportName,
  query: InventoryReportQuery,
): Promise<{ table: SupplyReportTable; total: number }> {
  const base = reportPath(name);
  const path = listQuery(base, {
    asOf: query.asOf,
    from: query.from,
    to: query.to,
    warehouseId: query.warehouseId,
    categoryId: query.categoryId,
    itemId: query.itemId,
    withinDays: query.withinDays,
    limit: query.limit,
    offset: query.offset,
  });
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET ${base} failed with ${res.status}`, body);
  const parsed = SupplyReportTableSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(502, `GET ${base} returned an invalid body`, parsed.error.issues);
  }
  const header = Number(res.headers.get('x-total-count'));
  const total =
    Number.isInteger(header) && header >= parsed.data.rows.length
      ? header
      : parsed.data.rows.length;
  return { table: parsed.data, total };
}

/** CSV export of every row matching the report filters, without pagination. */
export async function exportInventoryReportCsv(
  session: Session,
  name: InventoryReportName,
  query: InventoryReportExportQuery,
): Promise<string> {
  const base = `${reportPath(name)}/export.csv`;
  const path = listQuery(base, {
    asOf: query.asOf,
    from: query.from,
    to: query.to,
    warehouseId: query.warehouseId,
    categoryId: query.categoryId,
    itemId: query.itemId,
    withinDays: query.withinDays,
  });
  const res = await apiFetch(session, path);
  if (!res.ok) {
    throw new ApiError(res.status, `GET ${base} failed with ${res.status}`, await readBody(res));
  }
  return res.text();
}

/** Store desk counts for this user's entity and permissions. */
export function getStoreDesk(session: Session): Promise<StoreDeskView> {
  return call(session, '/v1/inventory/store-desk', StoreDeskViewSchema);
}
