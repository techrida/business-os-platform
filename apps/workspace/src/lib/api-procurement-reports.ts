import 'server-only';

import {
  BuyingDeskViewSchema,
  type BuyingDeskView,
  type ProcurementReportExportQuery,
  type ProcurementReportName,
  type ProcurementReportQuery,
  type SupplyReportTable,
} from '@bos/contracts';

import { call, seg } from './api-call';
import { fetchSupplyReport, fetchSupplyReportCsv } from './api-supply-reports';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to Supply's own report routes (unit S12):
 * `GET /v1/procurement/reports/:name`, its CSV export and the Buying desk counts. Server-only: every call carries the
 * user's access token, and the API decides scope and permission.
 *
 * Values in a report are text the API formatted (dates `YYYY-MM-DD`, money with two places, quantities as decimals);
 * nothing here adds, divides or reformats them.
 */

const REPORTS_PATH = '/v1/procurement/reports';

const reportPath = (name: ProcurementReportName): string => `${REPORTS_PATH}/${seg(name)}`;

/**
 * One page of `GET /v1/procurement/reports/:name` (needs `procurement.report.read`): the report table and the count
 * of every matching row from `X-Total-Count`, so the pager never counts only this page. A missing or unreadable
 * header falls back to the rows shown.
 */
export function getProcurementReport(
  session: Session,
  name: ProcurementReportName,
  query: ProcurementReportQuery,
): Promise<{ table: SupplyReportTable; total: number }> {
  return fetchSupplyReport(session, reportPath(name), {
    from: query.from,
    to: query.to,
    vendorId: query.vendorId,
    projectId: query.projectId,
    status: query.status,
    limit: query.limit,
    offset: query.offset,
  });
}

/**
 * The CSV of `GET /v1/procurement/reports/:name/export.csv` (needs `procurement.report.read`), with the same filters
 * and no paging: every matching row the API may export. Text from the API, never reparsed here.
 */
export function exportProcurementReportCsv(
  session: Session,
  name: ProcurementReportName,
  query: ProcurementReportExportQuery,
): Promise<string> {
  return fetchSupplyReportCsv(session, reportPath(name), {
    from: query.from,
    to: query.to,
    vendorId: query.vendorId,
    projectId: query.projectId,
    status: query.status,
  });
}

/** `GET /v1/procurement/buying-desk` (needs `procurement.pr.read`): the four counts within the caller's request scope. */
export function getBuyingDesk(session: Session): Promise<BuyingDeskView> {
  return call(session, '/v1/procurement/buying-desk', BuyingDeskViewSchema);
}
