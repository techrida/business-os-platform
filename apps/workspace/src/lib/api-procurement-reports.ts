import 'server-only';

import {
  BuyingDeskViewSchema,
  SupplyReportTableSchema,
  type BuyingDeskView,
  type ProcurementReportExportQuery,
  type ProcurementReportName,
  type ProcurementReportQuery,
  type SupplyReportTable,
} from '@bos/contracts';

import { ApiError, apiFetch, readBody } from './api';
import { call, seg } from './api-call';
import { listQuery } from './api-procurement';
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
export async function getProcurementReport(
  session: Session,
  name: ProcurementReportName,
  query: ProcurementReportQuery,
): Promise<{ table: SupplyReportTable; total: number }> {
  const base = reportPath(name);
  const path = listQuery(base, {
    from: query.from,
    to: query.to,
    vendorId: query.vendorId,
    projectId: query.projectId,
    status: query.status,
    limit: query.limit,
    offset: query.offset,
  });
  const res = await apiFetch(session, path);
  const body = await readBody(res);
  if (!res.ok) throw new ApiError(res.status, `GET ${base} failed with ${res.status}`, body);
  const parsed = SupplyReportTableSchema.safeParse(body);
  if (!parsed.success) {
    // 502: the upstream answered, but not with the shape the contract promises.
    throw new ApiError(502, `GET ${base} returned an invalid body`, parsed.error.issues);
  }
  const header = Number(res.headers.get('x-total-count'));
  const total =
    Number.isInteger(header) && header >= parsed.data.rows.length
      ? header
      : parsed.data.rows.length;
  return { table: parsed.data, total };
}

/**
 * The CSV of `GET /v1/procurement/reports/:name/export.csv` (needs `procurement.report.read`), with the same filters
 * and no paging: every matching row the API may export. Text from the API, never reparsed here.
 */
export async function exportProcurementReportCsv(
  session: Session,
  name: ProcurementReportName,
  query: ProcurementReportExportQuery,
): Promise<string> {
  const base = `${reportPath(name)}/export.csv`;
  const path = listQuery(base, {
    from: query.from,
    to: query.to,
    vendorId: query.vendorId,
    projectId: query.projectId,
    status: query.status,
  });
  const res = await apiFetch(session, path);
  if (!res.ok) {
    throw new ApiError(res.status, `GET ${base} failed with ${res.status}`, await readBody(res));
  }
  return res.text();
}

/** `GET /v1/procurement/buying-desk` (needs `procurement.pr.read`): the four counts within the caller's request scope. */
export function getBuyingDesk(session: Session): Promise<BuyingDeskView> {
  return call(session, '/v1/procurement/buying-desk', BuyingDeskViewSchema);
}
