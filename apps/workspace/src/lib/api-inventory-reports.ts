import 'server-only';

import {
  InventoryReportNameSchema,
  StoreDeskViewSchema,
  type InventoryReportExportQuery,
  type InventoryReportName,
  type InventoryReportQuery,
  type StoreDeskView,
  type SupplyReportTable,
} from '@bos/contracts';

import { call, seg } from './api-call';
import { fetchSupplyReport, fetchSupplyReportCsv } from './api-supply-reports';
import type { Session } from './session';

const REPORTS = '/v1/inventory/reports';

function reportPath(name: InventoryReportName): string {
  return `${REPORTS}/${seg(InventoryReportNameSchema.parse(name))}`;
}

/** One page of an inventory report. The API scopes this read and supplies the total count. */
export function getInventoryReport(
  session: Session,
  name: InventoryReportName,
  query: InventoryReportQuery,
): Promise<{ table: SupplyReportTable; total: number }> {
  return fetchSupplyReport(session, reportPath(name), {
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
}

/** CSV export of every row matching the report filters, without pagination. */
export function exportInventoryReportCsv(
  session: Session,
  name: InventoryReportName,
  query: InventoryReportExportQuery,
): Promise<string> {
  return fetchSupplyReportCsv(session, reportPath(name), {
    asOf: query.asOf,
    from: query.from,
    to: query.to,
    warehouseId: query.warehouseId,
    categoryId: query.categoryId,
    itemId: query.itemId,
    withinDays: query.withinDays,
  });
}

/** Store desk counts for this user's entity and permissions. */
export function getStoreDesk(session: Session): Promise<StoreDeskView> {
  return call(session, '/v1/inventory/store-desk', StoreDeskViewSchema);
}
