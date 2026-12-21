import 'server-only';

import { SupplyReportTableSchema, type SupplyReportTable } from '@bos/contracts';

import { ApiError, apiFetch, readBody } from './api';
import { listQuery } from './api-call';
import type { Session } from './session';

type SupplyReportParams = Record<string, string | number | readonly string[] | undefined>;

/**
 * Fetches one page of a Supply report (`GET <base>?...`) and reads `X-Total-Count`, falling back to
 * the row count when the header is missing or unreadable.
 */
export async function fetchSupplyReport(
  session: Session,
  base: string,
  params: SupplyReportParams,
): Promise<{ table: SupplyReportTable; total: number }> {
  const path = listQuery(base, params);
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

/** Fetches the unpaged CSV export of a Supply report (`GET <base>/export.csv?...`). */
export async function fetchSupplyReportCsv(
  session: Session,
  base: string,
  params: SupplyReportParams,
): Promise<string> {
  const csvBase = `${base}/export.csv`;
  const path = listQuery(csvBase, params);
  const res = await apiFetch(session, path);
  if (!res.ok) {
    throw new ApiError(res.status, `GET ${csvBase} failed with ${res.status}`, await readBody(res));
  }
  return res.text();
}
