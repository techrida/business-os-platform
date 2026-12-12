import 'server-only';

import {
  ReportListItemSchema,
  ReportResultSchema,
  ReportTileDtoSchema,
  type ReportFilters,
  type ReportListItem,
  type ReportResult,
  type ReportTileDto,
} from '@bos/contracts';
import { z } from 'zod';

import { call, listQuery, seg } from './api-procurement';
import type { Session } from './session';

/** Typed calls to the reports hub (`/v1/reports`, unit C03). Server-only: every call carries the user's access token. */

/** Every report the caller may open, ordered by group, then title. */
export function listReports(session: Session): Promise<ReportListItem[]> {
  return call(session, '/v1/reports', z.array(ReportListItemSchema));
}

/** One report's table and per-currency series for `filters`. */
export function getReport(
  session: Session,
  key: string,
  filters: ReportFilters,
): Promise<ReportResult> {
  return call(session, listQuery(`/v1/reports/${seg(key)}`, filters), ReportResultSchema);
}

/** The executive tiles the caller may see, each with its figures (unit C05). */
export function listReportTiles(session: Session): Promise<ReportTileDto[]> {
  return call(session, '/v1/report-tiles', z.array(ReportTileDtoSchema));
}
